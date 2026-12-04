// Rule-based final selection. Model comparison ranks are not calibrated
// probabilities or expected returns; prices never alter the ranking itself.
import {validateVenueProfile} from './v8VenueProfileSource.js';
import {validateTrifectaDistribution} from './v8TrifectaProbability.js';
import {roleAdjustedBoatScore} from './v8RacerParameters.js';
import {rankScenarioTicketCandidates} from './v8ScenarioTickets.js';
import {validateVenueSujiProfile,compactVenueSujiProfile} from './v8VenueSuji.js';

export const FINAL_SELECTION_REVISION='V8_FINAL_SELECTION_1';
export const VENUE_EVIDENCE_REVISION='V8_VENUE_EVIDENCE_1';
import {competitiveTickets,MEET_FORM_POLICY,HIT_FIRST_12_POLICY,FINAL_TICKET_BUDGET} from './v8CompetitiveTickets.js';
export const FINAL_BUY_POLICY_REVISION=HIT_FIRST_12_POLICY;
export const VENUE_COMPARISON_WEIGHT=.15;
export const FINAL_SELECTION_SCORE_WINDOW=4;
export const FINAL_HEAD_SCORE_WINDOW=12;
export const FINAL_MAX_HEADS=3;
export const FINAL_MIN_TICKETS_PER_HEAD=2;
const METHODS={ESCAPE:'逃げ',SASHI:'差し',MAKURI:'まくり',MAKURISASHI:'まくり差し'};
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const round=value=>finite(value)?Math.round(value*1000)/1000:null;
const clamp=value=>Math.max(0,Math.min(100,value));
const validBoat=value=>Number.isInteger(value)&&value>=1&&value<=6;
const clone=value=>value==null?null:JSON.parse(JSON.stringify(value));
const time=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T/.test(value))return null;
  const text=value.replace(/(\.\d{3})\d+/,'$1');
  const at=Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(text)?text:text+'Z');
  return Number.isFinite(at)?at:null;
};
const courseOf=(boat,stage,complete)=>stage==='FINAL'&&complete?boat.observed_course:boat.expected_course;
const mix=(score,prior)=>finite(score)&&finite(prior)?score*(1-VENUE_COMPARISON_WEIGHT)+prior*VENUE_COMPARISON_WEIGHT:score;
const hash=value=>{
  let out=2166136261;for(const char of JSON.stringify(value)){out^=char.charCodeAt(0);out=Math.imul(out,16777619);}
  return (out>>>0).toString(16).padStart(8,'0');
};
const validBaseline=(baseline,race,now)=>{
  const generated=time(baseline?.generated_at),created=time(baseline?.created_date),deadline=time(race?.deadline),at=time(now);
  return !!baseline?.id&&baseline.race_id===race?.id&&baseline.race_key===race?.race_key&&baseline.race_date===race?.race_date
    &&['PRE','DAY_BEFORE'].includes(baseline.stage)&&baseline.record_mode!=='REPLAY'
    &&generated!==null&&created!==null&&deadline!==null&&at!==null&&generated<=at&&created<=at
    &&generated<deadline-60000&&created<deadline-60000;
};

export function buildVenueEvidence({race,venueProfile=null,venueSujiProfile=null,stage,now,baseline=null,replay=false,exhibitionComplete=false}={}){
  const current=replay?null:validateVenueProfile(venueProfile,{venueCode:race?.venue_code,raceDate:race?.race_date,asOf:now});
  const canReuse=!replay&&stage==='FINAL'&&validBaseline(baseline,race,now)
    &&baseline.venue_evidence?.revision===VENUE_EVIDENCE_REVISION;
  const previous=canReuse?validateVenueProfile(baseline.venue_evidence.profile,
    {venueCode:race?.venue_code,raceDate:race?.race_date,asOf:baseline.generated_at}):null;
  const profile=previous||current,basis=previous?'BASELINE_SNAPSHOT':current?'CURRENT_SNAPSHOT':'UNAVAILABLE';
  const first=profile?.courses?.['1']?.first_rate;
  const outer=Object.values(profile?.courses||{}).filter(row=>row.course!==1).map(row=>row.first_rate);
  const inside=finite(first)&&outer.length===5&&outer.every(finite)&&first>=50&&first-Math.max(...outer)>=20;
  const changed=!!(previous&&current&&(previous.snapshot_id!==current.snapshot_id||previous.content_hash!==current.content_hash));
  const note=stage!=='FINAL'?null:previous
    ?changed?'場の資料は更新されていますが、展示前後の比較には事前保存と同じ資料を使用しています。':'場の資料は事前保存と同じです。'
    :current?'事前保存に場の資料がないため、今回保存済みの資料を追加しています。資料追加と展示の変化を区別します。':null;
  // Freeze conditional venue evidence separately from the published marginal
  // rates. Adding a newly available profile is never attributed to exhibition.
  const validSuji=(value,asOf)=>{
    if(!value)return null;
    const envelope=value.profile?value:{profile:value};
    const hasSnapshot=envelope.snapshot_id!=null||envelope.snapshot_available_at!=null;
    if(hasSnapshot&&!(typeof envelope.snapshot_id==='string'&&envelope.snapshot_id.trim()
      &&time(envelope.snapshot_available_at)!==null&&time(asOf)!==null
      &&time(envelope.snapshot_available_at)<=time(asOf)))return null;
    const accepted=validateVenueSujiProfile(envelope.profile,{venueCode:race?.venue_code,raceDate:race?.race_date,asOf});
    const compact=accepted?compactVenueSujiProfile(accepted):null;
    return compact?{profile:compact,snapshot_id:envelope.snapshot_id||null,
      snapshot_available_at:envelope.snapshot_available_at||null}:null;
  };
  const currentSuji=replay?null:validSuji(venueSujiProfile,now);
  const priorSuji=canReuse?validSuji(baseline.venue_evidence.suji,baseline.generated_at):null;
  const sujiSelected=priorSuji||currentSuji,sujiProfile=sujiSelected?.profile||null;
  const suji={status:sujiProfile?sujiProfile.sample_size>0?'READY':'INSUFFICIENT':'UNAVAILABLE',profile:sujiProfile,
    snapshot_id:sujiSelected?.snapshot_id||null,snapshot_available_at:sujiSelected?.snapshot_available_at||null,
    source_basis:priorSuji?'BASELINE_SNAPSHOT':currentSuji?'CURRENT_SNAPSHOT':'UNAVAILABLE',
    baseline_profile_reused:!!priorSuji,baseline_id:priorSuji?baseline.id:null,
    sample_size:sujiProfile?.sample_size??0,
    change_note:stage!=='FINAL'?null:priorSuji?'場別のスジ実績は事前保存と同じ期間・同じ記録を使用しています。'
      :currentSuji?'場別のスジ実績を今回追加しました。資料追加と展示の変化を分けて検証します。':null};
  return {revision:VENUE_EVIDENCE_REVISION,status:profile?'READY':'UNAVAILABLE',profile,source_basis:basis,suji,
    baseline_id:previous?baseline.id:null,baseline_profile_reused:!!previous,current_profile_changed:changed,change_note:note,
    used:false,course_basis:'ACTUAL_ENTRY_COURSE',selection_course_basis:stage==='FINAL'&&exhibitionComplete?'EXHIBITION_CONFIRMED':'EXPECTED',
    inside_favored:inside,inside_first_rate:finite(first)?first:null,sample_size:null,sample_size_status:'NOT_PUBLISHED',
    score_type:'UNCALIBRATED_COMPARISON_RULE',weight:VENUE_COMPARISON_WEIGHT};
}

