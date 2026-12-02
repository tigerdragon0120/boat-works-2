// Empirical corrections to the SAME frozen, pre-placement head model.
// Each target is observed first-place (0/1) minus that model's head probability.
// This learns a model error conditional on the field, rather than adding a
// second unconditional grade / course / ability bonus. It is NOT calibration.
export const CONTEXT_PROFILE_REVISION = 'V8_PLACEMENT_CONTEXT_2';
export const PLACEMENT_BASELINE_REVISION = 'V8_PLACEMENT_BASELINE_2';
export const CONTEXT_HEAD_TEMPERATURE = 7;
export const CONTEXT_SCORE_CAP = 4;

const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => finite(value) ? Math.round(value * 1e8) / 1e8 : null;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const mean = values => values.length && values.every(finite)
  ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const time = value => {
  if (finite(value) && value > 0) return value;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const iso = value => time(value) == null ? null : new Date(time(value)).toISOString();
const gradeOrder = { A1: 4, A2: 3, B1: 2, B2: 1 };
const grade = value => gradeOrder[String(value ?? '').trim().toUpperCase()] ?? null;
const venue = value => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 24 ? String(n).padStart(2, '0') : null;
};
const numberIn = (value, min, max) => finite(value) && value >= min && value <= max ? value : null;
const band = (value, threshold) => !finite(value) ? 'UNKNOWN'
  : value > threshold ? 'OVER' : value < -threshold ? 'UNDER' : 'CLOSE';
const key = (level, parts) => level + ':' + JSON.stringify(parts);
function hash(value) {
  let out = 2166136261;
  for (const char of JSON.stringify(value)) { out ^= char.charCodeAt(0); out = Math.imul(out, 16777619); }
  return (out >>> 0).toString(16).padStart(8, '0');
}
function addReason(reasons, reason) { reasons[reason] = (reasons[reason] || 0) + 1; }

function normalizeBoats(boats, { stage, exhibitionComplete = false, historical = false } = {}) {
  if (!Array.isArray(boats) || boats.length !== 6) return { ok: false, reason: 'SIX_BOATS_REQUIRED', boats: [] };
  if (boats.some(boat => boat?.active === false)) return { ok: false, reason: 'NONSTANDARD_ACTIVE_FIELD', boats: [] };
  const rows = boats.map(boat => {
    const course = historical ? boat?.course_used
      : stage === 'FINAL' && exhibitionComplete ? boat?.observed_course : boat?.expected_course;
    return {
      boat_number: boat?.boat_number,
      registration_number: String(boat?.registration_number ?? '').trim(),
      course,
      grade_rank: grade(historical ? boat?.grade : boat?.player_class),
      // National win-rate points remain points; they never become a first rate.
      win_rate_point: numberIn(boat?.national_win_rate, 0, 10),
      avg_st: numberIn(boat?.avg_st, 0, 1),
      finish: historical ? boat?.finish : null,
    };
  });
  const validNumbers = values => values.length === 6 && new Set(values).size === 6
    && values.every(value => Number.isInteger(value) && value >= 1 && value <= 6);
  if (!validNumbers(rows.map(boat => boat.boat_number))) return { ok: false, reason: 'BOAT_MAPPING_INVALID', boats: rows };
  if (!validNumbers(rows.map(boat => boat.course))) return { ok: false, reason: 'COURSE_MAPPING_INVALID', boats: rows };
  if (rows.some(boat => !boat.registration_number)
    || new Set(rows.map(boat => boat.registration_number)).size !== 6) {
    return { ok: false, reason: 'REGISTRATION_MAPPING_INVALID', boats: rows };
  }
  if (rows.some(boat => boat.win_rate_point == null)) return { ok: false, reason: 'RELATIVE_ABILITY_MISSING', boats: rows };
  if (historical && !validNumbers(rows.map(boat => boat.finish))) return { ok: false, reason: 'RESULT_NOT_SIX_CLASSIFIED_BOATS', boats: rows };
  return { ok: true, boats: rows.sort((a, b) => a.boat_number - b.boat_number) };
}

function headMap(value) {
  if (!Array.isArray(value) && value?.revision != null && value.revision !== PLACEMENT_BASELINE_REVISION) return null;
  const rows = Array.isArray(value) ? value : value?.head;
  if (!Array.isArray(rows) || rows.length !== 6) return null;
  const result = new Map();
  let total = 0;
  for (const row of rows) {
    const n = row?.boat_number, p = row?.probability;
    if (!Number.isInteger(n) || n < 1 || n > 6 || result.has(n) || !finite(p) || p < 0 || p > 1) return null;
    result.set(n, p); total += p;
  }
  return Math.abs(total - 1) <= 1e-6 ? result : null;
}

