// Keep fresh reference weather and historical actual weather separate. Reuse
// already fetched HTML; only the independent research worker fetches missing pages.
import {parseWeatherEvidence,weatherObservation} from './v7WeatherEvidence.js';
import {buildV8Evidence,V8_EVIDENCE_VERSION,evidenceHash,selectResultWeather} from './v8PatternEvidence.js';
import {readV8Rows,groupBy,jstDate,dateValid} from './v8Repository.js';
import {utcMs} from './v7FeatureObservation.js';
import {fetchHtml,buildUrl,parseResult} from './boatraceOfficialParser.js';
import {hasCompleteResultDetails} from './v8ResultDetails.js';
import {acquireLock,releaseLock} from './concurrencyLock.js';
const num=x=>x==null||x===''?null:Number.isFinite(Number(x))?Number(x):null;
const clean=x=>typeof x==='string'?x.normalize('NFKC').replace(/\s+/g,'').trim():'';
const combo=x=>typeof x==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(x)&&new Set(x.split('-')).size===3;
const final=r=>r&&(r.is_finished===true||r.result_status==='RESULT_FINAL')&&combo(r.result_trifecta);
const safeError=e=>String(e?.message||'WEATHER_CAPTURE_FAILED').split('\n')[0].replace(/Bearer\s+\S+/gi,'Bearer [redacted]').slice(0,140);
export function weatherCaptureFailure(error){
  const reason=safeError(error),retryable=error?.retryable_read===true||/^INCOMPLETE_READ:(read_budget_exhausted|retry_budget_exhausted|page_read_failed_or_timed_out)$/.test(reason)||['ERR_NETWORK','ECONNRESET','ETIMEDOUT'].includes(error?.code)||[429,502,503,504].includes(Number(error?.response?.status));
  return {ok:retryable,complete:false,status:retryable?'PARTIAL':'FAILED',retryable,error:reason,created:0,weather_saved:0};
}
export function weatherPageMatchesRace(sourceUrl,race,kind){
  try{const u=new URL(sourceUrl);return ['boatrace.jp','www.boatrace.jp'].includes(u.hostname)&&u.pathname.endsWith('/'+(kind==='PRE_REFERENCE'?'beforeinfo':'raceresult'))&&u.searchParams.get('hd')===race.race_date.replace(/-/g,'')&&u.searchParams.get('jcd')===String(race.venue_code).padStart(2,'0')&&Number(u.searchParams.get('rno'))===Number(race.race_number);}catch{return false;}
}
export async function saveV8WeatherObservation(sr,{race,kind,html,parsed,observedAt,resultTrifecta=null,sourceUrl='',existingRows,budget=Date.now()+4000}={}){
  if(!sr?.V7WeatherObservation?.create)return {ok:false,reason:'WEATHER_STORE_UNAVAILABLE'};
  if(!weatherPageMatchesRace(sourceUrl,race,kind))return {ok:false,reason:'WEATHER_PAGE_IDENTITY_MISMATCH'};
  const input=parsed||parseWeatherEvidence(html,kind,race.race_date);
  const record=weatherObservation({race,kind,parsed:input,observedAt,resultTrifecta,sourceUrl});
  if(!record)return {ok:false,reason:'WEATHER_NOT_USABLE'};
  if(kind==='RESULT_ACTUAL'&&!combo(resultTrifecta))return {ok:false,reason:'WEATHER_RESULT_REQUIRED'};
  const signature=[record.wind_speed??null,record.wind_icon_code??null,record.wind_dir??null,record.wave_height??null,record.weather??null,record.reference_race_number??null];
  record.observation_key+=':OBSERVED_WEATHER_2:'+evidenceHash(signature)+(kind==='PRE_REFERENCE'?':'+Math.floor(utcMs(observedAt)/300000):'');
  const rows=existingRows??await readV8Rows(sr.V7WeatherObservation,{observation_key:record.observation_key},{budget,maxPages:2});
  const previous=rows.find(row=>row.observation_key===record.observation_key);
  if(previous)return {ok:true,created:false,record:previous};
  const saved=await sr.V7WeatherObservation.create(record);
  if(!saved?.id)return {ok:false,reason:'WEATHER_SAVE_NOT_CONFIRMED'};
  if(existingRows)existingRows.push(saved);
  return {ok:true,created:true,record:saved};
}
export function weatherFromResultRecord(race,result,now){
  if(!final(result)||!['BOATCAST','LOCAL'].includes(result.source)||result.race_id!==race.id)return null;
  const c=result.conditions;
  if(!c||typeof c!=='object')return null;
  const speed=num(c.wind_speed),icon=num(c.wind_icon_code),dir=clean(c.wind_dir),observed=utcMs(c.observed_at)||utcMs(result.created_date)||utcMs(result.finished_at),captured=utcMs(now),deadline=utcMs(race.deadline);
  if(speed==null||speed<0||speed>50||(speed!==0&&!dir&&!(Number.isInteger(icon)&&icon>=1&&icon<=16))||observed==null||deadline==null||observed<=deadline||observed>captured||utcMs(result.updated_date)>captured)return null;
  const stamp=new Date(observed).toISOString(),parsed={ok:true,wind_speed:speed,wind_dir:dir||null,wind_icon_code:icon,wave_height:num(c.wave_height),weather:clean(c.weather)||null,air_temp:num(c.air_temp),water_temp:num(c.water_temp),source_display_time:null,missing:[]};
  const output=weatherObservation({race,kind:'RESULT_ACTUAL',parsed,observedAt:stamp,resultTrifecta:result.result_trifecta,sourceUrl:c.source_url||result.source+':RaceResult:'+result.id});
  if(!output)return null;
  output.source_scope='OFFICIAL_RESULT_RECORD';
  output.observation_key+=':RESULT_RECORD:'+evidenceHash([result.id,result.result_trifecta,speed,icon,dir,num(c.wave_height)]);
  output.provenance={...output.provenance,recovered_from_record:true,result_id:result.id,result_source:result.source,result_recorded_at:result.created_date,repair_read_at:now,weather_scope:'SAME_RACE_RESULT_CONDITIONS'};
  return output;
}
// The DB clock can lead the worker by a few milliseconds immediately after a
// successful create. Let real time catch up, never rewrite source timestamps or
// relax the selector's cutoff. Only historical repair waits; live PRE saves do not.
export async function waitForWeatherCommitClock(row,budget){
  const now=Date.now(),observed=utcMs(row?.observed_at),created=utcMs(row?.created_date),updated=utcMs(row?.updated_date);
  if(row?.kind!=='RESULT_ACTUAL'||observed==null||observed>now||created==null)return false;
  const available=Math.max(created,updated??created),delay=available-now;
  if(delay<=0)return true;
  if(delay>100||!Number.isFinite(budget)||available>=budget-750)return false;
  await new Promise(resolve=>setTimeout(resolve,delay));
  return available<=Date.now();
}
async function saveResultRecordWeather(sr,race,results,weatherRows,budget){
  let saved=0;
  for(const result of results){const now=new Date().toISOString();if(selectResultWeather(weatherRows,race,result,now).row)break;const record=weatherFromResultRecord(race,result,now);if(!record||weatherRows.some(w=>w.observation_key===record.observation_key))continue;const row=await sr.V7WeatherObservation.create(record);if(!row?.id)throw Error('WEATHER_SAVE_NOT_CONFIRMED');weatherRows.push(row);saved++;await waitForWeatherCommitClock(row,budget);}
  return saved;
}
// Refund/cancellation is an explicit pattern exclusion, not missing training data.
// A short, bounded receipt avoids polling the same confirmed exclusion on every
// 30-minute tick. Corrections to Race/weather reopen immediately; result-only
// corrections are rechecked at expiry (manual date/cursor repair never defers).
const REFUND_RECHECK_MS=90*60*1000;
const REFUND_RECEIPT_LIMIT=384;
const REFUND_RECEIPT_VERSION='PATTERN_REFUND_RECEIPT_1';
function weatherRevision(rows){
  return evidenceHash((rows||[]).map(w=>JSON.stringify([w.id,w.kind,w.source_scope,w.result_trifecta,w.quality,w.observed_at,w.created_date,w.updated_date,w.wind_speed,w.wind_dir,w.wind_icon_code,w.wave_height,w.weather])).sort());
}
function receiptMatches(receipt,race,weatherRows,now){
  const stamp=race.updated_date;
  return receipt?.version===REFUND_RECEIPT_VERSION&&receipt.race_key===race.race_key&&receipt.race_id===race.id
    &&utcMs(stamp)!=null&&receipt.race_updated_date===stamp&&receipt.weather_revision===weatherRevision(weatherRows)
    &&Number.isFinite(receipt.checked_at_ms)&&receipt.checked_at_ms<=now&&receipt.checked_at_ms+REFUND_RECHECK_MS>now;
}
function confirmedPatternRefund(race,resultRows,weatherRows,now){
  // Require agreement across persisted official finals. Conflicting or unofficial
  // evidence remains in the normal recovery queue, and missing weather is never deferred.
  return resultRows.length>0&&resultRows.every(r=>['BOATCAST','LOCAL'].includes(r.source)
    &&buildV8Evidence({race,resultRows:[r],weatherRows,now}).reason==='REFUND_OR_CANCELLATION')
    &&buildV8Evidence({race,resultRows,weatherRows,now}).reason==='REFUND_OR_CANCELLATION';
}
export async function captureV8PatternEvidenceBatch(client,{date,days=7,budgetMs=45000,maxRaces=40,maxFetches=6,cursor=null,fetchMissing=true,deferConfirmedExclusions=false}={}){
  const sr=client.asServiceRole.entities,started=Date.now(),budget=started+Math.max(1000,Math.min(50000,Number(budgetMs)||45000)),today=jstDate();
  if(date&&(!dateValid(date)||date>today))throw Error('INVALID_PATTERN_DATE');
  const dates=date?[date]:Array.from({length:Math.max(1,Math.min(90,Math.trunc(Number(days)||7)))},(_,i)=>jstDate(-i));
  const report={ok:true,dates,attempted:0,created:0,weather_saved:0,skipped:0,pending:0,excluded:0,deferred_exclusions:0,next_cursor:0,fetches:0,reasons:{},errors:[]};
  const reason=k=>{report.reasons[k]=(report.reasons[k]||0)+1;};
  let lock=null,cursorState=null,lastRaceKey=null;
  const cursorName='V8_PATTERN_WEATHER_RECOVERY:'+(date||'RECENT');
  try{
    lock=await acquireLock(client,'V8_PATTERN_CAPTURE','v8CapturePatternEvidence',70000);if(!lock)return {...report,skipped_reason:'locked'};
    const [races,known,weather,progress]=await Promise.all([readV8Rows(sr.Race,{race_date:{$in:dates}},{budget,maxPages:45}),readV8Rows(sr.V8PatternEvidence,{race_date:{$in:dates}},{budget,maxPages:80}),readV8Rows(sr.V7WeatherObservation,{race_date:{$in:dates},kind:'RESULT_ACTUAL'},{budget,maxPages:60}),sr.AutoUpdateStatus?.filter?readV8Rows(sr.AutoUpdateStatus,{name:cursorName},{budget,maxPages:2}):Promise.resolve([])]);
    if(progress.length>1)throw Error('PATTERN_CURSOR_AMBIGUOUS');
    cursorState=progress[0]||null;
    const unique=[...groupBy(races,'race_key').values()].filter(g=>g.length===1).map(g=>g[0]).filter(r=>r.status!=='cancelled'&&utcMs(r.deadline)!=null&&utcMs(r.deadline)<Date.now()-300000);
    const knownBy=groupBy(known,'race_key'),weatherBy=groupBy(weather,'race_id'),keys=new Set(known.map(r=>r.evidence_key));
    // Persisted successful revisions leave the work queue; incomplete ones are retried.
    const candidates=unique.filter(r=>!(knownBy.get(r.race_key)||[]).some(e=>String(e.evidence_key).startsWith(V8_EVIDENCE_VERSION+':')&&e.weather_quality==='COMPLETE'&&e.winner_course!=null&&e.source?.official_result_checked===true&&e.winning_method));
    const useExclusionReceipts=deferConfirmedExclusions===true&&!date&&cursor==null;
    const candidateByKey=new Map(candidates.map(r=>[r.race_key,r]));
    const priorReceipts=cursorState?.job_summary?.refund_exclusion_receipts;
    const receipts=new Map();
    for(const receipt of Array.isArray(priorReceipts)?priorReceipts.slice(0,REFUND_RECEIPT_LIMIT):[]){
      const race=candidateByKey.get(receipt?.race_key);
      if(race&&receiptMatches(receipt,race,weatherBy.get(race.id),Date.now()))receipts.set(race.race_key,receipt);
    }
    const ready=candidates.filter(r=>!useExclusionReceipts||!receipts.has(r.race_key));
    report.deferred_exclusions=candidates.length-ready.length;
    report.excluded=report.deferred_exclusions;
    if(report.deferred_exclusions)report.reasons.REFUND_ALREADY_CHECKED=report.deferred_exclusions;
    // Stable keys and a durable continuation prevent an unavailable first batch
    // from starving later races. Completed rows may disappear between runs.
    ready.sort((a,b)=>String(a.race_key).localeCompare(String(b.race_key)));
    const savedAfter=cursorState?.job_summary?.last_race_key;
    const found=savedAfter?ready.findIndex(r=>String(r.race_key)>String(savedAfter)):0;
    const start=ready.length?(cursor!=null?Math.max(0,Math.trunc(Number(cursor)||0))%ready.length:Math.max(0,found)):0;
    const chosen=[...ready.slice(start),...ready.slice(0,start)].slice(0,Math.max(1,Math.min(60,Math.trunc(Number(maxRaces)||40))));
    report.pending=ready.length;
    if(!chosen.length)return {...report,duration_ms:Date.now()-started};
    const ids=chosen.map(r=>r.id);
    const [results,entries]=await Promise.all([readV8Rows(sr.RaceResult,{race_id:{$in:ids}},{budget,maxPages:12}),readV8Rows(sr.RaceEntry,{race_id:{$in:ids}},{budget,maxPages:12})]);
    const resultsBy=groupBy(results,'race_id'),entriesBy=groupBy(entries,'race_id');
    for(const race of chosen){
      if(Date.now()>=budget-750){reason('BUDGET_EXHAUSTED');break;}
      report.attempted++;lastRaceKey=race.race_key;
      // Any explicit recheck (including manual repair) invalidates the old receipt.
      receipts.delete(race.race_key);
      try{
        const resultRows=(resultsBy.get(race.id)||[]).filter(final),combos=new Set(resultRows.map(r=>r.result_trifecta));
        if(combos.size!==1){reason('RESULT_MISSING_OR_CONFLICT');continue;}
        const currentWeather=weatherBy.get(race.id)||[];weatherBy.set(race.id,currentWeather);
        report.weather_saved+=await saveResultRecordWeather(sr,race,resultRows,currentWeather,budget);
        const result=[...resultRows].sort((a,b)=>Number(hasCompleteResultDetails(b,race))-Number(hasCompleteResultDetails(a,race)))[0];
        const hasWeather=!!selectResultWeather(currentWeather,race,result,new Date().toISOString()).row;
        if(useExclusionReceipts&&hasWeather&&confirmedPatternRefund(race,resultRows,currentWeather,new Date().toISOString())){
          // The complete weather observation stays available to all research.
          // Do not fetch missing course/details for a known excluded pattern.
          report.excluded++;report.pending--;reason('REFUND_OR_CANCELLATION');
          if(utcMs(race.updated_date)!=null)receipts.set(race.race_key,{
            version:REFUND_RECEIPT_VERSION,race_key:race.race_key,race_id:race.id,race_updated_date:race.updated_date,
            weather_revision:weatherRevision(currentWeather),checked_at_ms:Date.now(),result_id:result.id,
          });
          continue;
        }
        let officialResult=null;
        if(fetchMissing&&(!hasWeather||!hasCompleteResultDetails(result,race)||!result.boats?.every(b=>Number.isInteger(b.course)))&&report.fetches<Math.max(0,Math.min(12,Number(maxFetches)||0))&&Date.now()<budget-3000){
          report.fetches++;
          const url=buildUrl('raceresult',race.race_date,String(race.venue_code).padStart(2,'0'),race.race_number);
          const response=await fetchHtml(url,0,{timeoutMs:4500,deadlineMs:budget-750});
          if(response?.ok){
            const parsed=parseResult(response.html,race.race_date,String(race.venue_code).padStart(2,'0'),race.venue_name||''),incoming=parsed?.data?.venues?.[0]?.results?.[0];
            if(parsed.ok&&incoming?.result_trifecta===result.result_trifecta&&(!Number(result.payout)||Number(incoming.payout)===Number(result.payout))){
              officialResult={...incoming,source_url:url};
              const saved=await saveV8WeatherObservation(sr,{race,kind:'RESULT_ACTUAL',html:response.html,observedAt:new Date().toISOString(),resultTrifecta:result.result_trifecta,sourceUrl:url,existingRows:currentWeather,budget});
              if(saved.created){report.weather_saved++;await waitForWeatherCommitClock(saved.record,budget);}
            }else reason('OFFICIAL_RESULT_MISMATCH');
          }else reason('OFFICIAL_WEATHER_FETCH_UNAVAILABLE');
        }
        const built=buildV8Evidence({race,resultRows,entries:entriesBy.get(race.id)||[],weatherRows:currentWeather,officialResult,now:new Date().toISOString()});
        if(!built.ok){reason(built.reason);continue;}
        if(keys.has(built.record.evidence_key)){report.skipped++;continue;}
        built.record.source.supersedes_evidence_ids=(knownBy.get(race.race_key)||[]).map(e=>e.id).filter(Boolean).sort();
        const saved=await sr.V8PatternEvidence.create(built.record);if(!saved?.id)throw Error('PATTERN_SAVE_NOT_CONFIRMED');keys.add(saved.evidence_key);report.created++;
        if(saved.weather_quality==='COMPLETE'&&saved.winner_course!=null&&saved.source?.official_result_checked&&saved.winning_method)report.pending--;
        else for(const missing of saved.missing||[])if(missing!=='TIDE_NOT_COLLECTED')reason(missing);
      }catch(error){report.errors.push({race_key:race.race_key,reason:safeError(error)});}
    }
    report.next_cursor=ready.length?(start+report.attempted)%ready.length:0;
    report.ok=report.errors.length===0;
    if(lastRaceKey&&sr.AutoUpdateStatus?.create){
      const state={name:cursorName,status:report.errors.length?'partial':report.pending?'waiting':'success',last_updated:new Date().toISOString(),current_step:'場別の気象・結果を照合',error_count:report.errors.length,job_summary:{last_race_key:lastRaceKey,dates,attempted:report.attempted,created:report.created,weather_saved:report.weather_saved,pending:report.pending,excluded:report.excluded,deferred_exclusions:report.deferred_exclusions,errors:report.errors,reasons:report.reasons,
        refund_exclusion_receipts:[...receipts.values()].sort((a,b)=>b.checked_at_ms-a.checked_at_ms).slice(0,REFUND_RECEIPT_LIMIT)}};
      try{const saved=cursorState?await sr.AutoUpdateStatus.update(cursorState.id,state):await sr.AutoUpdateStatus.create(state);if(!saved?.id)throw Error('PATTERN_CURSOR_SAVE_NOT_CONFIRMED');}
      catch(error){report.errors.push({phase:'CURSOR',reason:safeError(error)});report.ok=false;}
    }
    return {...report,duration_ms:Date.now()-started};
  }finally{if(lock)await releaseLock(client,lock).catch(()=>{});}
}
