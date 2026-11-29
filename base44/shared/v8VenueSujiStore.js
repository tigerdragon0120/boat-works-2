// Optional, database-only venue evidence. A completed daily cohort is immutable;
// an incomplete ledger never becomes a smaller, apparently complete profile.
import {readV8Rows, dateValid} from './v8Repository.js';
import {buildVenueSujiProfile, validateVenueSujiProfile, venueSujiPeriod, VENUE_SUJI_REVISION} from './v8VenueSuji.js';

const SOURCE = 'SAVED_OFFICIAL_RESULTS';
const RETRY_MS = 24 * 60 * 60 * 1000;
const BUILD_MS = 5000;
const RESULT_CHUNK = 100;
const states = new WeakMap();
const iso = at => new Date(at).toISOString();
const empty = (status, reason, snapshot = null) => ({status, reason, profile: null, snapshot});
const codeOf = value => /^(?:0?[1-9]|1\d|2[0-4])$/.test(String(value ?? '')) ? String(Number(value)).padStart(2, '0') : null;
const keyOf = (code, day) => `${VENUE_SUJI_REVISION}:${code}:${day}`;

function time(value) {
  if (typeof value === 'number') return Number.isFinite(value) && Number.isFinite(new Date(value).getTime()) ? value : null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i.test(raw) || !dateValid(raw.slice(0, 10)) ||
      Number(raw.slice(11, 13)) > 23 || Number(raw.slice(14, 16)) > 59 || Number(raw.slice(17, 19)) > 59) return null;
  const rawMs = raw.replace(/(\.\d{3})\d+/, '$1');
  const at = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(rawMs) ? rawMs : rawMs + 'Z');
  return Number.isFinite(at) ? at : null;
}

function stateFor(entity) {
  let state = states.get(entity);
  if (!state) {state = {jobs: new Map(), attempts: new Map(), committed: new Map()}; states.set(entity, state);}
  for (const [key, value] of state.attempts) if (value.until <= Date.now()) state.attempts.delete(key);
  // Daily evidence is stored in the database. This small cache only closes the
  // gap between a batch read and a successful write in the same worker.
  while (state.committed.size > 48) state.committed.delete(state.committed.keys().next().value);
  return state;
}

async function bounded(operation, deadline) {
  if (Date.now() >= deadline) throw new Error('VENUE_SUJI_BUDGET_EXHAUSTED');
  let timer;
  try {
    return await Promise.race([Promise.resolve().then(() => {
      if (Date.now() >= deadline) throw new Error('VENUE_SUJI_BUDGET_EXHAUSTED');
      return operation();
    }), new Promise((_, reject) => {timer = setTimeout(() => reject(new Error('VENUE_SUJI_BUDGET_EXHAUSTED')), Math.max(1, deadline - Date.now()));})]);
  } finally {clearTimeout(timer);}
}

export async function loadVenueSujiProfiles(sr, {venueCodes = [], raceDate, budget = Date.now() + 5000} = {}) {
  const codes = [...new Set(venueCodes.map(codeOf).filter(Boolean))], byVenueCode = new Map();
  const result = (status, rows = [], reason = null) => ({status, rows, byVenueCode, raceDate, venueCodes: codes, reason});
  if (!dateValid(raceDate)) return result('INVALID', [], 'VENUE_SUJI_DATE_INVALID');
  if (!codes.length) return result('READY');
  if (!sr?.V8VenueSujiSnapshot?.filter) return result('UNAVAILABLE', [], 'VENUE_SUJI_ENTITY_UNAVAILABLE');
  try {
    const rows = await readV8Rows(sr.V8VenueSujiSnapshot, {venue_code: {$in: codes}, target_race_date: raceDate}, {budget, maxPages: 12});
    for (const row of rows) {
      if (!codes.includes(row.venue_code) || row.target_race_date !== raceDate) continue;
      const group = byVenueCode.get(row.venue_code) || []; group.push(row); byVenueCode.set(row.venue_code, group);
    }
    return result('READY', rows);
  } catch {return result('READ_FAILED', [], 'VENUE_SUJI_SNAPSHOT_READ_FAILED');}
}

