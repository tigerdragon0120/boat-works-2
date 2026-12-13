// Independent result settlement. LIVE and post-deadline REPLAY remain distinct.
import {acquireLock,releaseLock} from './concurrencyLock.js';
import {jstDate,dateValid,readV8Rows,canonicalForecasts,canonicalReplayForecasts,latestForecasts,firstBuyForecasts,groupBy,isCompleteFinalForecast} from './v8Repository.js';
import {settleForecast,settleReplayForecast,settleExcludedForecast,settleExternal,SETTLEMENT_REVISION} from './v8Settlement.js';
import {hasCompleteResultDetails} from './v8ResultDetails.js';
import {utcMs} from './v7FeatureObservation.js';
import {validateResearchRace} from './v8ResearchRaceDeadline.js';
import {readForecastReferences} from './v8ForecastReadStore.js';

// readV8Rows emits bounded diagnostic codes. Never include response bodies or
// arbitrary transport messages in logs, which could contain credentials.
const identityReadFailure=(entity,error)=>{
  const match=/^INCOMPLETE_READ:([a-z_]+)$/.exec(String(error?.message||''));
  const status=Number(error?.http_status);
  return `${entity}:${match?match[1]:'read_failed'}${Number.isInteger(status)&&status>=100&&status<=599?`:http${status}`:''}`;
};
const readIdentityLedger=(entity,read)=>read.catch(error=>{throw new Error(identityReadFailure(entity,error));});

const FORECAST_INDEX_FIELDS=['id','forecast_key','race_id','race_key','race_date','stage','record_mode',
  'deadline','generated_at','created_date','input_as_of','exhibition_complete','research_tickets',
  'decision','comparison','provenance'];
const compactForecastIndex=row=>{
  if(!row||typeof row!=='object'||Array.isArray(row))return row;
  const index=Object.fromEntries(FORECAST_INDEX_FIELDS.filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]]));
  if(row.decision&&typeof row.decision==='object')index.decision={status:row.decision.status};
  if(row.comparison&&typeof row.comparison==='object')index.comparison={baseline_id:row.comparison.baseline_id};
  if(row.provenance&&typeof row.provenance==='object')index.provenance={
    result_excluded:row.provenance.result_excluded,reconstruction:row.provenance.reconstruction,
    input_fields_whitelisted:row.provenance.input_fields_whitelisted};
  return index;
};

export async function readVerificationForecastIndex(entity,query,options={}){
  // The API needs whole objects, but the complete ledger only needs these flags.
  // Compact before the paging reader retains each page, not after all pages load.
  return readV8Rows({filter:async(q,paging)=>{
    const page=await entity.filter(q,paging);
    return Array.isArray(page?.items)?{...page,items:page.items.map(compactForecastIndex)}:page;
  }},query,{...options,fields:FORECAST_INDEX_FIELDS});
}

