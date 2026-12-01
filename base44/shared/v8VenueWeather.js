// Venue-specific observed outcome frequencies. Historical percentages are NOT
// calibrated race probabilities. Current inputs must predate the prediction.
export const VENUE_WEATHER_REVISION = 'V8_VENUE_WEATHER_1';
export const VENUE_WEATHER_MIN_SAMPLE = 30;
export const VENUE_WEATHER_PRIOR_STRENGTH = 60;
export const VENUE_WEATHER_MAX_ADJUSTMENT = 10;
const DAY = 86400000;
const METHODS = ['ESCAPE', 'SASHI', 'MAKURI', 'MAKURISASHI', 'NUKI', 'MEGUMARE'];
const METHOD_LABELS = {ESCAPE: '逃げ', SASHI: '差し', MAKURI: 'まくり', MAKURISASHI: 'まくり差し', NUKI: '抜き', MEGUMARE: '恵まれ'};
const METHOD_KEYS = Object.fromEntries(Object.entries(METHOD_LABELS).flatMap(([key, label]) => [[key, key], [label, key]]));
const COURSE_KEYS = ['1', '2', '3', '4', '5', '6'];
const SCENARIO_KEYS = COURSE_KEYS.flatMap(course => METHODS.map(method => course + '_' + method));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const number = value => value === null || value === undefined || value === '' || typeof value === 'boolean' ? null
  : Number.isFinite(Number(value)) ? Number(value) : null;
const integer = value => {const n = number(value); return Number.isInteger(n) ? n : null;};
const course = value => {const n = integer(value); return n >= 1 && n <= 6 ? n : null;};
const venue = value => {const n = integer(value); return n >= 1 && n <= 24 ? String(n).padStart(2, '0') : null;};
const method = value => METHOD_KEYS[String(value || '').normalize('NFKC').trim()] || null;
const round = value => Math.round(value * 1000) / 1000;
const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
const validDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const shiftDay = (value, offset) => new Date(Date.parse(value + 'T00:00:00Z') + offset * DAY).toISOString().slice(0, 10);
function time(value) {
  if (typeof value === 'number') return Number.isFinite(value) && Number.isFinite(new Date(value).getTime()) ? value : null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value !== 'string' || !validDay(value.slice(0, 10)) ||
      !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i.test(value)) return null;
  if (Number(value.slice(11, 13)) > 23 || Number(value.slice(14, 16)) > 59 || Number(value.slice(17, 19)) > 59) return null;
  const normalized = value.replace(/(\.\d{3})\d+/, '$1');
  const ms = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : normalized + 'Z');
  return Number.isFinite(ms) ? ms : null;
}
const iso = value => new Date(value).toISOString();
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : object(value) ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
    : JSON.stringify(value);
function fingerprint(value) {
  let hash = 2166136261;
  for (const byte of new TextEncoder().encode(canonical(value))) {hash ^= byte; hash = Math.imul(hash, 16777619);}
  return (hash >>> 0).toString(16).padStart(8, '0');
}
function freeze(value) {
  if (value && typeof value === 'object') {Object.values(value).forEach(freeze); Object.freeze(value);}
  return value;
}
const clone = value => JSON.parse(JSON.stringify(value));
const increment = (counts, key) => {counts[key] = (counts[key] || 0) + 1;};
const counts = () => ({sample_size: 0, course_counts: Object.fromEntries(COURSE_KEYS.map(key => [key, 0])),
  scenario_counts: Object.fromEntries(SCENARIO_KEYS.map(key => [key, 0]))});
function countOutcome(target, row) {
  target.sample_size++;
  target.course_counts[row.winner_course]++;
  target.scenario_counts[row.winner_course + '_' + row.method]++;
}
export function venueWeatherPeriod(raceDate) {
  return validDay(raceDate) ? {period_start: shiftDay(raceDate, -90), period_end: shiftDay(raceDate, -1)} : null;
}