function weatherContext(input, decisionAt) {
  const source = input?.current_weather || input?.pre_race_weather;
  const row = source && typeof source === 'object' ? source : input;
  const unavailable = reason => ({ key: null, reason });
  if (!row || typeof row !== 'object') return unavailable('WEATHER_UNAVAILABLE');
  if (row.kind === 'RESULT_ACTUAL' || row.weather_kind === 'RESULT_ACTUAL'
    || row.source_scope === 'RESULT_PAGE_OWN_RACE') return unavailable('RESULT_WEATHER_NOT_PREDICTIVE');
  const observed = time(row.observed_at ?? row.weather_observed_at ?? input?.observed_at);
  const fetched = time(row.fetched_at ?? input?.fetched_at);
  const available = time(row.available_at ?? input?.available_at);
  if (observed == null) return unavailable('WEATHER_OBSERVATION_TIME_UNKNOWN');
  if (fetched == null && available == null) return unavailable('WEATHER_AVAILABLE_AT_UNKNOWN');
  if (decisionAt == null || Math.max(observed, fetched ?? -Infinity, available ?? -Infinity) > decisionAt) {
    return unavailable('WEATHER_FROM_FUTURE');
  }
  const speed = numberIn(row.wind_speed, 0, 100), wave = numberIn(row.wave_height, 0, 1000);
  const icon = row.wind_icon_code;
  const direction = typeof row.wind_direction === 'string' ? row.wind_direction.trim()
    : typeof row.wind_dir === 'string' ? row.wind_dir.trim()
      : Number.isInteger(icon) && icon >= 0 ? 'ICON_' + icon : null;
  if (speed == null || wave == null || !direction) return unavailable('WEATHER_CONDITION_MISSING');
  const speedBand = speed < 3 ? 'LT3' : speed < 5 ? '3_5' : speed < 8 ? '5_8' : 'GE8';
  const waveBand = wave < 3 ? 'LT3' : wave < 6 ? '3_6' : wave < 10 ? '6_10' : 'GE10';
  return { key: [direction, speedBand, waveBand], reason: null,
    observed_at: iso(observed), available_at: iso(Math.max(fetched ?? -Infinity, available ?? -Infinity)) };
}

function features(boat, field, stage) {
  const inside = field.filter(other => other.course < boat.course);
  const outside = field.filter(other => other.course > boat.course);
  const peers = inside.length ? inside : outside;
  const abilityGap = boat.win_rate_point - mean(peers.map(other => other.win_rate_point));
  const outsideGap = outside.length ? boat.win_rate_point - mean(outside.map(other => other.win_rate_point)) : null;
  const gradeGap = finite(boat.grade_rank) && peers.every(other => finite(other.grade_rank))
    ? boat.grade_rank - mean(peers.map(other => other.grade_rank)) : null;
  const startGap = finite(boat.avg_st) && peers.every(other => finite(other.avg_st))
    ? mean(peers.map(other => other.avg_st)) - boat.avg_st : null;
  // PRE and FINAL have different baseline models. Their residuals must never
  // be pooled merely because the same athletes and courses are present.
  const coarse = [stage, boat.course, band(abilityGap, .75)];
  const detailed = finite(gradeGap) && finite(startGap)
    ? [...coarse, band(gradeGap, .5), band(startGap, .02), outside.length ? band(outsideGap, .75) : 'NO_OUTSIDE'] : null;
  return {
    stage, course: boat.course, win_rate_point: boat.win_rate_point,
    inside_boats: inside.map(other => other.boat_number), outside_boats: outside.map(other => other.boat_number),
    comparison_basis: inside.length ? 'INSIDE_OPPONENTS' : 'OUTSIDE_OPPONENTS',
    relative_ability_point_gap: round(abilityGap), relative_grade_gap: round(gradeGap),
    relative_st_advantage: round(startGap), outside_ability_point_gap: round(outsideGap),
    coarse, detailed,
  };
}

