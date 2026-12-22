import test from 'node:test';
import assert from 'node:assert/strict';
import {buildV8Evidence,selectResultWeather,V8_EVIDENCE_VERSION} from '../base44/shared/v8PatternEvidence.js';
import {parseWeatherEvidence,weatherObservation} from '../base44/shared/v7WeatherEvidence.js';
import {saveV8WeatherObservation,weatherFromResultRecord,captureV8PatternEvidenceBatch,weatherCaptureFailure,waitForWeatherCommitClock} from '../base44/shared/v8WeatherEvidenceStore.js';
const now='2026-11-30T00:00:00Z';
const race={id:'r1',race_key:'2026-11-29_06_03',race_date:'2026-11-29',race_number:3,venue_code:'06',deadline:'2026-11-29T08:00:00Z',status:'finished'};
const entries=Array.from({length:6},(_,i)=>({id:'e'+i,race_id:'r1',boat_number:i+1,registration_number:String(4000+i)}));
const result={id:'result1',race_id:'r1',result_status:'RESULT_FINAL',is_finished:true,result_trifecta:'1-2-3',payout:1000,winning_method:'逃げ',finished_at:'2026-11-29T08:06:00Z',created_date:'2026-11-29T08:07:00Z',source:'BOATCAST',boats:entries.map((b,i)=>({boat_number:b.boat_number,finish_order:i+1,course:i+1,result_status:'NORMAL',f_flag:null,winning_method:i===0?'逃げ':null})),conditions:{wind_speed:2,wind_dir:'追い風',wave_height:1,weather:'晴 れ'}};
const weather=()=>({...weatherFromResultRecord(race,result,now),id:'weather1',created_date:now});
const build=overrides=>buildV8Evidence({race,resultRows:[result],entries,weatherRows:[weather()],now,...overrides});
function fixture(overrides={}){
 const rows={Race:[structuredClone(race)],RaceResult:[structuredClone(result)],RaceEntry:structuredClone(entries),V7WeatherObservation:[],V8PatternEvidence:[],ProcessLock:[],AutoUpdateStatus:[],...structuredClone(overrides)};
 const calls=[];
 const matches=(row,query)=>Object.entries(query).every(([k,v])=>v&&typeof v==='object'&&'$in'in v?v.$in.includes(row[k]):row[k]===v);
 const entities=Object.fromEntries(Object.keys(rows).map(name=>[name,{
   async filter(query,options){calls.push([name,'filter']);const found=rows[name].filter(r=>matches(r,query));return typeof options==='object'?{items:structuredClone(found),has_more:false,next_cursor:null}:structuredClone(found);},
   async create(record){calls.push([name,'create']);const row={...structuredClone(record),id:name+rows[name].length,created_date:now};rows[name].push(row);return structuredClone(row);},
   async update(id,patch){calls.push([name,'update']);const row=rows[name].find(r=>r.id===id);Object.assign(row,patch);return structuredClone(row);},
   async deleteMany(){},
 }]));
 return {rows,calls,client:{asServiceRole:{entities}},sr:entities};
}
test('stored official result weather is recovered without inventing observation time or compass mapping',()=>{
 const w=weather();assert.equal(w.kind,'RESULT_ACTUAL');assert.equal(w.wind_dir,'追い風');assert.equal(w.observed_at,new Date(result.created_date).toISOString());assert.equal(w.source_scope,'OFFICIAL_RESULT_RECORD');assert.equal(w.provenance.result_id,result.id);assert.equal(w.provenance.repair_read_at,now);
 for(const r of [{...result,source:'UNKNOWN'},{...result,created_date:'2026-12-01T00:00:00Z'},{...result,conditions:null},{...result,conditions:{wind_speed:2}},{...result,conditions:{wind_speed:-1,wind_dir:'追い風'}}])assert.equal(weatherFromResultRecord(race,r,now),null);
 const calm=weatherFromResultRecord(race,{...result,conditions:{wind_speed:0,wave_height:0}},now);assert.equal(calm.quality,'COMPLETE');assert.equal(calm.wind_speed,0);assert.equal(calm.wave_height,0);
});
test('V3 evidence verifies actual courses, retains zero values and old record is untouched',()=>{
 const input={race,resultRows:[result],entries,weatherRows:[weather()],now},before=structuredClone(input),b=buildV8Evidence(input);
 assert.equal(b.ok,true);assert.ok(b.record.evidence_key.startsWith(V8_EVIDENCE_VERSION));assert.equal(b.record.winner_course,1);assert.equal(b.record.weather_kind,'RESULT_ACTUAL');assert.equal(b.record.source.official_result_checked,true);assert.ok(b.record.boat_results.every(b=>b.course_verified));assert.equal(b.record.data_quality,'COMPLETE');assert.deepEqual(input,before);
});
test('boat number does not substitute for actual course and incomplete course permutation is held',()=>{
 const r=structuredClone(result);r.boats[0].course=3;r.boats[2].course=1;
 assert.equal(build({resultRows:[r]}).record.winner_course,3);
 for(const changed of [r.boats.map(b=>({...b,course:null})),r.boats.map(b=>({...b,course:1}))]){
   const b=build({resultRows:[{...r,boats:changed}]});assert.equal(b.record.winner_course,null);assert.ok(b.record.missing.includes('ACTUAL_COURSES_UNVERIFIED'));
 }
});
test('weather must match race, result, actual kind and be recorded before builder cutoff',()=>{
 for(const extra of [{race_id:'other'},{race_key:'other'},{result_trifecta:'1-3-2'},{kind:'PRE_REFERENCE'},{quality:'PARTIAL'},{source_scope:'LATEST_AVAILABLE_RACE_REFERENCE'},{observed_at:'2026-12-01T00:00:00Z'},{created_date:'2026-12-01T00:00:00Z'}])assert.equal(build({weatherRows:[{...weather(),...extra}]}).record.weather_quality,'MISSING');
 const same={...weather(),id:'same'};assert.equal(selectResultWeather([weather(),same],race,result,now).row!=null,true);
 assert.equal(selectResultWeather([weather(),{...same,wind_speed:8}],race,result,now).reason,'RACE_WEATHER_CONFLICT');
});
test('small DB clock lead is held until real time passes without changing timestamps',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse(now)});
 const w={...weather(),created_date:new Date(Date.now()+40).toISOString(),updated_date:new Date(Date.now()+40).toISOString()},original=structuredClone(w);
 assert.equal(build({weatherRows:[w]}).record.weather_quality,'MISSING');
 const pending=waitForWeatherCommitClock(w,Date.now()+1000);
 t.mock.timers.tick(39);
 assert.equal(build({weatherRows:[w],now:new Date().toISOString()}).record.weather_quality,'MISSING');
 t.mock.timers.tick(1);assert.equal(await pending,true);
 assert.equal(build({weatherRows:[w],now:new Date().toISOString()}).record.weather_quality,'COMPLETE');
 assert.deepEqual(w,original);
});
test('large DB lead, future observations and insufficient budget are not waited away',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse(now)});
 for(const [fields,budget] of [[{created_date:new Date(Date.now()+101).toISOString()},Date.now()+1000],[{observed_at:new Date(Date.now()+20).toISOString(),created_date:new Date(Date.now()+40).toISOString()},Date.now()+1000],[{created_date:new Date(Date.now()+40).toISOString()},Date.now()+780]]){
   const w={...weather(),...fields},original=structuredClone(w);
   assert.equal(await waitForWeatherCommitClock(w,budget),false);
   assert.equal(Date.now(),Date.parse(now));assert.deepEqual(w,original);
   assert.equal(build({weatherRows:[w]}).record.weather_quality,'MISSING');
 }
});
test('conflicting results, refund and future result observations are never training evidence',()=>{
 for(const r of [{...result,result_trifecta:'2-1-3'},{...result,payout:2000}])assert.equal(build({resultRows:[result,r]}).ok,false);
 assert.equal(build({resultRows:[{...result,refund_boats:[6]}]}).reason,'REFUND_OR_CANCELLATION');
 assert.equal(build({resultRows:[{...result,details_fetched_at:'2026-12-01T00:00:00Z'}]}).reason,'RESULT_TIME_INVALID');
});
test('BOATCAST NORMAL and FINISHED rows preserve valid result weather and courses',()=>{
 for(const status of ['NORMAL','FINISHED',' normal ','finished','ＮＯＲＭＡＬ']){
   const r={...result,boats:result.boats.map(b=>({...b,result_status:status,f_flag:false,l_flag:false}))};
   const actual=build({resultRows:[r]});
   assert.equal(actual.ok,true,status);assert.equal(actual.record.weather_quality,'COMPLETE',status);
   assert.equal(actual.record.winner_course,1,status);assert.equal(actual.record.data_quality,'COMPLETE',status);
 }
});
test('explicit refund, cancellation and F/L codes exclude evidence even with numeric finishes',()=>{
 for(const status of ['F','L','F1','L0','Ｌ１','REFUND','REFUNDED','CANCELLED','CANCELED','VOID','FALSE_START','LATE_START','SCRATCHED','DNS','欠','欠場','返還','取消','取消し','中止','不成立',' refund ']){
   const r=structuredClone(result);r.boats[5].result_status=status;
   assert.equal(build({resultRows:[r]}).reason,'REFUND_OR_CANCELLATION',status);
 }
 for(const flags of [{f_flag:true},{l_flag:true},{f_flag:'F'},{l_flag:'L1'},{refund:true},{is_refund:true},{cancelled:true}]){
   const r=structuredClone(result);Object.assign(r.boats[5],flags);
   assert.equal(build({resultRows:[r]}).reason,'REFUND_OR_CANCELLATION',JSON.stringify(flags));
 }
 for(const status of ['REFUND','CANCELLED','CANCELED']){
   assert.equal(build({resultRows:[{...result,result_status:status}]}).reason,'REFUND_OR_CANCELLATION','result '+status);
   assert.equal(build({race:{...race,status}}).reason,'REFUND_OR_CANCELLATION','race '+status);
 }
});
const html='<h3>水面気象情報 2R時点</h3><div class="weather1"><div class="is-windDirection"><span class="is-wind7"></span></div><p>気温 12.0℃ 晴れ 風速 2m 水温 14.0℃ 波高 1cm</p></div>';
test('official icon weather is parsed from weather block despite unrelated earlier heading',()=>{
 const parsed=parseWeatherEvidence('<a>水面気象情報</a>'+html,'PRE_REFERENCE',race.race_date);assert.equal(parsed.wind_speed,2);assert.equal(parsed.wind_icon_code,7);assert.equal(parsed.wave_height,1);assert.ok(!parsed.missing.includes('WIND_DIRECTION_MISSING'));
 const obs=weatherObservation({race,kind:'PRE_REFERENCE',parsed,observedAt:'2026-11-29T07:50:00Z'});assert.equal(obs.quality,'COMPLETE');assert.equal(obs.kind,'PRE_REFERENCE');assert.equal(obs.reference_race_number,2);assert.equal(obs.provenance.reference_time_known,false);assert.equal(obs.source_scope,'LATEST_AVAILABLE_RACE_REFERENCE');
});
test('unknown or future reference timestamps remain partial, calm zero wind is usable',()=>{
 const parsed=parseWeatherEvidence(html.replace('2R時点',''),'PRE_REFERENCE',race.race_date);
 assert.equal(weatherObservation({race,kind:'PRE_REFERENCE',parsed,observedAt:'2026-11-29T07:50:00Z'}).quality,'PARTIAL');
 const calm=parseWeatherEvidence(html.replace('2m','0m').replace('is-wind7','not-direction'),'RESULT_ACTUAL',race.race_date);
 assert.equal(weatherObservation({race,kind:'RESULT_ACTUAL',parsed:calm,observedAt:'2026-11-29T08:10:00Z',resultTrifecta:'1-2-3'}).quality,'COMPLETE');
});
test('saving existing fetched HTML is idempotent and rejects source identity mismatch',async()=>{
 const {sr,rows}=fixture();const args={race,kind:'PRE_REFERENCE',html,observedAt:'2026-11-29T07:50:00Z',sourceUrl:'https://boatrace.jp/owpc/pc/race/beforeinfo?rno=3&jcd=06&hd=20261129'};
 assert.equal((await saveV8WeatherObservation(sr,args)).created,true);assert.equal((await saveV8WeatherObservation(sr,args)).created,false);assert.equal(rows.V7WeatherObservation.length,1);
 assert.equal((await saveV8WeatherObservation(sr,{...args,sourceUrl:args.sourceUrl.replace('jcd=06','jcd=07')})).reason,'WEATHER_PAGE_IDENTITY_MISMATCH');
 assert.equal((await saveV8WeatherObservation(sr,{...args,observedAt:'2026-11-29T08:00:00Z'})).ok,false);
});
test('DB-only batch repairs old missing-weather evidence and only appends research rows',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse(now)});
 const legacy={id:'old',race_key:race.race_key,race_id:race.id,race_date:race.race_date,evidence_key:'V8_EVIDENCE_2:'+race.race_key,weather_quality:'MISSING'};
 const f=fixture({V8PatternEvidence:[legacy]}),before=structuredClone({race:f.rows.Race,results:f.rows.RaceResult,entries:f.rows.RaceEntry,legacy:f.rows.V8PatternEvidence[0]});
 const output=await captureV8PatternEvidenceBatch(f.client,{date:race.race_date,fetchMissing:false});
 assert.equal(output.created,1);assert.equal(output.weather_saved,1);assert.equal(output.fetches,0);assert.equal(f.rows.V8PatternEvidence.length,2);assert.equal(f.rows.V8PatternEvidence[1].winner_course,1);
 const second=await captureV8PatternEvidenceBatch(f.client,{date:race.race_date,fetchMissing:false});assert.equal(second.created,0);assert.equal(second.pending,0);
 assert.deepEqual({race:f.rows.Race,results:f.rows.RaceResult,entries:f.rows.RaceEntry,legacy:f.rows.V8PatternEvidence[0]},before);
 assert.ok(f.calls.filter(([,op])=>op==='update').every(([name])=>['ProcessLock','AutoUpdateStatus'].includes(name)));
});
test('new result weather with a small clock lead completes in the same batch without HTTP',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse(now)});
 const f=fixture(),create=f.sr.V7WeatherObservation.create;
 f.sr.V7WeatherObservation.create=async record=>{
   const saved=await create(record),created=new Date(Date.now()+40).toISOString();
   Object.assign(f.rows.V7WeatherObservation.at(-1),{created_date:created,updated_date:created});
   return {...saved,created_date:created,updated_date:created};
 };
 const pending=captureV8PatternEvidenceBatch(f.client,{date:race.race_date,maxFetches:6});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.rows.V7WeatherObservation.length,1);assert.equal(f.rows.V8PatternEvidence.length,0);
 t.mock.timers.tick(40);
 const output=await pending;
 assert.equal(output.created,1);assert.equal(output.weather_saved,1);assert.equal(output.fetches,0);assert.equal(output.pending,0);
 assert.equal(f.rows.V8PatternEvidence[0].weather_quality,'COMPLETE');
 assert.equal(f.rows.V8PatternEvidence[0].captured_at,new Date(Date.parse(now)+40).toISOString());
 assert.equal(f.rows.V7WeatherObservation[0].created_date,new Date(Date.parse(now)+40).toISOString());
});
test('incomplete ledgers do not produce fabricated weather or pattern rows',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse(now)});const f=fixture();f.sr.V8PatternEvidence.filter=async()=>({items:[],has_more:true,next_cursor:null});
 await assert.rejects(captureV8PatternEvidenceBatch(f.client,{date:race.race_date,fetchMissing:false}),/INCOMPLETE_READ/);assert.equal(f.rows.V7WeatherObservation.length,0);assert.equal(f.rows.V8PatternEvidence.length,0);
});
test('transient transport/budget errors defer a run without claiming a complete collection',()=>{
 for(const error of [Object.assign(new Error('INCOMPLETE_READ:page_read_failed_or_timed_out'),{retryable_read:true}),new Error('INCOMPLETE_READ:read_budget_exhausted')]){const x=weatherCaptureFailure(error);assert.equal(x.retryable,true);assert.equal(x.complete,false);assert.equal(x.status,'PARTIAL');}
 assert.equal(weatherCaptureFailure(new Error('INCOMPLETE_READ:page_format_invalid')).retryable,false);
});