// Wind icon codes, cardinal text, and explicit relative text are different
// coordinate systems. They remain separate; this module has no venue geometry.
export function normalizeVenueWeatherCondition(weather) {
  const speed = number(weather?.wind_speed);
  if (speed === null || speed < 0 || speed > 100) return {ok: false, reason: 'WIND_SPEED_MISSING_OR_INVALID'};
  const text = String(weather?.wind_dir ?? weather?.wind_direction ?? '').normalize('NFKC').replace(/\s+/g, '').trim();
  const icon = integer(weather?.wind_icon_code);
  let directionKey, directionLabel, directionBasis;
  if (speed === 0) {
    directionKey = 'CALM'; directionLabel = '無風'; directionBasis = 'CALM';
  } else if (/^(無風|静穏)$/.test(text)) return {ok: false, reason: 'CONFLICTING_CALM_WIND'};
  else if (text && !['-', '—', '不明', '未取得', 'UNKNOWN', 'null', 'undefined'].includes(text) && text.length <= 24) {
    directionBasis = /[追向横斜]/.test(text) ? 'RELATIVE_TEXT'
      : /^(北|南|東|西|北北東|東北東|東南東|南南東|南南西|西南西|西北西|北北西|北東|南東|南西|北西)$/.test(text) ? 'COMPASS_TEXT' : 'EXPLICIT_TEXT';
    directionKey = directionBasis + ':' + text; directionLabel = text;
  } else if (icon >= 1 && icon <= 16) {
    directionKey = 'OFFICIAL_ICON:' + icon; directionLabel = '公式風向コード ' + icon; directionBasis = 'OFFICIAL_ICON';
  } else return {ok: false, reason: 'WIND_DIRECTION_MISSING_OR_INVALID'};
  const waveRaw = weather?.wave_height, wave = number(waveRaw);
  if (waveRaw != null && waveRaw !== '' && (wave === null || wave < 0 || wave > 1000))
    return {ok: false, reason: 'WAVE_HEIGHT_INVALID'};
  const speedBand = speed < 3 ? '0_2' : speed < 5 ? '3_4' : speed < 8 ? '5_7' : '8_PLUS';
  const speedLabel = {'0_2': '0〜2m', '3_4': '3〜4m', '5_7': '5〜7m', '8_PLUS': '8m以上'}[speedBand];
  const waveBand = wave === null ? null : wave < 3 ? '0_2' : wave < 6 ? '3_5' : wave < 10 ? '6_9' : '10_PLUS';
  const waveLabel = waveBand === null ? null : {'0_2': '0〜2cm', '3_5': '3〜5cm', '6_9': '6〜9cm', '10_PLUS': '10cm以上'}[waveBand];
  return {ok: true, direction_key: directionKey, direction_label: directionLabel, direction_basis: directionBasis,
    wind_speed_band: speedBand, wind_speed_label: speedLabel, wave_height_band: waveBand, wave_height_label: waveLabel};
}
function conditionKey(condition, level) {
  return level + '|' + condition.direction_key + '|' + condition.wind_speed_band +
    (level === 'WIND_WAVE' ? '|' + condition.wave_height_band : '');
}
function normalizeOutcome(row, at) {
  const created = time(row?.created_date), captured = time(row?.captured_at), finished = time(row?.result_finished_at);
  if (!row?.id || created === null || captured === null || finished === null ||
      created > at || captured > at || finished > at || finished > captured)
    return {reason: 'RESULT_AVAILABILITY_UNKNOWN_OR_FUTURE'};
  let available = Math.max(created, captured, finished);
  for (const key of ['updated_date', 'weather_observed_at']) {
    if (row[key] == null || row[key] === '') continue;
    const stamp = time(row[key]);
    if (stamp === null || stamp > at || (key === 'updated_date' && stamp < created))
      return {reason: 'RESULT_AVAILABILITY_UNKNOWN_OR_FUTURE'};
    available = Math.max(available, stamp);
  }
  if (finished < Date.parse(row.race_date + 'T00:00:00+09:00')) return {reason: 'RESULT_BEFORE_RACE_DAY'};
  if (!/^[1-6]-[1-6]-[1-6]$/.test(String(row.result_trifecta || '')) ||
      new Set(row.result_trifecta.split('-')).size !== 3 || !row.source?.result_id)
    return {reason: 'INVALID_CONFIRMED_RESULT'};
  if (['CANCELLED', 'CANCELED', 'POSTPONED', 'REFUND', 'VOID', 'CONFLICT', 'REJECTED'].includes(String(row.result_status || row.data_quality || '').toUpperCase()) ||
      row.refund === true || row.is_refund === true || row.cancelled === true ||
      (Array.isArray(row.refund_boats) && row.refund_boats.length) ||
      (row.missing || []).some(value => /(?:REFUND|RESULT_CONFLICT|FALSE_START)/.test(String(value))))
    return {reason: 'REFUNDED_CANCELLED_OR_CONFLICTING_RESULT'};
  const winnerBoat = course(row.winner_boat);
  if (winnerBoat !== Number(row.result_trifecta[0])) return {reason: 'WINNER_IDENTITY_CONFLICT'};
  const winner = (row.boat_results || []).find(boat => course(boat.boat_number) === winnerBoat);
  const verified = row.source.course_provenance === 'OFFICIAL_RESULT' || row.course_basis === 'ACTUAL_ENTRY_COURSE';
  const winnerCourse = course(row.winner_course) ?? (winner?.course_verified === true ? course(winner.actual_course ?? winner.course) : null);
  const confirmed = {confirmed: true, available, winner_boat: winnerBoat};
  if (!verified || !winnerCourse) return {...confirmed, reason: 'ACTUAL_WINNER_COURSE_UNVERIFIED'};
  if (winner?.course_verified === true && course(winner.actual_course ?? winner.course) !== winnerCourse)
    return {...confirmed, reason: 'ACTUAL_WINNER_COURSE_CONFLICT'};
  const winningMethod = method(row.winning_method);
  if (!winningMethod) return {...confirmed, reason: 'WINNING_METHOD_UNKNOWN'};
  if (winningMethod === 'ESCAPE' && winnerCourse !== 1) return {...confirmed, reason: 'WINNING_METHOD_COURSE_CONFLICT'};
  return {...confirmed, winner_course: winnerCourse, method: winningMethod};
}
function historicalCondition(row, at) {
  const kind = row.weather_kind || row.source?.weather_kind;
  const scope = row.weather_source_scope || row.source?.weather_source_scope;
  if (kind !== 'RESULT_ACTUAL' || !['RESULT_PAGE_OWN_RACE', 'OFFICIAL_RESULT_RECORD'].includes(scope))
    return {ok: false, reason: 'OWN_RACE_RESULT_WEATHER_MISSING'};
  if (row.weather_quality === 'REJECTED' || row.weather_quality === 'MISSING')
    return {ok: false, reason: 'RESULT_WEATHER_REJECTED'};
  const observed = time(row.weather_observed_at);
  if (observed === null || observed > at || observed > time(row.captured_at))
    return {ok: false, reason: 'RESULT_WEATHER_AVAILABILITY_UNKNOWN_OR_FUTURE'};
  return normalizeVenueWeatherCondition(row);
}
function aggregates(refs) {
  const baseline = counts(), groups = new Map();
  let weatherN = 0;
  for (const ref of refs) {
    countOutcome(baseline, ref);
    if (!ref.condition) continue;
    weatherN++;
    const levels = ref.condition.wave_height_band === null ? ['WIND'] : ['WIND', 'WIND_WAVE'];
    for (const level of levels) {
      const key = conditionKey(ref.condition, level);
      const group = groups.get(key) || {key, level, condition: {...ref.condition,
        ...(level === 'WIND' ? {wave_height_band: null, wave_height_label: null} : {})}, ...counts()};
      countOutcome(group, ref); groups.set(key, group);
    }
  }
  return {baseline, weather_sample_size: weatherN, groups: [...groups.values()].sort((a, b) => a.key.localeCompare(b.key))};
}

