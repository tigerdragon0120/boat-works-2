// V9 learning sample: one compact, append-only record per settled race, built
// only from the already-saved research row and race metadata.
// No external fetch, no write to an existing prediction / verification / result.
//
// Rules kept from the rest of this app:
//  - a boat number and an actual entry course are different facts;
//  - an unknown environment value stays unknown (never 0 / never guessed);
//  - a wind direction is only converted to head/tail/cross when the source
//    itself states it relatively (official compass codes are NOT geometry);
//  - the payout is used for post-race analysis only.
import {normalizeVenueWeatherCondition} from './v8VenueWeather.js';

export const V9_SAMPLE_REVISION = 'V9_RACE_SAMPLE_1';
export const PAYOUT_BANDS = [
  ['LT1000', 0, 999], ['1000_2999', 1000, 2999], ['3000_4999', 3000, 4999],
  ['5000_9999', 5000, 9999], ['10000_29999', 10000, 29999], ['30000_99999', 30000, 99999],
  ['GE100000', 100000, Infinity],
];
export const BAND_KEYS = PAYOUT_BANDS.map(([key]) => key);
export const BAND_LABELS = {
  LT1000: '1,000円未満', '1000_2999': '1,000〜2,999円', '3000_4999': '3,000〜4,999円',
  '5000_9999': '5,000〜9,999円', '10000_29999': '1万〜29,999円',
  '30000_99999': '3万〜99,999円', GE100000: '10万円以上',
};
export const WINNING_METHODS = ['ESCAPE', 'SASHI', 'MAKURI', 'MAKURISASHI', 'NUKI', 'MEGUMARE'];
export const METHOD_LABELS = {
  ESCAPE: '逃げ', SASHI: '差し', MAKURI: 'まくり', MAKURISASHI: 'まくり差し', NUKI: '抜き', MEGUMARE: '恵まれ',
};
const METHOD_KEYS = Object.fromEntries(Object.entries(METHOD_LABELS)
  .flatMap(([key, label]) => [[key, key], [label, key]]));
// A race-level method label describes the winner only; a loser's own field is
// never promoted to the race's method.

