// One row per race, built only from data that was already saved: the frozen
// forecast, the verification record and the official result. No external call
// and no write to any existing prediction or verification record.
//
// A race with no pre-deadline forecast still gets a row: otherwise the day's
// collection quality would only describe the races that happened to be predicted.
//
// Field names follow the real RaceResult / V8ForecastVerification schemas:
//   RaceResult: result_trifecta, payout, finish_order[], boats[{boat_number, finish_order, st, course, f_flag, winning_method}]
//   V8ForecastVerification: status, research_hit, buy_selected, buy_hit, result_trifecta,
//     result_payout, research_return, research_stake, model_agreement, verification_key
// A result only counts as complete when the trifecta, the payout and at least
// three finishing boats are all present.
import {buildTrifectaProbability,buildScenarioHeadBaseline,TRIFECTA_PROBABILITY_REVISION} from './v8TrifectaProbability.js';
import {buildClassPlacement,PLACEMENT_REVISION} from './v8ClassPlacement.js';

export const RESEARCH_TABLE_REVISION = 'V8_RESEARCH_TABLE_3_JOINT_CONTEXT';
const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => finite(value) ? Math.round(value * 1000) / 1000 : null;
const time = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const ms = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : value + 'Z');
  return Number.isFinite(ms) ? ms : null;
};
const legalTicket = value => typeof value === 'string' && /^[1-6]-[1-6]-[1-6]$/.test(value)
  && new Set(value.split('-')).size === 3;
const STAGE_ORDER = { FINAL: 3, PRE: 2, DAY_BEFORE: 1 };
const WEATHER_NOTES = {
  READY: '締切前の気象と同条件の場の実績を評価に反映',
  AWAITING_CURRENT_WEATHER: '締切前の気象が未取得のため環境補正は保留',
  AWAITING_COMPLETE_EXHIBITION: '展示が揃うまで環境補正は保留',
  REFERENCE_WEATHER_TIME_UNKNOWN: '参照レースの気象時刻を確認できないため環境補正は保留',
  PRE_RACE_SOURCE_WEATHER_STALE_OR_FUTURE: '気象の取得時刻が締切前として扱えないため環境補正は保留',
  NO_MATCHING_CONDITION: '同条件の過去実績が無いため環境補正は中立',
  INSUFFICIENT_SAMPLE: '同条件の母数が不足のため環境補正は中立',
  REPLAY_EXCLUDED: '再構成のため環境補正は不使用',
  UNAVAILABLE: '気象・場の実績を取得できず環境補正は中立',
};

/**
 * The row follows the most complete pre-deadline hypothesis that was actually
 * saved: a complete FINAL, then FINAL, then PRE, then DAY_BEFORE. REPLAY is never
 * mixed into a LIVE row. A null record_mode is an older LIVE record.
 */
export function selectResearchForecast(forecasts = [], raceId, {stage = null} = {}) {
  const rows = (Array.isArray(forecasts) ? forecasts : [])
    .filter(row => row && row.race_id === raceId && (row.record_mode == null || row.record_mode === 'LIVE'))
    .filter(row => (!stage||row.stage===stage)&&row.forecast_key&&time(row.generated_at)!==null
      &&time(row.created_date)!==null&&time(row.deadline)!==null&&time(row.input_as_of)!==null
      &&time(row.generated_at)<time(row.deadline)-60000&&time(row.created_date)<time(row.deadline)-60000
      &&time(row.created_date)>=time(row.generated_at)&&time(row.input_as_of)<=time(row.generated_at))
    .sort((a, b) => (time(b.generated_at) || 0) - (time(a.generated_at) || 0));
  if (!rows.length) return null;
  const finalComplete = rows.find(row => row.stage === 'FINAL' && row.exhibition_complete === true);
  if (finalComplete) return finalComplete;
  return [...rows].sort((a, b) => (STAGE_ORDER[b.stage] || 0) - (STAGE_ORDER[a.stage] || 0))[0];
}

/** Keep the official paid outcome visible while separately checking detail completeness. */
export function resultSummaryAvailable(result) {
  return !!result && legalTicket(result.result_trifecta) && finite(result.payout) && result.payout > 0;
}

