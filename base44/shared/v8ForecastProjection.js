// A rebuildable public index, never a second authoritative prediction store.
import {utcMs} from './v7FeatureObservation.js';
import {projectCaptureIndex} from './v8ForecastCaptureIndex.js';
export function normalizeForecastClocks(row){
  const out={...row};
  for(const key of ['created_date','updated_date'])if(row?.[key]!=null){
    const at=utcMs(row[key]);if(at!=null)out[key]=new Date(at).toISOString();
  }
  return out;
}
export const FORECAST_PROJECTION_REVISION='V8_FORECAST_READ_2';
export const FORECAST_READ_FIELDS=[
  'id','revision','forecast_key','race_id','race_key','race_date','venue_code','venue_name','race_number',
  'stage','record_mode','deadline','generated_at','created_date','updated_date','input_as_of','quality',
  'exhibition_complete','research_tickets','priority_score','top_scenario_key','decision','final_selection',
  'comparison.baseline_id','baseline_id','scenarios.key','scenarios.label','scenarios.reason',
  'provenance.recent_lane_snapshot_id','provenance.venue_snapshot_id','provenance.venue_read_snapshot_id',
  'provenance.venue_suji_snapshot_id','provenance.venue_suji_read_snapshot_id',
  'provenance.venue_weather_snapshot_id','provenance.venue_weather_read_snapshot_id',
  'provenance.empirical_read_key','provenance.meet_form_key','provenance.lineup_context_key',
  'provenance.placement_profile_key','provenance.calibration_key',
  'provenance.result_excluded','provenance.reconstruction','provenance.input_fields_whitelisted',
  'probability_model'
];
const tree={};
for(const path of FORECAST_READ_FIELDS){
  const parts=path.split('.');let branch=tree;
  parts.forEach((key,i)=>{if(i===parts.length-1)branch[key]=true;else branch=branch[key]||(branch[key]={});});
}
export function projectForecast(value,branch=tree){
  if(value==null||typeof value!=='object')return value;
  if(Array.isArray(value))return value.map(row=>projectForecast(row,branch));
  const out=Object.fromEntries(Object.entries(branch).filter(([key])=>Object.hasOwn(value,key))
    .map(([key,sub])=>[key,sub===true?value[key]:projectForecast(value[key],sub)]));
  return branch===tree?normalizeForecastClocks(out):out;
}
export function forecastProjectionRecord(source){
  if(!source?.id||!source.forecast_key||!source.race_date||!source.race_id||!source.race_key||!source.created_date)
    throw new Error('FORECAST_PROJECTION_SOURCE_INVALID');
  const forecast=projectForecast(source);
  return {source_forecast_id:source.id,forecast_key:source.forecast_key,race_date:source.race_date,
    race_id:source.race_id,race_key:source.race_key,projection_revision:FORECAST_PROJECTION_REVISION,
    source_created_at:source.created_date,source_updated_at:source.updated_date||source.created_date,
    forecast,capture_index:projectCaptureIndex(forecast),
    projection_bytes:new TextEncoder().encode(JSON.stringify(forecast)).byteLength};
}
export function validForecastProjection(row,view='display'){
  const f=view==='capture'?row?.capture_index:row?.forecast;
  const revision=row?.projection_revision;
  return (revision===FORECAST_PROJECTION_REVISION||view==='display'&&revision==='V8_FORECAST_READ_1')&&!!f&&f.id===row.source_forecast_id
    &&f.forecast_key===row.forecast_key&&f.race_id===row.race_id&&f.race_key===row.race_key
    &&f.race_date===row.race_date&&utcMs(f.created_date)!=null&&utcMs(f.created_date)===utcMs(row.source_created_at)
    &&utcMs(f.updated_date||f.created_date)===utcMs(row.source_updated_at);
}