function hierarchy(feature, venueCode, weather) {
  const rows = [{ basis: 'NATIONAL_COURSE_RELATIVE_ABILITY',
    key: key('NATIONAL_COARSE', feature.coarse) }];
  if (feature.detailed) rows.push({ basis: 'NATIONAL_RELATIVE_CONFIGURATION',
    key: key('NATIONAL_DETAIL', feature.detailed) });
  if (venueCode) rows.push({ basis: 'VENUE_COURSE_RELATIVE_ABILITY',
    key: key('VENUE_COARSE', [venueCode, ...feature.coarse]) });
  if (venueCode && feature.detailed) rows.push({ basis: 'VENUE_RELATIVE_CONFIGURATION',
    key: key('VENUE_DETAIL', [venueCode, ...feature.detailed]) });
  if (venueCode && feature.detailed && weather?.key) rows.push({ basis: 'VENUE_WEATHER_RELATIVE_CONFIGURATION',
    key: key('VENUE_WEATHER', [venueCode, ...weather.key, ...feature.detailed]) });
  return rows;
}

function inspectRow(row, cutoff) {
  if (!row || typeof row.race_key !== 'string' || !row.race_key) return { reason: 'RACE_KEY_MISSING' };
  if (row.record_mode != null && row.record_mode !== 'LIVE') return { reason: 'NOT_LIVE' };
  if (!['DAY_BEFORE', 'PRE', 'FINAL'].includes(row.stage)) return { reason: 'STAGE_INVALID' };
  if (row.coverage?.has_result !== true || row.result?.refund === true || row.result?.cancelled === true) return { reason: 'RESULT_UNUSABLE' };
  const snapshot = row.snapshot || {};
  const generated = time(snapshot.generated_at), created = time(snapshot.forecast_created_at);
  const inputAt = time(snapshot.input_as_of), deadline = time(snapshot.deadline), built = time(row.built_at);
  if ([generated, created, inputAt, deadline, built].some(value => value == null)) return { reason: 'INPUT_TIMESTAMPS_MISSING' };
  if (generated >= deadline || created >= deadline || inputAt > generated) return { reason: 'INPUT_NOT_FROZEN_PRE_DEADLINE' };
  if (Math.max(created, built, inputAt, generated) > cutoff) return { reason: 'INPUT_FROM_FUTURE' };
  const available = time(snapshot.available_at), fetched = time(snapshot.fetched_at);
  const finished = time(snapshot.result_finished_at);
  if (available == null && fetched == null) return { reason: 'RESULT_AVAILABLE_AT_UNKNOWN' };
  const resultAt = Math.max(available ?? -Infinity, fetched ?? -Infinity, finished ?? -Infinity);
  if (resultAt >= cutoff) return { reason: 'RESULT_NOT_AVAILABLE_BEFORE_AS_OF' };
  if (resultAt < deadline || (finished != null && finished < generated)) return { reason: 'RESULT_TIMING_INCONSISTENT' };
  if (row.placement_baseline?.revision !== PLACEMENT_BASELINE_REVISION) return { reason: 'BASELINE_REVISION_MISMATCH' };
  const baseline = headMap(row.placement_baseline);
  if (!baseline) return { reason: 'BASELINE_DISTRIBUTION_INVALID' };
  const mapping = normalizeBoats(row.boats, { historical: true, stage: row.stage });
  if (!mapping.ok) return { reason: mapping.reason };
  const trifecta = row.result?.trifecta;
  if (typeof trifecta !== 'string' || !/^[1-6]-[1-6]-[1-6]$/.test(trifecta)
    || new Set(trifecta.split('-')).size !== 3) return { reason: 'RESULT_TRIFECTA_INVALID' };
  const expectedTop = [...mapping.boats].sort((a, b) => a.finish - b.finish).slice(0, 3).map(boat => boat.boat_number).join('-');
  if (trifecta !== expectedTop) return { reason: 'RESULT_BOAT_MISMATCH' };
  const venueCode = venue(row.venue_code);
  if (!venueCode) return { reason: 'VENUE_INVALID' };
  return { row, boats: mapping.boats, baseline, venueCode, generated, built, resultAt,
    weather: weatherContext(row.environment, generated) };
}

