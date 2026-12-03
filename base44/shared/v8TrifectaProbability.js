// A coherent joint distribution from a course-rate anchor and a mixture of
// all supported winning methods. Raw course percentages are not exponentiated
// as quality points. Every output remains uncalibrated until held-out validation.
import {roleAdjustedBoatScore} from './v8RacerParameters.js';
import {rankScenarioTicketCandidates,SCENARIO_TICKET_REVISION} from './v8ScenarioTickets.js';
import {COURSE_FIRST_WEIGHT,QUALITY_WEIGHT} from './v8CourseFirstModel.js';
import {applyJointCalibration} from './v8JointCalibration.js';

export const TRIFECTA_PROBABILITY_REVISION='V8_TRIFECTA_PROB_4_JOINT';
export const PROBABILITY_FEATURE_REVISION='V8_MEET_FORM_1|'+SCENARIO_TICKET_REVISION;
export const HEAD_BASELINE_REVISION='V8_PLACEMENT_BASELINE_2';
export const HEAD_TEMPERATURE=7;
export const ROLE_TEMPERATURE=10;
const METHOD_TEXT={ESCAPE:'逃げ',SASHI:'差し',MAKURI:'まくり',MAKURISASHI:'まくり差し'};
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const rate=value=>finite(value)&&value>=0&&value<=100?value:null;
const share=value=>finite(value)&&value>=0&&value<=1?value:null;
const boatNumber=n=>Number.isInteger(n)&&n>=1&&n<=6;
const legal=t=>typeof t==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(t)&&new Set(t.split('-')).size===3;
const activeBoats=boats=>(Array.isArray(boats)?boats:[]).filter(b=>b&&b.active!==false&&!b.is_absent&&!b.is_scratched);
const softmax=(rows,t)=>{
  if(!rows.length||!finite(t)||t<=0||rows.some(r=>!finite(r.value)))return new Map();
  const maximum=Math.max(...rows.map(r=>r.value));
  const weights=rows.map(r=>[r.key,Math.exp((r.value-maximum)/t)]);
  const sum=weights.reduce((n,r)=>n+r[1],0);
  return new Map(weights.map(r=>[r[0],r[1]/sum]));
};
const normalizeLogWeights=rows=>{
  if(rows.some(r=>!finite(r.value)&&r.value!==-Infinity))return null;
  const supported=rows.filter(r=>finite(r.value));
  if(!supported.length)return null;
  const maximum=Math.max(...supported.map(r=>r.value));
  const values=rows.map(r=>[r.key,r.value===-Infinity?0:Math.exp(r.value-maximum)]);
  const total=values.reduce((sum,[,v])=>sum+v,0);
  return total>0?new Map(values.map(([key,v])=>[key,v/total])):null;
};
const courseOf=(boat,stage,complete)=>stage==='FINAL'&&complete?boat.observed_course:boat.expected_course;

function courseRatePrior(boat,own,venueProfile,stage,complete,count){
  const evidence=boat.course_first_evidence||{},p=boat.racer_parameters||{};
  const scenarioRates=own.map(s=>rate(s.empirical_evidence?.course_first_score)).filter(v=>v!==null);
  const course=courseOf(boat,stage,complete);
  const candidates=[
    [evidence.course_first_score,'ADJUSTED_COURSE_FIRST_RATE'],
    [evidence.official_first_rate_after,'ADJUSTED_COURSE_FIRST_RATE'],
    [scenarioRates[0],'SCENARIO_ADJUSTED_COURSE_FIRST_RATE'],
    [p.adjusted?.first_rate,'RACER_ADJUSTED_COURSE_FIRST_RATE'],
    [venueProfile?.courses?.[String(course)]?.first_rate,'VENUE_COURSE_PRIOR_FALLBACK'],
    [evidence.venue_course_first_rate,'VENUE_COURSE_PRIOR_FALLBACK'],
    [p.prior?.first_rate,p.course_prior_source==='VENUE_COURSE'?'VENUE_COURSE_PRIOR_FALLBACK':'COURSE_PRIOR_FALLBACK'],
    [p.national_prior?.first_rate,'NATIONAL_COURSE_PRIOR_FALLBACK'],
  ];
  for(const [value,source] of candidates){
    const n=rate(value);
    if(n===null)continue;
    const starts=evidence.local_starts,wins=evidence.local_wins;
    if(Number.isInteger(starts)&&starts>0&&Number.isInteger(wins)&&wins>=0&&wins<=starts){
      const local=(16*n+100*wins)/(16+starts);
      return {rate:local,weight:local/100,source:'RACER_SAME_VENUE_ACTUAL_COURSE',missing:false};
    }
    return {rate:n,weight:n/100,source,missing:false};
  }
  // A missing rate is not a zero. The neutral prior is explicitly a fallback,
  // not an observed rate, and does not include an inside-course bonus.
  return {rate:null,weight:1/count,source:'UNIFORM_MISSING_COURSE_RATE_PRIOR',missing:true};
}

