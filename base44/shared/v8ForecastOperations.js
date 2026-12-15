import {acquireLock,releaseLock} from './concurrencyLock.js';
import {jstDate,readV8Rows,canonicalForecasts,canonicalReplayForecasts,isCompleteFinalForecast} from './v8Repository.js';
import {readForecastReferences} from './v8ForecastReadStore.js';
import {utcMs} from './v7FeatureObservation.js';
import {operationalReadClient} from './v8OperationalReadClient.js';
import {FORECAST_CAPTURE_CUTOFF_MS,FORECAST_ELIGIBILITY_MS,forecastCaptureOpen} from './v8CaptureWindow.js';

// Explicit administrator recovery, never called by public reads or the engine.
// Optional budget: the two-stage candidate passes its own remaining budget. The
// defaults keep the scheduled call identical (45s read budget, no outer deadline).
export async function prepareForecastReferences(client,options={}){
  client=operationalReadClient(client);
  const budgetMs=Number.isFinite(options?.budgetMs)?Math.max(1000,options.budgetMs):45000;
  const outerDeadlineMs=Number.isFinite(options?.deadlineMs)?options.deadlineMs:Infinity;
  const lock=await acquireLock(client,'V8_FORECAST_CAPTURE','v8ForecastReferences',60000);
  if(!lock)return {ok:false,error:'CAPTURE_LOCKED'};
  try{
    const days=[jstDate(),jstDate(1)];
    const rows=await readForecastReferences(client.asServiceRole.entities,days,{budget:Math.min(Date.now()+budgetMs,outerDeadlineMs),repair:true});
    return {ok:true,mode:'prepare_read_model',dates:days,reference_rows:rows.length,forecasts_modified:0};
  }catch(error){
    if(error?.retryable_read===true||error?.http_status===429||error?.response?.status===429||error?.message==='FORECAST_SOURCE_COUNT_MISMATCH')
      return {ok:false,mode:'prepare_read_model',status:'DEFERRED',reason:'REFERENCE_READ_RETRY_REQUIRED',next_retry_policy:'NEXT_SCHEDULED_RUN',forecasts_modified:0};
    throw error;
  }finally{await releaseLock(client,lock);}
}

export async function forecastCoverage(client,{compact=false}={}){
  const race_date=jstDate(),sr=operationalReadClient(client).asServiceRole.entities,budget=Date.now()+25000;
  const [races,records]=await Promise.all([
    readV8Rows(sr.Race,{race_date},{budget,maxPages:4,fields:['id','race_key','race_date','deadline','status','exhibition_ready']}),
    readForecastReferences(sr,[race_date],{budget,view:'capture',verify:true})
  ]);
  const live=canonicalForecasts(records),replay=canonicalReplayForecasts(records);
  const pre=new Set(live.rows.filter(row=>['DAY_BEFORE','PRE'].includes(row.stage)&&row.research_tickets?.length).map(row=>row.race_id));
  const final=new Set(live.rows.filter(isCompleteFinalForecast).map(row=>row.race_id));
  const rows=races.map(race=>({race_id:race.id,race_key:race.race_key,deadline:race.deadline,
    closed:utcMs(race.deadline)<=Date.now(),cancelled:race.status==='cancelled',exhibition_ready:race.exhibition_ready===true,
    live_pre:pre.has(race.id),live_final:final.has(race.id),
    replay_stages:replay.rows.filter(row=>row.race_id===race.id).map(row=>row.stage)}));
  return {ok:true,mode:'coverage',race_date,checked_at:new Date().toISOString(),expected_races:rows.length,
    live_pre_races:pre.size,live_final_races:final.size,replay_rows:replay.rows.length,
    ...(!compact?{missing_pre:rows.filter(row=>!row.cancelled&&!row.live_pre),missing_final:rows.filter(row=>!row.cancelled&&!row.live_final)}:{}),
    ambiguous_forecast_keys:[...live.conflicts,...replay.conflicts],
    pending_live_pre:rows.filter(row=>!row.cancelled&&!row.closed&&!row.live_pre).length,
    missed_live_pre:rows.filter(row=>!row.cancelled&&row.closed&&!row.live_pre).length,
    pending_live_final:rows.filter(row=>!row.cancelled&&!row.closed&&!row.live_final).length,
    ready_final_pending:rows.filter(row=>!row.cancelled&&!row.closed&&row.exhibition_ready&&!row.live_final).length,
    exhibition_waiting:rows.filter(row=>!row.cancelled&&!row.closed&&!row.exhibition_ready&&!row.live_final).length,
    missed_live_final:rows.filter(row=>!row.cancelled&&row.closed&&!row.live_final).length,
    // A missing FINAL is never "no work": separate an unprocessed race from a
    // deadline whose save window has already closed.
    final_margin_closed:rows.filter(row=>!row.cancelled&&!row.closed&&!row.live_final&&!forecastCaptureOpen(row.deadline)).length,
    final_missed_exhibition_ready:rows.filter(row=>!row.cancelled&&row.closed&&!row.live_final&&row.exhibition_ready).length,
    final_missed_exhibition_pending:rows.filter(row=>!row.cancelled&&row.closed&&!row.live_final&&!row.exhibition_ready).length,
    pre_deadline_policy:'SERVER_CREATED_BEFORE_DEADLINE_MINUS_60_SECONDS',
    capture_cutoff_seconds:FORECAST_CAPTURE_CUTOFF_MS/1000,eligibility_seconds:FORECAST_ELIGIBILITY_MS/1000,
    ...(compact?{missing_pre_count:rows.filter(row=>!row.cancelled&&!row.live_pre).length,
      missing_final_count:rows.filter(row=>!row.cancelled&&!row.live_final).length}:{rows})};
}