export function venueEvidenceKey(value){
  const evidence=value?.venue_evidence||value,profile=evidence?.profile,suji=evidence?.suji?.profile;
  const base=profile?'VENUE_'+hash([profile.venue_code,profile.snapshot_id,profile.snapshot_key,profile.content_hash,profile.available_at]):'NO_VENUE';
  return suji?base+':SUJI_'+hash([suji.venue_code,suji.target_race_date,evidence.suji.snapshot_id,suji.source_content_hash||suji.content_hash,suji.available_at]):base;
}

/** Use the course first-place rate once, combined with its conditional method mix.
 * Winning-method percentages describe course winners, not all races. */
export function applyVenueToScenarios({scenarios=[],boats=[],venueEvidence,stage,exhibitionComplete=false}={}){
  return scenarios.map(scenario=>{
    const boat=boats.find(row=>row.boat_number===scenario.leader),course=boat?courseOf(boat,stage,exhibitionComplete):null;
    const row=venueEvidence?.profile?.courses?.[String(course)],first=row?.first_rate,methodRate=row?.winning_methods?.[METHODS[scenario.method]];
    const empirical=scenario.empirical_evidence?.revision==='V8_EMPIRICAL_SCENARIOS_1';
    // When this boat's course correction already used the venue's course rate as
    // its prior, the same venue evidence is not blended in again here.
    const venueInPrior=empirical&&scenario.empirical_evidence?.course_prior_source==='VENUE_COURSE';
    const prior=empirical?(finite(first)?first:null):finite(first)&&finite(methodRate)?first*methodRate/100:null;
    const appliedPrior=venueInPrior?null:prior;
    const updated=mix(scenario.score,appliedPrior),used=finite(appliedPrior);
    // The previous rule's score is carried through the same venue step so the
    // two models stay comparable after every adjustment.
    const currentBefore=finite(scenario.current_model_score)?scenario.current_model_score:null;
    const currentAfter=currentBefore===null?null:round(clamp(mix(currentBefore,prior)));
    // The venue rate counts as used evidence even when it already sits in the
    // course prior instead of being blended here.
    if(used||venueInPrior)venueEvidence.used=true;
    return {...scenario,score:round(clamp(updated)),score_without_venue:scenario.score,
      current_model_score:currentAfter??scenario.current_model_score,
      current_model_score_without_venue:currentBefore,
      venue_adjustment:round(updated-scenario.score),venue_prior_score:round(prior),
      venue_evidence:{used,snapshot_id:used?venueEvidence.profile.snapshot_id:null,course,first_rate:finite(first)?first:null,
        method:METHODS[scenario.method]||null,method_rate:finite(methodRate)?methodRate:null,method_basis:'AMONG_COURSE_WINNERS',method_applied_in_empirical_ranking:empirical,
        prior_score:round(prior),weight:used?VENUE_COMPARISON_WEIGHT:0,
        deduped:venueInPrior,dedupe_reason:venueInPrior?'VENUE_COURSE_RATE_IN_PRIOR':null}};
  }).sort((a,b)=>b.score-a.score||a.key.localeCompare(b.key));
}

function reverseSupport(boat,inside,stage,complete){
  if(!inside||boat.boat_number===inside.boat_number)return [];
  const out=[],mine=boat.racer_parameters,theirs=inside.racer_parameters;
  const historic=finite(mine?.adjusted?.first_rate)&&finite(theirs?.adjusted?.first_rate)
    &&mine.sample_size>=10&&theirs.sample_size>=10?mine.adjusted.first_rate-theirs.adjusted.first_rate:null;
  if(finite(historic)&&historic>=8)out.push({key:'HISTORICAL_COURSE_FIRST_EDGE',label:'今回コースの長期1着実績が内艇を上回る',value:round(historic),threshold:8,unit:'POINTS'});
  if(stage==='FINAL'&&complete){
    const validStart=row=>finite(row.exhibition_st)&&row.exhibition_st>=0&&!row.exhibition_flying&&!row.exhibition_late;
    const start=validStart(boat)&&validStart(inside)?inside.exhibition_st-boat.exhibition_st:null;
    if(finite(start)&&start>=.04-1e-9)out.push({key:'EXHIBITION_START_EDGE',label:'内艇との展示ST差を確認（本番STではない）',value:round(start),threshold:.04,unit:'SECONDS'});
    const sum=finite(boat.sum_speed_score)&&finite(inside.sum_speed_score)?boat.sum_speed_score-inside.sum_speed_score:null;
    const speed=finite(boat.exhibition_time)&&finite(inside.exhibition_time)?inside.exhibition_time-boat.exhibition_time:null;
    if(finite(sum)&&sum>=15)out.push({key:'EXHIBITION_SPEED_EDGE',label:'展示の足評価が内艇を上回る',value:round(sum),threshold:15,unit:'SCORE_POINTS'});
    else if(finite(speed)&&speed>=.06-1e-9)out.push({key:'EXHIBITION_SPEED_EDGE',label:'内艇より展示タイムが速い',value:round(speed),threshold:.06,unit:'SECONDS'});
  }
  return out;
}

