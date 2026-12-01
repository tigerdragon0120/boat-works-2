// One row per race, built only from data that was already saved: the frozen
// forecast, the verification record and the official result. No external call
// and no write to any existing prediction or verification record.
import {buildTrifectaProbability,TRIFECTA_PROBABILITY_REVISION} from './v8TrifectaProbability.js';
import {buildClassPlacement,PLACEMENT_REVISION} from './v8ClassPlacement.js';

export const RESEARCH_TABLE_REVISION = 'V8_RESEARCH_TABLE_1';
const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => finite(value) ? Math.round(value * 1000) / 1000 : null;
const time = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const ms = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : value + 'Z');
  return Number.isFinite(ms) ? ms : null;
};
const STAGE_ORDER = { FINAL: 3, PRE: 2, DAY_BEFORE: 1 };

/**
 * The row follows the most complete pre-deadline hypothesis that was actually
 * saved: a complete FINAL, then FINAL, then PRE, then DAY_BEFORE. REPLAY is never
 * mixed into a LIVE row.
 */
export function selectResearchForecast(forecasts = [], raceId) {
  const rows = (Array.isArray(forecasts) ? forecasts : [])
    .filter(row => row && row.race_id === raceId && (row.record_mode == null || row.record_mode === 'LIVE'))
    .filter(row => row.forecast_key && row.generated_at && row.deadline && time(row.generated_at) < time(row.deadline))
    .sort((a, b) => (time(b.generated_at) || 0) - (time(a.generated_at) || 0));
  if (!rows.length) return null;
  const finalComplete = rows.find(row => row.stage === 'FINAL' && row.exhibition_complete === true);
  if (finalComplete) return finalComplete;
  return [...rows].sort((a, b) => (STAGE_ORDER[b.stage] || 0) - (STAGE_ORDER[a.stage] || 0))[0];
}

function boatRow(boat, entry, placementRow, resultBoat, courseOf) {
  return {
    boat_number: boat?.boat_number ?? entry?.boat_number ?? null,
    registration_number: boat?.registration_number || entry?.registration_number || entry?.register_number || null,
    grade: boat?.player_class ?? entry?.player_class ?? null,
    course_expected: boat?.expected_course ?? entry?.entry_course ?? null,
    course_observed: boat?.observed_course ?? resultBoat?.course ?? null,
    course_used: courseOf(boat),
    national_win_rate: boat?.national_win_rate ?? entry?.national_win_rate ?? null,
    local_win_rate: boat?.local_win_rate ?? entry?.local_win_rate ?? null,
    national_2rate: boat?.national_2rate ?? entry?.national_2rate ?? entry?.national_f2_rate ?? null,
    course_first_rate: placementRow?.course_first_rate ?? boat?.course_win_percent ?? null,
    course_first_basis: placementRow?.course_first_basis ?? null,
    course_sample_size: placementRow?.course_sample_size ?? boat?.course_sample_size ?? null,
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
    finish: resultBoat?.finish_order ?? resultBoat?.finish ?? null,
    result_st: resultBoat?.st ?? null,
    result_course: resultBoat?.course ?? null,
  };
}