/** Detailed learning still requires the trifecta, payout and a recorded finish order. */
export function resultComplete(result) {
  if (!resultSummaryAvailable(result)) return false;
  const finishes = Array.isArray(result.finish_order) ? result.finish_order.filter(value => Number.isInteger(Number(value))) : [];
  const boats = (Array.isArray(result.boats) ? result.boats : [])
    .filter(row => Number.isInteger(Number(row?.finish_order ?? row?.finish)));
  return finishes.length >= 3 || boats.length >= 3;
}

/**
 * The version of a derived research row. When a result or verification only
 * arrives later, the version changes, so the row is rebuilt instead of being
 * skipped forever as "already exists". The source forecast stays untouched.
 */
const contentHash=value=>{let n=2166136261;for(const c of JSON.stringify(value)){n^=c.charCodeAt(0);n=Math.imul(n,16777619);}return(n>>>0).toString(16);};
const iso=value=>time(value)===null?null:new Date(time(value)).toISOString();
const latestIso=(...values)=>{const known=values.map(time).filter(v=>v!==null);return known.length?new Date(Math.max(...known)).toISOString():null;};
export function researchVersionKey({researchKey,verification=null,result=null,provenance=null,firstBuy=null}){
  // Content changes (including corrected payouts / verification) create a new
  // derived version, even if the provider reuses its original finish timestamp.
  const v=x=>x?{key:x.verification_key,revision:x.revision,status:x.status,
    research_hit:x.research_hit,buy_hit:x.buy_hit,buy_selected:x.buy_selected,
    buy_stake:x.buy_stake,buy_return:x.buy_return,result_trifecta:x.result_trifecta,
    result_payout:x.result_payout,model_agreement:x.model_agreement}:null;
  const r=result?{trifecta:result.result_trifecta,payout:result.payout,finish_order:result.finish_order,
    boats:result.boats,winning_method:result.winning_method,finished_at:result.finished_at,
    details_revision:result.details_revision,status:result.status}:null;
  // Revisit previously hidden summary-only outcomes without rewriting complete rows.
  if(r&&resultSummaryAvailable(result)&&!resultComplete(result))r.summary_revision='V8_RESULT_SUMMARY_1';
  const proof=provenance?{id:provenance.id,result_id:provenance.result_id,fetched_at:provenance.fetched_at,
    created_date:provenance.created_date}:null;
  return researchKey+'#'+RESEARCH_TABLE_REVISION+'#'+contentHash([v(verification),r,proof,
    firstBuy?{forecast_id:firstBuy.forecast?.id,forecast_key:firstBuy.forecast?.forecast_key,
      tickets:firstBuy.forecast?.decision?.tickets,verification:v(firstBuy.verification)}:null]);
}
function firstBuyEvidence(firstBuy){
  const f=firstBuy?.forecast,v=firstBuy?.verification;
  if(!f||f.decision?.status!=='BUY'||f.stage!=='FINAL'||!selectResearchForecast([f],f.race_id))return null;
  return {forecast_id:f.id,forecast_key:f.forecast_key,generated_at:iso(f.generated_at),created_at:iso(f.created_date),
    tickets:[...(f.decision.tickets||[])],status:'BUY',verification_id:v?.id||null,
    settlement_status:v?.status||null,settled:typeof v?.buy_hit==='boolean',hit:typeof v?.buy_hit==='boolean'?v.buy_hit:null,
    stake:finite(v?.buy_stake)?v.buy_stake:null,returned:finite(v?.buy_return)?v.buy_return:null,
    excluded:v?.status==='EXCLUDED_REFUND',basis:'FIRST_CONFIRMED_LIVE_BUY_PER_PHYSICAL_RACE'};
}