test('durable race-key continuation moves past permanently missing first batch',async t=>{
 t.mock.timers.enable({apis:['Date'],now:Date.parse(now)});
 const races=Array.from({length:4},(_,i)=>({...race,id:'r'+i,race_key:'2026-11-29_06_0'+(i+1),race_number:i+1}));
 const f=fixture({Race:races,RaceResult:races.map(r=>({...structuredClone(result),id:'result'+r.id,race_id:r.id,conditions:null})),RaceEntry:races.flatMap(r=>entries.map(e=>({...e,id:e.id+r.id,race_id:r.id})))});
 const first=await captureV8PatternEvidenceBatch(f.client,{date:race.race_date,fetchMissing:false,maxRaces:2});
 assert.equal(first.created,2);assert.equal(f.rows.AutoUpdateStatus[0].job_summary.last_race_key,races[1].race_key);
 const second=await captureV8PatternEvidenceBatch(f.client,{date:race.race_date,fetchMissing:false,maxRaces:2});
 assert.equal(second.created,2);assert.equal(f.rows.AutoUpdateStatus[0].job_summary.last_race_key,races[3].race_key);
 assert.equal(new Set(f.rows.V8PatternEvidence.map(e=>e.race_key)).size,4);
 const third=await captureV8PatternEvidenceBatch(f.client,{date:race.race_date,fetchMissing:false,maxRaces:2});
 assert.equal(third.skipped,2);assert.equal(f.rows.AutoUpdateStatus[0].job_summary.last_race_key,races[1].race_key);
});

