// Optional, database-only weather cohorts. Profiles are immutable versions;
// new evidence can produce a later version without rewriting an earlier PRE.
import {readV8Rows, dateValid} from './v8Repository.js';
import {buildVenueWeatherProfile, validateVenueWeatherProfile, venueWeatherPeriod, VENUE_WEATHER_REVISION} from './v8VenueWeather.js';

const SOURCE = 'SAVED_OFFICIAL_RESULT_WEATHER';
const BUILD_MS = 3000;
const REFRESH_MS = 60 * 60 * 1000;
const EMPTY_RETRY_MS = 5 * 60 * 1000;
const FAILURE_RETRY_MS = 5 * 60 * 1000;
const states = new WeakMap();
const iso = at => new Date(at).toISOString();
const codeOf = value => /^(?:0?[1-9]|1\d|2[0-4])$/.test(String(value ?? '')) ? String(Number(value)).padStart(2, '0') : null;
const keyOf = (code, day) => VENUE_WEATHER_REVISION + ':' + code + ':' + day;
const empty = (status, reason, snapshot = null) => ({status, reason, profile: null, snapshot});
function time(value) {
  if (typeof value === 'number') return Number.isFinite(value) && Number.isFinite(new Date(value).getTime()) ? value : null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value !== 'string' || !dateValid(value.slice(0, 10)) ||
      !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i.test(value) ||
      Number(value.slice(11, 13)) > 23 || Number(value.slice(14, 16)) > 59 || Number(value.slice(17, 19)) > 59) return null;
  const normalized = value.replace(/(\.\d{3})\d+/, '$1');
  const ms = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : normalized + 'Z');
  return Number.isFinite(ms) ? ms : null;
}
function stateFor(entity) {
  let state = states.get(entity);
  if (!state) {state = {jobs: new Map(), attempts: new Map(), committed: new Map()}; states.set(entity, state);}
  for (const [key, value] of state.attempts) if (value.until <= Date.now()) state.attempts.delete(key);
  while (state.committed.size > 48) state.committed.delete(state.committed.keys().next().value);
  return state;
}
async function bounded(operation, deadline) {
  if (Date.now() >= deadline) throw new Error('VENUE_WEATHER_BUDGET_EXHAUSTED');
  let timer;
  try {
    return await Promise.race([Promise.resolve().then(() => {
      if (Date.now() >= deadline) throw new Error('VENUE_WEATHER_BUDGET_EXHAUSTED');
      return operation();
    }), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('VENUE_WEATHER_BUDGET_EXHAUSTED')), Math.max(1, deadline - Date.now()));
    })]);
  } finally {clearTimeout(timer);}
}
export async function loadVenueWeatherProfiles(sr, {venueCodes = [], raceDate, budget = Date.now() + BUILD_MS} = {}) {
  const codes = [...new Set(venueCodes.map(codeOf).filter(Boolean))], byVenueCode = new Map();
  const result = (status, rows = [], reason = null) => ({status, rows, byVenueCode, raceDate, venueCodes: codes, reason});
  if (!dateValid(raceDate)) return result('INVALID', [], 'VENUE_WEATHER_DATE_INVALID');
  if (!codes.length) return result('READY');
  if (!sr?.V8VenueWeatherSnapshot?.filter) return result('UNAVAILABLE', [], 'VENUE_WEATHER_ENTITY_UNAVAILABLE');
  try {
    const rows = await readV8Rows(sr.V8VenueWeatherSnapshot, {venue_code: {$in: codes}, target_race_date: raceDate}, {budget, maxPages: 16});
    for (const row of rows) {
      if (!codes.includes(row.venue_code) || row.target_race_date !== raceDate) continue;
      const group = byVenueCode.get(row.venue_code) || []; group.push(row); byVenueCode.set(row.venue_code, group);
    }
    return result('READY', rows);
  } catch {return result('READ_FAILED', [], 'VENUE_WEATHER_SNAPSHOT_READ_FAILED');}
}
export function validateStoredVenueWeatherProfile(snapshot, {venueCode, raceDate, asOf} = {}) {
  const code = codeOf(venueCode), at = time(asOf), period = venueWeatherPeriod(raceDate);
  const created = time(snapshot?.created_date), updated = time(snapshot?.updated_date ?? snapshot?.created_date);
  const attempted = time(snapshot?.attempted_at), available = time(snapshot?.available_at), retry = time(snapshot?.next_retry_at);
  if (!code || at === null || !period || !snapshot?.id || snapshot.revision !== VENUE_WEATHER_REVISION ||
      snapshot.record_type !== 'PROFILE' || !['READY', 'EMPTY'].includes(snapshot.status) || snapshot.source !== SOURCE ||
      snapshot.snapshot_key !== keyOf(code, raceDate) + ':PROFILE:' + snapshot.content_hash ||
      snapshot.venue_code !== code || snapshot.target_race_date !== raceDate ||
      [created, updated, attempted, available, retry].some(value => value === null) ||
      attempted > created || available > created || created > updated || updated > at || retry <= attempted ||
      snapshot.period_start !== period.period_start || snapshot.period_end !== period.period_end ||
      snapshot.profile?.representation !== 'FULL' || !Array.isArray(snapshot.profile?.source_refs) ||
      snapshot.profile.available_at !== snapshot.available_at || snapshot.profile.as_of !== snapshot.as_of ||
      snapshot.profile.content_hash !== snapshot.content_hash || snapshot.profile.sample_size !== snapshot.sample_size ||
      snapshot.profile.weather_sample_size !== snapshot.weather_sample_size) return null;
  const profile = validateVenueWeatherProfile(snapshot.profile, {venueCode: code, raceDate, asOf});
  if (!profile || snapshot.status !== (profile.weather_sample_size ? 'READY' : 'EMPTY')) return null;
  return {status: snapshot.status, profile, snapshot,
    reason: profile.weather_sample_size ? null : 'VENUE_WEATHER_NO_ELIGIBLE_WEATHER',
    refresh_due: retry <= at};
}
function persistedState(rows, code, raceDate, now) {
  const at = time(now);
  const relevant = rows.filter(row => row.venue_code === code && row.target_race_date === raceDate);
  const profiles = relevant.filter(row => row.record_type === 'PROFILE');
  const visible = profiles.filter(row => time(row.created_date) !== null && time(row.created_date) <= at)
    .sort((a, b) => (time(b.as_of) || 0) - (time(a.as_of) || 0) ||
      (time(b.created_date) || 0) - (time(a.created_date) || 0) || String(a.id).localeCompare(String(b.id)));
  if (visible.length) {
    const latest = visible[0];
    const simultaneous = visible.filter(row => row.as_of === latest.as_of);
    if (new Set(simultaneous.map(row => row.content_hash)).size > 1)
      return empty('CONFLICT', 'VENUE_WEATHER_PROFILE_CONFLICT');
    const valid = validateStoredVenueWeatherProfile(latest, {venueCode: code, raceDate, asOf: now});
    if (!valid) return empty('INVALID', 'VENUE_WEATHER_PROFILE_INVALID', latest);
    return valid;
  }
  if (profiles.length) return empty('UNAVAILABLE', 'VENUE_WEATHER_SNAPSHOT_AFTER_AS_OF', profiles[0]);
  return null;
}
function cooldown(rows, code, raceDate, now) {
  const at = time(now);
  const attempts = rows.filter(row => row.venue_code === code && row.target_race_date === raceDate && row.record_type === 'REFRESH')
    .filter(row => time(row.created_date) !== null && time(row.created_date) <= at)
    .sort((a, b) => (time(b.attempted_at) || 0) - (time(a.attempted_at) || 0));
  if (!attempts.length) return null;
  const row = attempts[0], created = time(row.created_date), updated = time(row.updated_date ?? row.created_date);
  const attempted = time(row.attempted_at), retry = time(row.next_retry_at);
  if (!row.id || row.revision !== VENUE_WEATHER_REVISION || row.status !== 'FAILED' || row.source !== SOURCE ||
      [created, updated, attempted, retry].some(value => value === null) || attempted > created || created > updated ||
      updated > at || retry <= attempted) return empty('INVALID', 'VENUE_WEATHER_REFRESH_INVALID', row);
  return retry > at ? empty('COOLDOWN', row.reason || 'VENUE_WEATHER_REFRESH_PENDING', row) : null;
}
const FIELDS = ['id', 'race_id', 'race_key', 'race_date', 'venue_code', 'race_number', 'result_trifecta', 'winner_boat', 'winner_course',
  'winning_method', 'created_date', 'updated_date', 'captured_at', 'result_finished_at', 'source', 'data_quality', 'missing',
  'result_status', 'refund', 'is_refund', 'cancelled', 'refund_boats', 'boat_results', 'course_basis',
  'weather_kind', 'weather_source_scope', 'weather_quality', 'weather_observed_at', 'wind_speed', 'wind_dir',
  'wind_icon_code', 'wave_height'];