function methodMixture(boat,own,venueProfile,stage,complete){
  if(!own.length)return {basis:'ROLE_DATA_FALLBACK',fallback:true,reasons:['NO_USABLE_METHOD_SCENARIO'],
    components:[{scenario:null,scenario_key:null,method:null,weight:1,weight_source:'ROLE_DATA_FALLBACK'}]};
  const course=courseOf(boat,stage,complete);
  const candidates=own.map(s=>{
    const e=s.empirical_evidence||{};
    // The empirical layer stores an even split when both histories are absent.
    // Keep that missing-data fallback explicit instead of relabelling it as a
    // measured method share merely because its numeric value was saved.
    let value=e.method_basis==='UNAVAILABLE'?null:share(e.method_share),source=e.method_basis==='VENUE_HISTORY'?'STORED_VENUE_METHOD_SHARE'
      :e.method_basis==='RACER_HISTORY'?'STORED_RACER_METHOD_SHARE'
      :e.method_basis==='RACER_AND_VENUE_HISTORY'?'STORED_RACER_AND_VENUE_METHOD_SHARE':'STORED_METHOD_SHARE';
    if(value===null){
      const prior=rate(e.venue_method_rate)??rate(venueProfile?.courses?.[String(course)]?.winning_methods?.[METHOD_TEXT[s.method]]);
      if(prior!==null){value=prior/100;source='VENUE_METHOD_SHARE';}
    }
    return {scenario:s,scenario_key:s.key,method:s.method,raw_weight:value,weight_source:source};
  });
  const completeShares=candidates.every(row=>row.raw_weight!==null);
  const total=completeShares?candidates.reduce((sum,row)=>sum+row.raw_weight,0):0;
  const fallback=!completeShares||!(total>0);
  return {basis:'NORMALIZED_METHOD_MIXTURE',fallback,
    reasons:fallback?[completeShares?'ALL_MODELED_METHOD_SHARES_ZERO':'METHOD_SHARES_INCOMPLETE']:[],
    components:candidates.map(row=>({...row,weight:fallback?1/candidates.length:row.raw_weight/total,
      weight_source:fallback?'UNIFORM_MISSING_METHOD_SHARE':row.weight_source}))};
}

