// Operational metadata only. No distributions, boat evidence, results or source documents.
export const CAPTURE_INDEX_FIELDS=['id','revision','forecast_key','race_id','race_key','race_date','venue_code','race_number',
  'stage','record_mode','deadline','generated_at','created_date','updated_date','input_as_of','quality','exhibition_complete','research_tickets',
  'decision.status','comparison.baseline_id','baseline_id',
  'provenance.recent_lane_snapshot_id','provenance.venue_snapshot_id','provenance.venue_read_snapshot_id',
  'provenance.venue_suji_snapshot_id','provenance.venue_suji_read_snapshot_id',
  'provenance.venue_weather_snapshot_id','provenance.venue_weather_read_snapshot_id','provenance.empirical_read_key',
  'provenance.meet_form_key','provenance.lineup_context_key','provenance.placement_profile_key','provenance.calibration_key',
  'provenance.result_excluded','provenance.reconstruction','provenance.input_fields_whitelisted',
  'final_selection.revision','final_selection.policy_revision','final_selection.stage','final_selection.ticket_count',
  'final_selection.tickets','final_selection.head_boats','final_selection.ranked_tickets.rank',
  'final_selection.ranked_tickets.ticket','final_selection.ranked_tickets.score'];
const tree={};
for(const path of CAPTURE_INDEX_FIELDS){
  const keys=path.split('.');let branch=tree;
  keys.forEach((key,i)=>{if(i===keys.length-1)branch[key]=true;else branch=branch[key]||(branch[key]={});});
}
export function projectCaptureIndex(value,branch=tree){
  if(value==null||typeof value!=='object')return value;
  if(Array.isArray(value))return value.map(row=>projectCaptureIndex(row,branch));
  return Object.fromEntries(Object.entries(branch).filter(([key])=>Object.hasOwn(value,key))
    .map(([key,sub])=>[key,sub===true?value[key]:projectCaptureIndex(value[key],sub)]));
}