// Per-race comparison of exhibition commit, FINAL save and deadline for today.
// Read-only: it never creates, repairs or changes a forecast.
export async function auditFinalCapture(client){
  const race_date=jstDate(),sr=operationalReadClient(client).asServiceRole.entities,budget=Date.now()+25000,now=Date.now();
  const races=await readV8Rows(sr.Race,{race_date},{budget,maxPages:4,
    fields:['id','race_key','race_date','venue_code','race_number','deadline','status','exhibition_ready','exhibition_committed_at']});
  // Compare the archive with the lightweight reference table; a missing receipt
  // is reported instead of hiding the race from the audit.
  let records,referenceRepairRequired=false;
  try{records=await readForecastReferences(sr,[race_date],{budget,view:'capture',verify:true});}
  catch(error){
    if(error?.message!=='FORECAST_REFERENCE_REPAIR_REQUIRED')throw error;
    referenceRepairRequired=true;
    records=await readForecastReferences(sr,[race_date],{budget,view:'capture',verify:true,allowArchive:true});
  }
  const live=canonicalForecasts(records).rows;
  const rows=races.map(race=>{
    const deadline=utcMs(race.deadline),exhibitionAt=utcMs(race.exhibition_committed_at);
    const saved=live.filter(row=>row.race_id===race.id&&row.stage==='FINAL'&&isCompleteFinalForecast(row))
      .map(row=>utcMs(row.created_date)).filter(at=>at!=null).sort((a,b)=>a-b);
    const finalAt=saved[0]??null,ready=race.exhibition_ready===true;
    const verdict=race.status==='cancelled'?'CANCELLED'
      :finalAt!=null?(finalAt<deadline-60000?'SAVED_BEFORE_CUTOFF':'SAVED_LATE')
      :deadline!=null&&now<deadline-FORECAST_CAPTURE_CUTOFF_MS?(ready?'CAPTURE_PENDING':'EXHIBITION_WAITING')
      :deadline!=null&&now<deadline?(ready?'MISSED_WINDOW_EXHIBITION_READY':'MISSED_WINDOW_EXHIBITION_PENDING')
      :'MISSED_DEADLINE';
    return {race_key:race.race_key,venue_code:race.venue_code,race_number:race.race_number,deadline:race.deadline,
      exhibition_ready:ready,exhibition_committed_at:race.exhibition_committed_at||null,
      exhibition_seconds_before_deadline:exhibitionAt!=null&&deadline!=null?Math.round((deadline-exhibitionAt)/1000):null,
      final_saved_at:finalAt!=null?new Date(finalAt).toISOString():null,
      final_seconds_before_deadline:finalAt!=null&&deadline!=null?Math.round((deadline-finalAt)/1000):null,
      verdict};
  });
  const count=verdict=>rows.filter(row=>row.verdict===verdict).length;
  return {ok:true,mode:'final_audit',race_date,checked_at:new Date().toISOString(),races:rows.length,
    reference_rows:records.length,archive_rows:await sr.V8RaceForecast.count({race_date}),reference_repair_required:referenceRepairRequired,
    saved_before_cutoff:count('SAVED_BEFORE_CUTOFF'),saved_late:count('SAVED_LATE'),
    capture_pending:count('CAPTURE_PENDING'),exhibition_waiting:count('EXHIBITION_WAITING'),
    missed_window_exhibition_ready:count('MISSED_WINDOW_EXHIBITION_READY'),
    missed_window_exhibition_pending:count('MISSED_WINDOW_EXHIBITION_PENDING'),
    missed_deadline:count('MISSED_DEADLINE'),cancelled:count('CANCELLED'),
    capture_cutoff_seconds:FORECAST_CAPTURE_CUTOFF_MS/1000,eligibility_seconds:FORECAST_ELIGIBILITY_MS/1000,
    rows};
}