export function buildResearchRow({ race, forecast, verification = null, result = null, provenance = null, entries = [] } = {}) {
  if (!race || !forecast) return null;
  const stage = forecast.stage;
  const complete = forecast.exhibition_complete === true;
  const courseOf = boat => (stage === 'FINAL' && complete ? boat?.observed_course : boat?.expected_course) ?? null;
  // Forecasts saved before the placement and probability layers exist are read
  // with those layers derived from their own frozen boats. The row states which
  // one it holds, so a derived value is never mistaken for a stored prediction.
  const placement = forecast.class_placement || (forecast.boats?.length
    ? buildClassPlacement({boats:forecast.boats,stage,exhibitionComplete:complete,
      venueProfile:forecast.venue_evidence?.profile||null,weatherEvidence:forecast.weather_evidence||null})
    : null);
  const probability = forecast.probability_model || (forecast.boats?.length
    ? buildTrifectaProbability({boats:forecast.boats,placement,stage,exhibitionComplete:complete}) : null);
  const placementByBoat = new Map((placement?.boats || []).map(row => [row.boat_number, row]));
  const resultBoats = new Map((result?.boats || []).map(row => [row.boat_number, row]));
  const boatNumbers = [...new Set([
    ...(forecast.boats || []).map(row => row.boat_number),
    ...(entries || []).map(row => row.boat_number),
  ])].sort((a, b) => a - b);
  const boats = boatNumbers.map(number => boatRow(
    (forecast.boats || []).find(row => row.boat_number === number),
    (entries || []).find(row => row.boat_number === number),
    placementByBoat.get(number),
    resultBoats.get(number),
    courseOf,
  ));
  const missing = [...new Set([
    ...(forecast.missing || []),
    ...(boats.some(row => row.course_first_basis === 'UNAVAILABLE' || row.course_first_basis == null) ? ['PLACEMENT_COURSE_FIRST_UNAVAILABLE'] : []),
    ...(probability?.status !== 'READY' ? ['PROBABILITY_UNAVAILABLE'] : []),
    ...(!verification ? ['VERIFICATION_PENDING'] : []),
    ...(!result ? ['RESULT_PENDING'] : []),
  ])];
  const builtAt = new Date().toISOString();
  return {
    research_key: `${race.race_key}|${stage}|${forecast.forecast_key}`,
    race_key: race.race_key, race_id: race.id, race_date: race.race_date,
    venue_code: race.venue_code, venue_name: race.venue_name || race.venue || '', race_number: race.race_number,
    stage, forecast_id: forecast.id || null, forecast_key: forecast.forecast_key,
    forecast_revision: forecast.revision || null, record_mode: forecast.record_mode || 'LIVE',
    snapshot: {
      input_as_of: forecast.input_as_of || null, generated_at: forecast.generated_at,
      deadline: forecast.deadline, forecast_created_at: forecast.created_date || null,
      result_finished_at: result?.finished_at || null,
      fetched_at: provenance?.fetched_at || null, available_at: provenance?.fetched_at || provenance?.created_date || null,
    },
    environment: {
      pre_race_weather: forecast.conditions?.weather || null,
      wind_direction: forecast.conditions?.wind_direction || null,
      wind_speed: forecast.conditions?.wind_speed ?? null,
      wave_height: forecast.conditions?.wave_height ?? null,
      tide: forecast.conditions?.tide ?? null,
      used_for_scoring: forecast.conditions?.used_for_scoring === true,
      venue_weather_status: forecast.weather_evidence?.status || null,
      venue_weather_applied: forecast.weather_evidence?.applied === true,
      venue_weather_sample: forecast.weather_evidence?.sample_size ?? null,
      note: forecast.weather_evidence?.applied === true ? '場×環境の実績を展開評価に反映済み' : '同条件の実績不足のため環境補正は中立',
    },
    boats,
    placement: placement ? {
      revision: placement.revision || PLACEMENT_REVISION, status: placement.status,
      source: forecast.class_placement ? 'STORED' : 'DERIVED_FROM_FROZEN_INPUTS',
      head: placement.head || [], relative: placement.relative || null, environment: placement.environment || null,
      grade_used_for_scoring: false,
    } : null,
    probability: probability ? {
      revision: probability.revision || TRIFECTA_PROBABILITY_REVISION, status: probability.status,
      source: forecast.probability_model ? 'STORED' : 'DERIVED_FROM_FROZEN_INPUTS',
      calibration: probability.calibration || 'UNCALIBRATED', probability_calibrated: probability.probability_calibrated === true,
      head: (probability.head || []).slice(0, 6), top: probability.top || null,
      combination_count: probability.checks?.combination_count ?? null,
      probability_sum: probability.checks?.probability_sum ?? null,
      head_marginal_max_error: probability.checks?.head_marginal_max_error ?? null,
    } : null,
    decision: {
      status: forecast.decision?.status || null, tickets: forecast.decision?.tickets || [],
      reasons: forecast.decision?.reasons || [],
      expected_value_status: forecast.expected_value?.status || 'UNAVAILABLE',
      expected_recovery: forecast.expected_value?.expected_recovery ?? null,
      buy_changed: false,
    },
    verification: verification ? {
      status: verification.status || null, research_hit: verification.research_hit ?? null,
      buy_selected: verification.buy_selected === true, buy_hit: verification.buy_hit ?? null,
      result_trifecta: verification.result_trifecta || null, result_payout: verification.result_payout ?? null,
      research_return: verification.research_return ?? null, research_stake: verification.research_stake ?? null,
      model_agreement: verification.model_agreement || null,
    } : null,
    result: result ? {
      trifecta: result.result_trifecta || null, payout: result.payout ?? null,
      finish_order: result.finish_order || [], winning_method: result.winning_method || null,
      refund: (result.boats || []).some(row => row?.f_flag === 'F' || row?.f_flag === 'L') || false,
      boats: (result.boats || []).map(row => ({ boat_number: row.boat_number, finish: row.finish_order ?? row.finish ?? null,
        course: row.course ?? null, st: row.st ?? null, winning_method: row.winning_method || null, f_flag: row.f_flag || null })),
      source: result.source || null,
    } : null,
    missing,
    coverage: { has_forecast: true, has_verification: !!verification, has_result: !!result },
    revisions: {
      forecast: forecast.revision || null, placement: placement?.revision || null,
      probability: probability?.revision || null, settlement: verification?.revision || null,
      research_table: RESEARCH_TABLE_REVISION,
    },
    built_at: builtAt,
  };
}

/** Coverage of a day's research table, used by the read path. */
export function researchCoverage(rows = [], races = []) {
  const latest = new Map();
  for (const row of [...rows].sort((a, b) => String(a.built_at).localeCompare(String(b.built_at)))) latest.set(row.race_key, row);
  const values = [...latest.values()];
  const reasons = {};
  for (const row of values) for (const reason of row.missing || []) reasons[reason] = (reasons[reason] || 0) + 1;
  return {
    revision: RESEARCH_TABLE_REVISION,
    expected_races: Array.isArray(races) ? races.length : null,
    rows: values.length,
    with_result: values.filter(row => row.coverage?.has_result).length,
    with_verification: values.filter(row => row.coverage?.has_verification).length,
    probability_ready: values.filter(row => row.probability?.status === 'READY').length,
    probability_calibrated: values.filter(row => row.probability?.probability_calibrated === true).length,
    buy_selected: values.filter(row => row.decision?.status === 'BUY').length,
    missing_reasons: reasons,
  };
}