function boatRow(boat, entry, placementRow, resultBoat, courseOf) {
  return {
    boat_number: boat?.boat_number ?? entry?.boat_number ?? null,
    registration_number: boat?.registration_number || entry?.registration_number || entry?.register_number || null,
    grade: boat?.player_class ?? entry?.player_class ?? null,
    course_expected: boat?.expected_course ?? entry?.entry_course ?? null,
    // Exhibition course and the actual race course are different facts and are
    // never substituted for one another.
    course_observed: boat?.observed_course ?? null,
    course_used: boat ? courseOf(boat) : (entry?.entry_course ?? null),
    national_win_rate: boat?.national_win_rate ?? entry?.national_win_rate ?? null,
    local_win_rate: boat?.local_win_rate ?? entry?.local_win_rate ?? null,
    national_2rate: boat?.national_2rate ?? entry?.national_2rate ?? entry?.national_f2_rate ?? null,
    course_first_rate: placementRow?.course_first_rate ?? boat?.course_win_percent ?? null,
    course_first_basis: placementRow?.course_first_basis ?? null,
    course_sample_size: placementRow?.course_sample_size ?? boat?.course_sample_size ?? null,
    win_rate_point: placementRow?.win_rate_point ?? null,
    top2_rate: placementRow?.top2_rate ?? null,
    start_score: placementRow?.start_score ?? boat?.start_parameter_score ?? null,
    avg_st: boat?.avg_st ?? entry?.avg_st ?? null,
    motor_number: boat?.motor_number ?? entry?.motor_number ?? null,
    motor_2rate: boat?.motor_2rate ?? entry?.motor_2rate ?? entry?.motor_f2_rate ?? null,
    exhibition_time: boat?.exhibition_time ?? entry?.exhibition_time ?? null,
    exhibition_st: boat?.exhibition_st ?? entry?.exhibition_st ?? null,
    recent_form: boat?.recent_form ? {
      sample_size: boat.recent_form.sample_size ?? null,
      first_rate: boat.recent_form.first_rate ?? null,
      top3_rate: boat.recent_form.top3_rate ?? null,
      finishes: boat.recent_form.finishes || null,
      winning_methods_by_course: boat.recent_form.winning_methods_by_course || null,
    } : null,
    strength: placementRow?.strength ?? null,
    placement_order: placementRow?.order ?? null,
    active:boat?.active!==false,
    placement_adjustment:placementRow?.placement_adjustment??null,context_evidence:placementRow?.context_evidence||null,
    grade_adjustment: placementRow?.grade_adjustment ?? null,
    grade_adjustment_basis: placementRow?.grade_adjustment_basis ?? null,
    finish: resultBoat?.finish_order ?? resultBoat?.finish ?? null,
    result_st: resultBoat?.st ?? null,
    result_course: resultBoat?.course ?? null,
  };
}