const finite = value => typeof value === 'number' && Number.isFinite(value);
const number = value => {
  if (finite(value)) return value;
  if (typeof value !== 'string' || !/^-?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const course = value => {
  const parsed = number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 6 ? parsed : null;
};
const legalTicket = value => typeof value === 'string' && /^[1-6]-[1-6]-[1-6]$/.test(value)
  && new Set(value.split('-')).size === 3;

export function payoutBand(payout) {
  const value = number(payout);
  if (value === null || value <= 0) return null;
  const found = PAYOUT_BANDS.find(([, low, high]) => value >= low && value <= high);
  return found ? found[0] : null;
}

export function normalizeWinningMethod(value) {
  const text = String(value ?? '').normalize('NFKC').replace(/\s+/g, '').trim();
  return METHOD_KEYS[text] || null;
}

/**
 * Only a source that already speaks relatively can be classified. Compass text
 * and official icon codes stay UNRESOLVED and are bucketed per venue, so a
 * venue's own direction effect is learned empirically instead of invented.
 */
export function relativeWindClass(directionBasis, directionLabel) {
  if (directionBasis === 'CALM') return 'CALM';
  if (directionBasis !== 'RELATIVE_TEXT') return 'UNRESOLVED';
  const text = String(directionLabel ?? '').normalize('NFKC').replace(/\s+/g, '');
  if (/向かい|向い/.test(text)) return 'HEADWIND';
  if (/追い/.test(text)) return 'TAILWIND';
  if (/横/.test(text)) return 'CROSSWIND';
  return 'UNRESOLVED';
}

const safeKey = value => String(value ?? '').replace(/[^0-9A-Za-z_:.-]/g, '_').slice(0, 40);

function environmentOf(research) {
  const env = research?.environment || {};
  const condition = normalizeVenueWeatherCondition({
    wind_dir: env.wind_direction, wind_speed: env.wind_speed, wave_height: env.wave_height,
  });
  const windClass = condition.ok ? relativeWindClass(condition.direction_basis, condition.direction_label) : 'UNRESOLVED';
  return {
    weather: env.pre_race_weather?.weather || null,
    wind_direction: env.wind_direction ?? null,
    direction_key: condition.ok ? condition.direction_key : null,
    direction_basis: condition.ok ? condition.direction_basis : null,
    wind_class: windClass,
    // UNRESOLVED keeps its own raw identifier: a per-venue bucket, not a guess.
    wind_key: windClass === 'UNRESOLVED'
      ? (condition.ok ? 'RAW:' + safeKey(condition.direction_key) : 'MISSING')
      : windClass,
    wind_speed: number(env.wind_speed),
    wind_speed_band: condition.ok ? condition.wind_speed_band : null,
    wave_height: number(env.wave_height),
    wave_height_band: condition.ok ? condition.wave_height_band : null,
    tide: env.tide ?? null,
    observed_at: env.observed_at || null,
    fetched_at: env.fetched_at || null,
    available_at: env.available_at || null,
    used_for_scoring: env.used_for_scoring === true,
    status: env.venue_weather_status || env.weather_reason || null,
    source: 'V8_RACE_RESEARCH',
  };
}

/**
 * Build one sample. Returns {ok:false, reason} when the race cannot be learned
 * from yet (no confirmed payout, or no per-boat finishing detail).
 */
export function buildRaceSample({race, research, revision = V9_SAMPLE_REVISION} = {}) {
  if (!race?.race_key || !race?.race_date || !research) return {ok: false, reason: 'NO_INPUT'};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(race.race_date)) return {ok: false, reason: 'INVALID_DATE'};
  if (research.race_key && research.race_key !== race.race_key) return {ok: false, reason: 'RACE_MISMATCH'};
  if (research.record_mode === 'REPLAY') return {ok: false, reason: 'REPLAY_EXCLUDED'};
  const result = research.result || null;
  const trifecta = result?.trifecta || null;
  const payout = number(result?.payout);
  if (!legalTicket(trifecta) || payout === null || payout <= 0) return {ok: false, reason: 'RESULT_INCOMPLETE'};

  const detail = new Map((result?.boats || [])
    .filter(row => Number.isInteger(Number(row?.boat_number)))
    .map(row => [Number(row.boat_number), row]));
  const forecastBoats = (research.boats || []).filter(row => Number.isInteger(Number(row?.boat_number)));
  const finished = forecastBoats.filter(row => Number.isInteger(number(detail.get(Number(row.boat_number))?.finish)));
  if (finished.length < 3) return {ok: false, reason: 'RESULT_DETAILS_PENDING'};

  const boats = forecastBoats.map(row => {
    const boatNumber = Number(row.boat_number);
    const own = detail.get(boatNumber) || null;
    const finish = own ? number(own.finish) : null;
    return {
      boat_number: boatNumber,
      // Course at forecast time and the course actually taken are separate.
      course: course(row.course_used ?? row.course_expected ?? row.course_observed),
      course_observed: course(row.course_observed),
      national_win_rate: number(row.national_win_rate),
      local_win_rate: number(row.local_win_rate),
      motor_2rate: number(row.motor_2rate),
      avg_st: number(row.avg_st),
      exhibition_time: number(row.exhibition_time),
      exhibition_st: number(row.exhibition_st),
      grade: row.grade || null,
      finish: finish !== null && Number.isInteger(finish) ? finish : null,
      result_course: own ? course(own.course) : null,
      result_st: own ? number(own.st) : null,
      f_flag: own?.f_flag || null,
    };
  });

  const byFinish = new Map(boats.filter(row => row.finish !== null).map(row => [row.finish, row]));
  const head = byFinish.get(1) || null;
  const second = byFinish.get(2) || null;
  const third = byFinish.get(3) || null;
  const headBoat = Number(trifecta.split('-')[0]);
  const refund = result?.refund === true || boats.some(row => row.f_flag === 'F' || row.f_flag === 'L');

  const featureBoats = boats.filter(row => row.course !== null && row.national_win_rate !== null);
  // Only model-breaking gaps disqualify a race. A missing weather record or an
  // all-zero motor table is a warning: the value stays unknown and is never
  // read as "weak".
  const missing = [];
  const warnings = [];
  if (featureBoats.length < 4) missing.push('BOAT_FEATURES_INCOMPLETE');
  if (new Set(featureBoats.map(row => row.course)).size !== featureBoats.length) missing.push('COURSE_DUPLICATE');
  if (!head) missing.push('HEAD_COURSE_UNKNOWN');
  if (boats.length && boats.every(row => row.motor_2rate === 0)) warnings.push('MOTOR_STATS_ALL_ZERO');
  if (!research.environment?.wind_speed && !research.environment?.wind_direction) warnings.push('WEATHER_NOT_SAVED');

  return {
    ok: true,
    sample: {
      sample_key: `${race.race_key}|${revision}`,
      revision,
      race_key: race.race_key,
      race_id: race.id || research.race_id || null,
      race_date: race.race_date,
      venue_code: String(race.venue_code ?? research.venue_code ?? '').padStart(2, '0'),
      venue_name: race.venue_name || race.venue || research.venue_name || '',
      race_number: number(race.race_number ?? research.race_number),
      grade: race.grade || null,
      is_womens: race.is_womens === true,
      series_day: number(race.series_day),
      program_role: race.program_role || race.race_type || null,
      race_type: race.race_type || null,
      stage: research.stage || null,
      source_research_key: research.research_key || null,
      source_revision: research.revisions?.research_table || research.revision || null,
      trifecta,
      payout,
      payout_band: payoutBand(payout),
      head_boat: Number.isInteger(headBoat) ? headBoat : null,
      head_course: head?.result_course ?? null,
      second_course: second?.result_course ?? null,
      third_course: third?.result_course ?? null,
      winning_method: normalizeWinningMethod(result?.winning_method),
      refund,
      finish_order: Array.isArray(result?.finish_order) ? result.finish_order.map(Number).filter(Number.isInteger) : [],
      result_source: result?.source || null,
      environment: environmentOf(research),
      boats,
      learning: {usable: missing.length === 0, missing, warnings},
      built_at: new Date().toISOString(),
    },
  };
}

/** Races usable for head-model fitting: unique courses, known head, full win rates. */
export function sampleFeatures(sample) {
  if (!sample?.learning?.usable) return null;
  const boats = (sample.boats || []).filter(row => row.course !== null && row.finish !== null
    && row.national_win_rate !== null);
  if (boats.length < 4 || new Set(boats.map(row => row.course)).size !== boats.length) return null;
  const head = boats.find(row => row.finish === 1);
  if (!head) return null;
  return {
    race_date: sample.race_date,
    venue_code: sample.venue_code,
    payout_band: sample.payout_band,
    head_course: sample.head_course,
    boats: boats.map(row => ({
      boat_number: row.boat_number,
      course: row.course,
      finish: row.finish,
      win: row.national_win_rate,
      local: row.local_win_rate,
      // A zero motor rate is missing data, not a slow motor.
      motor: row.motor_2rate > 0 ? row.motor_2rate : null,
      // An ST outside the physically valid band is treated as unknown.
      start: row.avg_st !== null && row.avg_st > 0.02 && row.avg_st < 1 ? -row.avg_st : null,
    })),
    head: head.boat_number,
  };
}