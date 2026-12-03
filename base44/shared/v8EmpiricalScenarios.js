// Empirical course/finish/method evidence. Observed rates stay separate from
// the deliberately uncalibrated comparison index used to rank today's field.
import {validatedEmpiricalRacerHistory} from './v8EmpiricalHistory.js';
import {racerScenarioEvidence,roleAdjustedBoatScore} from './v8RacerParameters.js';
import {COURSE_FIRST_MODEL_REVISION,COURSE_FIRST_WEIGHT,QUALITY_WEIGHT,RECENT_FORM_PRIOR,
  summarizeRecentForm,courseFirstIndex,methodShares,methodEdgeAdjustment} from './v8CourseFirstModel.js';

export const EMPIRICAL_SCENARIO_REVISION='V8_EMPIRICAL_SCENARIOS_1';
export const EMPIRICAL_FINISH_PRIOR=20;
export const EMPIRICAL_METHOD_PRIOR=10;
const METHODS={ESCAPE:'逃げ',SASHI:'差し',MAKURI:'まくり',MAKURISASHI:'まくり差し'};
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const rate=value=>finite(value)&&value>=0&&value<=100?value:null;
const round=value=>finite(value)?Math.round(value*1000)/1000:null;
const clamp=value=>Math.max(0,Math.min(100,value));
const clone=value=>value==null?null:JSON.parse(JSON.stringify(value));
const time=value=>typeof value==='string'?Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)?value:value+'Z'):NaN;
const dateJst=value=>Number.isFinite(value)?new Date(value+9*3600000).toISOString().slice(0,10):null;
const courseOf=(boat,complete)=>complete?boat.observed_course:boat.expected_course;
const hash=value=>{let out=2166136261;for(const c of JSON.stringify(value)){out^=c.charCodeAt(0);out=Math.imul(out,16777619);}return (out>>>0).toString(16).padStart(8,'0');};

// Shares compare possible first-turn methods, not mutually exclusive calibrated
// race probabilities. Official six-method counts (including nuki/megumare) stay
// in the stored history. An incident is not fabricated as a first-turn route.
// 逃げ is a first-turn route of course 1 alone, decided by the entry course the
// boat actually takes: a boat that moves into course 1 (前付け) escapes from its
// entry course, never from its boat number, and courses 2-6 cannot escape.
// Every method evidence is tied to the course it was achieved from, so a 逃げ
// win from course 1 never becomes a 逃げ candidate for the same racer starting
// course 4.
const ESCAPE='ESCAPE';
export const methodsFor=(course,stats,venue,form)=>{
  const base=course===1?[ESCAPE]:course===2?['SASHI','MAKURI']:['SASHI','MAKURI','MAKURISASHI'];
  const recent=form?.winning_methods_by_course?.[String(course)]||null;
  const observed=Object.keys(METHODS).filter(method=>(stats?.winning_methods?.[METHODS[method]]||0)>0
    ||(rate(venue?.winning_methods?.[METHODS[method]])||0)>0||(recent?.[method]||0)>0);
  return [...new Set([...base,...observed])].filter(method=>method!==ESCAPE||course===1);
};