/** One record per race, with actual course and own-race result weather verified
 * by the evidence capture layer. Same-day outcomes are always excluded.
 */
export function buildVenueWeatherProfile({records, venueCode, raceDate, asOf} = {}) {
  const code = venue(venueCode), at = time(asOf), period = venueWeatherPeriod(raceDate);
  if (!code || at === null || !period || !Array.isArray(records)) return null;
  const exclusions = {}, grouped = new Map(), physicalIds = new Map(), conflictingIds = new Set();
  for (const row of records) {
    if (venue(row?.venue_code) !== code) {increment(exclusions, 'OTHER_VENUE'); continue;}
    if (!validDay(row?.race_date) || row.race_date < period.period_start || row.race_date > period.period_end) {
      increment(exclusions, 'OUTSIDE_PRIOR_90_DAYS'); continue;
    }
    const raceNumber = integer(row.race_number);
    if (!row.race_id || raceNumber < 1 || raceNumber > 12 ||
        row.race_key !== row.race_date + '_' + code + '_' + String(raceNumber).padStart(2, '0')) {
      increment(exclusions, 'INVALID_RACE_IDENTITY'); continue;
    }
    if (row.id && physicalIds.has(row.id) && canonical(physicalIds.get(row.id)) !== canonical(row)) conflictingIds.add(row.id);
    else if (row.id) physicalIds.set(row.id, row);
    const rows = grouped.get(row.race_key) || []; rows.push(row); grouped.set(row.race_key, rows);
  }
  const refs = [], diagnostics = {race_count: grouped.size, confirmed_result_count: 0, weather_result_count: 0,
    eligible_count: 0, missing_weather_count: 0, missing_course_count: 0, missing_method_count: 0, conflict_count: 0};
  for (const [raceKey, rows] of grouped) {
    if (rows.some(row => conflictingIds.has(row.id))) {increment(exclusions, 'CONFLICTING_PHYSICAL_RECORD'); diagnostics.conflict_count++; continue;}
    const available = rows.map(row => ({row, outcome: normalizeOutcome(row, at)}));
    const confirmedRows = available.filter(value => value.outcome.confirmed);
    if (new Set(confirmedRows.map(value => value.row.result_trifecta)).size > 1) {
      increment(exclusions, 'CONFLICTING_CONFIRMED_OUTCOMES'); diagnostics.conflict_count++; continue;
    }
    confirmedRows.sort((a, b) => b.outcome.available - a.outcome.available || String(b.row.id).localeCompare(String(a.row.id)));
    if (confirmedRows.length) {
      diagnostics.confirmed_result_count++;
      const latest = confirmedRows[0];
      if (historicalCondition(latest.row, at).ok) diagnostics.weather_result_count++; else diagnostics.missing_weather_count++;
      if (String(latest.outcome.reason || '').startsWith('ACTUAL_WINNER_COURSE')) diagnostics.missing_course_count++;
      if (!method(latest.row.winning_method)) diagnostics.missing_method_count++;
    }
    const valid = available.filter(value => !value.outcome.reason);
    if (!valid.length) {increment(exclusions, available[0]?.outcome.reason || 'NO_VALID_RESULT'); continue;}
    if (new Set(valid.map(({row, outcome}) => canonical([row.result_trifecta, outcome.winner_course, outcome.method]))).size !== 1) {
      increment(exclusions, 'CONFLICTING_CONFIRMED_OUTCOMES'); diagnostics.conflict_count++; continue;
    }
    valid.sort((a, b) => b.outcome.available - a.outcome.available || String(b.row.id).localeCompare(String(a.row.id)));
    const {row, outcome} = valid[0], condition = historicalCondition(row, at);
    if (!condition.ok) increment(exclusions, condition.reason);
    refs.push({evidence_id: row.id, race_id: row.race_id, race_key: raceKey, race_date: row.race_date,
      available_at: iso(outcome.available), winner_course: outcome.winner_course, method: outcome.method,
      condition: condition.ok ? condition : null});
  }
  refs.sort((a, b) => a.race_key.localeCompare(b.race_key));
  const totals = aggregates(refs);
  diagnostics.eligible_count = totals.weather_sample_size;
  const profile = {revision: VENUE_WEATHER_REVISION, representation: 'FULL', source: 'SAVED_OFFICIAL_RESULT_WEATHER',
    status: totals.weather_sample_size ? 'READY' : 'INSUFFICIENT', venue_code: code, target_race_date: raceDate,
    as_of: iso(at), available_at: iso(at), ...period, sample_size: refs.length,
    observed_period_start: refs[0]?.race_date || null, observed_period_end: refs.at(-1)?.race_date || null,
    course_basis: 'ACTUAL_ENTRY_COURSE', rate_basis: 'JOINT_WINNER_COURSE_AND_METHOD_PER_ELIGIBLE_RACE',
    min_group_sample: VENUE_WEATHER_MIN_SAMPLE, prior_strength: VENUE_WEATHER_PRIOR_STRENGTH,
    max_adjustment: VENUE_WEATHER_MAX_ADJUSTMENT, score_scale: 100, probability_calibrated: false,
    ...totals, exclusions, diagnostics, source_ref_count: refs.length,
    latest_source_at: refs.length ? iso(Math.max(...refs.map(ref => time(ref.available_at)))) : null,
    source_refs: refs, content_hash_algorithm: 'FNV1A32'};
  profile.content_hash = fingerprint(profile);
  return freeze(profile);
}
function validCounts(value) {
  if (!object(value) || !Number.isInteger(value.sample_size) || value.sample_size < 0 || value.sample_size > 1080) return false;
  if (!object(value.course_counts) || !object(value.scenario_counts) ||
      Object.keys(value.course_counts).length !== COURSE_KEYS.length || Object.keys(value.scenario_counts).length !== SCENARIO_KEYS.length) return false;
  if (![...COURSE_KEYS.map(key => value.course_counts[key]), ...SCENARIO_KEYS.map(key => value.scenario_counts[key])]
    .every(n => Number.isInteger(n) && n >= 0 && n <= value.sample_size)) return false;
  if (COURSE_KEYS.reduce((sum, key) => sum + value.course_counts[key], 0) !== value.sample_size) return false;
  return COURSE_KEYS.every(key => METHODS.reduce((sum, methodKey) => sum + value.scenario_counts[key + '_' + methodKey], 0) === value.course_counts[key]);
}
export function validateVenueWeatherProfile(profile, {venueCode, raceDate, asOf} = {}) {
  if (!object(profile)) return null;
  const code = venue(venueCode), at = time(asOf), period = venueWeatherPeriod(raceDate);
  if (!code || at === null || !period || profile.revision !== VENUE_WEATHER_REVISION ||
      !['FULL', 'COUNTS_ONLY'].includes(profile.representation) || profile.venue_code !== code ||
      profile.target_race_date !== raceDate || profile.period_start !== period.period_start || profile.period_end !== period.period_end ||
      profile.course_basis !== 'ACTUAL_ENTRY_COURSE' || profile.probability_calibrated !== false ||
      profile.min_group_sample !== VENUE_WEATHER_MIN_SAMPLE || profile.prior_strength !== VENUE_WEATHER_PRIOR_STRENGTH ||
      profile.max_adjustment !== VENUE_WEATHER_MAX_ADJUSTMENT || profile.score_scale !== 100 ||
      time(profile.as_of) === null || time(profile.available_at) === null || time(profile.as_of) > at ||
      time(profile.available_at) > at || time(profile.available_at) < time(profile.as_of)) return null;
  const payload = {...profile}; delete payload.content_hash;
  if (profile.content_hash_algorithm !== 'FNV1A32' || fingerprint(payload) !== profile.content_hash || !validCounts(profile.baseline) ||
      profile.sample_size !== profile.baseline.sample_size || profile.source_ref_count !== profile.sample_size ||
      !Number.isInteger(profile.weather_sample_size) || profile.weather_sample_size < 0 || profile.weather_sample_size > profile.sample_size ||
      !Array.isArray(profile.groups) || profile.groups.length > 1000) return null;
  if (profile.sample_size && (time(profile.latest_source_at) === null || time(profile.latest_source_at) > time(profile.as_of))) return null;
  if (!profile.sample_size && profile.latest_source_at !== null) return null;
  const keys = new Set();
  let windTotal = 0;
  for (const group of profile.groups) {
    if (!['WIND', 'WIND_WAVE'].includes(group.level) || !validCounts(group) || !object(group.condition) ||
        !group.condition.direction_key || !group.condition.wind_speed_band || keys.has(group.key) ||
        group.key !== conditionKey(group.condition, group.level) || group.sample_size > profile.weather_sample_size ||
        (group.level === 'WIND_WAVE' && group.condition.wave_height_band === null)) return null;
    keys.add(group.key);
    if (group.level === 'WIND') windTotal += group.sample_size;
    if (COURSE_KEYS.some(key => group.course_counts[key] > profile.baseline.course_counts[key]) ||
        SCENARIO_KEYS.some(key => group.scenario_counts[key] > profile.baseline.scenario_counts[key])) return null;
  }
  if (windTotal !== profile.weather_sample_size) return null;
  for (const group of profile.groups.filter(row => row.level === 'WIND')) {
    const children = profile.groups.filter(row => row.level === 'WIND_WAVE' && conditionKey(row.condition, 'WIND') === group.key);
    if (children.reduce((sum, row) => sum + row.sample_size, 0) > group.sample_size ||
        SCENARIO_KEYS.some(key => children.reduce((sum, row) => sum + row.scenario_counts[key], 0) > group.scenario_counts[key])) return null;
  }
  if (profile.groups.some(group => group.level === 'WIND_WAVE' && !keys.has(conditionKey(group.condition, 'WIND')))) return null;
  if (profile.representation === 'FULL') {
    if (!Array.isArray(profile.source_refs) || profile.source_refs.length !== profile.sample_size ||
        new Set(profile.source_refs.map(ref => ref.race_key)).size !== profile.sample_size) return null;
    if (profile.source_refs.some(ref => !ref.evidence_id || !ref.race_id || !validDay(ref.race_date) ||
        ref.race_date < period.period_start || ref.race_date > period.period_end || !course(ref.winner_course) ||
        !METHODS.includes(ref.method) || time(ref.available_at) === null || time(ref.available_at) > time(profile.as_of))) return null;
    const rebuilt = aggregates(profile.source_refs);
    if (canonical(rebuilt.baseline) !== canonical(profile.baseline) || rebuilt.weather_sample_size !== profile.weather_sample_size ||
        canonical(rebuilt.groups) !== canonical(profile.groups)) return null;
  } else if (profile.source_refs != null || !/^[a-f0-9]{8}$/.test(String(profile.source_content_hash || ''))) return null;
  return freeze(clone(profile));
}
export function compactVenueWeatherProfile(profile) {
  const valid = validateVenueWeatherProfile(profile, {venueCode: profile?.venue_code, raceDate: profile?.target_race_date, asOf: profile?.available_at});
  if (!valid) return null;
  if (valid.representation === 'COUNTS_ONLY') return valid;
  const compact = clone(valid);
  delete compact.source_refs; delete compact.content_hash;
  compact.representation = 'COUNTS_ONLY'; compact.source_content_hash = valid.content_hash;
  compact.content_hash = fingerprint(compact);
  return freeze(compact);
}
function interval(count, n) {
  if (!n) return null;
  const z = 1.959963984540054, p = count / n, d = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / d;
  const width = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [Math.max(0, center - width), Math.min(1, center + width)];
}
export function venueWeatherRates(group) {
  if (!validCounts(group)) return null;
  const n = group.sample_size;
  const row = count => ({count, denominator: n, rate: n ? count / n : null, interval_95: interval(count, n)});
  return {sample_size: n, display_rates: n >= VENUE_WEATHER_MIN_SAMPLE, inside: row(group.course_counts['1']),
    scenarios: Object.fromEntries(SCENARIO_KEYS.map(key => [key, row(group.scenario_counts[key])]))};
}
function currentCondition({weather, race, asOf}) {
  const at = time(asOf), observed = time(weather?.observed_at);
  if (at === null || !race?.id || !weather || weather.race_id !== race.id ||
      (weather.kind || weather.observation_kind) !== 'PRE_REFERENCE' ||
      (weather.race_key && weather.race_key !== race.race_key) ||
      (weather.venue_code && venue(weather.venue_code) !== venue(race.venue_code)) ||
      (weather.race_date && weather.race_date !== race.race_date))
    return {ok: false, reason: 'PRE_RACE_WEATHER_IDENTITY_UNVERIFIED'};
  if (weather.quality === 'REJECTED') return {ok: false, reason: 'PRE_RACE_WEATHER_REJECTED'};
  if (['RESULT_PAGE_OWN_RACE', 'OFFICIAL_RESULT_RECORD'].includes(weather.source_scope))
    return {ok: false, reason: 'RESULT_WEATHER_CANNOT_BE_CURRENT_INPUT'};
  if (observed === null || observed > at || at - observed > 60 * 60000)
    return {ok: false, reason: 'PRE_RACE_WEATHER_STALE_OR_FUTURE'};
  const deadline = time(race.deadline);
  if (deadline !== null && observed >= deadline) return {ok: false, reason: 'WEATHER_OBSERVED_AFTER_DEADLINE'};
  for (const key of ['created_date', 'updated_date']) {
    if (weather[key] == null || weather[key] === '') continue;
    const stamp = time(weather[key]);
    if (stamp === null || stamp > at) return {ok: false, reason: 'PRE_RACE_WEATHER_UNAVAILABLE_AS_OF'};
  }
  const displayed = weather.source_display_time == null ? null : time(weather.source_display_time);
  if (weather.source_display_time != null && (displayed === null || displayed > observed || at - displayed > 60 * 60000))
    return {ok: false, reason: 'PRE_RACE_SOURCE_WEATHER_STALE_OR_FUTURE'};
  const reference = integer(weather.reference_race_number ?? weather.provenance?.reference_race_number);
  if (reference !== null && (reference < 1 || reference > Number(race.race_number)))
    return {ok: false, reason: 'REFERENCE_RACE_INVALID_OR_FUTURE'};
  const referenceOther = reference !== null && reference !== Number(race.race_number);
  const referenceUnknown = weather.source_scope === 'LATEST_AVAILABLE_RACE_REFERENCE' && reference === null;
  if ((referenceOther || referenceUnknown) && displayed === null)
    return {ok: false, reason: 'REFERENCE_WEATHER_TIME_UNKNOWN'};
  const condition = normalizeVenueWeatherCondition(weather);
  if (!condition.ok) return condition;
  return {ok: true, condition, source_id: weather.id || null, observed_at: iso(observed),
    source_display_time: displayed === null ? null : iso(displayed), reference_race_number: reference,
    reference_scope: referenceOther || referenceUnknown ? 'RECENT_RACE_REFERENCE' : 'TARGET_RACE_REFERENCE',
    reference_weight: referenceOther || referenceUnknown ? 0.5 : 1};
}
/** Compact evidence for a forecast. Full profile/source rows stay in the venue
 * snapshot; match results contain just the selected counts and their baseline.
 */