export async function runV8VerifyForecasts(client    ,options    ={}){
  const sr=client.asServiceRole.entities,started=Date.now();
  const dates=Array.isArray(options.dates)?[...new Set(options.dates)]:[jstDate(),jstDate(-1),jstDate(-2)];
  if(!dates.length||dates.length>7||dates.some(day=>!dateValid(day)||day>jstDate()))throw new Error('INVALID_DATES');
  const budgetMs=Math.max(1000,Math.min(80000,Number(options.budgetMs)||70000)),budget=started+budgetMs;
  const maxCreated=Math.max(1,Math.min(400,Math.floor(Number(options.max_created)||200)));
  // Stop loading new inputs early enough to append the verified batch.
  const writeReserveMs=Math.min(10000,Math.max(250,Math.floor(budgetMs/4)));
  const inputBudget=budget-writeReserveMs;
  const summary    ={ok:true,created:0,live:0,replay:0,excluded:0,held:0,existing:0,errors:0,reasons:{}};let lock    =null;
  const hold=(reason       )=>{summary.held++;summary.reasons[reason]=(summary.reasons[reason]||0)+1;};
  try{
    lock=await acquireLock(client,'V8_FORECAST_VERIFY','v8VerifyForecasts',120000);
    if(!lock)return {...summary,skipped:'locked'};
    const readBudget=inputBudget;
    // Read the complete identity index without loading large frozen model inputs.
    const readLedgers=days=>Promise.all([
      readIdentityLedger('V8RaceForecast',readForecastReferences(sr,days,{budget:readBudget,view:'capture',verify:true,allowArchive:true})),
      readIdentityLedger('V8ExternalPrediction',readV8Rows(sr.V8ExternalPrediction,{race_date:{$in:days}},{budget:readBudget,maxPages:40})),
      readIdentityLedger('V8ForecastVerification',readV8Rows(sr.V8ForecastVerification,{race_date:{$in:days}},{budget:readBudget,maxPages:140,fields:['id','revision','source_kind','forecast_id','external_id','verification_key']}))
    ]);
    // A single slow page must not zero out the whole run: retry each date alone
    // and keep the dates that complete, so the previous day still settles.
    let ledgers,skipped=[],identityFailures=[];
    try{ledgers=await readLedgers(dates);}
    catch(error){
      identityFailures.push(`initial:${error.message}`);
      const parts=[[],[],[]];
      for(const day of dates){
        if(Date.now()>=budget-15000)break;
        try{const page=await readLedgers([day]);page.forEach((rows,index)=>parts[index].push(...rows));}
        catch(error){skipped.push(day);identityFailures.push(`${day}:${error.message}`);}
      }
      if(!parts[0].length)throw new Error('IDENTITY_READ_INCOMPLETE '+identityFailures.slice(0,2).join(' / '));
      ledgers=parts;
    }
    const [allForecasts,external,existing]=ledgers;
    const source=canonicalForecasts(allForecasts),replays=canonicalReplayForecasts(allForecasts);
    const liveStages=source.rows.filter(row=>row.stage!=='FINAL'||isCompleteFinalForecast(row));
    const replayStages=replays.rows.filter(row=>row.stage!=='FINAL'||isCompleteFinalForecast(row));
    // Display model precedence must not change the historical settlement cohort.
    const selected=new Map([...latestForecasts(liveStages,{preferModelRevision:false}),...firstBuyForecasts(liveStages)].map(row=>[row.id,{kind:'FORECAST',row}]));
    for(const row of latestForecasts(replayStages,{preferModelRevision:false}))selected.set(row.id,{kind:'REPLAY',row});
    const sourceById=new Map([...source.rows,...replays.rows].map(row=>[row.id,row]));
    for(const item of [...selected.values()]){const row=sourceById.get(item.row.comparison?.baseline_id);if(row&&['DAY_BEFORE','PRE'].includes(row.stage))selected.set(row.id,{kind:row.record_mode==='REPLAY'?'REPLAY':'FORECAST',row});}
    for(const records of groupBy(external,'record_key').values())if(records.length===1&&records[0].verification_eligible===true)selected.set(records[0].id,{kind:'EXTERNAL',row:records[0]});
    const done=new Set(existing.filter(row=>row.revision===SETTLEMENT_REVISION).map(row=>row.source_kind+':'+(row.forecast_id||row.external_id)));
    const firstBuyIds=new Set(firstBuyForecasts(liveStages).map(row=>row.id));
    const waiting=[...selected.values()].filter(item=>utcMs(item.row.deadline)<Date.now()-60000&&!done.has(item.kind+':'+item.row.id)).sort((a,b)=>Number(firstBuyIds.has(b.row.id))-Number(firstBuyIds.has(a.row.id))||String(b.row.race_date).localeCompare(String(a.row.race_date)));
    const groups=groupBy(waiting,item=>item.row.race_id),raceIds=[...groups.keys()],keys=new Set(existing.map(row=>row.verification_key));
    if(!raceIds.length)return {...summary,remaining_sources:0,dates_skipped:skipped,...(identityFailures.length?{identity_read_failures:identityFailures}:{}),completed_at:new Date().toISOString()};
    // Batched reads keep a full day's replay from making three list calls per race.
    const raceBudget=Math.min(inputBudget,Date.now()+30000);
    const [races,allResults,allProof]=await Promise.all([
      readV8Rows(sr.Race,{id:{$in:raceIds}},{budget:raceBudget,maxPages:20}),
      readV8Rows(sr.RaceResult,{race_id:{$in:raceIds}},{budget:raceBudget,maxPages:30}),
      readV8Rows(sr.ResultProvenance,{race_id:{$in:raceIds},evidence_type:'LIVE'},{budget:raceBudget,maxPages:40})
    ]);
    const raceById=groupBy(races,'id'),resultsByRace=groupBy(allResults,'race_id'),proofByRace=groupBy(allProof,'race_id');
    const candidates=[];
    for(const [raceId,items] of groups){
      if(Date.now()>=budget-1000)break;
      const matched=raceById.get(raceId)||[],race=matched[0],results=resultsByRace.get(raceId)||[],proof=proofByRace.get(raceId)||[];
      if(matched.length!==1){hold('RACE_IDENTITY_MISSING_OR_AMBIGUOUS');continue;}
      if(race.status==='cancelled'){hold('CANCELLED');continue;}
      const validResults=results.filter(row=>(row.is_finished||row.result_status==='RESULT_FINAL')&&/^[1-6]-[1-6]-[1-6]$/.test(String(row.result_trifecta||'')));
      const outcomes=new Set(validResults.map(row=>row.result_trifecta+':'+row.payout));
      if(outcomes.size!==1){hold(outcomes.size?'RESULT_CONFLICT':'RESULT_PENDING');continue;}
      const eligible=validResults.map(result=>({result,evidence:proof.filter(row=>row.result_id===result.id&&row.result_trifecta===result.result_trifecta&&row.source===result.source)})).filter(row=>row.evidence.length===1);
      if(eligible.length!==1){hold(eligible.length?'RESULT_EVIDENCE_AMBIGUOUS':'RESULT_EVIDENCE_MISSING');continue;}
      const {result:verifiedResult,evidence}=eligible[0];
      if(!hasCompleteResultDetails(verifiedResult,race)){hold('RESULT_DETAILS_PENDING');continue;}
      for(const item of items)candidates.push({item,race,results,proof:evidence[0]});
    }
    candidates.sort((a,b)=>Number(firstBuyIds.has(b.item.row.id))-Number(firstBuyIds.has(a.item.row.id))||String(b.item.row.race_date).localeCompare(String(a.item.row.race_date)));
    // Append each verified batch before reading the next one. A later read
    // failure must not discard earlier settlements or retain all frozen inputs.
    let stopped=false;
    const fail=(reason)=>{summary.errors++;summary.reasons[reason]=(summary.reasons[reason]||0)+1;};
    for(let offset=0;offset<candidates.length&&summary.created<maxCreated&&!stopped;){
      if(Date.now()>=inputBudget){summary.budget_exhausted=true;break;}
      const batch=candidates.slice(offset,offset+Math.min(12,maxCreated-summary.created));
      offset+=batch.length;
      const ids=batch.filter(x=>x.item.kind!=='EXTERNAL').map(x=>x.item.row.id);
      let full;
      try{full=ids.length?await readV8Rows(sr.V8RaceForecast,{id:{$in:ids}},{budget:inputBudget,maxPages:2}):[];}
      catch{fail('SOURCE_READ_INCOMPLETE');break;}
      const fullById=groupBy(full,'id'),prepared=[];
      for(const {item:stub,race,results,proof} of batch){
        const matches=fullById.get(stub.row.id)||[];
        const row=stub.kind==='EXTERNAL'?stub.row:matches.length===1?matches[0]:null;
        if(!row||row.forecast_key!==stub.row.forecast_key||row.race_id!==stub.row.race_id||utcMs(row.generated_at)!==utcMs(stub.row.generated_at)||utcMs(row.created_date)!==utcMs(stub.row.created_date)){hold('SOURCE_CHANGED_OR_MISSING');continue;}
        const item={kind:stub.kind,row};
        const raceMatch=validateResearchRace(item.row,race,item.kind);
        if(!raceMatch.ok){hold(raceMatch.reason);continue;}
        const input={forecast:item.row,race,result:results,provenance:proof,now:new Date().toISOString()};
        let output;
        try{output=item.kind==='FORECAST'?settleForecast(input):item.kind==='REPLAY'?settleReplayForecast(input):settleExternal({...input,external:item.row});}
        catch{hold('SETTLEMENT_EXCEPTION');continue;}
        if(!output.ok&&output.reason==='REFUND_OR_CANCELLATION_REQUIRES_REVIEW'&&item.kind!=='EXTERNAL')output=settleExcludedForecast(input);
        if(!output.ok){hold(output.reason||'SETTLEMENT_HELD');continue;}
        if(keys.has(output.record.verification_key)){summary.existing++;continue;}
        output.record.provenance={...output.record.provenance,result_details_complete:true,result_details_revision:'V8_RESULT_DETAILS_1'};
        prepared.push(output.record);
      }
      if(!prepared.length)continue;
      // Recheck this batch immediately before appending. An incomplete duplicate
      // read fails closed, while receipts saved in earlier batches remain valid.
      let recent;
      try{recent=await readV8Rows(sr.V8ForecastVerification,{verification_key:{$in:prepared.map(row=>row.verification_key)}},
        {budget:budget-Math.min(5000,writeReserveMs/2),maxPages:2,fields:['id','verification_key']});}
      catch{fail('DUPLICATE_CHECK_INCOMPLETE');break;}
      for(const row of recent)keys.add(row.verification_key);
      for(const record of prepared){
        if(Date.now()>=budget){summary.budget_exhausted=true;stopped=true;break;}
        if(keys.has(record.verification_key)){summary.existing++;continue;}
        try{
          const saved=await sr.V8ForecastVerification.create(record);
          if(!saved?.id)throw new Error('SAVE_NOT_CONFIRMED');
          keys.add(record.verification_key);summary.created++;summary[record.source_kind==='REPLAY'?'replay':'live']++;
          if(record.status==='EXCLUDED_REFUND')summary.excluded++;
        }catch(error){
          const rateLimited=Number(error?.response?.status||error?.status)===429||/rate.?limit|too many requests/i.test(String(error?.message||''));
          fail(rateLimited?'SAVE_RATE_LIMIT':'VERIFICATION_SAVE_FAILED');
          if(rateLimited){stopped=true;break;}
        }
      }
    }
    return {...summary,ok:summary.errors===0,remaining_sources:Math.max(0,waiting.length-summary.created-summary.existing),dates_skipped:skipped,...(identityFailures.length?{identity_read_failures:identityFailures}:{}),completed_at:new Date().toISOString(),duration_ms:Date.now()-started};
  }finally{if(lock)await releaseLock(client,lock).catch(()=>{});}
}