// Ticket heads compare whether a racer wins, independently of which winning
// method is selected. The diagram retains its method-specific venue prior;
// here we start from its saved pre-venue score and apply course first rate once.
function scoredHeadScenarios({boats,scenarios,profile,stage,complete=false}){
  if(!Array.isArray(boats)||!Array.isArray(scenarios)||!scenarios.length)return null;
  const active=boats.filter(row=>row&&row.active!==false&&!row.is_absent&&!row.is_scratched);
  const validScore=value=>finite(value)&&value>=0&&value<=100;
  if(active.length!==6||new Set(active.map(row=>row.boat_number)).size!==6
    ||active.some(row=>!validBoat(row.boat_number)||!validScore(row.score)||!validBoat(courseOf(row,stage,complete)))
    ||new Set(active.map(row=>courseOf(row,stage,complete))).size!==6
    ||new Set(scenarios.map(row=>row?.key)).size!==scenarios.length)return null;
  const byBoat=new Map(active.map(row=>[row.boat_number,row])),all=[];
  for(const scenario of scenarios){
    if(!scenario||!validBoat(scenario.leader)||!validScore(scenario.score)||!METHODS[scenario.method]
      ||scenario.key!==scenario.leader+'_'+scenario.method)return null;
    if(scenario.head_model_basis==='JOINT_SCENARIO_HEAD'){
      const boat=byBoat.get(scenario.leader),course=courseOf(boat,stage,complete),prior=profile?.courses?.[String(course)];
      all.push({boat_number:boat.boat_number,course,scenario,first_score:scenario.score,
        venue_first_in_prior:scenario.venue_evidence?.deduped===true,
        weather_adjustment:scenario.weather_evidence?.score_adjustment||0,
        placement_adjustment:scenario.placement_adjustment||0,
        first_score_before_weather:scenario.weather_evidence?.score_before??scenario.score_before_placement,
        head_base_score:scenario.score_before_placement??scenario.score,head_score_source:'ADOPTED_SCENARIO_ONCE',
        scenario_score:scenario.score,venue_first_used:finite(prior?.first_rate),venue_first_rate:prior?.first_rate??null});
      continue;
    }
    // An already adjusted score without its saved raw input cannot safely be
    // adjusted a second time. Older unadjusted scenarios may use score itself.
    const hasRaw=scenario.score_without_venue!=null;
    const raw=hasRaw?scenario.score_without_venue:scenario.venue_evidence?.used===true?null:scenario.score;
    if(!validScore(raw))return null;
    const boat=byBoat.get(scenario.leader),course=courseOf(boat,stage,complete),prior=profile?.courses?.[String(course)];
    const first=validScore(prior?.first_rate)?prior.first_rate:null;
    // The raw score intentionally excludes the method prior. Weather was
    // applied after that prior, so retain its independently verified delta once
    // here as well; otherwise the final tickets silently discard the weather.
    const observed=scenario.weather_evidence;
    const weatherDelta=hasRaw&&stage==='FINAL'&&complete&&observed?.status==='READY'
      &&observed.course===course&&observed.method===scenario.method
      &&finite(observed.score_adjustment)&&Math.abs(observed.score_adjustment)<=10
      &&validScore(observed.score_before)&&validScore(observed.score_after)
      &&Math.abs(observed.score_after-scenario.score)<.002
      &&Math.abs(observed.score_after-observed.score_before-observed.score_adjustment)<.002
      ?observed.score_adjustment:0;
    // The venue course rate already sits in the course prior of this scenario.
    const venueInPrior=scenario.empirical_evidence?.course_prior_source==='VENUE_COURSE'||scenario.venue_evidence?.deduped===true;
    const beforeWeather=venueInPrior?raw:mix(raw,first);
    all.push({boat_number:boat.boat_number,course,scenario,first_score:round(clamp(beforeWeather+weatherDelta)),
      venue_first_in_prior:venueInPrior,
      weather_adjustment:weatherDelta,first_score_before_weather:round(beforeWeather),
      head_base_score:raw,head_score_source:hasRaw?'SCENARIO_WITHOUT_VENUE':'SCENARIO_SCORE',
      scenario_score:scenario.score,venue_first_used:finite(first),venue_first_rate:first});
  }
  const compare=(a,b)=>b.first_score-a.first_score||b.scenario_score-a.scenario_score||a.scenario.key.localeCompare(b.scenario.key);
  all.sort(compare);
  const byHead=new Map();for(const row of all)if(!byHead.has(row.boat_number))byHead.set(row.boat_number,row);
  if(active.some(row=>!byHead.has(row.boat_number)))return null;
  return {active,byHead,heads:[...byHead.values()].sort(compare),all};
}