export function buildEmpiricalEvidence({race,entries=[],boats=[],stage,now,baseline=null,replay=false,complete=false,venueProfile=null}={}){
  const reuse=!!baseline?.id&&baseline.race_id===race?.id&&baseline.race_key===race?.race_key
    &&baseline.race_date===race?.race_date&&['PRE','DAY_BEFORE'].includes(baseline.stage)&&baseline.record_mode!=='REPLAY'
    &&time(baseline.generated_at)<=time(baseline.created_date)
    &&[time(baseline.generated_at),time(baseline.created_date)].every(at=>dateJst(at+(baseline.stage==='DAY_BEFORE'?86400000:0))===race.race_date)
    &&[time(baseline.generated_at),time(baseline.created_date)].every(at=>Number.isFinite(at)&&at<=time(now)&&at<time(race?.deadline)-60000);
  const rows=boats.map(boat=>{
    const entry=entries.find(row=>Number(row.boat_number)===boat.boat_number);
    const previous=reuse&&stage==='FINAL'&&!replay&&baseline?.empirical_evidence?.revision===EMPIRICAL_SCENARIO_REVISION
      ?baseline.empirical_evidence.boats?.find(row=>row.boat_number===boat.boat_number&&row.registration_number===boat.registration_number):null;
    const options={registrationNumber:boat.registration_number,race,asOf:now};
    const prior=previous?validatedEmpiricalRacerHistory(previous.history,{...options,asOf:baseline.generated_at}):null;
    const current=validatedEmpiricalRacerHistory(replay?null:entry?.v8_frame_tendencies,options);
    // A genuinely observed PRE history is frozen; an empty PRE can gain newly
    // collected evidence, explicitly recorded as a non-exhibition change.
    const accepted=prior?.status==='READY'?prior:current;
    const course=courseOf(boat,complete),stats=accepted.courses?.[String(course)];
    const n=stats?.sample_size||0,p=boat.racer_parameters;
    const official=rate(p?.adjusted?.first_rate);
    const population=official===null?rate(p?.prior?.first_rate):null;
    const reference=official??population;
    const recentAlreadyUsed=boat.recent_lane_scoring?.used_features?.includes('RECENT_FINISH_FREQUENCY')===true;
    const observed=rate(stats?.first_rate),weight=recentAlreadyUsed?0:n/(n+EMPIRICAL_FINISH_PRIOR);
    // Recent counts are blended, not pooled with potentially overlapping term
    // totals. No individual rate is invented from a generic quality score.
    const first=reference!==null&&observed!==null?reference*(1-weight)+observed*weight
      :reference??(!recentAlreadyUsed&&n>=8?observed:null);
    // The previous model in the comparison record keeps the earlier correction
    // (national prior, strength 20) on the same inputs.
    const previousOfficial=rate(p?.adjusted_previous?.first_rate);
    const previousReference=previousOfficial??rate(p?.national_prior?.first_rate);
    const firstPrevious=previousReference!==null&&observed!==null?previousReference*(1-weight)+observed*weight
      :previousReference??(!recentAlreadyUsed&&n>=8?observed:null);
    const firstBasis=reference!==null?(official!==null?'OFFICIAL_RACER_COURSE':'OFFICIAL_COURSE_POPULATION')+(n&&!recentAlreadyUsed?'_AND_RECENT':'')
      :!recentAlreadyUsed&&n>=8?'RECENT_RACER_COURSE':'UNAVAILABLE';
    // Course-specific first-place emphasis, blended with the last-ten form.
    const venueCourse=venueProfile?.courses?.[String(course)]||null;
    const local=accepted.records.filter(row=>row.venue_code===String(race.venue_code).padStart(2,'0')&&row.actual_course===course);
    const localWins=local.filter(row=>row.finish===1).length;
    const recentForm=summarizeRecentForm(accepted.records);
    // Last-ten starting evidence is already applied to the quality score.
    const lane=boat.recent_lane_scoring||{};
    const recentStart={avg_st:finite(lane.recent_avg_st)?lane.recent_avg_st:null,
      avg_start_order:finite(lane.recent_avg_start_order)?lane.recent_avg_start_order:null,
      sample_size:lane.finish_sample_size||0};
    const recentFormWithStart={...recentForm,start:recentStart};
    const formWeight=recentAlreadyUsed?0:(recentForm.sample_size?recentForm.sample_size/(recentForm.sample_size+RECENT_FORM_PRIOR):0);
    const courseFirst=courseFirstIndex({adjustedFirstRate:official,rawFirstRate:rate(p?.raw?.first_rate),
      venueCourseFirstRate:rate(venueCourse?.first_rate),recentForm,recentFormWeight:formWeight});
    const previousScore=finite(boat.score_previous)?boat.score_previous:boat.score;
    const currentHead=finite(previousScore)?round(firstPrevious===null?previousScore:previousScore*.6+firstPrevious*.4):null;
    // The course-finish term is removed from quality first, so the course
    // first-place rate enters the head score exactly once (no inside double count).
    const quality=finite(boat.quality_without_course_finish)?boat.quality_without_course_finish:boat.score;
    const headScore=courseFirst.score===null?currentHead
      :finite(quality)?round(clamp(quality*(1-COURSE_FIRST_WEIGHT)+courseFirst.score*COURSE_FIRST_WEIGHT)):courseFirst.score;
    const methods=methodsFor(course,stats,venueCourse,recentForm);
    const shares=methodShares({stats,venueCourse,methods});
    const roles={};
    for(const [position,key] of [[2,'second_rate'],[3,'third_rate']]){
      const long=rate(p?.adjusted?.[key])??rate(p?.prior?.[key]),recent=rate(stats?.[key]);
      // This supplies only the recent delta; the official long-term role score
      // is already applied by roleAdjustedBoatScore in the ticket scorer.
      roles[position]=long!==null&&recent!==null?(recent-long)*weight*.15:0;
    }
    const history={revision:accepted.revision,source:'V8PatternEvidence',registration_number:boat.registration_number,
      records:clone(accepted.records)};
    return {boat_number:boat.boat_number,registration_number:boat.registration_number,course,
      status:accepted.status,history,source_ids:[...accepted.source_ids],
      source_basis:prior?.status==='READY'?'BASELINE_SNAPSHOT':current.status==='READY'?'CURRENT_SNAPSHOT':'UNAVAILABLE',
      selected_course_stats:clone(stats),course_sample_size:n,course_first_rate:round(first),course_first_rate_basis:firstBasis,
      recent_course_first_rate:observed,official_course_first_rate:rate(p?.raw?.first_rate),official_course_adjusted_first_rate:official,official_course_sample_size:p?.sample_size||0,
      course_prior_source:p?.course_prior_source??null,course_prior_strength:p?.prior_strength??null,
      official_course_adjusted_first_rate_previous:previousOfficial,
      recent_weight:round(weight),recent_finish_source:recentAlreadyUsed?'WAKU10':weight>0?'VERIFIED_COURSE_HISTORY':'NONE',role_adjustments:roles,
      head_score:headScore,current_model_head_score:currentHead,
      head_score_components:{quality_weight:courseFirst.score===null?1:QUALITY_WEIGHT,
        course_first_weight:courseFirst.score===null?0:COURSE_FIRST_WEIGHT,model_revision:COURSE_FIRST_MODEL_REVISION},
      course_first_evidence:{revision:COURSE_FIRST_MODEL_REVISION,course,local_starts:local.length,local_wins:localWins,
        official_first_rate_before:courseFirst.before,official_first_rate_after:courseFirst.after,
        dataset_adjusted_first_rate:official,
        official_sample_size:p?.sample_size||0,reliability:finite(p?.reliability)?p.reliability:null,
        venue_course_first_rate:rate(venueCourse?.first_rate),course_first_edge:courseFirst.edge,
        course_first_score:courseFirst.score,course_first_basis:courseFirst.basis,
        course_first_used:courseFirst.score!==null,
        recent_form_weight:round(formWeight),head_score_before:currentHead,head_score_after:headScore},
      recent_form:clone(recentFormWithStart),method_shares:shares,
      latest_source_at:accepted.records.map(row=>row.available_at).sort().at(-1)||null};
  });
  const sourceKey=hash(rows.map(row=>[row.boat_number,row.registration_number,row.source_ids,row.history.records]));
  const ready=rows.filter(row=>row.status==='READY').length;
  return {revision:EMPIRICAL_SCENARIO_REVISION,status:ready===6?'READY':ready?'PARTIAL':'UNAVAILABLE',
    as_of:now,source_key:sourceKey,course_basis:complete?'EXHIBITION_CONFIRMED':'EXPECTED',
    history_changed:!!baseline&&sourceKey!==baseline.empirical_evidence?.source_key,
    course_first_model_revision:COURSE_FIRST_MODEL_REVISION,
    score_type:'UNCALIBRATED_COMPARISON_SCORE',probability_calibrated:false,
    finish_prior_strength:EMPIRICAL_FINISH_PRIOR,method_prior_strength:EMPIRICAL_METHOD_PRIOR,
    note:'出走時点までに確認できたコース別実績で比較。少数履歴は補正し、未取得と0件を区別します。',boats:rows};
}