export function buildResearchRow({ race, forecast = null, verification = null, result = null, provenance = null, entries = [], firstBuy = null } = {}) {
  if (!race) return null;
  const complete = forecast?.exhibition_complete === true;
  const stage = forecast?.stage || null;
  const courseOf = boat => (stage === 'FINAL' && complete ? boat?.observed_course : boat?.expected_course) ?? null;
  // Forecasts saved before the placement and probability layers exist are read
  // with those layers derived from their own frozen boats. The row states which
  // one it holds, so a derived value is never mistaken for a stored prediction.
  const placementBaseline=forecast?.placement_baseline||(forecast?.boats?.length
    ?buildScenarioHeadBaseline({boats:forecast.boats,scenarios:forecast.scenarios||[],stage,
      exhibitionComplete:complete,venueProfile:forecast.venue_evidence?.profile||null}):null);
  const placement = forecast?.class_placement || (forecast?.boats?.length
    ? buildClassPlacement({boats:forecast.boats,stage,exhibitionComplete:complete,
      venueProfile:forecast.venue_evidence?.profile||null,weatherEvidence:forecast.weather_evidence||null,
      profile:forecast.placement_profile?.profile || null,baseHead:placementBaseline,venueCode:race.venue_code,asOf:iso(forecast.generated_at)})
    : null);
  const probability = forecast?.probability_model || (forecast?.boats?.length
    ? buildTrifectaProbability({boats:forecast.boats,scenarios:forecast.scenarios||null,placement,stage,
      exhibitionComplete:complete,researchTickets:forecast.research_tickets||[],
      venueProfile:forecast.venue_evidence?.profile||null,venueSujiProfile:forecast.venue_evidence?.suji?.profile||null,asOf:iso(forecast.generated_at)}) : null);
  const placementByBoat = new Map((placement?.boats || []).map(row => [row.boat_number, row]));
  const resultBoats = new Map((result?.boats || []).map(row => [Number(row.boat_number), row]));
  const boatNumbers = [...new Set([
    ...(forecast?.boats || []).map(row => row.boat_number),
    ...(entries || []).map(row => row.boat_number),
    ...(result?.boats || []).map(row => Number(row.boat_number)),
  ])].filter(Number.isInteger).sort((a, b) => a - b);
  const boats = boatNumbers.map(number => boatRow(
    (forecast?.boats || []).find(row => row.boat_number === number),
    (entries || []).find(row => row.boat_number === number),
    placementByBoat.get(number),
    resultBoats.get(number),
    courseOf,
  ));
  const hasResult = resultComplete(result);
  const hasResultSummary = resultSummaryAvailable(result);
  const shadow=forecast?.probability_model?.learning_shadow;
  const actual=result?.result_trifecta;
  const shadowResult=forecast?.record_mode!=='REPLAY'&&shadow?.status==='SHADOW_ONLY'&&hasResult
    &&verification?.source_kind==='FORECAST'&&verification?.forecast_id===forecast.id
    &&verification.status==='SETTLED'&&verification.result_trifecta===actual
    &&typeof actual==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(actual)&&new Set(actual.split('-')).size===3
    &&shadow.generated_at===forecast.generated_at&&time(shadow.candidate_available_at)<=time(forecast.generated_at)
    &&Array.isArray(shadow.current_top12)&&shadow.current_top12.length===12
    &&Array.isArray(shadow.candidate_top12)&&shadow.candidate_top12.length===12
    ?{status:'SETTLED_SHADOW',candidate_id:shadow.candidate_id,sample_key:shadow.sample_key,
      actual, current_hit:shadow.current_top12.includes(actual),candidate_hit:shadow.candidate_top12.includes(actual),
      current_head_hit:shadow.current_head?.[0]?.boat_number===Number(actual[0]),
      candidate_head_hit:shadow.candidate_head?.[0]?.boat_number===Number(actual[0])}:null;
  const weatherStatus = forecast?.weather_evidence?.status || (forecast ? 'UNAVAILABLE' : null);
  const weatherApplied = forecast?.weather_evidence?.applied === true;
  const missing = [...new Set([
    ...(forecast?.missing || []),
    ...(!forecast ? ['NO_PRE_DEADLINE_FORECAST'] : []),
    ...(boats.some(row => row.course_first_basis === 'UNAVAILABLE' || row.course_first_basis == null) ? ['PLACEMENT_COURSE_FIRST_UNAVAILABLE'] : []),
    ...(probability && probability.status !== 'READY' ? ['PROBABILITY_UNAVAILABLE'] : []),
    ...(!verification ? ['VERIFICATION_PENDING'] : []),
    ...(!hasResultSummary ? ['RESULT_PENDING'] : []),
    ...(hasResultSummary && !hasResult ? ['RESULT_DETAILS_PENDING'] : []),
    ...(hasResultSummary && !verification ? ['VERIFICATION_MISSING_FOR_RESULT'] : []),
  ])];
  const researchKey = `${race.race_key}|${stage || 'NONE'}|${forecast?.forecast_key || 'NO_FORECAST'}`;
  const builtAt = new Date().toISOString();
  return {
    research_key: researchKey,
    research_version_key: researchVersionKey({ researchKey, verification, result, provenance, firstBuy }),
    race_key: race.race_key, race_id: race.id, race_date: race.race_date,
    venue_code: race.venue_code, venue_name: race.venue_name || race.venue || '', race_number: race.race_number,
    stage, forecast_id: forecast?.id || null, forecast_key: forecast?.forecast_key || null,
    forecast_revision: forecast?.revision || null,
    record_mode: forecast?.record_mode || 'LIVE',
    record_mode_source: forecast ? (forecast.record_mode ? 'STORED' : 'LEGACY_NULL_AS_LIVE') : 'NO_FORECAST',
    snapshot: {
      input_as_of: iso(forecast?.input_as_of), generated_at: iso(forecast?.generated_at),
      deadline: iso(forecast?.deadline||race.deadline), forecast_created_at: iso(forecast?.created_date),
      result_finished_at: iso(result?.finished_at),
      fetched_at: iso(provenance?.fetched_at),
      available_at: latestIso(provenance?.fetched_at,provenance?.created_date,result?.updated_date,result?.created_date),
    },
    environment: {
      pre_race_weather: forecast?.conditions||null,
      observed_at:iso(forecast?.conditions?.observed_at),fetched_at:iso(forecast?.conditions?.fetched_at),available_at:iso(forecast?.conditions?.available_at),
      wind_direction: forecast?.conditions?.wind_direction || null,
      wind_speed: forecast?.conditions?.wind_speed ?? null,
      wave_height: forecast?.conditions?.wave_height ?? null,
      tide: forecast?.conditions?.tide ?? null,
      used_for_scoring: forecast?.conditions?.used_for_scoring === true,
      venue_weather_status: weatherStatus,
      venue_weather_applied: weatherApplied,
      venue_weather_sample: forecast?.weather_evidence?.sample_size ?? null,
      venue_weather_matched: forecast?.weather_evidence?.conditions || null,
      weather_reason: weatherStatus,
      note: weatherApplied ? WEATHER_NOTES.READY
        : WEATHER_NOTES[weatherStatus] || '環境補正は中立（理由を特定できず）',
    },
    boats,placement_baseline:placementBaseline,first_buy:firstBuyEvidence(firstBuy),
    placement: placement ? {
      revision: placement.revision || PLACEMENT_REVISION, status: placement.status,
      source: forecast?.class_placement ? 'STORED' : 'DERIVED_FROM_FROZEN_INPUTS',
      head: placement.head || [], relative: placement.relative || null, environment: placement.environment || null,
      grade_used_for_scoring: placement.grade_used_for_scoring === true,
      profile: placement.profile || null,
    } : null,
    probability: probability ? {
      revision: probability.revision || TRIFECTA_PROBABILITY_REVISION, status: probability.status, stage,
      feature_revision:probability.feature_revision||null,head_temperature:probability.head_temperature??null,
      role_temperature:probability.role_temperature??null,calibration_scope:probability.calibration_scope||null,
      calibration_model:probability.calibration_model||null,
      combinations:probability.combinations||[],base_head:probability.base_head||null,
      base_combinations:probability.base_combinations||null,active_boat_numbers:probability.active_boat_numbers||null,
      source: forecast?.probability_model ? 'STORED' : 'DERIVED_FROM_FROZEN_INPUTS',
      calibration: probability.calibration || 'UNCALIBRATED', probability_calibrated: probability.probability_calibrated === true,
      head_basis: probability.head_basis || null, conditional_basis: probability.conditional_basis || null,
      head: (probability.head || []).slice(0, 6), top: probability.top || null,
      learning_shadow:forecast?.record_mode!=='REPLAY'&&forecast?.probability_model?.learning_shadow?.status==='SHADOW_ONLY'
        ?forecast.probability_model.learning_shadow:null,
      learning_shadow_result:shadowResult,
      combination_count: probability.checks?.combination_count ?? null,
      probability_sum: probability.checks?.probability_sum ?? null,
      head_marginal_max_error: probability.checks?.head_marginal_max_error ?? null,
    } : null,
    decision: {
      status: forecast?.decision?.status || null, tickets: forecast?.decision?.tickets || [],
      reasons: forecast?.decision?.reasons || [],
      expected_value_status: forecast?.expected_value?.status || 'UNAVAILABLE',
      expected_recovery: forecast?.expected_value?.expected_recovery ?? null,
      buy_policy: forecast?.decision?.buy_policy || null,
      buy_changed: false,
    },
    verification: verification ? {
      status: verification.status || null, research_hit: verification.research_hit ?? null,
      buy_selected: verification.buy_selected === true, buy_hit: verification.buy_hit ?? null,
      result_trifecta: verification.result_trifecta || null, result_payout: verification.result_payout ?? null,
      research_return: verification.research_return ?? null, research_stake: verification.research_stake ?? null,
      buy_stake:verification.buy_stake??null,buy_return:verification.buy_return??null,buy_tickets:verification.buy_tickets||[],
      model_agreement: verification.model_agreement || null,
    } : null,
    result: hasResultSummary ? {
      trifecta: result.result_trifecta || null, payout: result.payout ?? null,
      finish_order: result.finish_order || [], winning_method: result.winning_method || null,
      details_complete: hasResult,
      refund: result.boats?.length ? result.boats.some(row => row?.f_flag === 'F' || row?.f_flag === 'L') : null,
      boats: (result.boats || []).map(row => ({ boat_number: row.boat_number, finish: row.finish_order ?? row.finish ?? null,
        course: row.course ?? null, st: row.st ?? null, winning_method: row.winning_method || null, f_flag: row.f_flag || null })),
      source: result.source || null,
    } : null,
    missing,
    coverage: { has_forecast: !!forecast, has_verification: !!verification, has_result: hasResult,
      has_result_summary: hasResultSummary, has_result_details: hasResult },
    revisions: {
      forecast: forecast?.revision || null, placement: placement?.revision || null,
      probability: probability?.revision || null, settlement: verification?.revision || null,
      research_table: RESEARCH_TABLE_REVISION,
    },
    built_at: builtAt,
  };
}

