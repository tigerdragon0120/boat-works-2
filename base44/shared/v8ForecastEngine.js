// Immutable, pre-deadline V8 development hypotheses.
// Ordinal research scores are NOT occurrence probabilities or expected returns.
// This module is pure and portable between Node and Deno.
import {buildSumEvidence, selectedSumModel} from './v8SumTheory.js';
import {rankScenarioTicketCandidates, buildTicketConsistency, SCENARIO_TICKET_REVISION, SCENARIO_TICKET_BASIS, TICKET_CONSISTENCY_REVISION} from './v8ScenarioTickets.js';
import {buildRacerParameters, parameterBoatFields} from './v8RacerParameters.js';
import {buildEntryModel,applyEntryHypothesis} from './v8EntryModel.js';
import {buildEmpiricalEvidence,attachEmpiricalBoatEvidence,buildEmpiricalScenarios} from './v8EmpiricalScenarios.js';
import {buildScenarioModelComparison,modelTicketEvidence,COURSE_FIRST_MODEL_REVISION,COURSE_FIRST_WEIGHT} from './v8CourseFirstModel.js';
import {buildRecentLaneEvidence,recentLaneEvidenceKey,RECENT_LANE_PRIOR_STRENGTH} from './v8RecentLaneEvidence.js';
import {buildVenueEvidence,venueEvidenceKey,applyVenueToScenarios,buildFinalTicketSelection,decideFinalSelection,
  FINAL_SELECTION_REVISION,FINAL_BUY_POLICY_REVISION} from './v8FinalTickets.js';