function nonCourseScore(boat,component,prior,{beforePlacement=false}={}){
  const scenario=component.scenario,e=scenario?.empirical_evidence||{};
  const liveScore=scenario?.score;
  const beforePlacementScore=finite(scenario?.score_before_placement)?scenario.score_before_placement
    :finite(liveScore)?liveScore-(finite(scenario?.placement_adjustment)?scenario.placement_adjustment:0):null;
  const placementAdjustment=beforePlacement?0:finite(liveScore)&&finite(beforePlacementScore)?liveScore-beforePlacementScore:0;
  const weather=scenario?.weather_evidence;
  const weatherAdjustment=finite(weather?.score_before)&&finite(weather?.score_after)?weather.score_after-weather.score_before
    :finite(weather?.score_adjustment)?weather.score_adjustment:0;
  // The legacy scenario route can blend the venue first rate AFTER its course
  // term when racer data is missing or a venue row is incomplete. Strip that
  // whole measured venue step before extracting the non-course residual; it
  // must not re-enter the exponent through the old scenario score. Subtracting
  // the step (rather than replacing the whole score with generic quality)
  // preserves recent-form and any other non-course residuals already present.
  const rawBeforeVenue=scenario?.score_without_venue;
  const venueAdjustment=finite(rawBeforeVenue)&&finite(weather?.score_before)?weather.score_before-rawBeforeVenue
    :finite(rawBeforeVenue)&&finite(beforePlacementScore)?beforePlacementScore-weatherAdjustment-rawBeforeVenue
    :finite(scenario?.venue_adjustment)?scenario.venue_adjustment:0;
  const finalScore=beforePlacement?beforePlacementScore:liveScore;
  const score=finite(finalScore)?finalScore-venueAdjustment:null;
  const methodAdjustment=finite(e.method_score_adjustment)?e.method_score_adjustment
    :finite(e.method_share_adjustment)?e.method_share_adjustment:0;
  const audit={removed_venue_score:venueAdjustment,weather_score_adjustment:weatherAdjustment,
    placement_score_adjustment:placementAdjustment};
  // Remove the exact course term that was embedded in the source scenario,
  // not a fallback prior that the older scorer never used.
  const embedded=rate(e.course_first_score)??rate(boat.course_first_evidence?.course_first_score);
  if(finite(score)&&embedded!==null){
    return {...audit,score:score-COURSE_FIRST_WEIGHT*embedded-methodAdjustment,
      basis:'SCENARIO_MINUS_EMBEDDED_COURSE_AND_METHOD_TERMS',embedded_course_rate:embedded,
      removed_course_score:COURSE_FIRST_WEIGHT*embedded,removed_method_score:methodAdjustment};
  }
  if(finite(boat.quality_without_course_finish)){
    const delta=finite(score)&&finite(e.head_score)?score-e.head_score-methodAdjustment:weatherAdjustment+placementAdjustment;
    return {...audit,score:QUALITY_WEIGHT*boat.quality_without_course_finish+delta,
      basis:'NON_COURSE_QUALITY_WITH_SCENARIO_RESIDUAL',embedded_course_rate:null,
      removed_course_score:0,removed_method_score:methodAdjustment};
  }
  if(!prior.missing){
    // With a known rate but no separable quality, use that rate alone rather
    // than adding an opaque boat score which may already include the course.
    return {...audit,score:weatherAdjustment+placementAdjustment,basis:'COURSE_RATE_ONLY_NON_COURSE_QUALITY_UNAVAILABLE',embedded_course_rate:null,
      removed_course_score:0,removed_method_score:methodAdjustment};
  }
  return {...audit,score:finite(score)?score-methodAdjustment:boat.score,
    basis:'UNIFORM_PRIOR_WITH_UNSEPARATED_SCORE_FALLBACK',embedded_course_rate:null,
    removed_course_score:0,removed_method_score:methodAdjustment};
}

function headModel({active,scenarios,stage,exhibitionComplete,venueProfile,headTemperature,beforePlacement=false}){
  const validRows=[];const rejected=[];const seen=new Set();
  for(const s of Array.isArray(scenarios)?scenarios:[]){
    if(!s||!finite(s.score)||!boatNumber(s.leader)||!Object.hasOwn(METHOD_TEXT,s.method)
      ||s.key!==`${s.leader}_${s.method}`){rejected.push(s?.key||null);continue;}
    const boat=active.find(b=>b.boat_number===s.leader);
    if(!boat||(s.method==='ESCAPE'&&courseOf(boat,stage,exhibitionComplete)!==1)){rejected.push(s.key);continue;}
    if(seen.has(s.key))return {reason:'DUPLICATE_SCENARIO_KEY'};
    seen.add(s.key);validRows.push(s);
  }
  for(const boat of active){
    const declared=[rate(boat.course_first_evidence?.course_first_score),
      ...validRows.filter(s=>s.leader===boat.boat_number).map(s=>rate(s.empirical_evidence?.course_first_score))]
      .filter(n=>n!==null);
    if(declared.length&&Math.max(...declared)-Math.min(...declared)>0.001001)return {reason:'HEAD_COURSE_RATE_CONFLICT'};
  }
  const rows=active.map(boat=>{
    const own=validRows.filter(s=>s.leader===boat.boat_number);
    const prior=courseRatePrior(boat,own,venueProfile,stage,exhibitionComplete,active.length);
    const mixture=methodMixture(boat,own,venueProfile,stage,exhibitionComplete);
    const components=mixture.components.map(c=>({...c,non_course:nonCourseScore(boat,c,prior,{beforePlacement})}));
    const nonCourse=components.reduce((sum,c)=>sum+c.weight*c.non_course.score,0)
      +(boat.meet_form?.score_adjustment||0)+(boat.pre_race_adjustment||0);
    return {boat,prior,mixture:{...mixture,components},non_course_score:nonCourse,
      log_weight:prior.weight===0?-Infinity:Math.log(prior.weight)+nonCourse/headTemperature};
  });
  const probabilities=normalizeLogWeights(rows.map(row=>({key:row.boat.boat_number,value:row.log_weight})));
  return probabilities?{rows,probabilities,rejected}: {reason:'ALL_HEAD_PRIORS_ZERO'};
}