/**
 * Coverage of a day's research table, used by the read path. `buy_accounting` is
 * separate from the one-row-per-race comparison: for each race only the FIRST
 * pre-deadline BUY that was actually confirmed is counted, so a later FINAL SKIP
 * cannot erase it and PRE/FINAL versions are never added twice.
 */
export function researchCoverage(rows = [], races = []) {
  const latest = new Map();
  for (const row of [...rows].sort((a,b)=>(STAGE_ORDER[a.stage]||0)-(STAGE_ORDER[b.stage]||0)||(time(a.snapshot?.generated_at)||0)-(time(b.snapshot?.generated_at)||0)||String(a.built_at).localeCompare(String(b.built_at)))) latest.set(row.race_key,row);
  const values = [...latest.values()];
  const reasons = {};
  for (const row of values) for (const reason of row.missing || []) reasons[reason] = (reasons[reason] || 0) + 1;
  const firstBuy = new Map();
  for(const row of [...rows].sort((a,b)=>String(a.built_at).localeCompare(String(b.built_at)))){
    const value=row.first_buy;
    if(!value?.forecast_key)continue;
    const old=firstBuy.get(row.race_key);
    if(!old||value.generated_at<old.generated_at||value.forecast_key===old.forecast_key)firstBuy.set(row.race_key,value);
  }
  const buys=[...firstBuy.values()],settled=buys.filter(row=>row.settled&&!row.excluded);
  return {
    revision: RESEARCH_TABLE_REVISION,
    expected_races: Array.isArray(races) ? races.length : null,
    rows: values.length,
    with_forecast: values.filter(row => row.coverage?.has_forecast).length,
    without_forecast: values.filter(row => !row.coverage?.has_forecast).length,
    with_result: values.filter(row => row.coverage?.has_result_summary || row.coverage?.has_result).length,
    with_result_details: values.filter(row => row.coverage?.has_result).length,
    with_verification: values.filter(row => row.coverage?.has_verification).length,
    probability_ready: values.filter(row => row.probability?.status === 'READY').length,
    probability_calibrated: values.filter(row => row.probability?.probability_calibrated === true).length,
    buy_selected: values.filter(row => row.decision?.status === 'BUY').length,
    legacy_live_rows: values.filter(row => row.record_mode_source === 'LEGACY_NULL_AS_LIVE').length,
    missing_reasons: reasons,
    buy_accounting: {
      unit: 'FIRST_CONFIRMED_PRE_DEADLINE_BUY_PER_RACE',
      races: buys.length, settled: settled.length,
      hits: settled.filter(row => row.hit === true).length,
      excluded:buys.filter(row=>row.excluded).length,
      stake:settled.every(row=>finite(row.stake))?settled.reduce((n,r)=>n+r.stake,0):null,
      returned:settled.every(row=>finite(row.returned))?settled.reduce((n,r)=>n+r.returned,0):null,
    },
  };
}