/** Build one immutable, content-addressed profile. No I/O and no wall-clock reads. */
export function buildPlacementContextProfile({ rows = [], asOf = null, minSamples = 20, priorStrength = 40 } = {}) {
  const cutoff = time(asOf);
  const minimum = Number.isInteger(minSamples) && minSamples > 0 ? minSamples : 20;
  const prior = finite(priorStrength) && priorStrength > 0 ? priorStrength : 40;
  const rejections = {}, weatherReasons = {}, candidates = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (cutoff == null) { addReason(rejections, 'AS_OF_UNKNOWN'); continue; }
    const inspected = inspectRow(row, cutoff);
    if (inspected.reason) addReason(rejections, inspected.reason); else candidates.push(inspected);
  }
  const stageOrder = { DAY_BEFORE: 1, PRE: 2, FINAL: 3 };
  candidates.sort((a, b) => a.row.race_key.localeCompare(b.row.race_key)
    || stageOrder[b.row.stage] - stageOrder[a.row.stage] || b.generated - a.generated || b.built - a.built
    || String(a.row.forecast_key ?? '').localeCompare(String(b.row.forecast_key ?? '')));
  const races = new Map();
  for (const candidate of candidates) if (!races.has(candidate.row.race_key)) races.set(candidate.row.race_key, candidate);
  const cells = {}, evidence = [];
  let trainedUntil = null;
  for (const candidate of races.values()) {
    const { row, boats, baseline, venueCode, weather, resultAt } = candidate;
    if (weather.reason) addReason(weatherReasons, weather.reason);
    trainedUntil = trainedUntil == null ? resultAt : Math.max(trainedUntil, resultAt);
    const raceEvidence = [];
    for (const boat of boats) {
      const feature = features(boat, boats, row.stage), expected = baseline.get(boat.boat_number), win = boat.finish === 1 ? 1 : 0;
      const levels = hierarchy(feature, venueCode, weather);
      for (const level of levels) {
        const cell = cells[level.key] || (cells[level.key] = {
          basis: level.basis, sample_size: 0, wins: 0, expected_wins: 0, residual_sum: 0,
        });
        cell.sample_size += 1; cell.wins += win; cell.expected_wins += expected; cell.residual_sum += win - expected;
      }
      raceEvidence.push([boat.boat_number, boat.registration_number, feature.coarse, feature.detailed, expected, win]);
    }
    evidence.push([row.race_key, row.forecast_key ?? null, venueCode, weather.key, raceEvidence]);
  }
  const stableCells = Object.fromEntries(Object.keys(cells).sort().map(cellKey => {
    const cell = cells[cellKey];
    return [cellKey, { ...cell, expected_wins: round(cell.expected_wins), residual_sum: round(cell.residual_sum),
      observed_rate: round(cell.wins / cell.sample_size), expected_rate: round(cell.expected_wins / cell.sample_size) }];
  }));
  const ready = Object.values(stableCells).some(cell => cell.sample_size >= minimum);
  const sampleKey = hash([CONTEXT_PROFILE_REVISION, PLACEMENT_BASELINE_REVISION, minimum, prior, evidence]);
  return {
    revision: CONTEXT_PROFILE_REVISION, baseline_revision: PLACEMENT_BASELINE_REVISION,
    status: ready ? 'READY' : races.size ? 'INSUFFICIENT_SAMPLE' : 'UNAVAILABLE',
    as_of: iso(asOf), available_at: iso(asOf), trained_until: iso(trainedUntil),
    profile_id: CONTEXT_PROFILE_REVISION + ':' + sampleKey, sample_key: sampleKey,
    sample_size: races.size * 6, race_count: races.size, candidate_rows: candidates.length,
    duplicate_rows_ignored: candidates.length - races.size, min_samples: minimum, prior_strength: prior,
    cells: stableCells, rejections, weather_reasons: weatherReasons,
    reasons: ready ? [] : [cutoff == null ? 'AS_OF_UNKNOWN' : races.size ? 'CONTEXT_SAMPLE_INSUFFICIENT' : 'NO_USABLE_FROZEN_RACES'],
    selection_policy: 'ONE_RACE_FINAL_THEN_PRE_LATEST_FROZEN_INPUT',
    effect_basis: 'OBSERVED_WIN_MINUS_FROZEN_BASELINE_HEAD',
    probability_calibrated: false,
  };
}