export function buildScenarioHeadBaseline({boats=[],scenarios=[],stage='PRE',exhibitionComplete=false,venueProfile=null}={}){
  const active=activeBoats(boats);
  if(active.length<3||active.some(b=>!boatNumber(b.boat_number)||!finite(b.score))
    ||new Set(active.map(b=>b.boat_number)).size!==active.length)return null;
  const model=headModel({active,scenarios,stage,exhibitionComplete,venueProfile,headTemperature:HEAD_TEMPERATURE,beforePlacement:true});
  if(model.reason)return null;
  return {revision:HEAD_BASELINE_REVISION,head_basis:'COURSE_RATE_ANCHOR_AND_NON_COURSE_RESIDUAL',
    head:model.rows.map(row=>({boat_number:row.boat.boat_number,probability:model.probabilities.get(row.boat.boat_number),
      course_rate:row.prior.rate,prior_source:row.prior.source,non_course_score:row.non_course_score}))};
}

export function buildTrifectaProbability({boats=[],scenarios=[],placement=null,stage,exhibitionComplete=false,
  headTemperature=HEAD_TEMPERATURE,roleTemperature=ROLE_TEMPERATURE,calibration=null,
  researchTickets=[],venueSujiProfile=null,venueProfile=null,asOf=null}={}){
  const active=activeBoats(boats).sort((a,b)=>a.boat_number-b.boat_number);
  const empty={revision:TRIFECTA_PROBABILITY_REVISION,feature_revision:PROBABILITY_FEATURE_REVISION,
    status:'UNAVAILABLE',stage:stage||null,exhibition_complete:exhibitionComplete===true,
    head_temperature:headTemperature,role_temperature:roleTemperature,
    calibration:'UNCALIBRATED',probability_calibrated:false,calibration_scope:null,
    score_type:'RESEARCH_CONDITIONAL_PROBABILITY',boats:[],head:[],combinations:[],checks:null,
    placement_revision:placement?.revision||null,head_basis:null,conditional_basis:null,given_used:false,
    note:'コース率を基準に非コース要因と複数の勝ち方を比較する研究確率。共同校正の検証前は期待値BUYには使用しません。'};
  if(active.length<3||active.length>6)return {...empty,reason:'ACTIVE_BOAT_COUNT'};
  if(active.some(b=>!boatNumber(b.boat_number)||!finite(b.score))
    ||new Set(active.map(b=>b.boat_number)).size!==active.length)return {...empty,reason:'ACTIVE_BOAT_DATA_INVALID'};
  if(!finite(headTemperature)||headTemperature<=0||!finite(roleTemperature)||roleTemperature<=0)
    return {...empty,reason:'TEMPERATURE_INVALID'};
  const heads=headModel({active,scenarios,stage,exhibitionComplete,venueProfile,headTemperature});
  if(heads.reason)return {...empty,reason:heads.reason};
  const combinations=[],head=[],conditionalEvidence=[],ticketEvidence={};
  for(const own of heads.rows){
    const first=own.boat,followers=active.filter(b=>b.boat_number!==first.boat_number);
    const pairs=[];
    for(const second of followers)for(const third of followers)if(second.boat_number!==third.boat_number)
      pairs.push({ticket:[first.boat_number,second.boat_number,third.boat_number].join('-'),
        form:.62*(second.meet_form?.score_adjustment||0)+.38*(third.meet_form?.score_adjustment||0),
        fallback:roleAdjustedBoatScore(second,2)*.62+roleAdjustedBoatScore(third,3)*.38});
    const methodModels=[];
    for(const c of own.mixture.components){
      const full=c.scenario?rankScenarioTicketCandidates({scenario:c.scenario,boats:active,stage,exhibitionComplete,
        venueSujiProfile,venueProfile}):[];
      const scores=new Map(full.filter(r=>legal(r.ticket)&&finite(r.conditional_score??r.score))
        .map(r=>[r.ticket,r.conditional_score??r.score]));
      const values=pairs.map(pair=>({key:pair.ticket,value:(scores.get(pair.ticket)??pair.fallback)+pair.form}));
      if(values.some(v=>!finite(v.value)))return {...empty,reason:'FOLLOWER_DATA_INVALID'};
      methodModels.push({...c,probabilities:softmax(values,roleTemperature),
        conditional_basis:pairs.every(pair=>scores.has(pair.ticket))?'SCENARIO_TICKET_RANKINGS':'ROLE_DATA_FALLBACK'});
    }
    const pHead=heads.probabilities.get(first.boat_number);
    for(const pair of pairs){
      const components=methodModels.map(c=>({scenario_key:c.scenario_key,method:c.method,method_weight:c.weight,
        weight_source:c.weight_source,conditional_probability:c.probabilities.get(pair.ticket),
        weighted_conditional_probability:c.weight*c.probabilities.get(pair.ticket),conditional_basis:c.conditional_basis}));
      const conditional=components.reduce((sum,c)=>sum+c.weighted_conditional_probability,0);
      const representative=[...components].sort((a,b)=>b.weighted_conditional_probability-a.weighted_conditional_probability
        ||String(a.scenario_key).localeCompare(String(b.scenario_key)))[0];
      combinations.push({ticket:pair.ticket,probability:pHead*conditional});
      ticketEvidence[pair.ticket]={basis:'RAW_CONDITIONAL_METHOD_MIXTURE',probability_basis:'BEFORE_JOINT_CALIBRATION',
        head_boat:first.boat_number,conditional_probability:conditional,components,
        representative_scenario_key:representative?.scenario_key||null,representative_method:representative?.method||null};
    }
    const allScored=methodModels.every(c=>c.conditional_basis==='SCENARIO_TICKET_RANKINGS');
    const representative=[...methodModels].sort((a,b)=>b.weight-a.weight||String(a.scenario_key).localeCompare(String(b.scenario_key)))[0];
    head.push({boat_number:first.boat_number,probability:pHead,marginal:pHead,
      head_basis:'COURSE_RATE_ANCHOR_AND_NON_COURSE_RESIDUAL',course_rate:own.prior.rate,
      course_prior_weight:own.prior.weight,prior_source:own.prior.source,non_course_score:own.non_course_score,
      method_term_removed:true});
    conditionalEvidence.push({boat_number:first.boat_number,basis:allScored?'SCENARIO_METHOD_MIXTURE':'MIXTURE_WITH_ROLE_DATA_FALLBACK',
      combination_count:pairs.length,scenario_key:representative?.scenario_key||null,method:representative?.method||null,
      representative_only:true,method_weight_basis:own.mixture.basis,method_weight_fallback:own.mixture.fallback,
      reasons:own.mixture.reasons,method_components:methodModels.map(c=>({scenario_key:c.scenario_key,method:c.method,
        weight:c.weight,weight_source:c.weight_source,conditional_basis:c.conditional_basis,
        non_course_score:c.non_course.score,non_course_basis:c.non_course.basis,
        removed_course_score:c.non_course.removed_course_score,removed_method_score:c.non_course.removed_method_score,
        removed_venue_score:c.non_course.removed_venue_score,weather_score_adjustment:c.non_course.weather_score_adjustment,
        placement_score_adjustment:c.non_course.placement_score_adjustment}))});
  }
  combinations.sort((a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket));
  head.sort((a,b)=>b.probability-a.probability||a.boat_number-b.boat_number);
  let model={...empty,status:'READY',boats:active.map(b=>({boat_number:b.boat_number,score:b.score})),
    head,combinations,base_head:head.map(r=>({...r})),base_combinations:combinations.map(r=>({...r})),
    head_basis:'COURSE_RATE_ANCHOR_AND_NON_COURSE_RESIDUAL',
    conditional_basis:conditionalEvidence.every(c=>c.basis==='SCENARIO_METHOD_MIXTURE')
      ?'SCENARIO_METHOD_MIXTURE':'METHOD_MIXTURE_WITH_ROLE_DATA_FALLBACK',
    conditional_evidence:conditionalEvidence,ticket_method_evidence:ticketEvidence,
    head_evidence:head.map(({probability,marginal,...row})=>({...row,raw_probability:probability})),
    head_prior_complete:heads.rows.every(r=>!r.prior.missing),head_prior_fallbacks:heads.rows.filter(r=>r.prior.missing).map(r=>r.boat.boat_number),
    rejected_scenario_keys:heads.rejected,given_used:true,active_boat_numbers:active.map(b=>b.boat_number)};
  const check=validateTrifectaDistribution(model);
  if(!check.ok)return {...model,status:'INVALID',reason:check.reason,checks:check};
  if(calibration){
    const applied=applyJointCalibration(model,calibration,{asOf,stage,modelRevision:TRIFECTA_PROBABILITY_REVISION});
    if(applied?.ok&&applied.model)model={...model,...applied.model};
    else model.calibration_rejection=applied?.reasons||[applied?.reason||'JOINT_CALIBRATION_UNUSABLE'];
  }
  const checked=validateTrifectaDistribution(model);
  model.checks={...checked,combination_count:model.combinations.length,
    expected_combinations:active.length*(active.length-1)*(active.length-2),
    probability_sum:model.combinations.reduce((sum,r)=>sum+r.probability,0),
    head_marginal_max_error:checked.head_marginal_max_error||0};
  if(!checked.ok)return {...model,status:'INVALID',reason:checked.reason};
  model.combinations.sort((a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket));
  model.top=model.combinations[0]||null;model.top6=model.combinations.slice(0,6).map(r=>r.ticket);model.top12=model.combinations.slice(0,12).map(r=>r.ticket);
  const recorded=(Array.isArray(researchTickets)?researchTickets:[]).filter(legal);
  model.agreement={recorded_tickets:recorded.length,recorded_top6:recorded.slice(0,6),distribution_top6:model.top6,
    overlap6:recorded.slice(0,6).filter(t=>model.top6.includes(t)).length,same_model:true};
  return model;
}