import {validateVenueWeatherProfile,compactVenueWeatherProfile,matchVenueWeather,applyVenueWeatherToScenarios} from './v8VenueWeather.js';
import {buildClassPlacement,PLACEMENT_REVISION} from './v8ClassPlacement.js';
import {buildJointShadow} from './v8JointCalibration.js';
import {buildTrifectaProbability,buildScenarioHeadBaseline,TRIFECTA_PROBABILITY_REVISION} from './v8TrifectaProbability.js';
import {computeExpectedRecovery,describeBuyWithExpectedValue,applyExpectedValueBuyGate,EXPECTED_VALUE_REVISION} from './v8ExpectedValue.js';
import {buildHeadAlternatives,HEAD_ALTERNATIVES_REVISION} from './v8HeadAlternatives.js';
export const FORECAST_REVISION = 'V8_FORECAST_16_HIT_FIRST_12';
export const FINAL_ODDS_MAX_AGE_MS = 5 * 60 * 1000;
const CUTOFF_MS = 60000;
const STAGES = ['DAY_BEFORE', 'PRE', 'FINAL'];
const clamp = (value, low = 0, high = 100) => Math.max(low, Math.min(high, value));
const round = value => value == null ? null : Math.round(value * 1000) / 1000;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const number = value => {
  if (finite(value)) return value;
  if (typeof value !== 'string' || !/^-?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const bounded = (value, min, max) => {
  const n = number(value);
  return n != null && n >= min && n <= max ? n : null;
};
const first = (...values) => values.find(value => value !== null && value !== undefined && value !== '') ?? null;
export const forecastTime = value => {
  const text = typeof value === 'string' ? value.trim().replace(/(\.\d{3})\d+/, '$1') : '';
  if (!text || !/^\d{4}-\d{2}-\d{2}T/.test(text)) return null;
  const ms = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(text) ? text : text + 'Z');
  return Number.isFinite(ms) ? ms : null;
};
const dateJst = ms => new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
const sourceTime = row => forecastTime(row?.updated_date || row?.created_date);
const validCourse = value => {
  const n = number(value);
  return Number.isInteger(n) && n >= 1 && n <= 6 ? n : null;
};
export const validForecastTicket = value => typeof value === 'string'
  && /^[1-6]-[1-6]-[1-6]$/.test(value) && new Set(value.split('-')).size === 3;
const registration = entry => {
  const value = first(entry.registration_number, entry.register_number);
  return value == null ? '' : String(value).trim();
};
function exhibitionStart(entry) {
  const raw = first(entry.exhibition_st_raw, entry.exhibition_st);
  if (typeof raw === 'string' && /^F(?:0)?\.\d+$/i.test(raw.trim())) {
    return { value: -Number(raw.trim().slice(1)), flying: true, late: false };
  }
  if (typeof raw === 'string' && /^L/i.test(raw.trim())) return { value: null, flying: false, late: true };
  const value = bounded(raw, -1, 1);
  return { value, flying: value != null && value < 0, late: false };
}
const hasExhibition = entry => bounded(entry.exhibition_time, 4, 10) != null
  || exhibitionStart(entry).value != null || validCourse(entry.exhibition_course) != null
  || exhibitionStart(entry).late;
function sectionPoints(entry) {
  // An available official/declared point rate is distinguished from our finish-form proxy.
  const official = bounded(first(entry.section_points, entry.series_point_rate, entry.qualifying_point_rate), 0, 12);
  if (official != null) return { value: official, basis: 'SOURCE_POINT_RATE' };
  if (typeof entry.section_finishes !== 'string' || !/^[1-6](?:[-, /]+[1-6])*$/.test(entry.section_finishes.trim())) {
    return { value: null, basis: 'MISSING' };
  }
  const values = entry.section_finishes.trim().split(/[-, /]+/).slice(-3).map(Number);
  const points = { 1: 10, 2: 8, 3: 6, 4: 4, 5: 2, 6: 1 };
  return { value: round(values.reduce((total, value) => total + points[value], 0) / values.length), basis: 'LAST_THREE_FINISH_PROXY' };
}
function courseRecord(entry, course) {
  // Only explicitly identified course records with a percent field are consumed.
  // Generic win_rate values may be a winning-point rating, so they are not guessed.
  const raw = Array.isArray(entry.course_stats)
    ? entry.course_stats.find(item => validCourse(item?.course ?? item?.course_number) === course)
    : entry.course_stats?.[String(course)];
  return {
    win_percent: bounded(first(raw?.win_percent, raw?.first_place_rate), 0, 100),
    starts: bounded(first(raw?.starts, raw?.sample_size), 1, 100000),
  };
}
function normalizeBoat(entry, race, stage) {
  const boat = validCourse(entry.boat_number);
  const expected = validCourse(first(entry.expected_entry_course, entry.entry_course)) ?? boat;
  const exhibition = stage === 'FINAL' ? exhibitionStart(entry) : { value: null, flying: false, late: false };
  const observed = stage === 'FINAL' ? validCourse(entry.exhibition_course) : null;
  const form = sectionPoints(entry);
  // Observed course is applied only after the whole exhibition entry is checked.
  const course = courseRecord(entry, expected);
  const absent = !!entry.is_absent || !!entry.is_scratched || (race.scratched_boats || []).map(Number).includes(boat);
  return {
    boat_number: boat,
    registration_number: registration(entry),
    player_name: String(first(entry.player_name, entry.racer_name) || ''),
    player_class: first(entry.player_class, entry.grade_class),
    active: !absent,
    expected_course: expected,
    expected_course_basis: entry.expected_entry_course_basis || (validCourse(first(entry.expected_entry_course, entry.entry_course)) ? 'SOURCE_EXPECTATION' : 'FRAME_ORDER_ASSUMPTION'),
    observed_course: observed,
    national_win_rate: bounded(entry.national_win_rate, 0, 10),
    local_win_rate: bounded(entry.local_win_rate, 0, 10),
    national_2rate: bounded(first(entry.national_2rate, entry.national_f2_rate), 0, 100),
    local_2rate: bounded(first(entry.local_2rate, entry.local_f2_rate), 0, 100),
    motor_2rate: bounded(first(entry.motor_2rate, entry.motor_f2_rate), 0, 100),
    motor_3rate: bounded(first(entry.motor_3rate, entry.motor_f3_rate), 0, 100),
    motor_number: first(entry.motor_number),
    avg_st: bounded(first(entry.avg_st, entry.average_st), 0, 1),
    section_points: form.value,
    section_points_basis: form.basis,
    course_win_percent: course.win_percent,
    course_sample_size: course.starts,
    exhibition_time: stage === 'FINAL' ? bounded(entry.exhibition_time, 4, 10) : null,
    exhibition_st: exhibition.value,
    exhibition_flying: exhibition.flying,
    exhibition_late: exhibition.late,
    entry_id: entry.id,
    source_updated_at: entry.updated_date || entry.created_date,
  };
}
const weightedMean = pairs => {
  const present = pairs.filter(([value]) => finite(value));
  if (!present.length) return null;
  return present.reduce((sum, [value, weight]) => sum + value * weight, 0)
    / present.reduce((sum, [, weight]) => sum + weight, 0);
};
function scoreBoats(boats, stage, sumEvidence, recentEvidence) {
  const recentRows=new Map((recentEvidence?.boats||[]).map(row=>[row.boat_number,row]));
  const grouped=boats.some(boat=>boat.racer_parameters?.profile_valid===true)
    ||boats.some(boat=>recentRows.get(boat.boat_number)?.status==='READY');
  const coreFields=[
    ['national_win_rate', .21, value => value * 10],
    ['local_win_rate', .10, value => value * 10],
    ['national_2rate', .12, value => value],
    ['motor_2rate', .18, value => value],
    ['section_points', .08, value => clamp(value * 10)],
  ];
  const legacyFields=[
    ['national_win_rate', .27, value => value * 10],
    ['local_win_rate', .12, value => value * 10],
    ['national_2rate', .16, value => value],
    ['motor_2rate', .18, value => value],
    ['avg_st', .15, value => clamp((.3 - value) / .3 * 100)],
    ['section_points', .08, value => clamp(value * 10)],
    ['course_win_percent', .04, value => value],
  ];
  // Core features retain the common-input rule. Detailed groups use a disclosed
  // per-racer fallback, so one missing history cannot discard the other five.
  const common=(grouped?coreFields:legacyFields).filter(([key])=>boats.every(boat=>finite(boat[key])));
  const coreWeights=common.reduce((sum,[,weight])=>sum+weight,0);
  const groupWeights=Object.fromEntries(common.map(([key,weight])=>[key,round(weight/coreWeights*(grouped ? .69 : 1))]));
  const featureKeys=grouped
    ?['national_win_rate','local_win_rate','national_2rate','motor_2rate','start_parameter_score','section_points','course_finish_score']
      .filter(key=>Object.hasOwn(groupWeights,key)||['start_parameter_score','course_finish_score'].includes(key))
    :common.map(([key])=>key);
  if(grouped){groupWeights.start_parameter_score=.15;groupWeights.course_finish_score=.16;}
  const independentInputs=common.length+(grouped&&boats.some(boat=>finite(boat.avg_st)||finite(boat.racer_parameters?.effective_avg_st))?1:0)
    +(grouped&&boats.some(boat=>finite(boat.racer_parameters?.course_finish_score)||recentRows.get(boat.boat_number)?.scoring?.finish_sample_size>0)?1:0);
  const meaningful=independentInputs>=3&&common.some(([key])=>key==='national_win_rate'||key==='national_2rate');
  const finishValue=value=>['first_rate','top2_rate','top3_rate'].every(key=>finite(value?.[key]))
    ?value.first_rate*.5+value.top2_rate*.3+value.top3_rate*.2:null;
  const stValue=value=>finite(value)?clamp((.3-value)/.3*100):null;
  const rankValue=value=>finite(value)?clamp((6-value)/5*100):null;
  const mix=(reference,value,alpha)=>!finite(value)||alpha<=0?reference:finite(reference)?reference+alpha*(value-reference):value;
  boats=boats.map(boat=>{
    const p=boat.racer_parameters||{},r=recentRows.get(boat.boat_number),s=r?.scoring;
    const core=weightedMean(common.map(([key,weight,convert])=>[convert(boat[key]),weight]));
    // The empirical head score adds the course first-place rate itself, so the
    // course win feature is removed from the quality reference. Same evidence,
    // applied once.
    const coreQuality=weightedMean(common.filter(([key])=>key!=='course_win_percent')
      .map(([key,weight,convert])=>[convert(boat[key]),weight]));
    const qualityCore=finite(coreQuality)?coreQuality:core;
    if(!grouped){
      if(s){s.reason=r.reason;s.base_before=round(core);s.base_after=round(core);}
      return {...boat,base_score:round(core),base_score_previous:round(core),quality_without_course_finish:round(qualityCore),
        racer_parameters:{...p,used_for_scoring:false,used_features:[],role_finish_used:false,
        effective_avg_st:null,start_score:null,start_basis:'OVERALL_AVG_ST'}};
    }
    const individualFinish=finishValue(p.adjusted),populationFinish=finishValue(p.prior);
    const finishReference=individualFinish??populationFinish??core;
    const finishKind=individualFinish!==null?'RACER_COURSE':populationFinish!==null?'COURSE_POPULATION':'CORE_NEUTRAL';
    // The previous model's inputs, kept so the comparison record still measures
    // the earlier correction on the identical data.
    const individualFinishPrevious=finishValue(p.adjusted_previous);
    const populationFinishPrevious=finishValue(p.national_prior);
    const finishReferencePrevious=individualFinishPrevious??populationFinishPrevious??populationFinish??core;
    const individualST=finite(p.adjusted?.avg_st)?p.adjusted.avg_st:null;
    const referenceST=individualST??(finite(boat.avg_st)?boat.avg_st:null)??(finite(p.prior?.avg_st)?p.prior.avg_st:null);
    const referenceRank=finite(p.adjusted?.avg_st_rank)?p.adjusted.avg_st_rank
      :individualST===null&&!finite(boat.avg_st)&&finite(p.prior?.avg_st_rank)?p.prior.avg_st_rank:null;
    const startKind=individualST!==null?'RACER_COURSE':finite(boat.avg_st)?'OVERALL_AVG_ST':referenceST!==null?'COURSE_POPULATION':'CORE_NEUTRAL';
    const referenceSTScore=stValue(referenceST)??core;
    const referenceRankScore=rankValue(referenceRank)??referenceSTScore;
    const startReference=weightedMean([[referenceSTScore,.8],[referenceRankScore,.2]]);
    const finishAlpha=s?.finish_sample_size>0?s.finish_sample_size/(s.finish_sample_size+RECENT_LANE_PRIOR_STRENGTH):0;
    const recentST=finite(s?.recent_avg_st)?s.recent_avg_st:null,recentRank=finite(s?.recent_avg_start_order)?s.recent_avg_start_order:null;
    const startAlpha=(recentST!==null||recentRank!==null)&&r?.raw?.sample_size>0
      ?r.raw.sample_size/(r.raw.sample_size+RECENT_LANE_PRIOR_STRENGTH):0;
    const finishAfter=mix(finishReference,s?.recent_finish_score,finishAlpha);
    const finishAfterPrevious=mix(finishReferencePrevious,s?.recent_finish_score,finishAlpha);
    const startAfter=weightedMean([[mix(referenceSTScore,stValue(recentST),startAlpha),.8],
      [mix(referenceRankScore,rankValue(recentRank),startAlpha),.2]]);
    const before=weightedMean([[core,.69],[finishReference,.16],[startReference,.15]]);
    const after=weightedMean([[core,.69],[finishAfter,.16],[startAfter,.15]]);
    const afterPrevious=weightedMean([[core,.69],[finishAfterPrevious,.16],[startAfter,.15]]);
    const effectiveST=mix(referenceST,recentST,startAlpha);
    const individualStart=individualST!==null||finite(p.adjusted?.avg_st_rank);
    const officialUsed=meaningful&&(individualFinish!==null||individualStart);
    const roleUsed=meaningful&&p.profile_valid===true&&finite(p.second_finish_score)&&finite(p.third_finish_score);
    const used=[];
    if(meaningful&&finishAlpha>0&&finite(s?.recent_finish_score)){
      used.push('RECENT_FINISH_FREQUENCY');if(s.winning_rate_used)used.push('RECENT_FINISH_POINTS');
    }
    if(meaningful&&startAlpha>0&&recentST!==null)used.push('RECENT_AVG_ST');
    if(meaningful&&startAlpha>0&&recentRank!==null)used.push('RECENT_ST_RANK');
    if(s){
      Object.assign(s,{used:used.length>0,applied:used.length>0,used_features:used,
        reason:!meaningful?'SCORING_INPUTS_INSUFFICIENT':used.length?'APPLIED':r.reason==='READY'?'NO_USABLE_METRICS':r.reason,
        finish_reference_kind:finishKind,start_reference_kind:startKind,
        finish_before:round(finishReference),finish_after:round(finishAfter),start_before:round(startReference),start_after:round(startAfter),
        base_before:round(before),base_after:round(after),delta:used.length?round(round(after)-round(before)):null});
      if(!meaningful&&!s.omitted_reasons.includes('SCORING_INPUTS_INSUFFICIENT'))s.omitted_reasons.push('SCORING_INPUTS_INSUFFICIENT');
    }
    const startBasis=individualST!==null?(finite(referenceRank)?'COURSE_AVG_ST_AND_RANK':'COURSE_AVG_ST')
      :startKind==='COURSE_POPULATION'?'COURSE_POPULATION':startKind==='CORE_NEUTRAL'?'CORE_NEUTRAL':'OVERALL_AVG_ST';
    return {...boat,base_score:round(after),base_score_previous:round(afterPrevious),start_parameter_score:round(startAfter),course_finish_score:round(finishAfter),
      // Quality with the course-finish and course-win terms removed, so the
      // course first-place rate is not counted twice when the empirical head
      // score adds it.
      quality_without_course_finish:round(weightedMean([[qualityCore,.69],[startAfter,.15]])),
      recent_lane_scoring:s?JSON.parse(JSON.stringify(s)):null,
      racer_parameters:{...p,used_for_scoring:officialUsed,role_finish_used:roleUsed,
        used_features:meaningful?[...(individualFinish!==null?['course_finish_score']:[]),...(individualStart?['start_parameter_score']:[])]:[],
        finish_reference_kind:finishKind,course_finish_score:round(finishAfter),
        effective_avg_st:individualStart||startAlpha>0||startKind==='COURSE_POPULATION'?round(effectiveST):null,
        start_score:individualStart||startAlpha>0?round(startAfter):null,
        start_basis:startBasis+(startAlpha>0?'_WITH_RECENT_LANE':'')}};
  });
  const allTimes = stage === 'FINAL' && boats.every(boat => finite(boat.exhibition_time));
  const allStarts = stage === 'FINAL' && boats.every(boat => finite(boat.exhibition_st));
  const minTime = allTimes ? Math.min(...boats.map(boat => boat.exhibition_time)) : null;
  const maxTime = allTimes ? Math.max(...boats.map(boat => boat.exhibition_time)) : null;
  const sum = stage === 'FINAL' ? selectedSumModel(sumEvidence) : null;
  return {
    feature_keys: featureKeys,
    feature_weights:groupWeights,
    parameter_weights_applied:grouped,
    racer_parameters_used:boats.some(boat=>boat.racer_parameters?.used_for_scoring===true),
    meaningful,
    boats: boats.map(boat => {
      const speedScore = !allTimes ? null : maxTime === minTime ? 50 : (maxTime - boat.exhibition_time) / (maxTime - minTime) * 100;
      const sumRow = sum?.boats.find(row => row.boat_number === boat.boat_number);
      const originalRow = sumRow || sumEvidence?.basic?.boats.find(row => row.boat_number === boat.boat_number);
      const sumScore = finite(sumRow?.relative_score) ? sumRow.relative_score : null;
      const exhibitionStartScore = !allStarts ? null : boat.exhibition_flying ? 0 : clamp((.3 - boat.exhibition_st) / .3 * 100);
      // Replace the existing speed term; adding SUM as a second speed feature
      // would count the shared exhibition measurement twice.
      const score = weightedMean([[boat.base_score, .75], [sumScore ?? speedScore, .15], [exhibitionStartScore, .10]]);
      const scorePrevious = weightedMean([[boat.base_score_previous ?? boat.base_score, .75], [sumScore ?? speedScore, .15], [exhibitionStartScore, .10]]);
      return { ...boat,score: round(score), score_previous: round(scorePrevious),
        exhibition_speed_score: round(speedScore), exhibition_start_score: round(exhibitionStartScore),
        lap_time: originalRow?.lap_time ?? null, turn_time: originalRow?.turn_time ?? null,
        straight_time: originalRow?.straight_time ?? null, sum_total: sumRow?.total ?? null,
        sum_delta: sumRow?.delta ?? null, sum_speed_score: round(sumScore),
        speed_feature: sumScore == null ? 'EXHIBITION_TIME' : sum.key };
    }),
  };
}
const TICKET_SCENARIO_WEIGHT = .58, TICKET_CONDITIONAL_WEIGHT = .42;
// The improved ranking keeps the scenario (head) evaluation at full weight and
// uses the conditional score only as an advantage over the neutral reference.
// A head that leads the scenarios by 8 points therefore needs 8 points of
// follower composition to be overtaken, instead of the previous blend that
// compressed the head gap to 58% while the conditional spread stayed at 42%.
const TICKET_CONDITIONAL_RELATIVE_WEIGHT = 1;
// Both models rank the same conditional tickets; the previous rule keeps its own
// blend so the two candidate lists stay comparable on identical inputs.
export function modelTicketRankings({boats, scenarios, stage, exhibitionComplete, venueSujiProfile = null, venueProfile = null, limit = 12}) {
  if (!scenarios.length) return {improved: [], current: [], reference: null};
  const byTicket = new Map();
  for (const scenario of scenarios) {
    const currentScenario = finite(scenario.current_model_score) ? scenario.current_model_score : scenario.score;
    for (const conditional of rankScenarioTicketCandidates({scenario, boats, stage, exhibitionComplete, venueSujiProfile, venueProfile})) {
      const row = {...conditional, conditional_score: conditional.score,
        current_score:round(currentScenario * TICKET_SCENARIO_WEIGHT + conditional.score * TICKET_CONDITIONAL_WEIGHT),
        score_type:'UNCALIBRATED_RESEARCH_TICKET_SCORE',
        ranking_components:{scenario_score:scenario.score,current_model_scenario_score:round(currentScenario),
          conditional_score:conditional.score,conditional_reference:null,conditional_delta:null,
          scenario_weight:1,conditional_weight:TICKET_CONDITIONAL_RELATIVE_WEIGHT,
          previous_rule:{scenario_weight:TICKET_SCENARIO_WEIGHT,conditional_weight:TICKET_CONDITIONAL_WEIGHT,score:null}}};
      // One row per ticket: a boat's second winning method cannot count twice.
      const previous = byTicket.get(row.ticket);
      if (!previous || row.conditional_score > previous.conditional_score
        || (row.conditional_score === previous.conditional_score && row.scenario_key.localeCompare(previous.scenario_key) < 0)) {
        byTicket.set(row.ticket, row);
      }
    }
  }
  const rows = [...byTicket.values()];
  const reference = rows.length ? rows.reduce((sum, row) => sum + row.conditional_score, 0) / rows.length : 0;
  for (const row of rows) {
    const delta = row.conditional_score - reference;
    row.ranking_components.conditional_reference = round(reference);
    row.ranking_components.conditional_delta = round(delta);
    row.ranking_components.previous_rule.score = row.current_score;
    row.score = round(clamp(row.ranking_components.scenario_score + TICKET_CONDITIONAL_RELATIVE_WEIGHT * delta));
  }
  return {
    reference: round(reference),
    improved: [...rows].sort((a, b) => b.score - a.score || a.ticket.localeCompare(b.ticket)).slice(0, limit),
    current: [...rows].sort((a, b) => b.current_score - a.current_score || a.ticket.localeCompare(b.ticket)).slice(0, limit)
      .map(row => ({...row, score: row.current_score, score_model: 'PREVIOUS_RULE'})),
  };
}
function useBaseline(baseline, race, now, replay = false) {
  if (!baseline?.id || !['DAY_BEFORE', 'PRE'].includes(baseline.stage) || baseline.race_key !== race.race_key
    || baseline.race_id !== race.id || baseline.race_date !== race.race_date) return null;
  const generated = forecastTime(baseline.generated_at), created = forecastTime(baseline.created_date);
  if (generated == null || created == null || created < generated || generated > now || created > now) return null;
  if (replay && baseline.record_mode === 'REPLAY') {
    return baseline.stage === 'PRE' && baseline.provenance?.reconstruction === true
      && baseline.provenance?.result_excluded === true && Array.isArray(baseline.boats)
      && baseline.boats.length === 6 ? baseline : null;
  }
  if (baseline.record_mode === 'REPLAY' || generated >= forecastTime(race.deadline) - CUTOFF_MS
    || created >= forecastTime(race.deadline) - CUTOFF_MS) return null;
  // Baselines have to have been genuinely observed in their declared period.
  if (baseline.stage === 'DAY_BEFORE' && (dateJst(generated + 86400000) !== race.race_date || dateJst(created + 86400000) !== race.race_date)) return null;
  if (baseline.stage === 'PRE' && (dateJst(generated) !== race.race_date || dateJst(created) !== race.race_date)) return null;
  if (!Array.isArray(baseline.boats) || baseline.boats.length !== 6) return null;
  return baseline;
}
function compare(baseline, boats, scenarios, complete, stage) {
  if (!baseline) return { status: 'NO_BASE', changes: [stage === 'FINAL' ? '締切前に保存された事前仮説がありません' : '最初の事前仮説として保存'], baseline_id: null, baseline_stage: null, checkpoint_results: [] };
  const oldTop = (baseline.scenarios || []).find(row => row.key === baseline.top_scenario_key) || baseline.scenarios?.[0];
  const top = scenarios[0], changes = [], checks = [];
  const changedCourses = boats.filter(boat => {
    const prior = baseline.boats.find(row => row.boat_number === boat.boat_number);
    return boat.observed_course != null && prior?.expected_course !== boat.observed_course;
  });
  const changedEntrants = boats.some(boat => {
    const prior = baseline.boats.find(row => row.boat_number === boat.boat_number);
    return !prior || prior.registration_number !== boat.registration_number;
  });
  const baseFields=['national_win_rate','local_win_rate','national_2rate','motor_2rate','motor_3rate','motor_number','avg_st','section_points'];
  const baseChanges=boats.map(boat=>{
    const prior=baseline.boats.find(row=>row.boat_number===boat.boat_number&&row.registration_number===boat.registration_number);
    return {boat_number:boat.boat_number,fields:prior?baseFields.filter(key=>(prior[key]??null)!==(boat[key]??null)):[]};
  }).filter(row=>row.fields.length);
  if(baseChanges.length)changes.push('展示以外の基礎情報も更新されています（'+baseChanges.map(row=>row.boat_number+'号艇').join('・')+'）');
  checks.push({label:'展示以外の基礎情報',status:baseChanges.length?'CHANGED':'SUPPORTED',
    detail:baseChanges.length?'選手・モーター・節間等の更新を展示の変化と区別して記録':'事前保存と同じ基礎情報'});
  if (changedEntrants) changes.push('事前保存後に出走選手の対応が変わっています');
  const entryCheck={ label: '想定進入', status: !complete ? 'UNKNOWN' : changedCourses.length ? 'CHANGED' : 'SUPPORTED',
    detail: !complete ? '展示進入の確定待ち' : changedCourses.length ? changedCourses.map(boat => boat.boat_number + '号艇→' + boat.observed_course + 'コース').join(' / ') : '事前の想定進入と一致' };
  checks.push(entryCheck);
  if (changedCourses.length) changes.push('進入変更：' + entryCheck.detail);
  if (oldTop && top) {
    changes.push(oldTop.key === top.key ? '本線の展開仮説を維持' : '本線を「' + oldTop.label + '」から「' + top.label + '」へ変更');
    checks.push({ label: '本線展開', status: oldTop.key === top.key ? 'SUPPORTED' : 'CHANGED', detail: changes[changes.length - 1] });
  }
  const focus = boats.find(boat => boat.boat_number === oldTop?.leader);
  if (focus) {
    checks.push({ label: '事前本線艇の展示ST', status: focus.exhibition_st == null ? 'UNKNOWN' : focus.exhibition_flying ? 'CAUTION' : 'OBSERVED',
      detail: focus.exhibition_st == null ? '未取得' : focus.exhibition_flying ? '展示F。速いSTとして加点しません' : focus.exhibition_st.toFixed(2) + '秒。本番の再現を保証しません' });
    checks.push({ label: '事前本線艇の展示タイム', status: focus.exhibition_time == null ? 'UNKNOWN' : 'OBSERVED',
      detail: focus.exhibition_time == null ? '未取得' : focus.exhibition_time.toFixed(2) + '秒' });
  }
  return {
    status: !complete || !oldTop || !top || changedEntrants ? 'PARTIAL' : oldTop.key === top.key && !changedCourses.length ? 'SUPPORTED' : 'CHANGED',
    changes, baseline_id: baseline.id, baseline_stage: baseline.stage,
    original_scenario_key: oldTop?.key || null, updated_scenario_key: top?.key || null,
    entrant_changed: changedEntrants, entry_changed: changedCourses.length > 0, checkpoint_results: checks,
    non_exhibition_inputs_changed:baseChanges.length>0,non_exhibition_changes:baseChanges,
  };
}
function conditionsSnapshot(race, weather, stage, now, missing) {
  // Actual current weather is used only at FINAL. Prior forecasts retain the
  // venue's historical profile, without treating today's weather as tomorrow's.
  if (stage !== 'FINAL') {
    missing.push('WEATHER_FORECAST_NOT_CONNECTED', 'TIDE_FORECAST_NOT_CONNECTED');
    return { kind: 'FORECAST', weather: null, wind_direction: null, wind_speed: null, wave_height: null, tide: null, used_for_scoring: false };
  }
  const at = forecastTime(weather?.observed_at);
  const usable = weather?.race_id === race.id && (weather?.kind || weather?.observation_kind) === 'PRE_REFERENCE' && at != null && at <= now && now - at <= 60 * 60 * 1000;
  if (!usable) missing.push('PRE_RACE_WEATHER_MISSING');
  missing.push('TIDE_NOT_CONNECTED');
  return {
    kind: 'PRE_RACE_OBSERVATION', source_id: usable ? weather.id || null : null,
    observed_at: usable ? weather.observed_at : null,
    fetched_at:usable&&forecastTime(weather.fetched_at||weather.provenance?.fetched_at)!==null
      ?new Date(forecastTime(weather.fetched_at||weather.provenance?.fetched_at)).toISOString():null,
    available_at:usable&&forecastTime(weather.available_at||weather.created_date)!==null
      ?new Date(forecastTime(weather.available_at||weather.created_date)).toISOString():null,
    weather: usable ? weather.weather || null : null,
    wind_direction: usable ? weather.wind_dir || null : null,
    wind_icon_code: usable ? weather.wind_icon_code ?? null : null,
    wind_speed: usable ? bounded(weather.wind_speed, 0, 100) : null,
    wave_height: usable ? bounded(weather.wave_height, 0, 1000) : null,
    reference_race_number: usable ? weather.reference_race_number ?? weather.provenance?.reference_race_number ?? null : null,
    source_scope: usable ? weather.source_scope || null : null,
    tide: null, used_for_scoring: false,
  };
}
function fingerprint(value) {
  // Stable change detection only, not a cryptographic audit signature.
  let hash = 2166136261;
  const text = JSON.stringify(value);
  for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
// Capture can compare immutable source identities before deciding whether an
// earlier PRE without WAKU10 needs a separately saved supplemented forecast.
export function forecastRecentLaneKey(input){
  if(Array.isArray(input?.entries))return recentLaneEvidenceKey(buildRecentLaneEvidence(input));
  return recentLaneEvidenceKey(input?.recent_lane_evidence||input);
}
export function forecastVenueKey(input){
  return input?.race?venueEvidenceKey(buildVenueEvidence(input)):venueEvidenceKey(input);
}
function weatherProfileEvidence(input,baseline,race,stage,now,replay){
  const valid=(value,asOf)=>{
    if(!value?.profile)return null;
    const profile=validateVenueWeatherProfile(value.profile,{venueCode:race.venue_code,raceDate:race.race_date,asOf});
    const savedAt=forecastTime(value.snapshot_available_at);
    if(!profile||typeof value.snapshot_id!=='string'||!value.snapshot_id.trim()||savedAt==null
      ||savedAt<forecastTime(profile.available_at)||savedAt>forecastTime(asOf))return null;
    return {profile:compactVenueWeatherProfile(profile),snapshot_id:value.snapshot_id||null,snapshot_available_at:value.snapshot_available_at};
  };
  if(replay)return {value:null,basis:'REPLAY_EXCLUDED',history_changed:false};
  const savedPrior=stage==='FINAL'&&baseline?valid(baseline.venue_weather_profile,baseline.generated_at):null;
  // An empty placeholder is not historical evidence to freeze forever. When
  // recovery fills it, append that addition and label it separately below.
  const prior=savedPrior?.profile?.weather_sample_size>0?savedPrior:null;
  const current=valid(input,now),value=prior||current;
  const hash=row=>row?.profile?.source_content_hash||row?.profile?.content_hash||null;
  return {value,basis:prior?'BASELINE_SNAPSHOT':current?'CURRENT_SNAPSHOT':'UNAVAILABLE',
    history_changed:!!baseline&&hash(value)!==hash(baseline.venue_weather_profile),
    newer_profile_available:!!prior&&!!current&&hash(prior)!==hash(current)};
}
function buildForecast({ race, entries = [], stage, now: nowText, baseline = null, odds = null, weather = null, originalExhibition = null,venueProfile=null,venueSujiProfile=null,venueWeatherProfile=null,
  meetForm=null,placementProfile=null,calibration=null,calibrationCheck=null,shadowCandidate=null }, replay = false) {
  const now = forecastTime(nowText), deadline = forecastTime(race?.deadline);
  if (!STAGES.includes(stage)) return { ok: false, reason: 'INVALID_STAGE' };
  if (!race?.id || !/^\d{4}-\d{2}-\d{2}_\d{2}_\d{2}$/.test(race?.race_key || '')
    || !/^\d{4}-\d{2}-\d{2}$/.test(race?.race_date || '') || now == null || deadline == null
    || race.status === 'cancelled' || (!replay && (now >= deadline - CUTOFF_MS || race.status === 'finished'))) return { ok: false, reason: 'INVALID_OR_CLOSED_RACE' };
  if (replay && !['PRE', 'FINAL'].includes(stage)) return { ok: false, reason: 'REPLAY_STAGE_INVALID' };
  const expectedKey = race.race_date + '_' + String(race.venue_code).padStart(2, '0') + '_' + String(race.race_number).padStart(2, '0');
  if (expectedKey !== race.race_key || dateJst(deadline) !== race.race_date) return { ok: false, reason: 'RACE_IDENTITY_MISMATCH' };
  if (sourceTime(race) == null || sourceTime(race) > now) return { ok: false, reason: 'RACE_SOURCE_TIME_INVALID' };
  if (!replay && (stage === 'DAY_BEFORE' ? dateJst(now + 86400000) !== race.race_date : dateJst(now) !== race.race_date)) {
    return { ok: false, reason: 'STAGE_DATE_MISMATCH' };
  }
  if (!Array.isArray(entries) || entries.length !== 6
    || new Set(entries.map(entry => validCourse(entry.boat_number))).size !== 6
    || entries.some(entry => !entry.id || validCourse(entry.boat_number) == null)) return { ok: false, reason: 'INVALID_BOATS' };
  const sorted = [...entries].sort((a, b) => Number(a.boat_number) - Number(b.boat_number));
  if (sorted.some(entry => entry.race_id !== race.id || (entry.race_key && entry.race_key !== race.race_key)
    || (entry.race_date && entry.race_date !== race.race_date))) return { ok: false, reason: 'ENTRY_RACE_MISMATCH' };
  if (sorted.some(entry => !/^\d{4}$/.test(registration(entry))) || new Set(sorted.map(registration)).size !== 6) {
    return { ok: false, reason: 'ENTRY_IDENTITY_INVALID' };
  }
  if (sorted.some(entry => sourceTime(entry) == null || sourceTime(entry) > now)) return { ok: false, reason: 'ENTRY_SOURCE_TIME_INVALID' };
  if (stage === 'PRE' && (race.exhibition_ready === true || sorted.some(hasExhibition))) return { ok: false, reason: 'EXHIBITION_ALREADY_AVAILABLE' };
  let rawBoats = sorted.map(entry => normalizeBoat(entry, race, stage));
  const usableForm=!replay&&meetForm?.race_key===race.race_key&&meetForm.series_name===race.series_name&&meetForm.venue_code===race.venue_code&&meetForm.available_at
    &&forecastTime(meetForm.available_at)!=null&&forecastTime(meetForm.available_at)<=now?meetForm:null;
  const missing = [];
  const active = rawBoats.filter(boat => boat.active);
  const participating = replay ? active : rawBoats;
  const complete = stage === 'FINAL' && participating.length >= 3
    && participating.every(boat => boat.active && boat.exhibition_time != null
      && (boat.exhibition_st != null || (replay && boat.exhibition_late))
      && boat.observed_course != null && (replay || !boat.exhibition_late))
    && new Set(participating.map(boat => boat.observed_course)).size === participating.length;
  const savedBaseline = useBaseline(baseline, race, now, replay);
  const entryEvidence=buildEntryModel({race,entries:sorted,stage,now:nowText,baseline:savedBaseline,exhibitionComplete:complete,replay});
  const expectedEntries=applyEntryHypothesis(sorted,{...entryEvidence,
    selected_order:complete?(entryEvidence.prior_order||entryEvidence.selected_order):entryEvidence.selected_order});
  rawBoats=expectedEntries.map(entry=>normalizeBoat(entry,race,stage));
  if (new Set(rawBoats.map(boat => boat.expected_course)).size !== 6) return { ok: false, reason: 'EXPECTED_COURSE_CONFLICT' };
  const entryKey=entryEvidence.boats?.some(row=>row.sample_size>0)||entryEvidence.selected_order?.some((number,index)=>number!==index+1)
    ?fingerprint({revision:entryEvidence.revision,basis:entryEvidence.basis,order:entryEvidence.prior_order||entryEvidence.selected_order,
      boats:entryEvidence.boats,hypotheses:entryEvidence.hypotheses}):null;
  // The venue profile is read before the racer parameters so the course
  // correction can prefer this venue's own course rates as its prior.
  const venueEvidence=buildVenueEvidence({race,venueProfile,venueSujiProfile,stage,now:nowText,baseline:savedBaseline,exhibitionComplete:complete,replay});
  const racerEvidence = buildRacerParameters({race,entries:expectedEntries,stage,now:nowText,baseline:savedBaseline,
    exhibitionComplete:complete,replay,venueCourses:venueEvidence.profile?.courses});
  const recentEvidence=buildRecentLaneEvidence({race,entries:expectedEntries,stage,now:nowText,baseline:savedBaseline,
    exhibitionComplete:complete,replay});
  const weatherProfile=weatherProfileEvidence(venueWeatherProfile,savedBaseline,race,stage,nowText,replay);
  const weatherMatch=matchVenueWeather({profile:weatherProfile.value?.profile,
    weather:stage==='FINAL'&&!replay?weather:null,race,asOf:nowText});
  const weatherEvidence={...weatherMatch,profile_basis:weatherProfile.basis,
    history_changed:weatherProfile.history_changed,newer_profile_available:weatherProfile.newer_profile_available,
    snapshot_id:weatherProfile.value?.snapshot_id||null,
    ...(stage!=='FINAL'?{status:'AWAITING_CURRENT_WEATHER',applied:false}:{}),
    ...(stage==='FINAL'&&!complete?{status:'AWAITING_COMPLETE_EXHIBITION',applied:false}:{}),
    ...(replay?{status:'REPLAY_EXCLUDED',applied:false}:{})};
  rawBoats=rawBoats.map((boat,index)=>{
    const parameters=racerEvidence.boats[index],selected=complete?boat.observed_course:boat.expected_course;
    const legacyCourse=courseRecord(expectedEntries[index],selected);
    const profileCourse=parameters.profile_valid?parameters.raw:null;
    const startScore=parameters.scoring.start_score??(finite(boat.avg_st)?clamp((.3-boat.avg_st)/.3*100):null);
    const original=sorted[index];
    const runningForm=usableForm?.boats?.[boat.boat_number];
    const meet=runningForm?.registration_number===registration(original)&&String(runningForm?.motor_number)===String(Number(original.motor_number))
      ?runningForm:null;
    const fCount=bounded(original.f_count,0,3);
    const rank=bounded(original.qualifying_rank,1,150),need=bounded(original.qualifying_need_finish,1,6);
    const pressure=!replay&&race.prediction_logic_mode==='QUALIFYING'&&rank!=null&&need!=null&&need<=3
      &&original.qualifying_safe_even_6th!==true&&original.qualifying_eliminated_like!==true;
    return {...boat,...parameterBoatFields(parameters),meet_form:meet,
      pre_race_adjustment:(!replay&&fCount>0?-.35:0)+(pressure ? .25 : 0),
      course_win_percent:parameters.profile_valid?(profileCourse?.first_rate??null):legacyCourse.win_percent,
      course_sample_size:parameters.profile_valid?(profileCourse?.sample_size??null):legacyCourse.starts,
      start_parameter_score:startScore,course_finish_score:parameters.scoring.course_finish_score};
  });
  if (stage === 'FINAL' && !complete) missing.push('EXHIBITION_INCOMPLETE_OR_CONFLICTED');
  if (active.length !== 6) missing.push(replay ? 'SCRATCHED_BOATS_EXCLUDED' : 'ACTIVE_BOATS_NOT_SIX');
  for (const key of ['national_win_rate', 'motor_2rate', 'avg_st', 'course_win_percent']) {
    if (rawBoats.some(boat => boat[key] == null)) missing.push(key.toUpperCase() + '_INCOMPLETE');
  }
  const sum = buildSumEvidence({race, boats: rawBoats, originalExhibition, stage, now: nowText, replay});
  const evaluated = scoreBoats(replay ? rawBoats.filter(boat=>boat.active) : rawBoats, stage, sum.evidence,recentEvidence);
  let allEvaluated = replay ? rawBoats.map(boat => evaluated.boats.find(row => row.boat_number === boat.boat_number)
    || { ...boat, base_score: null, score: null, exhibition_speed_score: null, exhibition_start_score: null }) : evaluated.boats;
  if (!evaluated.meaningful) missing.push('SCORING_INPUTS_INSUFFICIENT');
  const enoughBoats = replay ? active.length >= 3 : active.length === 6;
  const empiricalEvidence=buildEmpiricalEvidence({race,entries:expectedEntries,boats:allEvaluated,stage,now:nowText,
    baseline:savedBaseline,replay,complete,venueProfile:venueEvidence.profile});
  allEvaluated=attachEmpiricalBoatEvidence(allEvaluated,empiricalEvidence);
  sum.evidence.used_for_scoring = stage === 'FINAL' && sum.evidence.status === 'READY' && evaluated.meaningful && enoughBoats;
  if (stage === 'FINAL' && sum.evidence.status !== 'READY') missing.push('SUM_NOT_APPLIED');
  // Freeze the baseline BEFORE the learned correction. The context model learns
  // errors of this model; it must not train on its own adjusted prediction.
  const venueScenarios=evaluated.meaningful&&enoughBoats?applyVenueToScenarios({scenarios:buildEmpiricalScenarios({boats:allEvaluated,evidence:empiricalEvidence,venueProfile:venueEvidence.profile,complete}),
    boats:allEvaluated,venueEvidence,stage,exhibitionComplete:complete}):[];
  const baseScenarios=applyVenueWeatherToScenarios({scenarios:venueScenarios,boats:allEvaluated,
    evidence:weatherEvidence,stage,exhibitionComplete:complete});
  const conditions = conditionsSnapshot(race, weatherEvidence.current_weather&&!replay?weather:null, stage, now, missing);
  const placementBaseline=buildScenarioHeadBaseline({boats:allEvaluated,scenarios:baseScenarios,stage,
    exhibitionComplete:complete,venueProfile:venueEvidence.profile});
  const classPlacement=buildClassPlacement({boats:allEvaluated,stage,exhibitionComplete:complete,
    venueProfile:venueEvidence.profile,venueCode:race.venue_code,
    weatherEvidence:{...weatherEvidence,current_weather:conditions},
    profile:replay?null:placementProfile,asOf:nowText,baseHead:placementBaseline});
  const placementByBoat=new Map((classPlacement.boats||[]).map(row=>[row.boat_number,row]));
  const scenarios=baseScenarios.map(scenario=>{
    const placementRow=placementByBoat.get(scenario.leader);
    const gradeAdjustment=finite(placementRow?.placement_adjustment)?placementRow.placement_adjustment:0;
    const ticketRankings=rankScenarioTicketCandidates({scenario,boats:allEvaluated,stage,exhibitionComplete:complete,
      venueSujiProfile:venueEvidence.suji.profile,venueProfile:venueEvidence.profile}).slice(0,8);
    return {
      ...scenario,
      // The adopted scenario score carries the learned grade correction once.
      // current_model_score keeps the previous rule untouched, so the two models
      // stay comparable on identical inputs.
      score:round(clamp(scenario.score+gradeAdjustment)),
      score_before_placement:round(scenario.score),
      placement_adjustment:gradeAdjustment,
      placement_adjustment_basis:placementRow?.placement_adjustment_basis||null,
      head_model_basis:'JOINT_SCENARIO_HEAD',
      recent_lane_evidence:(()=>{
        const row=recentEvidence.boats.find(item=>item.boat_number===scenario.leader);
        return row?.snapshot?{boat_number:row.boat_number,registration_number:row.registration_number,lane:row.lane,
          selected_course:row.selected_course,snapshot_id:row.snapshot_id,source_basis:row.source_basis,
          scoring:JSON.parse(JSON.stringify(row.scoring))}:null;
      })(),
      tickets:ticketRankings.map(row=>row.ticket),ticket_rankings:ticketRankings,
      ticket_revision:SCENARIO_TICKET_REVISION, ticket_basis:SCENARIO_TICKET_BASIS,
    };
  }).sort((a,b)=>b.score-a.score||a.key.localeCompare(b.key));
  weatherEvidence.applied=scenarios.some(row=>row.weather_evidence?.applied===true);
  // Record both the previous and the improved scenario evaluation so the two
  // models can be compared against the confirmed result later.
  const scenarioModelComparison=buildScenarioModelComparison({scenarios,venueEvidence});
  const comparison = compare(savedBaseline, allEvaluated, scenarios, complete, stage);
  comparison.entry_model_changed=!!savedBaseline&&savedBaseline.entry_evidence?.revision!==entryEvidence.revision;
  comparison.empirical_history_changed=empiricalEvidence.history_changed;
  if(savedBaseline&&empiricalEvidence.history_changed){
    comparison.non_exhibition_inputs_changed=true;
    comparison.changes.push('選手の進入・決まり手履歴を追加しています。履歴の追加と展示による変化を分けて記録します');
  }
  comparison.weather_history_changed=weatherProfile.history_changed;
  comparison.weather_changes=scenarios.map(row=>({scenario_id:row.key,label:row.label,
    baseline_score:savedBaseline?.scenarios?.find(old=>old.key===row.key)?.score??null,
    score_before_weather:row.weather_evidence.score_before,weather_adjustment:row.weather_evidence.score_adjustment,
    final_score:row.score}));
  comparison.checkpoint_results.push({label:'気象と場別の展開実績',
    status:weatherEvidence.applied?'CHANGED':weatherEvidence.status==='READY'?'SUPPORTED':'UNKNOWN',
    detail:weatherEvidence.applied?'同条件の過去実績を母数で補正して展開評価へ反映（確率ではありません）'
      :weatherEvidence.status==='READY'?'同条件の過去実績を確認。評価の補正はありません':'条件と件数を確認できるまで気象の補正を保留'});
  const venueChanged=!!savedBaseline&&(venueEvidence.profile?.snapshot_id??null)!==(savedBaseline.venue_evidence?.profile?.snapshot_id??null);
  const sourceSujiHash=profile=>profile?.source_content_hash||profile?.content_hash||null;
  const sujiChanged=!!savedBaseline&&sourceSujiHash(venueEvidence.suji.profile)!==sourceSujiHash(savedBaseline.venue_evidence?.suji?.profile);
  const modelChanged=!!savedBaseline&&savedBaseline.revision!==FORECAST_REVISION;
  comparison.venue_inputs_changed=venueChanged;
  comparison.venue_suji_inputs_changed=sujiChanged;
  comparison.model_revision_changed=modelChanged;
  comparison.non_exhibition_global_changes=[...(venueChanged?['venue_profile']:[]),...(sujiChanged?['venue_suji_profile']:[]),
    ...(weatherProfile.history_changed?['venue_weather_profile']:[]),...(modelChanged?['model_revision']:[]),...(empiricalEvidence.history_changed?['empirical_history']:[])];
  if(savedBaseline){
    if(weatherProfile.history_changed){
      comparison.non_exhibition_inputs_changed=true;
      comparison.changes.push('気象別の過去実績を追加しています。履歴資料の追加と今回の展示・気象による変化を分けて記録します');
    }
    if(modelChanged){
      comparison.non_exhibition_inputs_changed=true;
      comparison.changes.push('事前保存後に予想方式が更新されています。買い目の差には方式更新の影響も含まれます');
      comparison.checkpoint_results.push({label:'予想方式',status:'CHANGED',detail:'事前の保存記録を維持し、方式更新を展示の変化と分けて表示'});
    }
    comparison.checkpoint_results.push({label:'場のコース別根拠',status:venueChanged?'CHANGED':venueEvidence.profile?'SUPPORTED':'UNKNOWN',
      detail:venueEvidence.change_note||'場の資料の取得待ち'});
    if(venueChanged){comparison.non_exhibition_inputs_changed=true;comparison.changes.push('展示以外の場の資料も追加・更新されています');}
    comparison.checkpoint_results.push({label:'場別のスジ実績',status:sujiChanged?'CHANGED':venueEvidence.suji.profile?'SUPPORTED':'UNKNOWN',
      detail:venueEvidence.suji.change_note||'場別のスジ実績は未取得または集計待ち'});
    if(sujiChanged){comparison.non_exhibition_inputs_changed=true;comparison.changes.push('展示以外の場別スジ実績を追加しています');}
  }
  const recentChanged=savedBaseline?recentEvidence.boats.filter(row=>{
    const old=savedBaseline.recent_lane_evidence?.boats?.find(item=>item.boat_number===row.boat_number&&item.registration_number===row.registration_number);
    return (row.snapshot_id??null)!==(old?.snapshot_id??null)||(row.row_hash??null)!==(old?.row_hash??null);
  }):[];
  comparison.recent_lane_inputs_changed=recentChanged.length>0;
  comparison.recent_lane_changed_boats=recentChanged.map(row=>row.boat_number);
  if(savedBaseline){
    comparison.checkpoint_results.push({label:'枠番過去10走',status:recentChanged.length?'CHANGED':recentEvidence.status==='UNAVAILABLE'?'UNKNOWN':'SUPPORTED',
      detail:recentEvidence.change_note||'枠番過去10走の取得待ち'});
    if(recentChanged.length){
      comparison.changes.push('展示以外の枠番履歴も追加・更新されています（'+recentChanged.map(row=>row.boat_number+'号艇').join('・')+'）');
      comparison.non_exhibition_inputs_changed=true;
      for(const row of recentChanged){
        const existing=comparison.non_exhibition_changes.find(item=>item.boat_number===row.boat_number);
        if(existing)existing.fields.push('recent_lane_snapshot');
        else comparison.non_exhibition_changes.push({boat_number:row.boat_number,fields:['recent_lane_snapshot']});
      }
      const check=comparison.checkpoint_results.find(item=>item.label==='展示以外の基礎情報');
      if(check){check.status='CHANGED';check.detail='選手・モーター・節間・枠番履歴の更新を展示の変化と区別して記録';}
    }
  }
  racerEvidence.scoring={feature_keys:evaluated.feature_keys,feature_weights:evaluated.feature_weights,
    parameter_weights_applied:evaluated.parameter_weights_applied,prior_strength:20};
  for(const row of racerEvidence.boats){
    const boat=allEvaluated.find(item=>item.boat_number===row.boat_number);
    for(const key of ['start_score','start_basis','effective_avg_st','course_finish_score','finish_reference_kind','used_for_scoring','role_finish_used']) {
      // Preserve explicit nulls: a displayed raw value is not necessarily the
      // reference or blended value applied by the score calculation.
      if(Object.hasOwn(boat?.racer_parameters||{},key))row.scoring[key]=boat.racer_parameters[key];
      else if(!Object.hasOwn(row.scoring,key))row.scoring[key]=null;
    }
    row.scoring.used_features=boat?.racer_parameters?.used_features||[];
  }
  racerEvidence.non_exhibition_inputs_changed=comparison.non_exhibition_inputs_changed===true;
  racerEvidence.non_exhibition_changes=comparison.non_exhibition_changes||[];
  const probabilityModel=buildTrifectaProbability({boats:allEvaluated,scenarios,placement:classPlacement,stage,
    exhibitionComplete:complete,calibration:replay?null:calibration,asOf:nowText,
    venueSujiProfile:venueEvidence.suji.profile,venueProfile:venueEvidence.profile});
  const shadow=!replay&&(!calibration)&&(!['FINAL'].includes(stage)||complete)?buildJointShadow(probabilityModel,shadowCandidate,{asOf:nowText,stage,modelRevision:TRIFECTA_PROBABILITY_REVISION}):null;
  if(shadow)probabilityModel.learning_shadow=shadow;
  const modelTickets = modelTicketRankings({boats:allEvaluated,scenarios,stage,exhibitionComplete:complete,
    venueSujiProfile:venueEvidence.suji.profile,venueProfile:venueEvidence.profile,limit:120});
  const scoreRuleConsistency=buildTicketConsistency({scenarios,tickets:modelTickets.improved});
  if(probabilityModel.status==='READY'){
    const prior=new Map(modelTickets.improved.map(row=>[row.ticket,row]));
    const jointEvidence=new Map();
    for(const scenario of scenarios){
      for(const row of rankScenarioTicketCandidates({scenario,boats:allEvaluated,stage,exhibitionComplete:complete,
        venueSujiProfile:venueEvidence.suji.profile,venueProfile:venueEvidence.profile})){
        if(probabilityModel.ticket_method_evidence?.[row.ticket]?.representative_scenario_key===scenario.key)
          jointEvidence.set(row.ticket,row);
      }
    }
    const headProbabilities=new Map(probabilityModel.head.map(row=>[row.boat_number,row.probability]));
    modelTickets.improved=probabilityModel.combinations.map((row,index)=>({...jointEvidence.get(row.ticket),
      ticket:row.ticket,probability:row.probability,rank:index+1,score_type:'JOINT_PROBABILITY_RANK_INDEX',
      probability_calibrated:probabilityModel.probability_calibrated===true,ranking_basis:'JOINT_TRIFECTA_PROBABILITY',
      legacy_score:prior.get(row.ticket)?.score??null,legacy_ranking_components:prior.get(row.ticket)?.ranking_components||null,
      method_mixture:probabilityModel.ticket_method_evidence?.[row.ticket]||null,
      ranking_components:{rule:'P(HEAD)*SUM[P(METHOD_GIVEN_HEAD)*P(PAIR_GIVEN_HEAD_METHOD)]',
        head_probability:headProbabilities.get(Number(row.ticket[0])),
        conditional_probability:headProbabilities.get(Number(row.ticket[0]))>0?row.probability/headProbabilities.get(Number(row.ticket[0])):0,
        probability_basis:probabilityModel.probability_calibrated?'AFTER_JOINT_CALIBRATION':'RAW_JOINT_MODEL',
        representative_scenario_key:jointEvidence.get(row.ticket)?.scenario_key||null,
        representative_only:true},
      score:round(100+7*Math.log(Math.max(row.probability,1e-300)/probabilityModel.combinations[0].probability))}));
  }
  // The saved research tickets stay the improved model's top eight; the top
  // twelve of both models are recorded for the later result comparison.
  const researchTicketRankings = modelTickets.improved.slice(0, 8);
  const researchTickets = researchTicketRankings.map(row=>row.ticket);
  if (scenarioModelComparison) {
    scenarioModelComparison.model_tickets = modelTicketEvidence(modelTickets);
    scenarioModelComparison.improved_ranking_basis='JOINT_TRIFECTA_PROBABILITY';
    scenarioModelComparison.probability_revision=TRIFECTA_PROBABILITY_REVISION;
  }
  if(probabilityModel.status==='READY')probabilityModel.agreement={
    recorded_tickets:researchTickets.length,recorded_top6:researchTickets.slice(0,6),
    distribution_top6:probabilityModel.top6,overlap6:researchTickets.slice(0,6).filter(t=>probabilityModel.top6.includes(t)).length,same_model:true};
  // Recorded so a ticket list that leads with a head other than the top
  // scenario's is explained by the measured head gap and follower advantage.
  const ticketConsistency = buildTicketConsistency({scenarios, tickets: modelTickets.improved});
  if(ticketConsistency&&probabilityModel.status==='READY'){
    ticketConsistency.previous_score_audit=scoreRuleConsistency;
    ticketConsistency.score_type='JOINT_TICKET_CONSISTENCY';
    ticketConsistency.probability_calibrated=probabilityModel.probability_calibrated===true;
    ticketConsistency.conditional_advantage=null;
    ticketConsistency.ranking_basis='JOINT_TRIFECTA_PROBABILITY';
    ticketConsistency.explanation='コース率と非コース要因から各艇の1着比重を求め、差し・まくりなど各勝ち方の2・3着候補を実績シェアで混合して全120通りを順位付け';
    ticketConsistency.probability_top=probabilityModel.top;
    ticketConsistency.per_head=ticketConsistency.per_head.map(row=>({...row,
      best_ticket_probability:probabilityModel.combinations.find(item=>item.ticket===row.best_ticket)?.probability??null}));
    ticketConsistency.calibrated=probabilityModel.probability_calibrated===true;
  }
  const finalSelection=buildFinalTicketSelection({boats:allEvaluated,scenarios,venueEvidence,stage,exhibitionComplete:complete,replay,probabilityModel});
  const decision=decideFinalSelection({race,stage,now,baseline:savedBaseline,comparison,complete,odds,
    meaningful:evaluated.meaningful,boats:allEvaluated,selection:finalSelection,replay,entryEvidence});
  conditions.used_for_scoring=weatherEvidence.applied;
  if(stage==='FINAL'&&weatherEvidence.status!=='READY')missing.push('VENUE_WEATHER_'+weatherEvidence.status);
  const expectedValue=computeExpectedRecovery({
    tickets:Array.isArray(decision?.tickets)&&decision.tickets.length?decision.tickets:researchTickets,
    probabilities:probabilityModel,odds:decision?.odds,
    oddsCapturedAt:decision?.odds_captured_at,oddsFetchedAt:decision?.odds_fetched_at||null,
    oddsAvailableAt:decision?.odds_available_at||null,oddsSnapshotId:decision?.odds_snapshot_id||null,
    raceId:race.id,oddsRaceId:decision?.odds_race_id||null,oddsStage:decision?.odds_stage||null,
    now:nowText,deadline:race.deadline,calibration,calibrationCheck,stage,modelRevision:TRIFECTA_PROBABILITY_REVISION});
  // A validated expected value takes part in the BUY decision. Without one the
  // legacy rule stands, and the record states that data-driven fallback.
  const buyGate=applyExpectedValueBuyGate({decision,expectedValue});
  if(buyGate.decision)Object.assign(decision,buyGate.decision);
  // The screen and settlement consume both objects, so they must agree after EV.
  Object.assign(finalSelection,{status:decision.status,reasons:[...(decision.reasons||[])],
    probability_calibrated:probabilityModel.probability_calibrated===true,expected_value_used:decision.expected_value_used===true,
    expected_value_gate:decision.expected_value_gate||null});
  const headAlternatives=buildHeadAlternatives({race,stage,generatedAt:nowText,probabilityModel,
    selection:finalSelection,oddsSnapshot:odds});
  const placementProfileKey=classPlacement.profile?.valid?placementProfile?.sample_key||null:null;
  const calibrationKey=calibration?`${calibration.calibration_key||''}@${calibration.version??'unversioned'}`:null;
  const expectedValueRecord={...expectedValue,
    buy:describeBuyWithExpectedValue({decision,expectedValue,calibration}),
    buy_gate_applied:buyGate.applied,buy_gate_reason:buyGate.reason,
    model_revision:TRIFECTA_PROBABILITY_REVISION,placement_revision:PLACEMENT_REVISION};
  const maxSourceAt = Math.max(sourceTime(race), ...sorted.map(sourceTime),
    forecastTime(decision.odds_captured_at) || 0,forecastTime(decision.odds_fetched_at)||0,forecastTime(decision.odds_available_at)||0,
    forecastTime(conditions.observed_at) || 0,forecastTime(conditions.fetched_at)||0,forecastTime(conditions.available_at)||0,
    forecastTime(usableForm?.available_at)||0,forecastTime(sum.evidence.input_as_of) || 0,
    forecastTime(venueEvidence.profile?.available_at)||0,
    forecastTime(venueEvidence.suji.profile?.available_at)||0,forecastTime(venueEvidence.suji.snapshot_available_at)||0,
    forecastTime(weatherProfile.value?.profile?.available_at)||0,forecastTime(weatherProfile.value?.snapshot_available_at)||0,
    (probabilityModel.probability_calibrated?forecastTime(calibration?.available_at):0)||0,
    (classPlacement.profile?.valid?forecastTime(placementProfile?.available_at):0)||0,
    ...recentEvidence.boats.map(row=>forecastTime(row.available_at)||0),
    ...entryEvidence.boats.map(row=>forecastTime(row.source_available_at)||0),
    ...empiricalEvidence.boats.map(row=>forecastTime(row.latest_source_at)||0),
    ...racerEvidence.boats.flatMap(row=>[forecastTime(row.profile?.source?.available_at)||0,
      forecastTime(row.frame_tendencies?.latest_source_at||row.frame_tendencies?.as_of)||0]));
  const priorIdentity = stage === 'FINAL' ? savedBaseline?.id || null : null;
  const {as_of:racerCalculatedAt,...racerHashEvidence}=racerEvidence;
  racerHashEvidence.boats=racerEvidence.boats.map(row=>{
    if(!row.frame_tendencies)return row;
    const {as_of:frameCalculatedAt,...frameEvidence}=row.frame_tendencies;
    return {...row,frame_tendencies:frameEvidence};
  });
  const contentHash = fingerprint({ boats: allEvaluated, baseline_id: priorIdentity,
    odds_id: stage === 'FINAL' ? decision.odds_snapshot_id || null : null,
    odds: decision.odds, decision, conditions, sum_evidence: sum.evidence, original_exhibition: sum.original_exhibition,
    racer_evidence:racerHashEvidence,entry_key:entryKey,empirical_key:empiricalEvidence.source_key,
    venue_evidence:venueEvidence,venue_weather_profile:weatherProfile.value,weather_evidence:weatherEvidence,final_selection:finalSelection,
    placement_profile_key:placementProfileKey,calibration_key:calibrationKey,
    probability_revision:TRIFECTA_PROBABILITY_REVISION,
    placement_adjustments:classPlacement.boats.map(row=>[row.boat_number,row.placement_adjustment]),
    recent_lane_evidence:Object.fromEntries(Object.entries(recentEvidence).filter(([key])=>key!=='as_of')),
    scenario_tickets:scenarios.map(scenario => ({key:scenario.key,tickets:scenario.tickets,
      rankings:scenario.ticket_rankings,revision:scenario.ticket_revision})),
    scenario_model_comparison:scenarioModelComparison,
    research_ticket_rankings:researchTicketRankings,ticket_consistency:ticketConsistency });
  const recentKey=recentLaneEvidenceKey(recentEvidence);
  const venueKey=venueEvidenceKey(venueEvidence);
  const weatherKey=weatherProfile.value?.profile?.source_content_hash||weatherProfile.value?.profile?.content_hash||null;
  return { ok: true, record: {
    forecast_key: FORECAST_REVISION + ':' + race.race_key + ':' + stage + ':' + (stage === 'FINAL' ? contentHash : recentKey+':'+venueKey+(usableForm?':MEET_'+usableForm.key:'')+(rawBoats.some(b=>b.pre_race_adjustment)?':START_'+fingerprint(rawBoats.map(b=>b.pre_race_adjustment)):'')+(weatherKey?':WEATHER_'+weatherKey:'')+(entryKey?':ENTRY_'+entryKey:'')+(empiricalEvidence.status!=='UNAVAILABLE'?':HISTORY_'+empiricalEvidence.source_key:'')+':CONTEXT_'+(placementProfileKey||'NONE')+':CAL_'+(calibrationKey||'NONE')),
    revision: FORECAST_REVISION, race_id: race.id, race_key: race.race_key, race_date: race.race_date,
    venue_code: String(race.venue_code).padStart(2, '0'), venue_name: race.venue_name || '',
    race_number: Number(race.race_number), deadline: race.deadline, stage, generated_at: new Date(now).toISOString(),
    input_as_of: new Date(maxSourceAt).toISOString(), boats: allEvaluated,
    scenarios, top_scenario_key: scenarios[0]?.key || null, research_tickets: researchTickets,
    research_ticket_rankings:researchTicketRankings,
    comparison, decision, priority_score: round(scenarios[0]?.score ?? 0),
    quality: !evaluated.meaningful || (stage === 'FINAL' && !complete) || !enoughBoats ? 'PARTIAL' : 'CAPTURED',
    missing: [...new Set(missing)], conditions, exhibition_complete: complete,
    sum_evidence: sum.evidence, original_exhibition: sum.original_exhibition,
    racer_evidence:racerEvidence,entry_evidence:entryEvidence,entry_key:entryKey||'FRAME_ORDER',empirical_evidence:empiricalEvidence,
    recent_lane_evidence:recentEvidence,recent_lane_key:recentKey,
    venue_evidence:venueEvidence,venue_key:venueKey,final_selection:finalSelection,
    scenario_model_comparison:scenarioModelComparison,ticket_consistency:ticketConsistency,
    venue_weather_profile:weatherProfile.value,weather_evidence:weatherEvidence,
    placement_profile:{key:placementProfileKey,status:placementProfile?.status||'UNAVAILABLE',
      sample_size:Number(placementProfile?.sample_size||0)||null,revision:placementProfile?.revision||null},
    placement_baseline:placementBaseline,class_placement:classPlacement,probability_model:probabilityModel,
    head_alternatives:headAlternatives,expected_value:expectedValueRecord,
    score_type: 'UNCALIBRATED_RESEARCH_SCORE', model_label: '展開仮説 V8',
    gender_model: race.is_womens === true ? 'WOMENS' : race.is_womens === false ? 'OPEN' : 'UNKNOWN',
    provenance: {
      meet_form_key:usableForm?.key||'NONE',meet_form_available_at:usableForm?.available_at||null,
      source: 'Race_RaceEntry_OddsSnapshot', input_revision: FORECAST_REVISION,
      entry_ids: sorted.map(entry => entry.id), race_updated_at: race.updated_date || race.created_date,
      baseline_id: priorIdentity, prediction_id: null, decision_revision:FINAL_BUY_POLICY_REVISION,
      odds_snapshot_id: stage === 'FINAL' ? decision.odds_snapshot_id || null : null,
      source_times_checked: true, future_inputs_excluded: true,
      exhibition_used: stage === 'FINAL', odds_used: stage === 'FINAL' && decision.price_checked,
      weather_used_for_scoring: weatherEvidence.applied, tide_used_for_scoring: false,
      venue_weather_snapshot_id:weatherProfile.value?.snapshot_id||null,venue_weather_content_hash:weatherKey,
      sum_revision: sum.evidence.revision, sum_used_for_scoring: sum.evidence.used_for_scoring,
      sum_model: sum.evidence.selected_model, sum_speed_weight: sum.evidence.used_for_scoring ? .15 : 0,
      sum_replaces_exhibition_speed: sum.evidence.used_for_scoring,
      scenario_ticket_revision:SCENARIO_TICKET_REVISION,
      entry_model_revision:entryEvidence.revision,entry_prediction_basis:entryEvidence.basis,
      empirical_revision:empiricalEvidence.revision,empirical_source_key:empiricalEvidence.source_key,
      empirical_racer_history_used:empiricalEvidence.status!=='UNAVAILABLE',
      course_first_model_revision:COURSE_FIRST_MODEL_REVISION,
      course_first_emphasis_weight:scenarioModelComparison?.revision===COURSE_FIRST_MODEL_REVISION?COURSE_FIRST_WEIGHT:null,
      course_effect_deduplicated:scenarioModelComparison?.inside_advantage?.deduped||[],
      scenario_model_compared:!!scenarioModelComparison,
      placement_profile_key:placementProfileKey,calibration_key:calibrationKey,
      calibration_status:calibration?calibration.status:'UNAVAILABLE',
      placement_context_used:scenarios.some(row=>finite(row.placement_adjustment)&&row.placement_adjustment!==0),
      expected_value_gate:decision?.expected_value_gate?.status||null,
      buy_policy:decision?.buy_policy||'LEGACY_RULE_UNCALIBRATED',
      ticket_consistency_revision:ticketConsistency?.revision||null,
      ticket_consistency_explanation:ticketConsistency?.explanation||null,
      ticket_scenario_weight:null,ticket_conditional_weight:null,
      ticket_combination_rule:'P(HEAD)*SUM[P(METHOD_GIVEN_HEAD)*P(PAIR_GIVEN_HEAD_METHOD)]',
      head_alternatives_revision:HEAD_ALTERNATIVES_REVISION,
      racer_parameters_revision:racerEvidence.revision,racer_parameters_used:evaluated.racer_parameters_used,
      recent_lane_revision:recentEvidence.revision,recent_lane_used:recentEvidence.boats.some(row=>row.scoring.used),
      venue_revision:venueEvidence.revision,venue_snapshot_id:venueEvidence.profile?.snapshot_id||null,venue_used:venueEvidence.used,
      venue_suji_revision:venueEvidence.suji.profile?.revision||null,venue_suji_snapshot_id:venueEvidence.suji.snapshot_id||null,
      venue_suji_content_hash:sourceSujiHash(venueEvidence.suji.profile),
      venue_suji_used:scenarios.some(row=>row.ticket_rankings?.some(ticket=>ticket.venue_suji_evidence?.applied===true)),
      final_selection_revision:FINAL_SELECTION_REVISION,
      taro_official_strategy_reproduced: false,
      research_only: true, content_fingerprint: contentHash,
      fingerprint_kind: 'FNV1A_CHANGE_DETECTION_NOT_SIGNATURE',
    },
  } };
}


// The prospective entry point keeps its cutoff and original source-time checks.
export const buildRaceForecast = input => buildForecast(input, false);
// Only the whitelisting replay adapter uses this entry point. It never supplies live odds.
export const buildReplayHypothesis = input => buildForecast(input, true);