export function buildFinalTicketSelection({boats=[],scenarios=[],venueEvidence,stage,exhibitionComplete=false,replay=false,probabilityModel=null}={}){
  const out={revision:FINAL_SELECTION_REVISION,status:replay?'REPLAY':'WAIT',stage,rank_label:'選抜内の評価順',
    score_type:'UNCALIBRATED_TICKET_SCORE',probability_calibrated:false,tickets:[],ticket_count:0,ranked_tickets:[],
    candidate_count:0,eligible_candidate_count:0,selection_reason:'買い目を組み立てるための入力を待っています',selection_code:'INPUTS_INCOMPLETE',
    nearby_candidate_count:0,head_boats:[],head_allocations:[],qualified_head_count:0,covered_head_count:0,
    coverage_complete:false,role_evidence:[],suji_families:[],gate_checks:[],
    venue_evidence:{status:venueEvidence?.status||'UNAVAILABLE',source_basis:venueEvidence?.source_basis||'UNAVAILABLE',
      snapshot_id:venueEvidence?.profile?.snapshot_id||null,inside_favored:venueEvidence?.inside_favored===true,
      inside_first_rate:venueEvidence?.inside_first_rate??null,course_basis:'ACTUAL_ENTRY_COURSE',
      suji_status:venueEvidence?.suji?.status||'UNAVAILABLE',suji_content_hash:venueEvidence?.suji?.profile?.source_content_hash||venueEvidence?.suji?.profile?.content_hash||null,
      suji_sample_size:venueEvidence?.suji?.profile?.sample_size??0},
    odds:{},odds_snapshot_id:null,odds_captured_at:null,composite_odds:null,price_checked:false,valid_until:null,
    policy_revision:FINAL_BUY_POLICY_REVISION,research_only:true,
    policy:{min_tickets:FINAL_TICKET_BUDGET,max_tickets:FINAL_TICKET_BUDGET,ticket_count_basis:'FIXED_BUDGET',score_window:FINAL_SELECTION_SCORE_WINDOW,max_head_boats:FINAL_MAX_HEADS,
      head_score_window:FINAL_HEAD_SCORE_WINDOW,min_tickets_per_head:FINAL_MIN_TICKETS_PER_HEAD,head_prior_basis:'COURSE_FIRST_RATE',
      weather_adjustment_basis:'SAVED_SAME_VENUE_CONDITION_DELTA',weather_max_score_adjustment:10,
      suji_head_score_window:FINAL_SELECTION_SCORE_WINDOW,suji_pair_score_window:FINAL_SELECTION_SCORE_WINDOW,
      conditional_ticket_basis:'SHARED_SCENARIO_SCORER',new_head_min_exhibition_support:1,inside_min_first_rate:50,inside_min_course_margin:20,history_min_course_starts:10,
      historical_first_rate_edge:8,exhibition_st_edge_seconds:.04,exhibition_time_edge_seconds:.06,exhibition_sum_score_edge:15,
      venue_weight:VENUE_COMPARISON_WEIGHT,odds_max_age_ms:300000,cutoff_ms:60000,composite_odds_min_exclusive:1}};
  if(replay)return out;
  const joint=probabilityModel&&validateTrifectaDistribution(probabilityModel).ok;
  if(scenarios.some(row=>row.head_model_basis==='JOINT_SCENARIO_HEAD')&&!joint){out.selection_code='JOINT_DISTRIBUTION_UNAVAILABLE';return out;}
  const scored=scoredHeadScenarios({boats,scenarios,profile:venueEvidence?.profile,stage,complete:exhibitionComplete});
  if(!scored)return out;
  const {active,byHead,heads}=scored;
  const ordered=[...active].sort((a,b)=>courseOf(a,stage,exhibitionComplete)-courseOf(b,stage,exhibitionComplete));
  const inside=ordered[0];
  const strong=[...active].sort((a,b)=>b.score-a.score||a.boat_number-b.boat_number).slice(0,3).map(row=>row.boat_number);
  const features=active.map(boat=>{
    const course=courseOf(boat,stage,exhibitionComplete),prior=venueEvidence?.profile?.courses?.[String(course)];
    const head=byHead.get(boat.boat_number),support=reverseSupport(boat,inside,stage,exhibitionComplete);
    const second=mix(roleAdjustedBoatScore(boat,2),prior?.second_rate),third=mix(roleAdjustedBoatScore(boat,3),prior?.third_rate);
    return {boat_number:boat.boat_number,course,base_score:boat.base_score,first_score:head.first_score,
      head_base_score:head.head_base_score,head_score_source:head.head_score_source,scenario_key:head.scenario.key,
      weather_adjustment:head.weather_adjustment,first_score_before_weather:head.first_score_before_weather,
      scenario_score:head.scenario_score,head_prior_basis:'COURSE_FIRST_RATE',
      second_score:round(second),third_score:round(third),reverse_support:support,
      venue_first_rate:head.venue_first_rate,venue_second_rate:prior?.second_rate??null,venue_third_rate:prior?.third_rate??null,
      venue_method_rate:head.scenario.venue_evidence?.method_rate??null,venue_first_used:head.venue_first_used};
  });
  // Use every supported method's conditional followers. The same scorer feeds
  // each scenario's eight tickets and these final candidates; no marginal-rate
  // mixing or method bonus is applied a second time here.
  const candidateMap=new Map();
  const methodMixture=joint&&(probabilityModel.ticket_method_evidence!=null
    ||probabilityModel.conditional_evidence?.some(row=>Array.isArray(row.method_components)));
  for(const head of scored.all){
    const headEvidence=joint?probabilityModel.conditional_evidence?.find(row=>row.boat_number===head.boat_number):null;
    const conditional=rankScenarioTicketCandidates({scenario:head.scenario,boats:active,stage,exhibitionComplete,
      venueProfile:venueEvidence?.profile,venueSujiProfile:venueEvidence?.suji?.profile});
    for(const row of conditional){
      const mixture=methodMixture?probabilityModel.ticket_method_evidence?.[row.ticket]:null;
      const representative=methodMixture?mixture?.representative_scenario_key:headEvidence?.scenario_key;
      // Each pair can be represented by a different method in the head's
      // mixture. The head-level dominant method is only an overview label.
      if(joint&&(representative!==head.scenario.key||methodMixture
        &&(mixture?.head_boat!==head.boat_number||mixture.representative_method!==row.method
          ||!Array.isArray(mixture.components)||!mixture.components.length)))continue;
      const score=round(head.first_score*.58+row.conditional_score*.42);
      const source={scenario_key:row.scenario_key,method:row.method,score};
      const previous=candidateMap.get(row.ticket),sources=[...(previous?.scenario_sources||[]),source];
      if(!previous||score>previous.score||score===previous.score&&row.scenario_key<previous.scenario_key){
        candidateMap.set(row.ticket,{...row,score,covered_head:head.boat_number,scenario_sources:sources,
          ...(mixture?{method_role:'REPRESENTATIVE_OF_MIXTURE',method_mixture:{...clone(mixture),representative_only:true,
            method_weight_basis:headEvidence?.method_weight_basis||null,method_components:clone(headEvidence?.method_components||[])}}:{}),
          components:{...row.components,first:head.first_score,first_weight:.58,conditional_weight:.42,
            first_score_before_weather:head.first_score_before_weather,weather_adjustment:head.weather_adjustment}});
      }else previous.scenario_sources=sources;
    }
  }
  if(joint){
    const probabilities=new Map(probabilityModel.combinations.map(row=>[row.ticket,row.probability]));
    const best=Math.max(...probabilities.values());
    for(const row of candidateMap.values()){
      row.legacy_score=row.score;row.probability=probabilities.get(row.ticket);
      // A declared log-probability index preserves the existing 4-point selection
      // window, with a ratio threshold exp(-4/7). It is not an extra head prior.
      row.score=round(100+7*Math.log(Math.max(row.probability,1e-300)/best));
      row.ranking_basis='JOINT_TRIFECTA_PROBABILITY';
    }
    out.probability_revision=probabilityModel.revision;
    out.probability_calibrated=probabilityModel.probability_calibrated===true;
    out.score_type='JOINT_PROBABILITY_RANK_INDEX';
    out.rank_label='全120通りの確率モデル順位';
  }
  const candidates=[...candidateMap.values()].sort((a,b)=>joint
    ?b.probability-a.probability||a.ticket.localeCompare(b.ticket)
    :b.score-a.score||a.ticket.localeCompare(b.ticket));
  candidates.forEach((row,index)=>{row.global_rank=index+1;row.scenario_sources.sort((a,b)=>b.score-a.score||a.scenario_key.localeCompare(b.scenario_key));});
  out.candidate_count=candidates.length;
  if(candidates.length!==120){
    if(methodMixture){out.selection_code='JOINT_METHOD_EVIDENCE_INCOMPLETE';out.selection_reason='全120通りの勝ち方別の比較記録を確認できないため選抜を保留';}
    return out;
  }
  if(joint||scenarios.every(row=>row.empirical_evidence?.revision==='V8_EMPIRICAL_SCENARIOS_1')){
    const result=finishEmpiricalSelection(out,{candidates,features,heads,inside,joint});
    if(joint)Object.assign(result.policy,{ranking_basis:'JOINT_TRIFECTA_PROBABILITY',
      score_index:'100+7*log(P(ticket)/P(best))',nearby_probability_ratio:Math.exp(-FINAL_SELECTION_SCORE_WINDOW/7)});
    if(methodMixture)Object.assign(result.policy,{conditional_ticket_basis:'METHOD_MIXTURE_WITH_TICKET_REPRESENTATIVE',
      method_mixture:true,representative_method_only:true});
    return result;
  }
  const bestByHead=new Map(heads.map(head=>[head.boat_number,candidates.find(row=>row.covered_head===head.boat_number)]));
  const bestGap=head=>round(candidates[0].score-bestByHead.get(head.boat_number).score);
  // An outside contender may qualify on a close complete ticket (head + its
  // actual followers), not only on a head score already favoring the inside.
  const qualified=heads.filter(row=>row.first_score>=heads[0].first_score-FINAL_HEAD_SCORE_WINDOW
    ||bestGap(row)<=FINAL_SELECTION_SCORE_WINDOW);
  const selectedHeads=qualified.slice(0,FINAL_MAX_HEADS),selectedSet=new Set(selectedHeads.map(row=>row.boat_number));
  const qualifiedSet=new Set(qualified.map(row=>row.boat_number));
  const roles=features.map(row=>{
    const selected=selectedSet.has(row.boat_number),isMain=row.boat_number===heads[0].boat_number;
    const gap=round(heads[0].first_score-row.first_score),qualifiedHead=qualifiedSet.has(row.boat_number);
    const ticketGap=round(candidates[0].score-bestByHead.get(row.boat_number).score);
    const qualification=gap<=FINAL_HEAD_SCORE_WINDOW?'HEAD_SCORE':ticketGap<=FINAL_SELECTION_SCORE_WINDOW?'SUJI_PAIR_SCORE':null;
    const reason=selected?isMain?'場のコース別1着実績と選手・展示の展開評価を合わせた本線'
      :qualification==='SUJI_PAIR_SCORE'?'攻め方と相手の残りを合わせた買い目評価が最上位から'+ticketGap.toFixed(3)+'点以内の対抗'
        :'本線との1着評価差'+gap.toFixed(3)+'点が'+FINAL_HEAD_SCORE_WINDOW+'点以内の対抗'
      :qualifiedHead?'有力な1着候補が3艇を超えるため表示候補を3艇までに限定し、判断を保留'
        :'1着評価とスジを合わせても上位との差が大きいため2・3着側で評価';
    return {...row,role:selected?row.boat_number===inside.boat_number?'INSIDE_AXIS':'WIN_CANDIDATE'
      :strong.includes(row.boat_number)?'FOLLOWER_FOCUS':'SUPPORT_CANDIDATE',
      win_eligible:selected,head_selected:selected,head_qualified:qualifiedHead,head_score_gap:gap,
      head_qualification:qualification,best_ticket_score_gap:ticketGap,
      selection_reason:reason,reasons:[reason,...row.reverse_support.map(item=>item.label)]};
  }).sort((a,b)=>a.boat_number-b.boat_number);
  out.role_evidence=roles;
  const roleByBoat=new Map(roles.map(row=>[row.boat_number,row]));
  const pool=candidates.filter(row=>selectedSet.has(row.covered_head));
  out.eligible_candidate_count=pool.length;
  const nearby=pool.filter(row=>row.score>=pool[0].score-FINAL_SELECTION_SCORE_WINDOW).length;
  const baseCount=FINAL_TICKET_BUDGET,base=pool.slice(0,baseCount),baseSet=new Set(base.map(row=>row.ticket));
  const headReserved=selectedHeads.flatMap(head=>pool.filter(row=>row.covered_head===head.boat_number).slice(0,FINAL_MIN_TICKETS_PER_HEAD));
  const families=[],sujiReserved=[];
  if(selectedSet.has(inside.boat_number))for(const head of selectedHeads){
    if(head.boat_number===inside.boat_number)continue;
    const withinHead=row=>row&&round(bestByHead.get(row.covered_head).score-row.score)<=FINAL_SELECTION_SCORE_WINDOW;
    const forward=pool.find(row=>row.covered_head===inside.boat_number&&Number(row.ticket[2])===head.boat_number&&row.method==='ESCAPE');
    const reverse=pool.find(row=>row.covered_head===head.boat_number&&Number(row.ticket[2])===inside.boat_number
      &&['SASHI','MAKURISASHI'].includes(row.method));
    if(!withinHead(forward)||!withinHead(reverse))continue;
    sujiReserved.push(forward,reverse);
    families.push({key:inside.boat_number+'='+head.boat_number,inside_boat:inside.boat_number,counter_boat:head.boat_number,
      forward_ticket:forward.ticket,reverse_ticket:reverse.ticket,forward_scenario_key:forward.scenario_key,
      reverse_scenario_key:reverse.scenario_key,reverse_method:reverse.method,
      reason:inside.boat_number+'号艇の逃げと'+head.boat_number+'号艇の'+METHODS[reverse.method]+'、双方で内艇が残るスジを比較',
      within_head_score_window:FINAL_SELECTION_SCORE_WINDOW});
  }
  const reserved=[...new Map([...headReserved,...sujiReserved].map(row=>[row.ticket,row])).values()];
  const missing=reserved.filter(row=>!baseSet.has(row.ticket));
  const headCoverage=new Set(headReserved.filter(row=>!baseSet.has(row.ticket)).map(row=>row.ticket));
  const sujiCoverage=new Set(sujiReserved.filter(row=>!baseSet.has(row.ticket)).map(row=>row.ticket));
  const count=Math.min(12,Math.max(reserved.length,baseCount+missing.length)),picked=new Map(reserved.map(row=>[row.ticket,row]));
  for(const row of pool){if(picked.size>=count)break;picked.set(row.ticket,row);}
  out.ranked_tickets=[...picked.values()].sort((a,b)=>a.global_rank-b.global_rank).map((row,index)=>({...row,rank:index+1,
    selection_basis:sujiCoverage.has(row.ticket)?'SUJI_COVERAGE':headCoverage.has(row.ticket)?'HEAD_COVERAGE':'SCORE_RANK',
    reasons:[roleByBoat.get(row.covered_head).selection_reason,
      ...(sujiCoverage.has(row.ticket)?['逃げと差し・まくり差しの両方向を評価したスジとして選抜']
        :headCoverage.has(row.ticket)?[row.covered_head+'号艇1着の上位2点を残すため選抜']:[]),
      ...row.reasons]}));
  out.suji_families=families.filter(row=>picked.has(row.forward_ticket)&&picked.has(row.reverse_ticket));
  out.tickets=out.ranked_tickets.map(row=>row.ticket);out.ticket_count=out.tickets.length;
  out.nearby_candidate_count=nearby;out.head_boats=[...new Set(out.tickets.map(ticket=>Number(ticket[0])))];
  out.head_allocations=selectedHeads.map((head,index)=>({boat_number:head.boat_number,course:head.course,
    kind:index===0?'MAIN':'COUNTER',ticket_count:out.ranked_tickets.filter(row=>row.covered_head===head.boat_number).length,
    first_score:head.first_score,score_gap:round(heads[0].first_score-head.first_score),scenario_key:head.scenario.key,
    best_global_rank:candidates.find(row=>row.covered_head===head.boat_number).global_rank,
    reason:roleByBoat.get(head.boat_number).selection_reason}));
  out.qualified_head_count=qualified.length;out.nearby_head_count=qualified.length;
  out.covered_head_count=out.head_allocations.filter(row=>row.ticket_count>=FINAL_MIN_TICKETS_PER_HEAD).length;
  out.coverage_complete=out.covered_head_count===qualified.length;
  out.base_ticket_count=baseCount;out.unsupported_top_hypothesis=false;
  out.status='WATCH';out.selection_code=qualified.length>FINAL_MAX_HEADS?'TOO_MANY_HEADS':nearby>12?'TOO_MANY_NEARBY'
    :sujiCoverage.size?'SUJI_COVERAGE':missing.length?'HEAD_COVERAGE':nearby<=6?'TIGHT_TOP_SET':'NEARBY_CONTENDERS';
  out.selection_reason=qualified.length>FINAL_MAX_HEADS?'1着評価が近い候補が4艇以上あるため、本線と対抗の最大3艇を表示して保留'
    :nearby>12?'近い評価の組合せが12点を超えるため、本線・対抗を含む12点を候補として保留'
      :out.suji_families.length?'本線・対抗と'+out.suji_families.map(row=>row.key).join('・')+'の両方向を含む'+out.ticket_count+'点を、選抜内の評価順に保存'
        :selectedHeads.length>1?'本線・対抗の各1着候補を2点以上含む'+out.ticket_count+'点を、採用券内の評価順に保存'
        :'1着評価が絞れた本線の'+out.ticket_count+'点を、評価順に保存';
  return out;
}