/** Database identity is deliberately outside the hash-protected profile. */
export function validateStoredVenueSujiProfile(snapshot, {venueCode, raceDate, asOf} = {}) {
  const code = codeOf(venueCode), at = time(asOf), created = time(snapshot?.created_date), updated = time(snapshot?.updated_date ?? snapshot?.created_date);
  const attempted = time(snapshot?.attempted_at), available = time(snapshot?.available_at), period = venueSujiPeriod(raceDate);
  if (!code || at === null || !period || typeof snapshot?.id !== 'string' || !snapshot.id ||
      snapshot.revision !== VENUE_SUJI_REVISION || snapshot.record_type !== 'PROFILE' || !['READY', 'EMPTY'].includes(snapshot.status) ||
      snapshot.snapshot_key !== keyOf(code, raceDate) + ':PROFILE' || snapshot.venue_code !== code || snapshot.target_race_date !== raceDate || snapshot.source !== SOURCE ||
      [created, updated, attempted, available].some(value => value === null) || attempted > created || available > created || created > updated || updated > at ||
      snapshot.period_start !== period.period_start || snapshot.period_end !== period.period_end ||
      !Array.isArray(snapshot.profile?.source_refs) || (snapshot.profile?.representation != null && snapshot.profile.representation !== 'FULL') ||
      snapshot.profile?.available_at !== snapshot.available_at || snapshot.profile?.as_of !== snapshot.as_of ||
      snapshot.profile?.content_hash !== snapshot.content_hash || snapshot.profile?.sample_size !== snapshot.sample_size) return null;
  const profile = validateVenueSujiProfile(snapshot.profile, {venueCode: code, raceDate, asOf});
  if (!profile || snapshot.status !== (profile.sample_size ? 'READY' : 'EMPTY')) return null;
  return {status: snapshot.status, profile: profile.sample_size ? profile : null, snapshot,
    reason: profile.sample_size ? null : 'VENUE_SUJI_NO_ELIGIBLE_RESULTS'};
}

function persistedState(rows, code, raceDate, asOf) {
  const at = time(asOf), relevant = rows.filter(row => row.venue_code === code && row.target_race_date === raceDate);
  const profiles = relevant.filter(row => row.record_type === 'PROFILE');
  const visible = profiles.filter(row => time(row.created_date) !== null && time(row.created_date) <= at);
  if (visible.length > 1) return empty('CONFLICT', 'VENUE_SUJI_PROFILE_CONFLICT');
  if (visible.length === 1) {
    const row = visible[0], ready = validateStoredVenueSujiProfile(row, {venueCode: code, raceDate, asOf});
    if (ready) return ready;
    const updated = time(row.updated_date ?? row.created_date);
    return empty(updated !== null && updated > at ? 'UNAVAILABLE' : 'INVALID',
      updated !== null && updated > at ? 'VENUE_SUJI_SNAPSHOT_AFTER_AS_OF' : 'VENUE_SUJI_PROFILE_INVALID', row);
  }
  if (profiles.length) return empty('UNAVAILABLE', 'VENUE_SUJI_SNAPSHOT_AFTER_AS_OF', profiles[0]);
  for (const row of relevant.filter(value => value.record_type === 'REFRESH').sort((a, b) => (time(b.attempted_at) || 0) - (time(a.attempted_at) || 0))) {
    const created = time(row.created_date), updated = time(row.updated_date ?? row.created_date), attempted = time(row.attempted_at), retry = time(row.next_retry_at);
    if (created !== null && created > at) continue;
    if (!row.id || row.revision !== VENUE_SUJI_REVISION || row.status !== 'FAILED' || row.source !== SOURCE ||
        [created, updated, attempted, retry].some(value => value === null) || attempted > created || created > updated || retry < created || updated > at)
      return empty('INVALID', 'VENUE_SUJI_REFRESH_INVALID', row);
    if (retry > at) return empty('COOLDOWN', row.reason || 'VENUE_SUJI_REFRESH_PENDING', row);
  }
  return null;
}

const RACE_FIELDS = ['id', 'race_key', 'venue_code', 'race_date', 'race_number', 'status', 'schedule_status', 'created_date', 'updated_date',
  'details_fetched_at', 'finished_at', 'fetched_at', 'recorded_at', 'scratched_boats', 'refund_boats', 'refunded_boats', 'refunds', 'is_cancelled', 'cancelled', 'is_refund', 'refund'];
const RESULT_FIELDS = ['id', 'race_id', 'source', 'result_status', 'is_finished', 'details_complete', 'result_trifecta', 'finish_order', 'winning_method', 'boats',
  'created_date', 'updated_date', 'details_fetched_at', 'finished_at', 'fetched_at', 'recorded_at', 'conflict_log', 'scratched_boats', 'refund_boats',
  'refunded_boats', 'refunds', 'is_cancelled', 'cancelled', 'is_refund', 'refund'];