const refundOptions={days:2,deferConfirmedExclusions:true,fetchMissing:false};
function refundFixture({withWeather=true,source='BOATCAST',raceUpdated=true}={}){
  const r={...race,...(raceUpdated?{updated_date:'2026-11-29T08:20:00Z'}:{})};
  const refund={...result,source,refund_boats:[6],boats:result.boats.map(b=>({...b,course:null}))};
  return fixture({Race:[r],RaceResult:[refund],V7WeatherObservation:withWeather?[weather()]:[]});
}
test('scheduled confirmed refund with complete weather exits the pending queue, no repeated result/entry read or HTTP',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(now)});
  const f=refundFixture();
  t.mock.method(globalThis,'fetch',async()=>assert.fail('confirmed excluded race must not fetch official details'));
  const first=await captureV8PatternEvidenceBatch(f.client,{...refundOptions,fetchMissing:true});
  assert.equal(first.attempted,1);assert.equal(first.fetches,0);assert.equal(first.created,0);assert.equal(first.excluded,1);
  assert.equal(first.pending,0);assert.equal(first.reasons.REFUND_OR_CANCELLATION,1);
  assert.equal(f.rows.V7WeatherObservation.length,1);assert.equal(f.rows.V8PatternEvidence.length,0);
  const receipt=f.rows.AutoUpdateStatus[0].job_summary.refund_exclusion_receipts[0];
  assert.equal(receipt.race_id,race.id);assert.equal(receipt.result_id,result.id);
  f.calls.length=0;
  const later=await captureV8PatternEvidenceBatch(f.client,refundOptions);
  assert.equal(later.attempted,0);assert.equal(later.excluded,1);assert.equal(later.deferred_exclusions,1);assert.equal(later.pending,0);
  assert.equal(later.reasons.REFUND_ALREADY_CHECKED,1);
  assert.ok(!f.calls.some(([name,op])=>['RaceResult','RaceEntry'].includes(name)&&op==='filter'));
});
test('missing weather is recovered before any refund receipt; missing data remains pending',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(now)});
  const f=refundFixture({withWeather:false});
  f.rows.RaceResult[0].conditions=null;
  const missing=await captureV8PatternEvidenceBatch(f.client,refundOptions);
  assert.equal(missing.pending,1);assert.equal(missing.excluded,0);
  assert.deepEqual(f.rows.AutoUpdateStatus[0].job_summary.refund_exclusion_receipts,[]);
  f.rows.RaceResult[0].conditions=result.conditions;
  const recovered=await captureV8PatternEvidenceBatch(f.client,refundOptions);
  assert.equal(recovered.weather_saved,1);assert.equal(recovered.excluded,1);assert.equal(recovered.pending,0);
});
test('unofficial or conflicting final result is never cached as a confirmed exclusion',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(now)});
  for(const f of [refundFixture({source:'UNKNOWN'}),refundFixture(),refundFixture()]){
    if(f.rows.RaceResult[0].source!=='UNKNOWN'){
      const duplicate={...structuredClone(result),id:'another'};
      if(f.rows.RaceResult[0].boats[0].course==null)duplicate.payout=2000;
      f.rows.RaceResult.push(duplicate);
    }
    const out=await captureV8PatternEvidenceBatch(f.client,refundOptions);
    assert.equal(out.pending,1);assert.equal(out.excluded,0);
    assert.deepEqual(f.rows.AutoUpdateStatus[0].job_summary.refund_exclusion_receipts,[]);
  }
  const f=refundFixture();f.rows.RaceResult.push({...structuredClone(result),id:'nonrefund',boats:f.rows.RaceResult[0].boats});
  assert.equal((await captureV8PatternEvidenceBatch(f.client,refundOptions)).excluded,0);
});
test('race update or weather revision invalidates receipt immediately',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(now)});
  for(const changed of ['race','weather']){
    const f=refundFixture();
    assert.equal((await captureV8PatternEvidenceBatch(f.client,refundOptions)).excluded,1);
    if(changed==='race')f.rows.Race[0].updated_date='2026-11-29T09:20:00Z';
    else f.rows.V7WeatherObservation.push({...weather(),id:'weather-revised',wind_speed:9});
    if(changed==='race')f.rows.RaceResult[0]=structuredClone(result);
    const second=await captureV8PatternEvidenceBatch(f.client,refundOptions);
    assert.equal(second.attempted,1);assert.equal(second.deferred_exclusions,0);
    assert.equal(second.excluded,0);
    if(changed==='race')assert.equal(second.created,1);
    else assert.equal(second.pending,1);
  }
});
test('result-only correction is processed on expiry; manual repair bypasses and invalidates recent receipt',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(now)});
  const f=refundFixture();
  assert.equal((await captureV8PatternEvidenceBatch(f.client,refundOptions)).excluded,1);
  f.rows.RaceResult[0]=structuredClone(result);
  t.mock.timers.tick(89*60000);
  assert.equal((await captureV8PatternEvidenceBatch(f.client,refundOptions)).deferred_exclusions,1);
  t.mock.timers.tick(60000);
  const recovered=await captureV8PatternEvidenceBatch(f.client,refundOptions);
  assert.equal(recovered.created,1);assert.equal(recovered.excluded,0);
  const g=refundFixture();
  await captureV8PatternEvidenceBatch(g.client,refundOptions);
  g.rows.RaceResult[0]=structuredClone(result);
  const manual=await captureV8PatternEvidenceBatch(g.client,{...refundOptions,deferConfirmedExclusions:false});
  assert.equal(manual.created,1);assert.equal(manual.deferred_exclusions,0);
  assert.deepEqual(g.rows.AutoUpdateStatus[0].job_summary.refund_exclusion_receipts,[]);
});
test('no race revision stamp means no durable skip; explicit day and cursor repair remain unchanged',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(now)});
  const f=refundFixture({raceUpdated:false});
  assert.equal((await captureV8PatternEvidenceBatch(f.client,refundOptions)).excluded,1);
  assert.equal((await captureV8PatternEvidenceBatch(f.client,refundOptions)).attempted,1);
  const g=refundFixture();
  for(const scope of [{date:race.race_date},{cursor:0}]){
    const out=await captureV8PatternEvidenceBatch(g.client,{...refundOptions,...scope});
    assert.equal(out.attempted,1);assert.equal(out.excluded,0);assert.equal(out.pending,1);
  }
});