// Use the full 12-ticket budget even when a small leading group is clear.
// Joint forecasts preserve the existing competitive runner-up head exception;
// nearby counts still decide whether the evidence is focused enough for BUY.
function finishEmpiricalSelection(out,{candidates,features,heads,inside,joint}){
  const nearby=candidates.filter(row=>row.score>=candidates[0].score-FINAL_SELECTION_SCORE_WINDOW);
  const count=FINAL_TICKET_BUDGET;
  const picked=joint?competitiveTickets(candidates,count):candidates.slice(0,count);
  const counter=picked.at(-1)?.global_rank>count?picked.at(-1):null;
  const selected=new Set(picked.map(row=>row.covered_head));
  const qualified=new Set([...nearby.map(row=>row.covered_head),...selected]);
  const bestByHead=new Map(heads.map(head=>[head.boat_number,candidates.find(row=>row.covered_head===head.boat_number)]));
  const roles=features.map(row=>{
    const isSelected=selected.has(row.boat_number),best=bestByHead.get(row.boat_number);
    const reason=row.boat_number===counter?.covered_head?'対抗艇を頭にした買い目のうち確率が最も高い1点':isSelected?'選手・場のコース別実績から組んだ買い目が全120通りの上位に入った1着候補'
      :'全120通りの順位が選抜範囲外のため、この艇を1着に固定した買い目は追加しない';
    return {...row,role:isSelected?(row.boat_number===inside.boat_number?'INSIDE_AXIS':'WIN_CANDIDATE'):'FOLLOWER_FOCUS',
      win_eligible:isSelected,head_selected:isSelected,head_qualified:qualified.has(row.boat_number),
      head_score_gap:round(heads[0].first_score-row.first_score),head_qualification:'EMPIRICAL_TICKET_SCORE',
      best_ticket_score_gap:round(candidates[0].score-best.score),selection_reason:reason,reasons:[reason,...row.reverse_support.map(item=>item.label)]};
  }).sort((a,b)=>a.boat_number-b.boat_number);
  const roleByBoat=new Map(roles.map(row=>[row.boat_number,row]));
  out.role_evidence=roles;out.eligible_candidate_count=candidates.length;
  out.ranked_tickets=picked.map((row,index)=>({...row,rank:index+1,selection_basis:row===counter?'HEAD_COVERAGE':'SCORE_RANK',
    reasons:[roleByBoat.get(row.covered_head).selection_reason,...row.reasons]}));
  out.tickets=picked.map(row=>row.ticket);out.ticket_count=count;out.head_boats=[...selected];
  const selectedHeads=heads.filter(row=>selected.has(row.boat_number));
  out.head_allocations=selectedHeads.map((head,index)=>({boat_number:head.boat_number,course:head.course,
    kind:index===0?'MAIN':'COUNTER',ticket_count:picked.filter(row=>row.covered_head===head.boat_number).length,
    first_score:head.first_score,score_gap:round(selectedHeads[0].first_score-head.first_score),scenario_key:head.scenario.key,
    best_global_rank:bestByHead.get(head.boat_number).global_rank,reason:roleByBoat.get(head.boat_number).selection_reason}));
  out.nearby_candidate_count=nearby.length;out.qualified_head_count=qualified.size;out.nearby_head_count=qualified.size;
  out.covered_head_count=[...qualified].filter(number=>selected.has(number)).length;
  out.coverage_complete=out.covered_head_count===qualified.size;
  out.base_ticket_count=count;out.unsupported_top_hypothesis=false;out.suji_families=[];
  Object.assign(out.policy,{ranking_basis:'OBSERVED_COURSE_FINISH_AND_METHOD',min_tickets_per_head:0,
    forced_head_slots:false,forced_suji_slots:false,empirical_revision:'V8_EMPIRICAL_SCENARIOS_1'});
  out.status='WATCH';out.selection_code=qualified.size>FINAL_MAX_HEADS?'TOO_MANY_HEADS':nearby.length>12?'TOO_MANY_NEARBY':'EMPIRICAL_TOP_RANK';
  out.selection_reason='的中を狙う候補を残すため、全120通りの比較から'+count+'点を選抜'+(counter?'。対抗艇の頭を1点採用':'')
    +(nearby.length>12?'。評価が近い候補が12点を超えるため判断を保留':'');
  return out;
}