export function matchVenueWeather({profile, weather, race, asOf} = {}) {
  const current = currentCondition({weather, race, asOf});
  const currentWeather = current.ok ? {wind_speed: number(weather.wind_speed), wave_height: number(weather.wave_height),
    wind_dir: weather.wind_dir || weather.wind_direction || null, wind_icon_code: integer(weather.wind_icon_code),
    observed_at: current.observed_at, source_display_time: current.source_display_time,
    reference_race_number: current.reference_race_number, reference_scope: current.reference_scope,
    source_id: current.source_id} : null;
  const empty = reason => ({revision: VENUE_WEATHER_REVISION, status: reason, applied: false,
    probability_calibrated: false, rate_basis: 'HISTORICAL_OBSERVED_FREQUENCY', score_adjustments: {},
    current_weather: currentWeather, weather_status: current.ok ? 'READY' : current.reason,
    condition: current.ok ? current.condition : null});
  const valid = validateVenueWeatherProfile(profile, {venueCode: race?.venue_code, raceDate: race?.race_date, asOf});
  if (!valid) return empty('PROFILE_MISSING_OR_INVALID');
  if (!current.ok) return {...empty(current.reason), profile_content_hash: valid.source_content_hash || valid.content_hash,
    profile_sample_size: valid.sample_size, weather_sample_size: valid.weather_sample_size};
  const wind = valid.groups.find(group => group.key === conditionKey(current.condition, 'WIND'));
  const exact = current.condition.wave_height_band === null ? null
    : valid.groups.find(group => group.key === conditionKey(current.condition, 'WIND_WAVE'));
  const group = exact?.sample_size >= VENUE_WEATHER_MIN_SAMPLE ? exact
    : wind?.sample_size >= VENUE_WEATHER_MIN_SAMPLE ? wind : exact || wind || null;
  const ready = !!group && group.sample_size >= VENUE_WEATHER_MIN_SAMPLE;
  const rates = group ? venueWeatherRates(group) : null, baseRates = venueWeatherRates(valid.baseline);
  const weight = group ? group.sample_size / (group.sample_size + VENUE_WEATHER_PRIOR_STRENGTH) : 0;
  const scoreAdjustments = {};
  const scenarioRates = {};
  for (const key of SCENARIO_KEYS) {
    const base = baseRates.scenarios[key], observedRate = rates?.scenarios[key];
    const adjustedRate = observedRate ? (observedRate.count + VENUE_WEATHER_PRIOR_STRENGTH * (base.rate ?? 0)) /
      (observedRate.denominator + VENUE_WEATHER_PRIOR_STRENGTH) : null;
    const delta = ready ? clamp((adjustedRate - base.rate) * 100 * current.reference_weight,
      -VENUE_WEATHER_MAX_ADJUSTMENT, VENUE_WEATHER_MAX_ADJUSTMENT) : 0;
    scoreAdjustments[key] = round(delta);
    scenarioRates[key] = {count: observedRate?.count ?? 0, denominator: observedRate?.denominator ?? 0,
      observed_rate: observedRate?.rate ?? null, interval_95: observedRate?.interval_95 ?? null,
      venue_baseline_rate: base.rate, shrunken_historical_rate: adjustedRate, score_adjustment: round(delta)};
  }
  return freeze({revision: VENUE_WEATHER_REVISION, status: ready ? 'READY' : group ? 'INSUFFICIENT_SAMPLE' : 'NO_MATCHING_CONDITION',
    applied: ready && Object.values(scoreAdjustments).some(value => value !== 0), probability_calibrated: false,
    rate_basis: 'HISTORICAL_OBSERVED_FREQUENCY', profile_content_hash: valid.source_content_hash || valid.content_hash,
    venue_code: valid.venue_code, target_race_date: valid.target_race_date, profile_as_of: valid.as_of,
    period_start: valid.period_start, period_end: valid.period_end, profile_sample_size: valid.sample_size,
    weather_sample_size: valid.weather_sample_size, condition: current.condition, source_id: current.source_id,
    current_weather: currentWeather, weather_status: 'READY',
    observed_at: current.observed_at, source_display_time: current.source_display_time,
    reference_race_number: current.reference_race_number, reference_scope: current.reference_scope,
    reference_weight: current.reference_weight, selected_level: group?.level || null,
    backoff_reason: ready && group?.level === 'WIND' ? current.condition.wave_height_band === null
      ? 'CURRENT_WAVE_UNKNOWN' : 'EXACT_WAVE_SAMPLE_INSUFFICIENT' : null,
    sample_size: group?.sample_size || 0, min_group_sample: VENUE_WEATHER_MIN_SAMPLE,
    prior_strength: VENUE_WEATHER_PRIOR_STRENGTH, shrinkage: weight,
    inside: rates?.inside || null, baseline_inside: baseRates.inside,
    scenario_rates: scenarioRates, score_adjustments: scoreAdjustments});
}
export function applyVenueWeatherToScenarios({scenarios = [], boats = [], evidence, stage, exhibitionComplete = false} = {}) {
  return scenarios.map(scenario => {
    const leader = boats.find(boat => Number(boat.boat_number) === Number(scenario.leader));
    const leadCourse = course(stage === 'FINAL' && exhibitionComplete ? leader?.observed_course : leader?.expected_course);
    const key = leadCourse && method(scenario.method) ? leadCourse + '_' + method(scenario.method) : null;
    const delta = evidence?.status === 'READY' && key ? number(evidence.score_adjustments?.[key]) : 0;
    const adjustment = clamp(delta ?? 0, -VENUE_WEATHER_MAX_ADJUSTMENT, VENUE_WEATHER_MAX_ADJUSTMENT);
    const original = number(scenario.score);
    const score = original === null ? scenario.score : round(clamp(original + adjustment, 0, 100));
    // Keep the previous model's score in step with the same weather delta.
    const currentOriginal = number(scenario.current_model_score);
    const currentScore = currentOriginal === null ? scenario.current_model_score
      : round(clamp(currentOriginal + adjustment, 0, 100));
    return {...scenario, score, current_model_score: currentScore, weather_evidence: {status: evidence?.status || 'PROFILE_MISSING_OR_INVALID',
      applied: original !== null && score !== original, course: leadCourse, method: method(scenario.method),
      score_before: original, score_after: number(score), score_adjustment: original === null ? 0 : round(score - original),
      historical: key ? evidence?.scenario_rates?.[key] || null : null,
      profile_content_hash: evidence?.profile_content_hash || null,
      condition: evidence?.condition || null, selected_level: evidence?.selected_level || null,
      reference_scope: evidence?.reference_scope || null, probability_calibrated: false}};
  }).sort((a, b) => (number(b.score) ?? -Infinity) - (number(a.score) ?? -Infinity));
}