export function validateTrifectaDistribution(model,tolerance=1e-6){
  if(!model||model.status!=='READY')return {ok:false,reason:'MODEL_UNAVAILABLE'};
  const head=Array.isArray(model.head)?model.head:[];
  const entries=Array.isArray(model.combinations)?model.combinations:[];
  const declared=Array.isArray(model.active_boat_numbers)?model.active_boat_numbers
    :(Array.isArray(model.boats)&&model.boats.length?model.boats.map(b=>b.boat_number):head.map(h=>h.boat_number));
  if(declared.length<3||declared.length>6||declared.some(n=>!boatNumber(n))
    ||new Set(declared).size!==declared.length)return {ok:false,reason:'ACTIVE_BOATS_INVALID'};
  if(head.length!==declared.length||head.some(h=>!declared.includes(h.boat_number))
    ||new Set(head.map(h=>h.boat_number)).size!==declared.length)return {ok:false,reason:'HEAD_BOATS_INVALID'};
  const expected=declared.length*(declared.length-1)*(declared.length-2);
  if(entries.length!==expected)return {ok:false,reason:'COMBINATION_COUNT',count:entries.length,expected};
  const seen=new Set(),marginal=new Map(declared.map(n=>[n,0])),counts=new Map(declared.map(n=>[n,0]));
  let sum=0;
  for(const row of entries){
    if(!legal(row?.ticket)||row.ticket.split('-').some(n=>!declared.includes(Number(n))))
      return {ok:false,reason:'ILLEGAL_TICKET'};
    if(seen.has(row.ticket))return {ok:false,reason:'DUPLICATE_TICKET'};
    seen.add(row.ticket);
    if(!finite(row.probability))return {ok:false,reason:'PROBABILITY_NOT_FINITE'};
    if(row.probability<0)return {ok:false,reason:'PROBABILITY_NEGATIVE'};
    if(row.probability>1)return {ok:false,reason:'PROBABILITY_ABOVE_ONE'};
    const n=Number(row.ticket[0]);sum+=row.probability;
    marginal.set(n,marginal.get(n)+row.probability);counts.set(n,counts.get(n)+1);
  }
  if(Math.abs(sum-1)>tolerance)return {ok:false,reason:'SUM_NOT_ONE',sum};
  let error=0;
  for(const h of head){
    if(!finite(h.probability)||h.probability<0||h.probability>1)return {ok:false,reason:'HEAD_PROBABILITY_INVALID'};
    if(counts.get(h.boat_number)!==(declared.length-1)*(declared.length-2))return {ok:false,reason:'HEAD_COMBINATION_COUNT'};
    error=Math.max(error,Math.abs(h.probability-marginal.get(h.boat_number)));
  }
  if(error>tolerance)return {ok:false,reason:'HEAD_MARGINAL_MISMATCH',head_marginal_max_error:error};
  return {ok:true,sum,combination_count:entries.length,head_marginal_max_error:error};
}

