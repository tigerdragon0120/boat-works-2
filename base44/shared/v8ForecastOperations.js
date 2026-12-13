import {acquireLock,releaseLock} from './concurrencyLock.js';
import {jstDate,readV8Rows,canonicalForecasts,canonicalReplayForecasts,isCompleteFinalForecast} from './v8Repository.js';
import {readForecastReferences} from './v8ForecastReadStore.js';
import {utcMs} from './v7FeatureObservation.js';

// Explicit administrator recovery, never called by public reads or the engine.
export async function prepareForecastReferences(client){
  const lock=await acquireLock(client,'V8_FORECAST_CAPTURE','v8ForecastReferences',60000);
  if(!lock)return {ok:false,error:'CAPTURE_LOCKED'};
  try{
    const days=[jstDate(),jstDate(1)];
    const rows=await readForecastReferences(client.asServiceRole.entities,days,{budget:Date.now()+45000,repair:true});
    return {ok:true,mode:'prepare_read_model',dates:days,reference_rows:rows.length,forecasts_modified:0};
  }finally{await releaseLock(client,lock);}
}

export async function forecastCoverage(client){
  const race_date=jstDate(),sr=client.asServiceRole.entities,budget=Date.now()+25000;
  const [races,records]=await Promise.all([
    readV8Rows(sr.Race,{race_date},{budget,maxPages:4,fields:['id','race_key','race_date','deadline','status']}),
    readForecastReferences(sr,[race_date],{budget})
  ]);
  const live=canonicalForecasts(records),replay=canonicalReplayForecasts(records);
  const pre=new Set(live.rows.filter(row=>['DAY_BEFORE','PRE'].includes(row.stage)&&row.research_tickets?.length).map(row=>row.race_id));
  const final=new Set(live.rows.filter(isCompleteFinalForecast).map(row=>row.race_id));
  const rows=races.map(race=>({race_id:race.id,race_key:race.race_key,deadline:race.deadline,
    closed:utcMs(race.deadline)<=Date.now(),cancelled:race.status==='cancelled',
    live_pre:pre.has(race.id),live_final:final.has(race.id),
    replay_stages:replay.rows.filter(row=>row.race_id===race.id).map(row=>row.stage)}));
  return {ok:true,mode:'coverage',race_date,checked_at:new Date().toISOString(),expected_races:rows.length,
    live_pre_races:pre.size,live_final_races:final.size,replay_rows:replay.rows.length,
    missing_pre:rows.filter(row=>!row.cancelled&&!row.live_pre),missing_final:rows.filter(row=>!row.cancelled&&!row.live_final),
    ambiguous_forecast_keys:[...live.conflicts,...replay.conflicts],rows};
}