async function readHistory(sr, code, raceDate, budget) {
  const period = venueSujiPeriod(raceDate);
  const races = await readV8Rows(sr.Race, {venue_code: code, race_date: {$gte: period.period_start, $lt: raceDate}},
    {budget, maxPages: 8, fields: RACE_FIELDS});
  const ids = [...new Set(races.map(row => row.id))], chunks = [];
  for (let i = 0; i < ids.length; i += RESULT_CHUNK) chunks.push(ids.slice(i, i + RESULT_CHUNK));
  const results = [];
  for (let i = 0; i < chunks.length; i += 3) {
    // Keep all saved rows for an identity. Filtering out a partial or conflicting
    // source here would hide evidence from the builder's fail-closed validation.
    const reads = await Promise.allSettled(chunks.slice(i, i + 3).map(chunk =>
      readV8Rows(sr.RaceResult, {race_id: {$in: chunk}}, {budget, maxPages: 8, fields: RESULT_FIELDS})));
    const failed = reads.find(row => row.status === 'rejected');
    if (failed) throw failed.reason;
    for (const read of reads) results.push(...read.value);
  }
  if (Date.now() >= budget) throw new Error('VENUE_SUJI_BUDGET_EXHAUSTED');
  return {races, results};
}

/** Optional enrichment: every failure returns a status and leaves prediction
 * capture free to continue. allowBuild=false also prohibits REFRESH writes. */