/** Apply at most ONE hierarchical residual correction per head, never sum levels. */
export function evaluatePlacementContext({ boats = [], profile = null, venueCode = null, stage = 'PRE',
  exhibitionComplete = false, weatherEvidence = null, asOf = null, baseHead = null } = {}) {
  const now = time(asOf), reasons = [];
  const mapping = normalizeBoats(boats, { stage, exhibitionComplete });
  if (!mapping.ok) reasons.push(mapping.reason);
  const baseline = headMap(baseHead);
  if (!baseline) reasons.push('BASELINE_DISTRIBUTION_INVALID');
  if (now == null) reasons.push('AS_OF_UNKNOWN');
  if (!profile || profile.revision !== CONTEXT_PROFILE_REVISION) reasons.push('PROFILE_REVISION_MISMATCH');
  else {
    if (profile.status !== 'READY') reasons.push('PROFILE_NOT_READY');
    if (profile.baseline_revision !== PLACEMENT_BASELINE_REVISION) reasons.push('PROFILE_BASELINE_MISMATCH');
    const available = time(profile.available_at), trained = time(profile.trained_until);
    if (available == null || trained == null) reasons.push('PROFILE_TIMESTAMPS_MISSING');
    else if (now != null && (available > now || trained >= now || trained > available)) reasons.push('PROFILE_FROM_FUTURE');
    if (!Number.isInteger(profile.min_samples) || profile.min_samples <= 0
      || !finite(profile.prior_strength) || profile.prior_strength <= 0) reasons.push('PROFILE_SETTINGS_INVALID');
  }
  const weather = weatherContext(weatherEvidence, now), venueId = venue(venueCode);
  const inputBoats = mapping.boats || [];
  const evaluations = inputBoats.map(boat => {
    const feature = mapping.ok ? features(boat, inputBoats, stage) : null;
    const neutral = { boat_number: boat.boat_number, course: boat.course,
      score_adjustment: 0, probability_delta: 0, learned_residual: 0, applied: false,
      basis: 'NEUTRAL', sample_size: 0, observed_rate: null, expected_rate: null,
      features: feature, hierarchy: [], reasons: [...reasons] };
    if (reasons.length) return neutral;
    const levels = hierarchy(feature, venueId, weather), trail = [];
    let posterior = 0, chosen = null;
    for (const level of levels) {
      const cell = profile.cells?.[level.key];
      const n = cell?.sample_size;
      const valid = Number.isInteger(n) && n >= profile.min_samples && finite(cell?.residual_sum)
        && finite(cell?.expected_wins) && finite(cell?.wins) && cell.wins >= 0 && cell.wins <= n
        && cell.expected_wins >= 0 && cell.expected_wins <= n
        && Math.abs(cell.residual_sum - (cell.wins - cell.expected_wins)) < 1e-5;
      if (!valid) {
        trail.push({ basis: level.basis, sample_size: finite(n) ? n : 0, applied: false, reason: 'CELL_INSUFFICIENT_OR_INVALID' });
        continue;
      }
      posterior = (cell.residual_sum + profile.prior_strength * posterior) / (n + profile.prior_strength);
      chosen = { ...cell, basis: level.basis };
      trail.push({ basis: level.basis, sample_size: n, applied: true,
        observed_rate: round(cell.wins / n), expected_rate: round(cell.expected_wins / n), residual: round(posterior) });
    }
    if (!chosen) return { ...neutral, hierarchy: trail, reasons: ['CONTEXT_SAMPLE_INSUFFICIENT', ...(weather.reason ? [weather.reason] : [])] };
    const p = baseline.get(boat.boat_number);
    if (!(p > 0)) return { ...neutral, hierarchy: trail, reasons: ['BASELINE_ZERO_PROBABILITY'] };
    const target = Math.abs(posterior) < 1e-12 ? p : clamp(p + posterior, 1e-9, 1 - 1e-9);
    const rawAdjustment = target === p ? 0 : CONTEXT_HEAD_TEMPERATURE * Math.log(target / p);
    const adjustment = clamp(rawAdjustment, -CONTEXT_SCORE_CAP, CONTEXT_SCORE_CAP);
    return {
      ...neutral, applied: Math.abs(adjustment) > 1e-12, score_adjustment: round(adjustment),
      probability_delta: round(target - p), learned_residual: round(posterior),
      target_probability_before_head_normalization: round(target), base_probability: round(p),
      score_cap_applied: Math.abs(rawAdjustment) > CONTEXT_SCORE_CAP,
      basis: chosen.basis, sample_size: chosen.sample_size,
      observed_rate: round(chosen.wins / chosen.sample_size), expected_rate: round(chosen.expected_wins / chosen.sample_size),
      hierarchy: trail, reasons: [...(weather.reason ? [weather.reason] : []),
        ...(feature.detailed ? [] : ['DETAILED_RELATIVE_FEATURES_MISSING'])],
    };
  });
  return {
    revision: CONTEXT_PROFILE_REVISION, status: reasons.length ? 'NEUTRAL'
      : evaluations.some(row => row.sample_size > 0) ? 'READY' : 'INSUFFICIENT_SAMPLE',
    profile_id: profile?.profile_id ?? null, sample_key: profile?.sample_key ?? null,
    profile_available_at: profile?.available_at ?? null, as_of: iso(asOf),
    boats: evaluations, applied: evaluations.some(row => row.applied), reasons,
    environment: weather, probability_calibrated: false,
    effect_basis: 'OBSERVED_WIN_MINUS_FROZEN_BASELINE_HEAD',
    note: '配置・環境に条件づけた既存頭モデルの残差を1回補正。級別による一律除外は行わない。',
  };
}