/** A caller may prohibit all writes with allowBuild=false (FINAL/near-deadline).
 * Existing immutable evidence remains available if a refresh fails.
 */
export async function ensureVenueWeatherProfile(sr, {venueCode, raceDate, now = iso(Date.now()), loaded,
  budget = Date.now() + BUILD_MS, allowBuild = true, forceRefresh = false} = {}) {
  const code = codeOf(venueCode), at = time(now), entity = sr?.V8VenueWeatherSnapshot;
  if (!code || !dateValid(raceDate) || at === null) return empty('INVALID', 'VENUE_WEATHER_REQUEST_INVALID');
  if (!entity?.filter) return empty('UNAVAILABLE', 'VENUE_WEATHER_ENTITY_UNAVAILABLE');
  const key = keyOf(code, raceDate), state = stateFor(entity);
  const deadline = Math.min(Number.isFinite(budget) ? budget : Date.now(), Date.now() + BUILD_MS);
  const run = async () => {
    const read = () => readV8Rows(entity, {venue_code: code, target_race_date: raceDate}, {budget: deadline, maxPages: 16});
    let rows;
    if (loaded !== undefined) {
      if (loaded?.status !== 'READY') return empty(loaded?.status || 'READ_FAILED', loaded?.reason || 'VENUE_WEATHER_CACHE_INVALID');
      if (loaded.raceDate !== raceDate || !loaded.venueCodes?.includes(code) || !(loaded.byVenueCode instanceof Map))
        return empty('READ_FAILED', 'VENUE_WEATHER_CACHE_INVALID');
      rows = loaded.byVenueCode.get(code) || [];
    } else {
      try {rows = await read();} catch {return empty('READ_FAILED', 'VENUE_WEATHER_SNAPSHOT_READ_FAILED');}
    }
    if (!Array.isArray(rows)) return empty('READ_FAILED', 'VENUE_WEATHER_CACHE_INVALID');
    const committed = state.committed.get(key);
    if (committed && !rows.some(row => row.id === committed.id)) rows = [...rows, committed];
    let present = persistedState(rows, code, raceDate, now);
    if (present && !present.profile) return present;
    if (present && !present.refresh_due && !forceRefresh) return present;
    if (!allowBuild) return present || empty('ABSENT', 'BUILD_DEFERRED');
    if (at > Date.now() || Math.abs(Date.now() - at) > 60000)
      return present || empty('ABSENT', 'VENUE_WEATHER_LIVE_BUILD_ONLY');
    const held = cooldown(rows, code, raceDate, now), attempt = state.attempts.get(key);
    if (!forceRefresh && (held || attempt?.until > Date.now())) return present
      ? {...present, refresh_status: held?.status || 'COOLDOWN', refresh_reason: held?.reason || attempt.reason}
      : held || empty('COOLDOWN', attempt.reason, attempt.snapshot || null);
    if (!sr?.V8PatternEvidence?.filter || !entity.create)
      return present || empty('UNAVAILABLE', 'VENUE_WEATHER_HISTORY_ENTITY_UNAVAILABLE');
    if (deadline - Date.now() < 1200) return present || empty('BUDGET', 'VENUE_WEATHER_BUILD_BUDGET_EXHAUSTED');
    const attemptedAt = iso(Date.now());
    const fail = async (reason, status = 'FAILED', saved = null) => {
      const until = Date.now() + FAILURE_RETRY_MS, attemptState = {until, reason, snapshot: saved};
      state.attempts.set(key, attemptState);
      if (!saved && deadline - Date.now() >= 150) {
        const record = {revision: VENUE_WEATHER_REVISION, record_type: 'REFRESH', status: 'FAILED',
          snapshot_key: key + ':REFRESH:' + attemptedAt, venue_code: code, target_race_date: raceDate, source: SOURCE,
          ...venueWeatherPeriod(raceDate), attempted_at: attemptedAt, next_retry_at: iso(until), reason};
        try {attemptState.snapshot = await bounded(() => entity.create(record), deadline);} catch {}
      }
      return present ? {...present, refresh_status: status, refresh_reason: reason} : empty(status, reason, attemptState.snapshot);
    };
    let records;
    const period = venueWeatherPeriod(raceDate);
    try {
      records = await readV8Rows(sr.V8PatternEvidence, {venue_code: code, race_date: {$gte: period.period_start, $lt: raceDate}},
        {budget: deadline - 650, maxPages: 30, fields: FIELDS});
    } catch {return fail('VENUE_WEATHER_HISTORY_READ_FAILED', 'READ_FAILED');}
    const profile = buildVenueWeatherProfile({records, venueCode: code, raceDate, asOf: now});
    if (!profile) return fail('VENUE_WEATHER_PROFILE_BUILD_FAILED');
    if (deadline - Date.now() < 450) return fail('VENUE_WEATHER_BUILD_BUDGET_EXHAUSTED', 'BUDGET');
    try {rows = await read();} catch {return fail('VENUE_WEATHER_SNAPSHOT_READ_FAILED', 'READ_FAILED');}
    const appeared = persistedState(rows, code, raceDate, now);
    if (appeared && !appeared.profile) return appeared;
    if (appeared?.profile && (!present || time(appeared.profile.as_of) > time(present.profile.as_of))) return appeared;
    const same = rows.find(row => row.record_type === 'PROFILE' && row.content_hash === profile.content_hash);
    if (same) return validateStoredVenueWeatherProfile(same, {venueCode: code, raceDate, asOf: now}) ||
      empty('UNAVAILABLE', 'VENUE_WEATHER_SAVED_AFTER_AS_OF', same);
    const ready = profile.weather_sample_size > 0;
    const record = {revision: VENUE_WEATHER_REVISION, record_type: 'PROFILE', status: ready ? 'READY' : 'EMPTY',
      snapshot_key: key + ':PROFILE:' + profile.content_hash, venue_code: code, target_race_date: raceDate, source: SOURCE,
      period_start: profile.period_start, period_end: profile.period_end, as_of: profile.as_of, available_at: profile.available_at,
      attempted_at: attemptedAt, next_retry_at: iso(Date.now() + (ready ? REFRESH_MS : EMPTY_RETRY_MS)),
      reason: ready ? null : 'VENUE_WEATHER_NO_ELIGIBLE_WEATHER', content_hash: profile.content_hash,
      sample_size: profile.sample_size, weather_sample_size: profile.weather_sample_size, profile};
    let saved = null;
    try {
      saved = await bounded(() => entity.create(record), deadline);
      rows = await read();
    } catch {return fail('VENUE_WEATHER_WRITE_UNCONFIRMED', 'WRITE_FAILED', saved);}
    const savedRows = rows.filter(row => row.record_type === 'PROFILE' && row.snapshot_key === record.snapshot_key);
    if (!savedRows.length) return fail('VENUE_WEATHER_WRITE_UNCONFIRMED', 'WRITE_FAILED', saved);
    const selected = [...savedRows].sort((a, b) => (time(a.created_date) || 0) - (time(b.created_date) || 0))[0];
    state.committed.set(key, selected); state.attempts.delete(key);
    const usable = validateStoredVenueWeatherProfile(selected, {venueCode: code, raceDate, asOf: now});
    if (usable) return usable;
    // Do not move the forecast's frozen asOf forward just to use our new write.
    return present ? {...present, refresh_status: 'SAVED_AFTER_AS_OF'} :
      empty('UNAVAILABLE', 'VENUE_WEATHER_SAVED_AFTER_AS_OF', selected);
  };
  const active = state.jobs.get(key);
  if (active && allowBuild) {
    try {
      const value = await bounded(() => active, deadline);
      return value.snapshot?.record_type === 'PROFILE'
        ? validateStoredVenueWeatherProfile(value.snapshot, {venueCode: code, raceDate, asOf: now}) ||
          empty('UNAVAILABLE', 'VENUE_WEATHER_SAVED_AFTER_AS_OF', value.snapshot) : value;
    } catch {return empty('BUDGET', 'VENUE_WEATHER_WAIT_BUDGET_EXHAUSTED');}
  }
  if (!allowBuild) return run().catch(() => empty('FAILED', 'VENUE_WEATHER_OPTIONAL_READ_FAILED'));
  const job = Promise.resolve().then(run).catch(() => empty('FAILED', 'VENUE_WEATHER_OPTIONAL_BUILD_FAILED'));
  state.jobs.set(key, job);
  try {return await job;} finally {if (state.jobs.get(key) === job) state.jobs.delete(key);}
}