const validTicket=ticket=>typeof ticket==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(ticket)&&new Set(ticket.split('-')).size===3;
export function validFinalTickets(tickets){
  return Array.isArray(tickets)&&tickets.length>=6&&tickets.length<=12&&new Set(tickets).size===tickets.length&&tickets.every(validTicket);
}

// Policy 1 excluded outside heads before ranking. Its valid saved plan remains
// immutable; supplementary comparison heads come only from its saved PRE
// scenarios and course/profile evidence available at that PRE's timestamp.
function baselineHeadEvidence(baseline){
  const plan=baseline?.final_selection;
  if(plan!=null){
    const invalid=()=>({basis:'INVALID_FINAL_SELECTION',heads:[],saved_heads:[]});
    if(plan.revision!==FINAL_SELECTION_REVISION||plan.stage!==baseline.stage||!validFinalTickets(plan.tickets)
      ||plan.ticket_count!==plan.tickets.length||!Array.isArray(plan.ranked_tickets)||plan.ranked_tickets.length!==plan.tickets.length
      ||!plan.ranked_tickets.every((row,index)=>row?.rank===index+1&&row.ticket===plan.tickets[index]&&finite(row.score))
      ||!['V8_RULE_BUY_1','V8_RULE_BUY_2','V8_RULE_BUY_3_VENUE_SUJI','V8_RULE_BUY_4_VENUE_WEATHER','V8_RULE_BUY_5_EMPIRICAL','V8_RULE_BUY_6_JOINT_CONTEXT','V8_RULE_BUY_7_COURSE_MIXTURE',MEET_FORM_POLICY,FINAL_BUY_POLICY_REVISION].includes(plan.policy_revision))return invalid();
    const heads=[...new Set(plan.tickets.map(ticket=>Number(ticket.split('-')[0])))].sort((a,b)=>a-b);
    if(!Array.isArray(plan.head_boats)||plan.head_boats.length!==heads.length||!plan.head_boats.every(validBoat)
      ||new Set(plan.head_boats).size!==heads.length||!heads.every(number=>plan.head_boats.includes(number)))
      return invalid();
    if(['V8_RULE_BUY_2','V8_RULE_BUY_3_VENUE_SUJI','V8_RULE_BUY_4_VENUE_WEATHER','V8_RULE_BUY_5_EMPIRICAL','V8_RULE_BUY_6_JOINT_CONTEXT','V8_RULE_BUY_7_COURSE_MIXTURE',MEET_FORM_POLICY,FINAL_BUY_POLICY_REVISION].includes(plan.policy_revision))return {basis:'SAVED_FINAL_SELECTION',heads,saved_heads:[...heads]};
    const rawProfile=baseline.venue_evidence?.profile;
    const profile=validateVenueProfile(rawProfile,{venueCode:baseline.venue_code,raceDate:baseline.race_date,asOf:baseline.generated_at});
    const previous=scoredHeadScenarios({boats:baseline.boats,scenarios:baseline.scenarios,profile,stage:baseline.stage});
    if(!previous)return {basis:'SAVED_FINAL_SELECTION_LEGACY_POLICY',heads,saved_heads:[...heads],venue_basis:'UNAVAILABLE'};
    const extra=previous.heads.filter(row=>row.first_score>=previous.heads[0].first_score-FINAL_HEAD_SCORE_WINDOW);
    return {basis:'SAVED_PRE_SCENARIOS_LEGACY_POLICY',heads:[...new Set([...heads,...extra.map(row=>row.boat_number)])].sort((a,b)=>a-b),
      saved_heads:[...heads],venue_basis:profile?'FROZEN_PRE_VENUE':rawProfile?'SAVED_PRE_SCENARIOS_INVALID_VENUE_EXCLUDED':'SAVED_PRE_SCENARIOS_ONLY',
      scenario_heads:extra.map(row=>({boat_number:row.boat_number,course:row.course,first_score:row.first_score,
        score_gap:round(previous.heads[0].first_score-row.first_score),scenario_key:row.scenario.key}))};
  }
  const version=Number(/^V8_FORECAST_(\d+)(?:_|$)/.exec(baseline?.revision||'')?.[1]);
  if(version>=6)return {basis:'INVALID_FINAL_SELECTION',heads:[],saved_heads:[]};
  const head=Number(String(baseline?.top_scenario_key||'').split('_')[0]);
  return {basis:'LEGACY_TOP_SCENARIO',heads:validBoat(head)?[head]:[],saved_heads:validBoat(head)?[head]:[]};
}