export function attachEmpiricalBoatEvidence(boats,evidence){
  return boats.map(boat=>{
    const row=evidence.boats.find(item=>item.boat_number===boat.boat_number);
    return {...boat,empirical_parameters:row?{revision:evidence.revision,course:row.course,
      sample_size:row.course_sample_size,role_adjustments:clone(row.role_adjustments),
      head_score:row.head_score,source_ids:[...row.source_ids]}:null,
      course_first_evidence:row?clone(row.course_first_evidence):null,
      recent_form:row?clone(row.recent_form):null};
  });
}

export function buildEmpiricalScenarios({boats=[],evidence,venueProfile=null,complete=false}={}){
  const out=[];
  for(const boat of boats.filter(row=>row.active!==false&&finite(row.score))){
    const data=evidence?.boats?.find(row=>row.boat_number===boat.boat_number);
    if(!data||!finite(data.head_score))continue;
    const course=courseOf(boat,complete),stats=data.selected_course_stats,venue=venueProfile?.courses?.[String(course)];
    const ownWins=stats?.known_method_wins||0,methods=methodsFor(course,stats,venue,data.recent_form);
    const shares=methodShares({stats,venueCourse:venue,methods});
    const weights=methods.map(method=>{
      const count=stats?.winning_methods?.[METHODS[method]]||0,prior=rate(venue?.winning_methods?.[METHODS[method]]);
      // A neutral ranking reference is not exposed as an observed frequency.
      const reference=prior===null?1/methods.length:prior/100;
      return {method,count,prior,reference,weight:(count+EMPIRICAL_METHOD_PRIOR*reference)/(ownWins+EMPIRICAL_METHOD_PRIOR)};
    });
    const maximum=Math.max(...weights.map(row=>row.weight));
    const currentHead=finite(data.current_model_head_score)?data.current_model_head_score:data.head_score;
    for(const {method,count,prior,reference,weight} of weights){
      const methodBasis=ownWins?(prior===null?'RACER_HISTORY':'RACER_AND_VENUE_HISTORY'):prior===null?'UNAVAILABLE':'VENUE_HISTORY';
      // Previous rule, kept only to reproduce the earlier model on the same
      // inputs: this boat's method weight relative to its strongest method.
      const adjustment=(weight-maximum)*15;
      // Improved rule: how far this boat's observed winning-method share sits
      // above the share already expected at this course. It is what ranks the
      // improved scenarios, so a real method tendency changes the order, while
      // the venue's own method mix is not counted a second time.
      // The reference is compared at the same precision as the stored share, so
      // an even split is exactly neutral instead of a rounding artefact.
      const shareAdjustment=methodEdgeAdjustment({share:shares[method],reference:round(reference)});
      const empirical={revision:EMPIRICAL_SCENARIO_REVISION,course,head_score:data.head_score,
        course_sample_size:data.course_sample_size,course_first_rate:data.course_first_rate,
        course_first_rate_basis:data.course_first_rate_basis,recent_course_first_rate:data.recent_course_first_rate,
        official_course_sample_size:data.official_course_sample_size,official_course_first_rate:data.official_course_first_rate,
        own_method_wins:count,own_known_method_wins:ownWins,method_sample_size:ownWins,
        method_rate:ownWins?round(count/ownWins*100):null,venue_method_rate:prior,
        joint_method_rate:stats?.method_joint_rates?.[METHODS[method]]??null,joint_method_sample_size:stats?.method_known_races||0,
        method_basis:methodBasis,method_score_adjustment:shareAdjustment,method_prior_strength:EMPIRICAL_METHOD_PRIOR,
        method_share:round(shares[method]),method_share_adjustment:shareAdjustment,current_method_score_adjustment:round(adjustment),
        course_first_score:data.course_first_evidence?.course_first_score??null,
        course_first_edge:data.course_first_evidence?.course_first_edge??null,
        official_course_first_rate_before:data.course_first_evidence?.official_first_rate_before??null,
        official_course_first_rate_after:data.course_first_evidence?.official_first_rate_after??null,
        recent_form_sample_size:data.recent_form?.sample_size??0,
        recent_same_course_method_wins:data.recent_form?.winning_methods_by_course?.[String(course)]?.[method]??null,
        head_score_before:round(currentHead),head_score_after:data.head_score,
        model_revision:COURSE_FIRST_MODEL_REVISION,
        course_first_used:data.course_first_evidence?.course_first_used===true,
        course_prior_source:data.course_prior_source??null,course_prior_strength:data.course_prior_strength??null,
        source_ids:[...data.source_ids],probability_calibrated:false};
      const courseText=data.course_sample_size?`直近の同コース${data.course_sample_size}走で1着${stats.first_count}回`
        :data.official_course_sample_size?`公式の同コース${data.official_course_sample_size}走の成績を参照`:'選手の同コース履歴は不足';
      const methodText=ownWins?`確認できた同コース${ownWins}勝のうち${METHODS[method]}${count}回`
        :prior!==null?'本人の決まり手履歴が不足するため場の同コース実績を参照':'決まり手の実績は未取得のため勝ち方の優劣は保留';
      const followers=boats.filter(row=>row.active!==false&&row.boat_number!==boat.boat_number)
        .sort((a,b)=>roleAdjustedBoatScore(b,2)-roleAdjustedBoatScore(a,2)||a.boat_number-b.boat_number).slice(0,3).map(row=>row.boat_number);
      out.push({key:boat.boat_number+'_'+method,label:boat.boat_number+'号艇 '+METHODS[method],leader:boat.boat_number,method,
        score:round(clamp(data.head_score+shareAdjustment)),current_model_score:round(clamp(currentHead+adjustment)),
        score_type:'UNCALIBRATED_SCENARIO_SCORE',
        reason:`${boat.boat_number}号艇・${complete?'展示':'想定'}${course}コース。${courseText}。${methodText}。`,
        racer_evidence:racerScenarioEvidence(boat),empirical_evidence:empirical,beneficiaries:followers,
        checkpoints:[`想定${boat.expected_course}コースと展示進入を照合する`,
          `${boat.boat_number}号艇の展示タイムと周辺艇との差を確認する`,
          `${boat.boat_number}号艇の展示ST・F/Lを確認し、本番STとは区別する`]});
    }
  }
  return out.sort((a,b)=>b.score-a.score||a.key.localeCompare(b.key));
}