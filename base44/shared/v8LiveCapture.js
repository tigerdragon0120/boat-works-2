// Scheduled immutable DAY_BEFORE -> PRE -> FINAL forecast collection.
import {acquireLock,releaseLock} from './concurrencyLock.js';
import {selectV7RaceEntries} from './v7RaceEntrySelector.js';
import {utcMs} from './v7FeatureObservation.js';
import {readMeetHistory,buildMeetForm} from './v8MeetForm.js';
import {buildV9LiveForecast as buildRaceForecast,V9_FORECAST_REVISION as FORECAST_REVISION} from './v9LiveForecast.js';
import {loadMeetConditionActivation,loadActiveMeetConditionDeltas} from './v9MeetConditionStore.js';
import {loadV9BuyGate} from './v9BuyCalibrationStore.js';
import {V9_MODEL_REVISION} from './v9AdaptiveEngine.js';
import {loadLearningInputs} from './v8Calibration.js';
import {TRIFECTA_PROBABILITY_REVISION} from './v8TrifectaProbability.js';
import {jstDate,readV8Rows,groupBy,chronological,canonicalForecasts} from './v8Repository.js';
import {loadLatestRacerDataset} from './latestRacerStore.js';
import {enrichLatestRacerEntries} from './latestRacerEvidence.js';
import {loadRacerFrameTendencies,emptyFrameTendencies} from './v8RacerTendencies.js';
import {loadRecentLaneSnapshots,ensureRecentLaneSnapshot} from './v8RecentLaneStore.js';
import {loadVenueProfiles,ensureVenueProfile} from './v8VenueStore.js';
import {loadVenueSujiProfiles,ensureVenueSujiProfile} from './v8VenueSujiStore.js';
import {loadVenueWeatherProfiles,ensureVenueWeatherProfile,validateStoredVenueWeatherProfile} from './v8VenueWeatherStore.js';
import {classifyLiveFailure,confirmLiveLockHeld} from './v8LiveStatus.js';
import {buildCommittedExhibitionKey} from './exhibitionInputKey.js';
import {readForecastReferences,readForecastBody,readForecastBodies} from './v8ForecastReadStore.js';
import {appendForecastBatch} from './v8ForecastBatchSave.js';
import {operationalReadClient} from './v8OperationalReadClient.js';
import {projectCaptureIndex as projectIndex} from './v8ForecastCaptureIndex.js';
import {forecastCaptureOpen} from './v8CaptureWindow.js';