/** BUY means this explicit selection rule passed, not proven positive EV. */
export function decideFinalSelection({race,stage,now,baseline,comparison,complete,odds,meaningful,boats=[],selection,replay=false,entryEvidence=null}={}){
  const out={status:replay?'REPLAY':'WAIT',reasons:[],tickets:validFinalTickets(selection?.tickets)?[...selection.tickets]:[],odds:{},
    source_prediction_id:null,source_judgment:null,price_checked:false,valid_until:null,score_type:'UNCALIBRATED_TICKET_SCORE',
    research_only:true,strategy:FINAL_BUY_POLICY_REVISION,policy_revision:FINAL_BUY_POLICY_REVISION,
    probability_calibrated:false,expected_value_used:false,price_rule:'COMPLETE_FRESH_QUOTES_AND_COMPOSITE_ABOVE_ONE'};
  const gates=[],gate=(key,label,passed,detail,blocking=false)=>gates.push({key,label,passed:!!passed,status:passed?'PASS':blocking?'BLOCK':'HOLD',detail});
  const at=typeof now==='number'?now:time(now),deadline=time(race?.deadline);
  const valid=meaningful&&validFinalTickets(out.tickets)
    &&(selection?.policy_revision!==HIT_FIRST_12_POLICY||out.tickets.length===FINAL_TICKET_BUDGET);
  gate('INPUTS','選抜に必要な評価',valid,valid?out.tickets.length+'点の順位付き候補を保存':'評価項目または買い目が不足');
  gate('FINAL','展示後の判断',stage==='FINAL'&&!replay,replay?'事後再構成はBUY対象外':stage==='FINAL'?'展示後の評価':'展示取得後に判断');
  gate('EXHIBITION','6艇の展示整合',complete,complete?'進入・ST・展示タイムの対応を確認':'展示の未取得または対応の不整合');
  gate('ENTRY_CONDITIONS','進入と公式条件の整合',entryEvidence?.fixed_entry_conflict!==true,
    entryEvidence?.fixed_entry_conflict===true?'進入固定の条件と展示進入が異なるため確認待ち':'確認した進入条件との矛盾なし');
  const before=validBaseline(baseline,race,typeof now==='number'?new Date(now).toISOString():now);
  gate('BASELINE','締切前の事前根拠',before,before?'同一レースの保存済み事前予想と比較':'有効な事前予想がない');
  gate('IDENTITY','出走選手の対応',before&&comparison?.entrant_changed!==true,before&&comparison?.entrant_changed!==true?'事前と展示後の選手対応が一致':'比較する選手対応を確認できない');
  const venue=selection?.venue_evidence?.status==='READY'&&selection?.venue_evidence?.snapshot_id;
  const roles=selection?.role_evidence||[],roleMap=new Map(roles.map(row=>[row.boat_number,row]));
  const venueComplete=!!venue&&out.tickets.length>0&&out.tickets.every(ticket=>{
    const [a,b,c]=ticket.split('-').map(Number);
    return roleMap.get(a)?.venue_first_used===true&&finite(roleMap.get(a)?.venue_first_rate)
      &&finite(roleMap.get(b)?.venue_second_rate)&&finite(roleMap.get(c)?.venue_third_rate);
  });
  gate('VENUE','場のコース別根拠',venueComplete,venueComplete?'保存済みの場別1・2・3着実績を限定的に参照':'場の資料が未取得または必要な着順別値が欠測');
  const caution=boats.some(boat=>boat.exhibition_flying||boat.exhibition_late||finite(boat.exhibition_st)&&boat.exhibition_st<0);
  gate('EXHIBITION_CAUTION','展示F/Lの注意',!caution,caution?'展示F/Lがあるため判断保留。本番のF/Lとは区別':'展示F/Lによる注意なし');
  const axis=selection?.head_boats?.length>0&&selection.head_boats.length<=FINAL_MAX_HEADS
    &&selection.qualified_head_count>0&&selection.qualified_head_count<=FINAL_MAX_HEADS&&selection.coverage_complete===true
    &&selection.covered_head_count===selection.qualified_head_count;
  gate('AXIS','1着候補の絞り込み',axis,axis?'本線・対抗の1着候補が3艇以内で、各候補の買い目を確保'
    :'有力な1着候補が4艇以上、または候補ごとの買い目を確保できない');
  const tight=selection?.nearby_candidate_count>0&&selection.nearby_candidate_count<=12;
  gate('CONCENTRATION','相手の絞り込み',tight,tight?'近い評価の組合せが12点以内':'12点を超える近接候補があり、点数追加では解決しない');
  const baselineHeads=baselineHeadEvidence(baseline);
  const newHeadEvidence=(selection?.head_boats||[]).filter(number=>!baselineHeads.heads.includes(number)).map(number=>{
    const role=roleMap.get(number),boat=boats.find(row=>row.boat_number===number);
    const support=stage==='FINAL'&&complete?(role?.reverse_support||[]).filter(row=>['EXHIBITION_START_EDGE','EXHIBITION_SPEED_EDGE'].includes(row.key)):[];
    const previous=baseline?.boats?.find(row=>row.boat_number===number);
    if(stage==='FINAL'&&complete&&comparison?.entrant_changed!==true&&boat&&previous
      &&typeof boat.registration_number==='string'&&/^\d{4}$/.test(boat.registration_number)
      &&boat.registration_number===previous.registration_number&&validBoat(previous.expected_course)&&validBoat(boat.observed_course)
      &&boat.observed_course<previous.expected_course){
      support.push({key:'EXHIBITION_COURSE_CHANGE',label:'事前の想定より内側へ展示進入が変化',
        course_before:previous.expected_course,course_after:boat.observed_course});
    }
    return {boat_number:number,head_score_gap:role?.head_score_gap??null,support,
      supported:role?.head_selected===true&&role?.head_qualified===true&&finite(role.head_score_gap)
        &&(role.head_score_gap<=FINAL_HEAD_SCORE_WINDOW||['SUJI_PAIR_SCORE','EMPIRICAL_TICKET_SCORE'].includes(role.head_qualification)
          &&finite(role.best_ticket_score_gap)&&role.best_ticket_score_gap<=FINAL_SELECTION_SCORE_WINDOW)&&support.length>=1};
  });
  const aligned=before&&baselineHeads.heads.length>0&&selection?.head_boats?.length>0
    &&newHeadEvidence.every(row=>row.supported);
  gate('PRE_COMPARISON','事前からの変化の裏付け',aligned,aligned?baselineHeads.basis==='SAVED_PRE_SCENARIOS_LEGACY_POLICY'
      ?'旧事前予想の保存展開も参照し、候補の継続または展示変化の根拠を確認':'事前の候補を維持、または展示変化の根拠を確認'
    :baselineHeads.basis==='INVALID_FINAL_SELECTION'?'事前の保存候補と1着軸の対応を確認できない':'事前の軸から変わった理由の裏付けが不足');
  Object.assign(gates[gates.length-1],{baseline_basis:baselineHeads.basis,baseline_head_boats:baselineHeads.heads,
    baseline_saved_head_boats:baselineHeads.saved_heads,baseline_comparison_head_boats:[...baselineHeads.heads],
    baseline_venue_basis:baselineHeads.venue_basis||null,baseline_scenario_heads:baselineHeads.scenario_heads||[],new_head_evidence:newHeadEvidence});
  const cutoff=at!==null&&deadline!==null&&at<deadline-60000&&!['finished','cancelled'].includes(race?.status);
  gate('CUTOFF','締切までの有効時間',cutoff,cutoff?'締切1分前より前':'締切またはレース終了',true);
  const quoteAt=time(odds?.captured_at),storedAt=time(odds?.created_date);
  const quoteValid=stage==='FINAL'&&!replay&&odds?.id&&odds.race_id===race?.id&&quoteAt!==null&&storedAt!==null
    &&quoteAt<=at&&storedAt<=at&&quoteAt<deadline-60000&&storedAt<deadline-60000&&at-quoteAt<300000;
  const quotes=quoteValid?Object.fromEntries(out.tickets.map(ticket=>{
    const raw=odds.odds_map?.[ticket],n=typeof raw==='number'?raw:typeof raw==='string'&&/^\d+(?:\.\d+)?$/.test(raw)?Number(raw):null;
    return [ticket,finite(n)&&n>=1&&n<=1000000?n:null];
  })):{};
  const allQuotes=!!quoteValid&&out.tickets.length>0&&Object.values(quotes).every(finite);
  const composite=allQuotes?1/Object.values(quotes).reduce((total,value)=>total+1/value,0):null;
  gate('ODDS','全点のオッズと鮮度',allQuotes,allQuotes?'同じ保存時点の全点オッズを確認':'全点の有効な5分以内のオッズが揃っていない');
  gate('COMPOSITE','組合せの合成オッズ',finite(composite)&&composite>1,finite(composite)?'払戻額をそろえる配分の参考倍率 '+composite.toFixed(2)+'倍':'合成オッズを計算できない',allQuotes&&composite<=1);
  if(allQuotes){
    out.odds=quotes;out.odds_snapshot_id=odds.id;out.odds_captured_at=odds.captured_at;out.price_checked=true;
    out.odds_fetched_at=odds.fetched_at||null;
    const known=[odds.available_at,odds.created_date].map(time).filter(v=>v!==null);
    out.odds_available_at=known.length?new Date(Math.max(...known)).toISOString():null;
    out.odds_race_id=odds.race_id;out.odds_stage=odds.stage||null;
    out.composite_odds=round(composite);out.valid_until=new Date(Math.min(deadline-60000,quoteAt+300000)).toISOString();
  }
  if(replay){out.status='REPLAY';out.tickets=[];out.reasons=['事後再構成は最終BUYの対象外です'];}
  else if(!valid||stage==='FINAL'&&!complete)out.status='WAIT';
  else if(stage!=='FINAL')out.status='WATCH';
  else if(gates.some(row=>row.status==='BLOCK'))out.status='SKIP';
  else if(gates.every(row=>row.passed))out.status='BUY';
  else out.status='WATCH';
  if(!out.reasons.length)out.reasons=out.status==='BUY'
    ?['事前・展示・場の根拠と選抜条件が一致した'+out.tickets.length+'点をBUYとして保存','モデルの比較順位による選抜です。的中確率や期待収益の校正値ではありません']
    :gates.filter(row=>!row.passed).map(row=>row.detail);
  if(selection){
    Object.assign(selection,{status:out.status,gate_checks:gates,odds:clone(out.odds),odds_snapshot_id:out.odds_snapshot_id||null,
      odds_captured_at:out.odds_captured_at||null,odds_fetched_at:out.odds_fetched_at||null,
      odds_available_at:out.odds_available_at||null,composite_odds:out.composite_odds??null,price_checked:out.price_checked,
      valid_until:out.valid_until,reasons:[...out.reasons]});
  }
  return out;
}
