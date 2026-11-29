import {validateVenueSujiProfile} from '../../../base44/shared/v8VenueSuji.js';

const METHODS={ESCAPE:'逃げ',SASHI:'差し',MAKURI:'まくり',MAKURISASHI:'まくり差し'};
const at=value=>typeof value==='string'?Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)?value:value+'Z'):NaN;
export function venueSujiEvidenceView(forecast,race=forecast){
  const empty=reason=>({available:false,reason,used:false,rows:[],sample_size:0,period:null,observed_period:null});
  const evidence=forecast?.venue_evidence?.suji;
  if(!evidence)return empty('NOT_SAVED');
  if(race&&(race.venue_code!==undefined&&String(race.venue_code).padStart(2,'0')!==String(forecast.venue_code).padStart(2,'0')
    ||race.race_date!==undefined&&race.race_date!==forecast.race_date))return empty('IDENTITY_MISMATCH');
  if((evidence.snapshot_id!=null||evidence.snapshot_available_at!=null)
    &&!(typeof evidence.snapshot_id==='string'&&evidence.snapshot_id.trim()&&Number.isFinite(at(evidence.snapshot_available_at))
      &&at(evidence.snapshot_available_at)<=at(forecast.generated_at)))return empty('SNAPSHOT_TIME_INVALID');
  const profile=validateVenueSujiProfile(evidence.profile,{venueCode:forecast.venue_code,raceDate:forecast.race_date,asOf:forecast.generated_at});
  if(!profile)return empty('UNAVAILABLE');
  const tickets=[...(forecast.final_selection?.ranked_tickets||[]),...(forecast.scenarios||[]).flatMap(row=>row.ticket_rankings||[])];
  const sourceHash=profile.source_content_hash||profile.content_hash;
  const usedGroups=new Set(tickets.map(row=>row.venue_suji_evidence).filter(row=>row?.applied===true&&row.content_hash===sourceHash)
    .map(row=>row.winner_course+'_'+row.method));
  const rows=Object.entries(profile.groups).map(([key,group])=>({key,course:group.winner_course,method:METHODS[group.method],
    sample_size:group.sample_size,used:usedGroups.has(key)&&group.sample_size>=profile.min_group_sample,
    sufficient:group.sample_size>=profile.min_group_sample,
    pairs:Object.entries(group.pair_counts).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,3)
      .map(([pair,count])=>({pair,count}))})).sort((a,b)=>a.course-b.course||a.method.localeCompare(b.method,'ja'));
  const format=value=>value?.replaceAll('-','/');
  return {available:true,reason:null,used:rows.some(row=>row.used),rows,sample_size:profile.sample_size,
    period:format(profile.period_start)+'〜'+format(profile.period_end),
    observed_period:profile.observed_period_start?format(profile.observed_period_start)+'〜'+format(profile.observed_period_end):null,
    min_group_sample:profile.min_group_sample,
    change_note:typeof evidence.change_note==='string'?evidence.change_note:null,
    same_profile:evidence.baseline_profile_reused===true};
}