export async function ensureVenueSujiProfile(sr, {venueCode, raceDate, now = iso(Date.now()), loaded,
  budget = Date.now() + BUILD_MS, allowBuild = true} = {}) {
  const code = codeOf(venueCode), at = time(now), entity = sr?.V8VenueSujiSnapshot;
  if (!code || !dateValid(raceDate) || at === null) return empty('INVALID', 'VENUE_SUJI_REQUEST_INVALID');
  if (!entity?.filter) return empty('UNAVAILABLE', 'VENUE_SUJI_ENTITY_UNAVAILABLE');
  const key = keyOf(code, raceDate), state = stateFor(entity);
  const deadline = Math.min(Number.isFinite(budget) ? budget : Date.now(), Date.now() + BUILD_MS);
  const existing = state.jobs.get(code);
  if (existing) {
    if (!allowBuild) {
      const batch = loaded ?? await loadVenueSujiProfiles(sr, {venueCodes: [code], raceDate, budget: deadline});
      if (batch?.status !== 'READY')
        return empty(batch?.status || 'READ_FAILED', batch?.reason || 'VENUE_SUJI_CACHE_INVALID');
      if (batch.raceDate !== raceDate || !batch.venueCodes?.includes(code) || !(batch.byVenueCode instanceof Map))
        return empty('READ_FAILED', 'VENUE_SUJI_CACHE_INVALID');
      let rows = batch.byVenueCode.get(code) || [];
      if (!Array.isArray(rows)) return empty('READ_FAILED', 'VENUE_SUJI_CACHE_INVALID');
      const committed = state.committed.get(key);
      if (committed && !rows.some(row => row.id === committed.id)) rows = [...rows, committed];
      return persistedState(rows, code, raceDate, now) || empty('ABSENT', 'BUILD_DEFERRED');
    }
    if (existing.key !== key) return empty('BUSY', 'VENUE_SUJI_VENUE_BUILD_IN_PROGRESS');
    try {
      const result = await bounded(() => existing.promise, deadline);
      if (result.snapshot?.record_type === 'PROFILE') return validateStoredVenueSujiProfile(result.snapshot, {venueCode: code, raceDate, asOf: now}) ||
        empty('UNAVAILABLE', 'VENUE_SUJI_SNAPSHOT_AFTER_AS_OF', result.snapshot);
      return result;
    } catch {return empty('BUDGET', 'VENUE_SUJI_WAIT_BUDGET_EXHAUSTED');}
  }

  const job = {key, promise: null};
  const acquire = async () => {
    let rows;
    const read = () => readV8Rows(entity, {venue_code: code, target_race_date: raceDate}, {budget: deadline, maxPages: 12});
    if (loaded !== undefined) {
      if (loaded?.status !== 'READY') return empty(loaded?.status || 'READ_FAILED', loaded?.reason || 'VENUE_SUJI_CACHE_INVALID');
      if (loaded.raceDate !== raceDate || !loaded.venueCodes?.includes(code) || !(loaded.byVenueCode instanceof Map)) return empty('READ_FAILED', 'VENUE_SUJI_CACHE_INVALID');
      rows = loaded.byVenueCode.get(code) || [];
    } else {
      try {rows = await read();} catch {return empty('READ_FAILED', 'VENUE_SUJI_SNAPSHOT_READ_FAILED');}
    }
    if (!Array.isArray(rows)) return empty('READ_FAILED', 'VENUE_SUJI_CACHE_INVALID');
    const committed = state.committed.get(key);
    if (committed && !rows.some(row => row.id === committed.id)) rows = [...rows, committed];
    const present = persistedState(rows, code, raceDate, now);
    if (present) return present;
    if (!allowBuild) return empty('ABSENT', 'BUILD_DEFERRED');
    if (at > Date.now()) return empty('INVALID', 'VENUE_SUJI_FUTURE_BUILD_TIME');
    if (Math.abs(Date.now() - at) > 60000) return empty('ABSENT', 'VENUE_SUJI_LIVE_BUILD_ONLY');
    const attempted = state.attempts.get(key);
    if (attempted?.until > Date.now()) return empty('COOLDOWN', attempted.reason, attempted.snapshot || null);
    if (!sr?.Race?.filter || !sr?.RaceResult?.filter || !entity.create) return empty('UNAVAILABLE', 'VENUE_SUJI_HISTORY_ENTITY_UNAVAILABLE');
    if (deadline - Date.now() < 1500) return empty('BUDGET', 'VENUE_SUJI_BUILD_BUDGET_EXHAUSTED');

    const attemptedAt = iso(Date.now());
    const fail = async (reason, status = 'FAILED') => {
      const until = Date.now() + RETRY_MS;
      const attempt = {until, reason, snapshot: null}; state.attempts.set(key, attempt);
      if (deadline - Date.now() < 150) return empty(status, reason);
      const record = {revision: VENUE_SUJI_REVISION, record_type: 'REFRESH', status: 'FAILED',
        snapshot_key: key + ':REFRESH:' + attemptedAt, venue_code: code, target_race_date: raceDate, source: SOURCE,
        ...venueSujiPeriod(raceDate), attempted_at: attemptedAt, next_retry_at: iso(until), reason};
      try {attempt.snapshot = await bounded(() => entity.create(record), deadline);} catch {}
      return empty(status, reason, attempt.snapshot);
    };

    let source;
    try {source = await readHistory(sr, code, raceDate, deadline - 1200);}
    catch {return fail('VENUE_SUJI_HISTORY_READ_FAILED', 'READ_FAILED');}
    if (Date.now() >= deadline - 900) return fail('VENUE_SUJI_BUILD_BUDGET_EXHAUSTED', 'BUDGET');
    const profile = buildVenueSujiProfile({...source, venueCode: code, raceDate, asOf: now});
    if (!profile) return fail('VENUE_SUJI_PROFILE_BUILD_FAILED');
    // Recheck the immutable key immediately before writing. Cross-worker races
    // are detected again by the complete post-write read; duplicates are held.
    try {rows = await read();} catch {return fail('VENUE_SUJI_SNAPSHOT_READ_FAILED', 'READ_FAILED');}
    const appeared = persistedState(rows, code, raceDate, now);
    if (appeared) return appeared;
    if (deadline - Date.now() < 250) return fail('VENUE_SUJI_WRITE_BUDGET_EXHAUSTED', 'BUDGET');
    const record = {revision: VENUE_SUJI_REVISION, record_type: 'PROFILE', status: profile.sample_size ? 'READY' : 'EMPTY',
      snapshot_key: key + ':PROFILE', venue_code: code, target_race_date: raceDate, source: SOURCE,
      period_start: profile.period_start, period_end: profile.period_end, as_of: profile.as_of, available_at: profile.available_at,
      attempted_at: attemptedAt, next_retry_at: null, reason: profile.sample_size ? null : 'VENUE_SUJI_NO_ELIGIBLE_RESULTS',
      content_hash: profile.content_hash, sample_size: profile.sample_size, profile};
    let saved = null;
    try {
      saved = await bounded(() => entity.create(record), deadline);
      rows = await read();
    } catch {
      // A timed-out create may still commit remotely. Never retry it in this
      // worker or report its unconfirmed payload as available evidence.
      state.attempts.set(key, {until: Date.now() + RETRY_MS, reason: 'VENUE_SUJI_WRITE_UNCONFIRMED', snapshot: saved});
      return empty('WRITE_FAILED', 'VENUE_SUJI_WRITE_UNCONFIRMED', saved);
    }
    const stored = rows.filter(row => row.record_type === 'PROFILE' && row.venue_code === code && row.target_race_date === raceDate);
    if (stored.length !== 1) {
      state.committed.delete(key);
      return empty('CONFLICT', 'VENUE_SUJI_PROFILE_CONFLICT');
    }
    state.committed.set(key, stored[0]); state.attempts.delete(key);
    // A first write often lands milliseconds after the caller's fixed asOf.
    // Save it for the next capture without moving that caller's observation time.
    return validateStoredVenueSujiProfile(stored[0], {venueCode: code, raceDate, asOf: now}) ||
      empty('UNAVAILABLE', 'VENUE_SUJI_SAVED_AFTER_AS_OF', stored[0]);
  };
  job.promise = Promise.resolve().then(acquire).catch(() => empty('FAILED', 'VENUE_SUJI_OPTIONAL_BUILD_FAILED'));
  state.jobs.set(code, job);
  try {return await job.promise;} finally {if (state.jobs.get(code) === job) state.jobs.delete(code);}
}
