import {acquireLock,releaseLock} from './concurrencyLock.js';
import {jstDate,readV8Rows,canonicalForecasts,canonicalReplayForecasts,isCompleteFinalForecast} from './v8Repository.js';
import {readForecastReferences} from './v8ForecastReadStore.js';
import {utcMs} from './v7FeatureObservation.js';
import {operationalReadClient} from './v8OperationalReadClient.js';

// Explicit administrator recovery, never called by public reads or the engine.
export async function prepareForecastReferences(client){
  client=operationalReadClient(client);
  const lock=await acquireLock(client,'V8_FORECAST_CAPTURE','v8ForecastReferences',60000);
  if(!lock)return {ok:false,error:'CAPTURE_LOCKED'};
  try{
    const days=[jstDate(),jstDate(1)];
    const rows=await readForecastReferences(client.asServiceRole.entities,days,{budget:Date.now()+45000,repair:true});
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
    pre_deadline_policy:'SERVER_CREATED_BEFORE_DEADLINE_MINUS_60_SECONDS',
    ...(compact?{missing_pre_count:rows.filter(row=>!row.cancelled&&!row.live_pre).length,
      missing_final_count:rows.filter(row=>!row.cancelled&&!row.live_final).length}:{rows})};
}