// Cache contents are read once per run. Include only the six current racers'
// immutable records so newly collected pre-race history can append a new PRE.
function empiricalReadKey(entries,profiles){
  const rows=[...entries].sort((a,b)=>Number(a.boat_number)-Number(b.boat_number)).map(entry=>{
    const registration=String(entry.registration_number??entry.register_number??'').trim();
    const history=profiles.get(registration)?.empirical_history;
    return [Number(entry.boat_number),registration,history?.revision||null,history?.records||[]];
  });
  if(!rows.some(row=>row[3].length))return 'NO_EMPIRICAL_HISTORY';
  let hash=2166136261;for(const char of JSON.stringify(rows)){hash^=char.charCodeAt(0);hash=Math.imul(hash,16777619);}
  return 'HISTORY_'+(hash>>>0).toString(16).padStart(8,'0');
}
const hasExhibition=(entries)=>entries.some(e=>['exhibition_time','exhibition_st','exhibition_course'].some(k=>e[k]!=null&&e[k]!==''));
// Leave room in the shared service-token read quota for exhibition and result collectors.
const MAX_FORECASTS_PER_RUN=24;
// Shared compact index retains exactly the eligibility and baseline fields.
async function hydrateBaseline(sr,index,race,budget,baselineCounts,baselineBodies){
  if(!index)return {baseline:null,reason:null};
  // The verified exact-date identity ledger must contain one logical key.
  // Full body identity and the race/date are checked again before use.
  if(baselineCounts.get(index.forecast_key)!==1)return {baseline:null,reason:'BASELINE_DETAIL_MISMATCH'};
  const row=await (baselineBodies?Promise.resolve(baselineBodies.get(index.id)||null):readForecastBody(sr,index)).catch(error=>{
    if(error?.message==='FORECAST_BODY_IDENTITY_MISMATCH')return null;
    throw error;
  });
  if(!row||JSON.stringify(projectIndex(row))!==JSON.stringify(projectIndex(index))
    ||row.race_id!==race.id||row.race_key!==race.race_key||row.race_date!==race.race_date
    ||!['DAY_BEFORE','PRE'].includes(row.stage)||canonicalForecasts([row]).rows.length!==1
    ||!Array.isArray(row.boats)||row.boats.length!==6)return {baseline:null,reason:'BASELINE_DETAIL_MISMATCH'};
  return {baseline:row,reason:null};
}
// A revision change must not discard the valid, source-rich PRE collected by
// the previous compatible selection policy in favor of an older legacy day.
const compatiblePreviousBaseline=row=>{
  const plan=row.final_selection;
  const compatiblePolicy={'V8_FORECAST_6_FINAL_SELECTION':'V8_RULE_BUY_1','V8_FORECAST_7_HEAD_COVERAGE':'V8_RULE_BUY_2',
    'V8_FORECAST_8_VENUE_SUJI':'V8_RULE_BUY_3_VENUE_SUJI','V8_FORECAST_9_VENUE_WEATHER':'V8_RULE_BUY_4_VENUE_WEATHER',
    'V8_FORECAST_10_EMPIRICAL_ENTRY':'V8_RULE_BUY_5_EMPIRICAL','V8_FORECAST_11_COURSE_FIRST':'V8_RULE_BUY_5_EMPIRICAL',
    'V8_FORECAST_12_PLACEMENT_CALIBRATED':'V8_RULE_BUY_5_EMPIRICAL','V8_FORECAST_13_CONTEXT_JOINT':'V8_RULE_BUY_6_JOINT_CONTEXT',
    'V8_FORECAST_14_COURSE_MIXTURE':'V8_RULE_BUY_7_COURSE_MIXTURE','V8_FORECAST_15_MEET_FORM':'V8_RULE_BUY_8_MEET_FORM'}[row.revision];
  if(!compatiblePolicy||row.record_mode==='REPLAY'||!['DAY_BEFORE','PRE'].includes(row.stage)
    ||plan?.revision!=='V8_FINAL_SELECTION_1'||plan.policy_revision!==compatiblePolicy||plan.stage!==row.stage
    ||!Array.isArray(plan.tickets)||plan.tickets.length<6||plan.tickets.length>12||plan.ticket_count!==plan.tickets.length
    ||new Set(plan.tickets).size!==plan.tickets.length
    ||!plan.tickets.every(ticket=>typeof ticket==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(ticket)&&new Set(ticket.split('-')).size===3)
    ||!Array.isArray(plan.ranked_tickets)||plan.ranked_tickets.length!==plan.tickets.length
    ||!plan.ranked_tickets.every((ticket,index)=>ticket?.rank===index+1&&ticket.ticket===plan.tickets[index]&&Number.isFinite(ticket.score)))return false;
  const heads=[...new Set(plan.tickets.map(ticket=>Number(ticket[0])))];
  return Array.isArray(plan.head_boats)&&plan.head_boats.length===heads.length
    &&new Set(plan.head_boats).size===heads.length&&heads.every(head=>plan.head_boats.includes(head));
};
export const selectCaptureBaseline=records=>{
  const current=records.filter(row=>row.revision===FORECAST_REVISION);
  const compatible=records.filter(compatiblePreviousBaseline);
  const firstStage=(rows,stage)=>rows.filter(row=>row.stage===stage).sort(chronological)[0];
  const latestStage=(rows,stage)=>rows.filter(row=>row.stage===stage).sort(chronological).at(-1);
  const preferSources=rows=>{
    const withAll=rows.filter(row=>!!row.provenance?.recent_lane_snapshot_id&&!!row.provenance?.venue_snapshot_id&&!!row.provenance?.venue_suji_snapshot_id);
    const withBoth=rows.filter(row=>!!row.provenance?.recent_lane_snapshot_id&&!!row.provenance?.venue_snapshot_id);
    const withRecent=rows.filter(row=>!!row.provenance?.recent_lane_snapshot_id);
    const withVenue=rows.filter(row=>!!row.provenance?.venue_snapshot_id);
    return latestStage(withAll,'DAY_BEFORE')||latestStage(withAll,'PRE')
      ||latestStage(withBoth,'DAY_BEFORE')||latestStage(withBoth,'PRE')
      ||latestStage(withRecent,'DAY_BEFORE')||latestStage(withRecent,'PRE')
      ||latestStage(withVenue,'DAY_BEFORE')||latestStage(withVenue,'PRE')
      ||firstStage(rows,'DAY_BEFORE')||firstStage(rows,'PRE');
  };
  return preferSources(current)||preferSources(compatible)
    ||firstStage(records,'DAY_BEFORE')||firstStage(records,'PRE')||null;
};
// A cooperative deadline stops new work; an in-flight database write is always awaited.
// Retrying appends only missing immutable keys, using the same standalone lock.
export async function runV8LiveCapture(client,options={}){
  client=operationalReadClient(client);
  const sr=client.asServiceRole.entities,started=Date.now(),today=jstDate(),tomorrow=jstDate(1);
  const raceKeys=Array.isArray(options.race_keys)?[...new Set(options.race_keys.filter(k=>typeof k==='string'&&/^\d{4}-\d{2}-\d{2}_\d{2}_\d{2}$/.test(k)))]:null;
  if(raceKeys&&raceKeys.length===0)return {ok:false,error:'INVALID_RACE_KEYS',created:0};
  const scope={race_date:{$in:[today,tomorrow]},...(raceKeys?{race_key:{$in:raceKeys}}:{})};
  const requestedBudget=Number.isFinite(options.timeBudgetMs)?Math.max(0,options.timeBudgetMs):80000;
  const deadlineMs=Math.min(started+requestedBudget,Number.isFinite(options.deadlineMs)?options.deadlineMs:Infinity);
  const phaseBudget=milliseconds=>Math.min(deadlineMs,Date.now()+milliseconds);
  const expired=()=>Date.now()>=deadlineMs;
  const summary={ok:true,revision:FORECAST_REVISION,today,tomorrow,races:0,created:0,day_before:0,pre:0,final:0,buys:0,held:0,existing:0,errors:0,attempted:0,reasons:{}};
  const pending=new Map(),meetCache=new Map(),learningByStage=new Map();
  let currentRace=null,currentStage=null,racePhase='QUEUE';
  const waitFor=(code,retryable=false)=>{
    if(currentRace)pending.set(currentRace.id,{race_key:currentRace.race_key,stage:currentStage,phase:racePhase,code,retryable});
  };
  const pendingQueue=code=>{for(const row of pending.values())if(row.phase==='QUEUE')row.code=code;};
  let phase='START';
  const trace=next=>{phase=next;console.info('[V8_CAPTURE_PHASE]',JSON.stringify({phase,elapsed_ms:Date.now()-started,
    races:summary.races,active_races:summary.active_races||0,prior_index_rows:summary.prior_index_rows||0,
    hydrated_baselines:summary.hydrated_baselines||0,created:summary.created,held:summary.held,errors:summary.errors}));};
  const hold=(reason,retryable=false)=>{
    summary.held++;summary.reasons[reason]=(summary.reasons[reason]||0)+1;
    if(['CUTOFF','RACE_CHANGED_OR_CLOSED','RESULT_ALREADY_AVAILABLE','PERSISTED_TOO_LATE_EXCLUDED'].includes(reason))pending.delete(currentRace?.id);
    else waitFor(reason,retryable);
  };
  const savedWork=record=>{
    if(record.stage==='FINAL'&&record.exhibition_complete!==true)pending.set(record.race_id,{race_key:record.race_key,stage:record.stage,phase:'SAVE_FORECAST',code:'EXHIBITION_INCOMPLETE_OR_CONFLICTED',retryable:false});
    else pending.delete(record.race_id);
  };
  const finish=()=>{
    const result_status=summary.ok===false?'FAILED':pending.size||summary.partial?'PARTIAL':'COMPLETE';
    const reason_counts={};for(const row of pending.values())reason_counts[row.code]=(reason_counts[row.code]||0)+1;
    if(!pending.size&&summary.partial)Object.assign(reason_counts,summary.reasons);
    return {...summary,ok:result_status==='COMPLETE',partial:result_status==='PARTIAL'||summary.partial===true,worker_completed:true,result_status,
      started_at:new Date(started).toISOString(),completed_at:new Date().toISOString(),duration_ms:Date.now()-started,
      pending_count:pending.size,retry_pending_count:[...pending.values()].filter(row=>row.retryable).length,
      pending:[...pending.values()].slice(0,50),pending_truncated:pending.size>50,reason_counts};
  };
  const stopForBudget=()=>{summary.partial=true;summary.reasons.TIME_BUDGET=(summary.reasons.TIME_BUDGET||0)+1;pendingQueue('TIME_BUDGET');};
  let lock=null;
  try{
    if(expired()){stopForBudget();return finish();}
    lock=await acquireLock(client,'V8_FORECAST_CAPTURE','v8CaptureForecasts',120000);
    if(!lock){
      if(await confirmLiveLockHeld(client,'V8_FORECAST_CAPTURE'))return {...finish(),ok:true,skipped:'locked',worker_completed:false,result_status:'SKIPPED'};
      throw new Error('LOCK_ACQUISITION_NOT_CONFIRMED');
    }
    if(expired()){stopForBudget();return finish();}
    trace('READ_RACES');
    const races=await readV8Rows(sr.Race,scope,{budget:phaseBudget(30000),maxPages:8});
    const raceGroups=groupBy(races,'race_key');
    const uniqueRaces=[...raceGroups.values()].filter(group=>group.length===1).map(g=>g[0]);
    summary.races=uniqueRaces.length;
    summary.duplicate_race_keys=groupBy(races,'race_key').size-uniqueRaces.length;
    for(const [key,group] of raceGroups)if(group.length>1&&group.some(r=>!['finished','cancelled'].includes(r.status)&&forecastCaptureOpen(r.deadline)))
      pending.set('duplicate:'+key,{race_key:key,stage:null,phase:'READ_RACES',code:'DUPLICATE_RACE_KEY',retryable:false});
    // A race inside the save margin can no longer be archived before the
    // eligibility cutoff. It is reported as a missed window, never as "no work".
    const open=uniqueRaces.filter(r=>!['finished','cancelled'].includes(r.status)&&utcMs(r.deadline)>Date.now());
    const marginClosed=open.filter(r=>!forecastCaptureOpen(r.deadline));
    const active=open.filter(r=>forecastCaptureOpen(r.deadline));
    // First cover today's closing races; then fill all remaining pre-race plans and tomorrow.
    active.sort((a,b)=>Number(a.race_date!==today)-Number(b.race_date!==today)||utcMs(a.deadline)-utcMs(b.deadline));
    const todo=active,activeIds=todo.map(r=>r.id);
    // Only a race whose exhibition was already saved can have a FINAL due, so
    // only those are read to prove whether the window was actually missed.
    const marginDue=marginClosed.filter(r=>r.exhibition_ready===true),scopeIds=[...activeIds,...marginDue.map(r=>r.id)];
    summary.active_races=todo.length;
    summary.deadline_margin_skipped=marginClosed.length;
    summary.deadline_margin_skipped_keys=marginClosed.slice(0,50).map(r=>r.race_key);
    for(const race of todo)pending.set(race.id,{race_key:race.race_key,stage:race.race_date===tomorrow?'DAY_BEFORE':race.exhibition_ready?'FINAL':'PRE',
      phase:'QUEUE',code:'NOT_PROCESSED',retryable:true});
    if(expired()){stopForBudget();return finish();}
    if(!todo.length&&!marginDue.length){trace('COMPLETE');return finish();}
    trace('READ_PRIOR_INDEX_AND_SOURCES');
    const [prior,racerDatasetRead]=await Promise.all([
      // A reference gap must be reported, never allowed to stop a FINAL that can
      // still be archived. allowArchive reads the archive once with the same
      // capture projection instead of holding the race for a reference repair.
      readForecastReferences(sr,[...new Set(todo.concat(marginDue).map(r=>r.race_date))],{budget:phaseBudget(20000),verify:true,view:'capture',allowArchive:true})
        .then(rows=>rows.filter(row=>scopeIds.includes(row.race_id)).map(row=>projectIndex(row))),
      todo.length?loadLatestRacerDataset(sr,{budget:phaseBudget(15000)})
        .then(dataset=>({dataset,status:dataset?'READY':'ABSENT'}))
        .catch(error=>{console.warn('[V8_RACER_TERM] optional dataset unavailable',String(error?.message||error).slice(0,120));return {dataset:null,status:'READ_FAILED'};})
        :Promise.resolve({dataset:null,status:'NO_WORK'}),
    ]);
    summary.racer_term={status:racerDatasetRead.status,dataset_key:racerDatasetRead.dataset?.metadata?.dataset_key||null,
      term_key:racerDatasetRead.dataset?.metadata?.term_key||null,enriched_forecasts:0,skipped:{}};
    summary.prior_index_rows=prior.length;
    // Only a race without an archived FINAL inside the save margin is a miss.
    // A FINAL already saved before the cutoff is reported as covered.
    const finalSavedIds=new Set(prior.filter(row=>row.stage==='FINAL'&&row.exhibition_complete===true
      &&Array.isArray(row.research_tickets)&&row.research_tickets.length>0).map(row=>row.race_id));
    summary.deadline_margin_missed=0;
    for(const race of marginDue){
      if(finalSavedIds.has(race.id))continue;
      summary.deadline_margin_missed++;
      pending.set(race.id,{race_key:race.race_key,stage:'FINAL',phase:'CUTOFF',code:'DEADLINE_MARGIN_SKIPPED',retryable:false});
    }
    if(!todo.length){trace('COMPLETE');return finish();}
    if(expired()){stopForBudget();return finish();}
    const canonical=canonicalForecasts(prior),byRace=groupBy(canonical.rows,'race_id'),saved=new Set(prior.map(p=>p.forecast_key));
    summary.ambiguous_forecast_keys=canonical.conflicts.length;
    // Bound input reads to work this invocation can process. Uncovered stages
    // come first so unchanged early races cannot starve the remaining program.
    const missingStage=r=>!(byRace.get(r.id)||[]).some(row=>row.revision===FORECAST_REVISION
      &&row.stage===(r.race_date===tomorrow?'DAY_BEFORE':r.exhibition_ready?'FINAL':'PRE')
      &&(row.stage!=='FINAL'||row.exhibition_complete===true));
    todo.sort((a,b)=>Number(a.race_date!==today)-Number(b.race_date!==today)||Number(!missingStage(a))-Number(!missingStage(b))||utcMs(a.deadline)-utcMs(b.deadline));
    const work=todo.slice(0,MAX_FORECASTS_PER_RUN);
    // Exact-date reference coverage was verified above. No archive-wide key
    // aggregate: its cost used to grow with every historical forecast.
    const baselineCounts=new Map();
    for(const row of prior)baselineCounts.set(row.forecast_key,(baselineCounts.get(row.forecast_key)||0)+1);
    const baselineIndices=[...new Map(work.map(r=>selectCaptureBaseline(byRace.get(r.id)||[])).filter(Boolean).map(row=>[row.id,row])).values()];
    const baselineBodies=await readForecastBodies(sr,baselineIndices,{budget:phaseBudget(15000)});
    // Covered stages outside this batch are refresh checks, not missing forecasts.
    for(const race of todo)if(!missingStage(race))pending.delete(race.id);
    summary.refresh_deferred_count=todo.slice(work.length).filter(race=>!missingStage(race)).length;
    if([...pending.values()].some(row=>row.phase==='QUEUE'&&!work.some(race=>race.race_key===row.race_key))){summary.partial=true;pendingQueue('BATCH_LIMIT');}
    trace('READ_ENTRIES_AND_SNAPSHOTS');
    const [entryRows,recentLaneRead,venueRead,sujiReads,weatherReads]=await Promise.all([
      readV8Rows(sr.RaceEntry,{race_id:{$in:work.map(r=>r.id)}},{budget:phaseBudget(15000),maxPages:4}),
      loadRecentLaneSnapshots(sr,{raceIds:work.map(r=>r.id),budget:phaseBudget(10000)}),
      loadVenueProfiles(sr,{venueCodes:[...new Set(work.map(r=>String(r.venue_code).padStart(2,'0')))],budget:phaseBudget(10000)}),
      Promise.all([...new Set(work.map(r=>r.race_date))].map(async raceDate=>[raceDate,
        await loadVenueSujiProfiles(sr,{venueCodes:[...new Set(work.filter(r=>r.race_date===raceDate).map(r=>String(r.venue_code).padStart(2,'0')))],
          raceDate,budget:phaseBudget(5000)}).catch(()=>({status:'READ_FAILED',byVenueCode:new Map(),rows:[]}))])),
      Promise.all([...new Set(work.map(r=>r.race_date))].map(async raceDate=>[raceDate,
        await loadVenueWeatherProfiles(sr,{venueCodes:[...new Set(work.filter(r=>r.race_date===raceDate).map(r=>String(r.venue_code).padStart(2,'0')))],
          raceDate,budget:phaseBudget(5000)}).catch(()=>({status:'READ_FAILED',byVenueCode:new Map(),rows:[]}))]))
    ]);
    // The same complete races support each chosen racer's statistics. Excluding
    // races containing none of these racers cannot change any of their samples.
    const frameTendencies=await loadRacerFrameTendencies(sr,{asOf:new Date(started).toISOString(),budget:phaseBudget(15000),
      registrationNumbers:entryRows.map(row=>String(row.registration_number??row.register_number??'').trim())});
    summary.racer_frames=frameTendencies.summary;
    summary.input_batch_races=work.length;
    summary.recent_lane={read_status:recentLaneRead.status,ready:0,unavailable:0};
    summary.venue_profiles={read_status:venueRead.status,ready:0,unavailable:0};
    const venueResults=new Map(),sujiResults=new Map(),sujiByDate=new Map(sujiReads);
    const sujiWork={builds:0,spent_ms:0};
    const weatherResults=new Map(),weatherByDate=new Map(weatherReads),weatherWork={builds:0,spent_ms:0};
    summary.venue_weather={ready:0,unavailable:0,build_attempts:0};
    summary.venue_suji={ready:0,unavailable:0,cold_build_attempts:0};
    const entriesByRace=groupBy(entryRows,'race_id');
    const finalIds=work.filter(r=>r.race_date===today&&(r.exhibition_ready===true||hasExhibition(entriesByRace.get(r.id)||[]))).map(r=>r.id);
    // Three bounded batch reads replace up to 72 per-race filter calls.
    const [resultRows,quoteRows,weatherRows]=await Promise.all([
      readV8Rows(sr.RaceResult,{race_id:{$in:work.map(r=>r.id)}},{budget:phaseBudget(12000),maxPages:8}),
      finalIds.length?readV8Rows(sr.OddsSnapshot,{race_id:{$in:finalIds},stage:'FINAL'},{budget:phaseBudget(12000),maxPages:12,sort:'-captured_at'}):[],
      finalIds.length?readV8Rows(sr.V7WeatherObservation,{race_id:{$in:finalIds},kind:'PRE_REFERENCE'},{budget:phaseBudget(10000),maxPages:8})
        .catch(error=>{console.warn('[V8_WEATHER] optional batch unavailable');return [];}):[]
    ]);
    const resultsByRace=groupBy(resultRows,'race_id'),quotesByRace=groupBy(quoteRows,'race_id'),weatherByRace=groupBy(weatherRows,'race_id');
    const saveQueue=[];
    const flushForecasts=async()=>{
      if(!saveQueue.length)return;
      const queued=saveQueue.splice(0),evidence=new Map(queued.map(item=>[item.record.forecast_key,item.evidence]));
      trace('SAVE_FORECAST');racePhase='SAVE_FORECAST';
      const confirmed=await appendForecastBatch(sr,queued.map(item=>item.record),{budget:phaseBudget(12000)});
      for(const {row:record,created} of confirmed){
        saved.add(record.forecast_key);
        const list=byRace.get(record.race_id)||[];list.push(record);byRace.set(record.race_id,list);
        savedWork(record);
        if(!created){summary.existing++;continue;}
        summary.created++;summary[record.stage==='DAY_BEFORE'?'day_before':record.stage==='PRE'?'pre':'final']++;
        const source=evidence.get(record.forecast_key);
        if(source?.applied_boats>0)summary.racer_term.enriched_forecasts++;
        else {const reason=source?.reason||'NOT_APPLIED';summary.racer_term.skipped[reason]=(summary.racer_term.skipped[reason]||0)+1;}
        if(record.decision?.status==='BUY')summary.buys++;
        if(utcMs(record.created_date)>=utcMs(record.deadline)-60000)pending.set(record.race_id,{race_key:record.race_key,stage:record.stage,phase:'SAVE_FORECAST',code:'PERSISTED_TOO_LATE_EXCLUDED',retryable:false});
      }
    };
    trace('CAPTURE_RACES');
    // 節間コンディションは検証を通過して有効化された場合だけ参照する(未検証なら追加読取なし)。
    const meetActivation=await loadMeetConditionActivation(sr)
      .catch(()=>({enabled:false,weight:0,version:null}));
    // V9のBUY判定は、日次で校正・独立検証した基準を1回だけ読む。
    // 未検証(または読取失敗)のときは空のまま、BUYを出さず研究用候補として保存する。
    const buyGate=await loadV9BuyGate(sr,{asOf:new Date().toISOString(),stage:'FINAL',modelRevision:V9_MODEL_REVISION})
      .catch(()=>({record:null,check:{ok:false,reasons:['BUY_GATE_READ_FAILED']},status:'MISSING'}));
    for(const race of work){
      if(summary.created>=MAX_FORECASTS_PER_RUN){summary.partial=true;pendingQueue('BATCH_LIMIT');break;}
      if(expired()){stopForBudget();break;}
      currentRace=race;currentStage=pending.get(race.id)?.stage||null;racePhase='SELECT_ENTRIES';summary.attempted++;
      if(!forecastCaptureOpen(race.deadline)){hold('CUTOFF');continue;}
      const selected=selectV7RaceEntries(entriesByRace.get(race.id)||[],race);
      if(selected.reason){hold(selected.reason);continue;}
      const entries=selected.entries;
      const isFinal=race.race_date===today&&(race.exhibition_ready===true||hasExhibition(entries));
      const stage=race.race_date===tomorrow?'DAY_BEFORE':isFinal?'FINAL':'PRE';
      currentStage=stage;
      if(pending.has(race.id))pending.get(race.id).stage=stage;
      const records=byRace.get(race.id)||[];
      // The shared source is acquired once per race identity. A prior forecast
      // without WAKU10 can be supplemented when the source becomes available.
      let recentLane={status:recentLaneRead.status,snapshot:null,rows:[],reason:'SOURCE_READ_UNAVAILABLE'};
      if(recentLaneRead.status==='READY'){
        try{
          recentLane=await ensureRecentLaneSnapshot(client,{race,entries,
            cached:recentLaneRead.byRaceId.get(race.id)||[],now:new Date().toISOString(),
            budget:phaseBudget(6000),allowFetch:true});
          if(recentLane.snapshot?.id){
            const cached=recentLaneRead.byRaceId.get(race.id)||[];
            recentLaneRead.byRaceId.set(race.id,[recentLane.snapshot,...cached.filter(row=>row.id!==recentLane.snapshot.id)]);
          }
        }catch(error){
          console.warn('[V8_WAKU10] optional source unavailable',String(error?.message||error).slice(0,120));
          recentLane={status:'READ_FAILED',snapshot:null,rows:[],reason:'SOURCE_READ_FAILED'};
        }
      }
      const recentSnapshotId=recentLane.status==='READY'?recentLane.snapshot?.id||null:null;
      summary.recent_lane[recentSnapshotId?'ready':'unavailable']++;
      const venueCode=String(race.venue_code).padStart(2,'0');
      if(!venueResults.has(venueCode)){
        let venueResult={status:venueRead.status,profile:null,snapshot:null,reason:'VENUE_READ_UNAVAILABLE'};
        if(venueRead.status==='READY'){
          try{
            venueResult=await ensureVenueProfile(client,{venueCode,cached:venueRead.byVenueCode.get(venueCode)||[],
              now:new Date().toISOString(),budget:phaseBudget(6500),allowFetch:true});
          }catch(error){
            console.warn('[V8_VENUE] optional source unavailable',String(error?.message||error).slice(0,120));
            venueResult={status:'READ_FAILED',profile:null,snapshot:null,reason:'VENUE_READ_FAILED'};
          }
        }
        // Every race at one venue shares this source read/acquisition for the run.
        venueResults.set(venueCode,venueResult);
        summary.venue_profiles[venueResult.status==='READY'?'ready':'unavailable']++;
      }
      const venueResult=venueResults.get(venueCode);
      const venueProfile=venueResult.status==='READY'?venueResult.profile:null;
      const venueSnapshotId=venueProfile?.snapshot_id||null;
      const sujiKey=race.race_date+':'+venueCode;
      const sujiLoaded=sujiByDate.get(race.race_date)||{status:'READ_FAILED',rows:[],byVenueCode:new Map()};
      // Optional historical aggregation must not consume exhibition's critical
      // path. Reuse daily snapshots; cold-build at most two venues / eight seconds.
      const canBuildSuji=stage!=='FINAL'&&utcMs(race.deadline)>Date.now()+900000&&sujiWork.builds<2&&sujiWork.spent_ms<8000;
      if(!sujiResults.has(sujiKey)||sujiResults.get(sujiKey)?.reason==='BUILD_DEFERRED'&&canBuildSuji){
        const began=Date.now(),cold=!(sujiLoaded.byVenueCode?.get(venueCode)||[]).some(row=>row.record_type==='PROFILE');
        if(cold&&canBuildSuji){sujiWork.builds++;summary.venue_suji.cold_build_attempts++;}
        const allowance=Math.max(1,Math.min(5000,8000-sujiWork.spent_ms));
        const result=await ensureVenueSujiProfile(sr,{venueCode,raceDate:race.race_date,now:new Date().toISOString(),
          loaded:sujiLoaded,budget:phaseBudget(allowance),allowBuild:canBuildSuji})
          .catch(()=>({status:'READ_FAILED',profile:null,snapshot:null,reason:'OPTIONAL_SOURCE_UNAVAILABLE'}));
        if(cold)sujiWork.spent_ms+=Date.now()-began;
        sujiResults.set(sujiKey,result);
      }
      const sujiResult=sujiResults.get(sujiKey),sujiSnapshotId=sujiResult.profile?sujiResult.snapshot?.id||null:null;
      const venueSujiProfile=sujiResult.profile?{profile:sujiResult.profile,snapshot_id:sujiSnapshotId,
        snapshot_available_at:sujiResult.snapshot?.created_date||null}:null;
      summary.venue_suji[sujiResult.profile?'ready':'unavailable']++;
      // Historical work is optional and never starts on FINAL's critical path.
      // Both cold builds and due refreshes share this run's six-second allowance.
      const weatherKey=race.race_date+':'+venueCode;
      const weatherLoaded=weatherByDate.get(race.race_date)||{status:'READ_FAILED',rows:[],byVenueCode:new Map()};
      const canBuildWeather=stage!=='FINAL'&&utcMs(race.deadline)>Date.now()+900000&&weatherWork.builds<2&&weatherWork.spent_ms<6000;
      if(!weatherResults.has(weatherKey)||weatherResults.get(weatherKey)?.reason==='BUILD_DEFERRED'&&canBuildWeather){
        const cached=(weatherLoaded.byVenueCode?.get(venueCode)||[]).filter(row=>row.record_type==='PROFILE')
          .sort((a,b)=>(utcMs(b.as_of)||0)-(utcMs(a.as_of)||0));
        const due=!cached[0]||(utcMs(cached[0].next_retry_at)||0)<=Date.now();
        const began=Date.now();
        if(due&&canBuildWeather){weatherWork.builds++;summary.venue_weather.build_attempts++;}
        let result=await ensureVenueWeatherProfile(sr,{venueCode,raceDate:race.race_date,now:new Date().toISOString(),
          loaded:weatherLoaded,budget:phaseBudget(Math.max(1,Math.min(3000,6000-weatherWork.spent_ms))),allowBuild:canBuildWeather})
          .catch(()=>({status:'READ_FAILED',profile:null,snapshot:null,reason:'OPTIONAL_SOURCE_UNAVAILABLE'}));
        if(due)weatherWork.spent_ms+=Date.now()-began;
        // A freshly committed profile was unavailable at the read's earlier
        // asOf; it is now eligible for a forecast generated after that commit.
        if(result.reason==='VENUE_WEATHER_SAVED_AFTER_AS_OF'&&result.snapshot){
          result=validateStoredVenueWeatherProfile(result.snapshot,{venueCode,raceDate:race.race_date,asOf:new Date().toISOString()})||result;
        }
        weatherResults.set(weatherKey,result);
      }
      const weatherResult=weatherResults.get(weatherKey),weatherSnapshotId=weatherResult.profile?weatherResult.snapshot?.id||null:null;
      const venueWeatherProfile=weatherResult.profile?{profile:weatherResult.profile,snapshot_id:weatherSnapshotId,
        snapshot_available_at:weatherResult.snapshot?.created_date||null}:null;
      summary.venue_weather[weatherResult.profile?'ready':'unavailable']++;
      if(expired()){stopForBudget();break;}
      const meetCacheKey=JSON.stringify([race.venue_code,race.series_name,race.race_date]);
      if(!meetCache.has(meetCacheKey))meetCache.set(meetCacheKey,await readMeetHistory(sr,race,phaseBudget(4500)).catch(()=>null));
      const meetForm=buildMeetForm(meetCache.get(meetCacheKey),race,entries,new Date().toISOString());
      const lineupContext=JSON.stringify([race.prediction_logic_mode,...entries.map(e=>[e.registration_number,e.motor_number,e.f_count,
        e.qualifying_rank,e.qualifying_need_finish,e.qualifying_safe_even_6th,e.qualifying_eliminated_like])]);
      const sameForm=row=>row?.provenance?.meet_form_key===meetForm.key&&row?.provenance?.lineup_context_key===lineupContext;
      const historyReadKey=empiricalReadKey(entries,frameTendencies.profiles);
      const sameHistorySource=record=>record?.provenance?.empirical_read_key===historyReadKey;
      const sameRecentSource=record=>!!record?.provenance&&Object.hasOwn(record.provenance,'recent_lane_snapshot_id')
        &&record.provenance.recent_lane_snapshot_id===recentSnapshotId;
      // The calibration/profile inputs are identical for every race at a stage.
      // Read them once per run instead of once per race (duplicate reads).
      if(!learningByStage.has(stage))learningByStage.set(stage,await loadLearningInputs(sr,{asOf:new Date().toISOString(),stage,modelRevision:TRIFECTA_PROBABILITY_REVISION})
        .catch(()=>({placementProfile:null,calibration:null,calibrationCheck:{ok:false,reasons:['CALIBRATION_READ_FAILED']}})));
      const learning=learningByStage.get(stage);
      const learningProfileKey=learning.placementProfile?.sample_key||null;
      const learningCalibrationKey=null;
      const sameLearning=record=>(record?.provenance?.placement_profile_key??null)===learningProfileKey
        &&(record?.provenance?.calibration_key??null)===learningCalibrationKey;
      const priorStage=records.filter(row=>row.revision===FORECAST_REVISION&&row.stage===stage).sort(chronological).at(-1);
      const sameVenueSource=record=>!!record?.provenance&&Object.hasOwn(record.provenance,'venue_read_snapshot_id')
        &&record.provenance.venue_read_snapshot_id===venueSnapshotId;
      const sameSujiSource=record=>!!record?.provenance&&Object.hasOwn(record.provenance,'venue_suji_read_snapshot_id')
        &&record.provenance.venue_suji_read_snapshot_id===sujiSnapshotId;
      const sameWeatherSource=record=>!!record?.provenance&&Object.hasOwn(record.provenance,'venue_weather_read_snapshot_id')
        &&record.provenance.venue_weather_read_snapshot_id===weatherSnapshotId;
      // Append a separately saved PRE when a missing source arrives; never replace
      // a rich PRE with a poorer one during a temporary source outage.
      const sourceLost=!!priorStage&&(!meetCache.get(meetCacheKey)&&priorStage.provenance?.meet_form_key&&priorStage.provenance.meet_form_key!=='NONE'
        ||!recentSnapshotId&&!!priorStage.provenance?.recent_lane_snapshot_id
        ||!venueSnapshotId&&!!priorStage.provenance?.venue_snapshot_id
        ||!sujiSnapshotId&&!!priorStage.provenance?.venue_suji_snapshot_id
        ||!weatherSnapshotId&&!!priorStage.provenance?.venue_weather_snapshot_id
        ||historyReadKey==='NO_EMPIRICAL_HISTORY'&&priorStage.provenance?.empirical_read_key?.startsWith('HISTORY_'));
      if(stage!=='FINAL'&&(sameRecentSource(priorStage)&&sameVenueSource(priorStage)&&sameSujiSource(priorStage)&&sameWeatherSource(priorStage)&&sameHistorySource(priorStage)&&sameForm(priorStage)&&sameLearning(priorStage)||sourceLost)){
        summary.existing++;pending.delete(race.id);continue;
      }
      const lastFinal=records.filter(r=>r.stage==='FINAL').sort(chronological).at(-1);
      const lastFinalAt=utcMs(lastFinal?.generated_at);
      const lastFinalComplete=lastFinal?.revision===FORECAST_REVISION&&lastFinal?.quality==='CAPTURED'&&lastFinal.exhibition_complete===true
        &&Array.isArray(lastFinal.research_tickets)&&lastFinal.research_tickets.length>=4&&lastFinal.research_tickets.length<=24;
      const unchangedInputs=[race,...entries].every(row=>{
        const at=utcMs(row.updated_date||row.created_date);
        return at!=null&&lastFinalAt!=null&&at<=lastFinalAt;
      });
      // Throttle only complete, unchanged forecasts. Exhibition corrections and
      // newly completed inputs must reach the existing source-time/cutoff checks now.
      if(stage==='FINAL'&&lastFinalComplete&&unchangedInputs&&sameRecentSource(lastFinal)&&sameVenueSource(lastFinal)&&sameSujiSource(lastFinal)&&sameWeatherSource(lastFinal)&&sameHistorySource(lastFinal)&&sameForm(lastFinal)&&sameLearning(lastFinal)&&Date.now()-lastFinalAt<180000){summary.existing++;pending.delete(race.id);continue;}
      try{
        racePhase='READ_RACE';
        const fresh=await sr.Race.get(race.id);
        if(!fresh||fresh.race_key!==race.race_key||['finished','cancelled'].includes(fresh.status)||!forecastCaptureOpen(fresh.deadline)){hold('RACE_CHANGED_OR_CLOSED');continue;}
        racePhase='READ_RESULT';
        const results=resultsByRace.get(race.id)||[];
        if(expired()){stopForBudget();break;}
        if(results.some(r=>r.is_finished||r.result_status==='RESULT_FINAL')){hold('RESULT_ALREADY_AVAILABLE');continue;}
        let odds=null,weather=null;
        if(stage==='FINAL'){
          racePhase='READ_QUOTES';
          const quotes=quotesByRace.get(race.id)||[],weathers=weatherByRace.get(race.id)||[];
          const quoteNow=Date.now(),quoteCutoff=utcMs(fresh.deadline)-60000;
          const eligibleQuotes=quotes.filter(q=>q.stage==='FINAL'&&q.race_id===fresh.id
            &&[q.captured_at,q.created_date].every(value=>utcMs(value)!=null&&utcMs(value)<=quoteNow&&utcMs(value)<quoteCutoff)
            &&[q.fetched_at,q.available_at].filter(value=>value!=null).every(value=>utcMs(value)!=null&&utcMs(value)<=quoteNow&&utcMs(value)<quoteCutoff)
            &&quoteNow-utcMs(q.captured_at)<300000)
            .sort((a,b)=>utcMs(b.captured_at)-utcMs(a.captured_at)||utcMs(b.created_date)-utcMs(a.created_date));
          odds=eligibleQuotes[0]||null;
          weather=weathers.filter(w=>utcMs(w.observed_at)<=Date.now()&&utcMs(w.observed_at)<utcMs(fresh.deadline)-60000).sort((a,b)=>utcMs(b.observed_at)-utcMs(a.observed_at))[0]||null;
        }
        if(expired()){stopForBudget();break;}
        const baselineIndex=selectCaptureBaseline(records);
        racePhase='READ_BASELINE_DETAIL';
        if(baselineIndex)trace('READ_BASELINE_DETAIL');
        const hydrated=await hydrateBaseline(sr,baselineIndex,fresh,phaseBudget(10000),baselineCounts,baselineBodies);
        if(hydrated.reason){hold(hydrated.reason);continue;}
        if(expired()){stopForBudget();break;}
        const baseline=hydrated.baseline;
        if(baseline)summary.hydrated_baselines=(summary.hydrated_baselines||0)+1;
        racePhase='BUILD_FORECAST';
        trace('BUILD_FORECAST');
        const generatedAt=new Date().toISOString();
        const racerEvidence=enrichLatestRacerEntries({race:fresh,entries,stage,asOf:generatedAt,dataset:racerDatasetRead.dataset});
        for(const entry of racerEvidence.entries){
          const registration=String(entry.registration_number??entry.register_number??'').trim();
          const recentRows=(recentLane.rows||[]).filter(row=>row.registration_number===registration&&row.boat_number===Number(entry.boat_number));
          if(recentRows.length===1)entry.v8_recent_lane=structuredClone(recentRows[0]);
          else delete entry.v8_recent_lane;
          entry.v8_frame_tendencies={registration_number:registration,...structuredClone(frameTendencies.profiles.get(registration)
            ||emptyFrameTendencies({asOf:frameTendencies.summary.as_of,
              status:frameTendencies.summary.status==='READY'?'NO_DATA':frameTendencies.summary.status}))};
        }
        racerEvidence.provenance.dataset_read_status=racerDatasetRead.status;
        // Learning candidates were selected as-of before these inputs, never from a later refresh.
        const output=buildRaceForecast({race:fresh,entries:racerEvidence.entries,stage,now:generatedAt,baseline,odds,weather,meetForm,
          meetCondition:meetActivation.enabled
            ?await loadActiveMeetConditionDeltas(sr,{raceDate:fresh.race_date,venueCode:fresh.venue_code,asOf:generatedAt})
            :null,
          originalExhibition:stage==='FINAL'?fresh.original_exhibition:null,venueProfile,venueSujiProfile,venueWeatherProfile,
          buyGate:buyGate.record,
          placementProfile:learning.placementProfile,calibration:learning.calibration,calibrationCheck:learning.calibrationCheck,shadowCandidate:learning.shadowCandidate});
        if(!output.ok){hold(output.reason||'BUILD_HELD');continue;}
        if(stage==='FINAL'&&output.record.exhibition_complete===true){
          racePhase='CHECK_EXHIBITION_COMMIT';
          // Entry updates are not atomic. Only a completed collection whose
          // normalized six-boat inputs match this snapshot may become a
          // complete FINAL. An incomplete FINAL keeps its existing history.
          const entryKey=buildCommittedExhibitionKey(fresh,entries),committedAt=utcMs(fresh.exhibition_committed_at);
          if(!entryKey||!fresh.exhibition_input_key||committedAt==null){hold('EXHIBITION_COMMIT_MISSING',true);continue;}
          if(committedAt>utcMs(generatedAt)){hold('EXHIBITION_COMMIT_TIME_INVALID',true);continue;}
          if(fresh.exhibition_input_key!==entryKey){hold('EXHIBITION_COMMIT_MISMATCH',true);continue;}
          output.record.provenance.exhibition_input_key=entryKey;
          output.record.provenance.exhibition_committed_at=new Date(committedAt).toISOString();
          output.record.input_as_of=new Date(Math.max(utcMs(output.record.input_as_of),committedAt)).toISOString();
        }
        output.record.provenance.generation_origin=['SCHEDULED_HTTP','CAPTURE_HTTP','FETCH_ONLINE_DATA','DAILY_AUTO_UPDATE']
          .includes(options.generation_origin)?options.generation_origin:'SHARED_CAPTURE';
        output.record.provenance.lineup_context_key=lineupContext;
        output.record.provenance.empirical_read_key=historyReadKey;
        output.record.provenance.racer_term_evidence=racerEvidence.provenance;
        output.record.provenance.recent_lane_snapshot_id=recentSnapshotId;
        output.record.provenance.recent_lane_read_status=recentLane.status;
        output.record.provenance.venue_snapshot_id=output.record.venue_evidence?.profile?.snapshot_id||null;
        output.record.provenance.venue_read_snapshot_id=venueSnapshotId;
        output.record.provenance.venue_read_status=venueResult.status;
        output.record.provenance.venue_suji_read_snapshot_id=sujiSnapshotId;
        output.record.provenance.venue_suji_read_status=sujiResult.status;
        output.record.provenance.venue_weather_read_snapshot_id=weatherSnapshotId;
        output.record.provenance.venue_weather_read_status=weatherResult.status;
        if(racerEvidence.provenance.applied_boats>0){
          output.record.input_as_of=new Date(Math.max(utcMs(output.record.input_as_of),utcMs(racerEvidence.provenance.source.available_at))).toISOString();
        }
        if(saved.has(output.record.forecast_key)){
          if(canonical.conflicts.includes(output.record.forecast_key))hold('FORECAST_KEY_CONFLICT');
          else {summary.existing++;savedWork(output.record);}
          continue;
        }
        if(!forecastCaptureOpen(fresh.deadline)){hold('CUTOFF');continue;}
        if(expired()){stopForBudget();break;}
        // Four-key duplicate checks and readback receipts replace per-row reads.
        // A near-cutoff candidate is flushed immediately, never left in memory.
        saveQueue.push({record:output.record,evidence:racerEvidence.provenance});
        pending.set(race.id,{race_key:race.race_key,stage,phase:'SAVE_FORECAST',code:'SAVE_PENDING',retryable:true});
        if(saveQueue.length===4||utcMs(fresh.deadline)<Date.now()+120000)await flushForecasts();
      }catch(error){
        const failure=classifyLiveFailure(error,racePhase);
        summary.errors++;summary.last_failure=failure;waitFor(failure.code,failure.retryable);
        console.error('[V8_CAPTURE_RACE_FAILURE]',JSON.stringify({race_key:race.race_key,stage,...failure}));
        if(!failure.retryable){summary.ok=false;summary.error='LIVE_CAPTURE_FAILED';summary.fatal=failure;break;}
        summary.partial=true;
        if(failure.http_status===429){summary.reasons.RATE_LIMIT_BACKOFF=(summary.reasons.RATE_LIMIT_BACKOFF||0)+1;pendingQueue('RATE_LIMIT_BACKOFF');break;}
        if(expired()){stopForBudget();break;}
      }
    }
    if(!summary.fatal&&!expired()&&summary.last_failure?.http_status!==429){trace('SAVE_FORECASTS');await flushForecasts();}
    trace('COMPLETE');return finish();
  }catch(error){
    const failure=classifyLiveFailure(error,phase);
    console.error('[V8_CAPTURE_FAILURE]',JSON.stringify({phase,code:failure.code,elapsed_ms:Date.now()-started,
      kind:['Error','TypeError','RangeError','ReferenceError','SyntaxError','AbortError','TimeoutError'].includes(error?.name)?error.name:'UnknownError',
      prior_index_rows:summary.prior_index_rows||0,created:summary.created}));
    summary.errors++;
    // A completed run with a known read outage stays PARTIAL with its exact
    // pending queue, rather than losing the entire schedule after five retries.
    // Malformed ledgers, authorization and programming failures remain fatal.
    if(failure.retryable){
      summary.partial=true;pendingQueue(failure.code);
      summary.reasons[failure.code]=(summary.reasons[failure.code]||0)+1;
      return finish();
    }
    summary.ok=false;summary.fatal=failure;
    return {...finish(),error:'FORECAST_READ_OR_SAVE_FAILED'};}
  finally{if(lock)await releaseLock(client,lock).catch(()=>{});}
}