// Bounded, resumable observations of the SAME live odds response used by V8.
// Slots are collection windows, not claims that an observation occurred exactly
// ten/five/two minutes before the deadline. Every record carries its real time.
export const ODDS_COLLECTION_REVISION = 'V8_ODDS_COLLECTION_2';
export const ODDS_CUTOFF_MS = 60_000;
export const ODDS_MAX_ATTEMPTS = 3;
export const ODDS_RETRY_DELAY_MS = 45_000;
export const ODDS_SAVE_RESERVE_MS = 3_000;
// The collector runs on the scheduler's minimum cadence (five minutes), so a
// window narrower than the cadence is a lottery, not a plan: the previous
// three-minute T5 window was hit 60% of the time and the one-minute T2 window
// 10%. Every window below is at least one full cadence wide, which guarantees
// exactly one observation inside it, and the last window is the final five
// minutes before the cutoff (actual seconds are recorded on every snapshot).
export const SCHEDULE_CADENCE_MS = 5 * 60_000;
export const ODDS_SLOTS = [
  { name: 'EARLY', target_seconds: 1500, open_ms: 25 * 60_000, close_ms: 10 * 60_000 },
  { name: 'T10', target_seconds: 600, open_ms: 11 * 60_000, close_ms: 6 * 60_000 },
  { name: 'LATE', target_seconds: 120, open_ms: 6 * 60_000, close_ms: ODDS_CUTOFF_MS },
];
const finite = value => typeof value === 'number' && Number.isFinite(value);
const iso = value => new Date(value).toISOString();
const asArray = value => Array.isArray(value) ? value : Array.isArray(value?.items) ? value.items : null;
export function oddsTime(value) {
  if (finite(value)) return value;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(value)) return null;
  const result = Date.parse(value);
  return Number.isFinite(result) ? result : null;
}
function hash(value) {
  let out = 2166136261;
  for (const char of JSON.stringify(value)) { out ^= char.charCodeAt(0); out = Math.imul(out, 16777619); }
  return (out >>> 0).toString(16).padStart(8, '0');
}
export function activeOddsBoats(race) {
  const removed = new Set((race?.scratched_boats || []).map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 6));
  return [1, 2, 3, 4, 5, 6].filter(n => !removed.has(n));
}
export function inspectOddsMap(odds, race) {
  const active = activeOddsBoats(race), expected = [], values = {}, missing = [], invalid = [];
  if (active.length >= 3) for (const first of active) for (const second of active) for (const third of active) {
    if (first !== second && second !== third && first !== third) expected.push(`${first}-${second}-${third}`);
  }
  for (const ticket of expected) {
    const raw = odds && typeof odds === 'object' ? odds[ticket] : null;
    if (raw === undefined || raw === null || raw === '') { missing.push(ticket); continue; }
    const price = Number(raw);
    if (!Number.isFinite(price) || price < 1) { invalid.push(ticket); continue; }
    values[ticket] = price;
  }
  const synthetic = odds?.__synthetic === true || odds?.synthetic === true;
  return {
    complete: expected.length > 0 && missing.length === 0 && invalid.length === 0 && !synthetic,
    active_boats: active, expected_count: expected.length, valid_count: Object.keys(values).length,
    missing, invalid, synthetic, odds_map: values,
    content_hash: hash(Object.keys(values).sort().map(key => [key, values[key]])),
    reason: active.length < 3 ? 'TOO_FEW_ACTIVE_BOATS' : synthetic ? 'SYNTHETIC_ODDS'
      : missing.length ? 'ODDS_INCOMPLETE' : invalid.length ? 'ODDS_INVALID' : null,
  };
}
/** 新旧の収集方式を分けて数える。旧方式(observation_keyなし)の記録を欠損扱いしない。 */
export function summarizeOddsModes(rows = []) {
  const current = new Set(), legacy = new Set();
  let currentObservations = 0, legacyObservations = 0;
  for (const row of rows || []) {
    const key = row?.race_key || row?.race_id;
    if (!key) continue;
    if (row?.observation_key || row?.collector_revision) { currentObservations++; current.add(String(key)); }
    else { legacyObservations++; legacy.add(String(key)); }
  }
  const legacyRaces = [...legacy].filter(key => !current.has(key));
  return { current_observations: currentObservations, legacy_observations: legacyObservations,
    current_race_count: current.size, legacy_race_count: legacyRaces.length,
    current_races: [...current], legacy_races: legacyRaces };
}

export const COLLECTION_STATUS = {
  ACQUIRED: 'ACQUIRED', REUSED: 'REUSED', NOT_PUBLISHED: 'NOT_PUBLISHED',
  BLOCKED: 'BLOCKED', FAILED: 'FAILED', DEFERRED: 'DEFERRED',
};

/** Distinguish a saved value, an access refusal, an unpublished source and a real failure. */
export function classifyCollectionOutcome({ ok = false, complete = false, reused = false, http_status = null, reason = null } = {}) {
  if (reused) return COLLECTION_STATUS.REUSED;
  if (ok && complete) return COLLECTION_STATUS.ACQUIRED;
  const status = Number(http_status);
  if (status === 401 || status === 403) return COLLECTION_STATUS.BLOCKED;
  if (status === 404) return COLLECTION_STATUS.NOT_PUBLISHED;
  const text = String(reason || '');
  if (/TIME_BUDGET|DEFERRED|COLLECTOR_TIME/.test(text)) return COLLECTION_STATUS.DEFERRED;
  if (/NOT_PUBLISHED|UNPUBLISHED|NOT_YET|404/.test(text)) return COLLECTION_STATUS.NOT_PUBLISHED;
  return COLLECTION_STATUS.FAILED;
}

export function httpStatusFromReason(reason) {
  const match = String(reason || '').match(/HTTP[_ ]?(\d{3})/);
  return match ? Number(match[1]) : null;
}

export function currentOddsSlot(race, now) {
  const at = oddsTime(now), deadline = oddsTime(race?.deadline);
  if (at == null || deadline == null) return { slot: null, reason: 'DEADLINE_OR_TIME_UNKNOWN' };
  if (['finished', 'cancelled', 'canceled'].includes(String(race?.status || '').toLowerCase())) return { slot: null, reason: 'RACE_CLOSED' };
  const remaining = deadline - at;
  if (remaining <= ODDS_CUTOFF_MS) return { slot: null, reason: 'LIVE_CUTOFF_PASSED' };
  const slot = ODDS_SLOTS.find(item => remaining <= item.open_ms && remaining > item.close_ms);
  if (!slot) return { slot: null, reason: 'NOT_YET_DUE' };
  const key = String(race?.race_key || race?.id || '');
  if (!key) return { slot: null, reason: 'RACE_IDENTITY_MISSING' };
  return { slot: slot.name, target_seconds: slot.target_seconds, deadline,
    opens_at: iso(deadline - slot.open_ms), closes_at: iso(deadline - slot.close_ms),
    observation_key: `${ODDS_COLLECTION_REVISION}|${key}|${deadline}|${slot.name}`,
    seconds_to_deadline: Math.round(remaining / 1000), reason: null };
}
export function planOddsCapture({ race, now, slotState = null, maxAttempts = ODDS_MAX_ATTEMPTS } = {}) {
  const window = currentOddsSlot(race, now);
  if (!window.slot) return { ...window, should_fetch: false };
  const current = slotState?.observation_key === window.observation_key ? slotState : null;
  if (current?.status === 'READY' && current.snapshot_id && current.complete === true) {
    return { ...window, should_fetch: false, reason: 'ALREADY_CAPTURED', snapshot_id: current.snapshot_id };
  }
  const attempts = Math.max(0, Number(current?.attempts || 0));
  if (attempts >= maxAttempts) return { ...window, should_fetch: false, reason: 'ATTEMPTS_EXHAUSTED', attempts };
  const retryAt = oddsTime(current?.next_retry_at), at = oddsTime(now);
  if (retryAt != null && at < retryAt) return { ...window, should_fetch: false, reason: 'RETRY_BACKOFF', attempts, next_retry_at: current.next_retry_at };
  return { ...window, should_fetch: true, attempts, reason: null };
}
export function buildOddsObservation({ race, odds, requestStartedAt, fetchedAt, availableAt, sourceUrl } = {}) {
  const requestAt = oddsTime(requestStartedAt), receivedAt = oddsTime(fetchedAt), usableAt = oddsTime(availableAt);
  if (requestAt == null || receivedAt == null || usableAt == null || requestAt > receivedAt || receivedAt > usableAt) {
    return { ok: false, reason: 'OBSERVATION_TIME_INVALID' };
  }
  const window = currentOddsSlot(race, receivedAt);
  if (!window.slot || usableAt >= window.deadline - ODDS_CUTOFF_MS) return { ok: false, reason: window.reason || 'LIVE_CUTOFF_PASSED' };
  // A request begun in the previous slot may finish in the next one; its real
  // response time determines the observation slot and is never backdated.
  const inspected = inspectOddsMap(odds, race);
  if (!inspected.complete) return { ok: false, reason: inspected.reason, inspected, slot: window.slot };
  return { ok: true, inspected, record: {
    race_id: race.id, race_key: race.race_key || null, race_date: race.race_date || null,
    stage: 'FINAL', source: 'LOCAL', odds_map: inspected.odds_map,
    captured_at: iso(receivedAt), fetched_at: iso(receivedAt), available_at: iso(usableAt),
    request_started_at: iso(requestAt), source_url: sourceUrl || null,
    observation_key: window.observation_key, observation_slot: window.slot,
    target_seconds_to_deadline: window.target_seconds, seconds_to_deadline: window.seconds_to_deadline,
    deadline: iso(window.deadline), content_hash: inspected.content_hash,
    expected_combinations: inspected.expected_count, valid_combinations: inspected.valid_count,
    active_boats: inspected.active_boats, complete: true, record_mode: 'LIVE',
    time_basis: 'HTTP_RESPONSE_RECEIVED', collector_revision: ODDS_COLLECTION_REVISION,
  } };
}
export function collectionSlotCoverage({ races = [], state = {}, now, legacyRaceKeys = [] } = {}) {
  const at = oddsTime(now), slots = {}, reasons = {}, perRace = {}, statusTotals = {};
  const legacySet = new Set((legacyRaceKeys || []).map(key => String(key)));
  for (const slot of ODDS_SLOTS) slots[slot.name] = { complete: 0, legacy_complete: 0, missing: 0, not_due: 0, pending: 0, missed: 0, expired: 0, exhausted: 0, retry_pending: 0, statuses: {} };
  let deadlineUnknown = 0, closed = 0, exhibitionReady = 0, legacyRaces = 0, pendingRaces = 0, expiredRaces = 0;
  for (const race of races) {
    const key = race.race_key || race.id;
    const deadline = oddsTime(race.deadline);
    const legacy = legacySet.has(String(key));
    if (legacy) legacyRaces++;
    if (race.exhibition_ready === true) exhibitionReady++;
    if (deadline == null || at == null) { deadlineUnknown++; perRace[key] = { reason: 'DEADLINE_OR_TIME_UNKNOWN', legacy }; continue; }
    if (['cancelled', 'canceled'].includes(String(race.status || '').toLowerCase())) { closed++; perRace[key] = { reason: 'RACE_CANCELLED', legacy }; continue; }
    const own = {};
    for (const slot of ODDS_SLOTS) {
      const identity = `${ODDS_COLLECTION_REVISION}|${key}|${deadline}|${slot.name}`;
      const saved = state.races?.[key]?.slots?.[slot.name];
      const current = saved?.observation_key === identity ? saved : null;
      let status, reason = current?.last_reason || null;
      if (current?.status === 'READY' && current.snapshot_id && current.complete === true) status = 'complete';
      else if (at < deadline - slot.open_ms) status = 'not_due';
      // 旧方式で取得済みのレースは、新方式の観測が無くても欠損に数えない。
      else if (legacy) { status = 'legacy_complete'; reason = null; }
      // 締切を過ぎたレースは取得できない。処理待ちではなく期限超過として分ける。
      else if (at >= deadline) { status = 'expired'; reason = reason || 'DEADLINE_PASSED_WITHOUT_CAPTURE'; }
      else if (at >= deadline - slot.close_ms) { status = 'missed'; reason = reason || 'SLOT_WINDOW_MISSED'; }
      else if (Number(current?.attempts || 0) >= ODDS_MAX_ATTEMPTS) { status = 'exhausted'; reason = reason || 'ATTEMPTS_EXHAUSTED'; }
      else { status = 'retry_pending'; reason = reason || 'WAITING_FOR_CAPTURE'; }
      slots[slot.name][status]++;
      if (['retry_pending', 'missed', 'exhausted'].includes(status)) slots[slot.name].pending++;
      if (status !== 'not_due' && status !== 'complete' && status !== 'legacy_complete') slots[slot.name].missing++;
      if (reason && status !== 'complete' && status !== 'legacy_complete') reasons[reason] = (reasons[reason] || 0) + 1;
      const outcome = current?.last_status || null;
      if (outcome) {
        statusTotals[outcome] = (statusTotals[outcome] || 0) + 1;
        slots[slot.name].statuses[outcome] = (slots[slot.name].statuses[outcome] || 0) + 1;
      }
      own[slot.name] = { status, reason, legacy, last_status: outcome, attempts: Number(current?.attempts || 0),
        snapshot_id: current?.snapshot_id || null, captured_at: current?.captured_at || null,
        valid_combinations: current?.valid_combinations ?? null, next_retry_at: current?.next_retry_at || null };
    }
    const states = Object.values(own);
    if (states.some(item => ['retry_pending', 'missed', 'exhausted'].includes(item.status))) pendingRaces++;
    else if (states.some(item => item.status === 'expired')) expiredRaces++;
    perRace[key] = own;
  }
  const totals = ODDS_SLOTS.reduce((sum, slot) => {
    const row = slots[slot.name];
    return { pending: sum.pending + row.pending, expired: sum.expired + row.expired, legacy: sum.legacy + row.legacy_complete };
  }, { pending: 0, expired: 0, legacy: 0 });
  return { revision: ODDS_COLLECTION_REVISION, observed_at: at == null ? null : iso(at),
    pending_slots: totals.pending, expired_slots: totals.expired, legacy_slots: totals.legacy,
    pending_races: pendingRaces, expired_races: expiredRaces, legacy_races: legacyRaces,
    expected_races: races.length, deadline_unknown: deadlineUnknown, cancelled_races: closed,
    exhibition_ready_races: exhibitionReady, slots, missing_reasons: reasons, races: perRace,
    live_only: true, backfilled_live_observations: 0,
    narrowest_window_seconds: Math.round(Math.min(...ODDS_SLOTS.map(slot => slot.open_ms - slot.close_ms)) / 1000),
    configured_cadence_seconds: SCHEDULE_CADENCE_MS / 1000,
    // 窓幅が実行間隔と同じでは、実行の遅延・ずれ・通信時間で窓を外すことがあり
    // 取得を保証できない。保証と言えるのは1周期ぶんの余裕がある場合だけ。
    capture_guaranteed: ODDS_SLOTS.every(slot => slot.open_ms - slot.close_ms >= SCHEDULE_CADENCE_MS * 2),
    guarantee_basis: 'narrowest_window_seconds >= 2 x configured_cadence_seconds',
    status_totals: statusTotals, cost_status: 'NOT_MEASURED' };
}

export function reusableOddsObservation(row, race, observationKey, now) {
  if (!row?.id || row.observation_key !== observationKey || row.stage !== 'FINAL'
    || row.complete !== true || row.record_mode !== 'LIVE') return false;
  const captured = oddsTime(row.captured_at), fetched = oddsTime(row.fetched_at), available = oddsTime(row.available_at);
  const at = oddsTime(now), deadline = oddsTime(race?.deadline);
  if ([captured, fetched, available, at, deadline].some(value => value == null)
    || captured > fetched || fetched > available || available > at || available >= deadline - ODDS_CUTOFF_MS) return false;
  if (currentOddsSlot(race, captured).observation_key !== observationKey) return false;
  const inspected = inspectOddsMap(row.odds_map, race);
  return inspected.complete && row.content_hash === inspected.content_hash
    && row.expected_combinations === inspected.expected_count && row.valid_combinations === inspected.valid_count;
}

// The caller owns the existing application lease. State is saved before each
// HTTP request, and READY is committed only after the immutable odds record.
// A crash between those writes is recovered by observation_key on the next run.
export async function collectLiveOddsObservations({ sr, raceDate, races = [], candidates = races,
  fetchOdds, budgetDeadline, now = () => Date.now(), maxRequests = 12, saveReserveMs = ODDS_SAVE_RESERVE_MS } = {}) {
  const report = { revision: ODDS_COLLECTION_REVISION, saved: 0, reused: 0, request_attempts: 0, http_requests: 0,
    state_writes: 0, snapshot_writes: 0, incomplete: 0, failed: 0, deferred: 0,
    ready_keys: [], errors: [], partial: false, collection_quality: null };
  const deadline = oddsTime(budgetDeadline);
  if (!sr?.V8ResearchDay || !sr?.OddsSnapshot || typeof fetchOdds !== 'function' || deadline == null) throw new Error('ODDS_COLLECTION_INPUT_INVALID');
  if (now() >= deadline - saveReserveMs) return { ...report, deferred: 1, partial: true, reason: 'COLLECTOR_TIME_BUDGET' };
  // 読取上限(429)は待って再開する。待っても解決しない場合だけ保留として返す。
  const readDays = async () => {
    for (let attempt = 0; ; attempt++) {
      try { return asArray(await sr.V8ResearchDay.filter({ race_date: raceDate }, '-created_date', 3)); }
      catch (error) {
        const status = Number(error?.response?.status ?? error?.http_status ?? error?.status);
        const limited = status === 429 || /rate\s*limit|too many requests|429/i.test(String(error?.message || ''));
        const wait = attempt === 0 ? 3000 : 8000;
        if (!limited || attempt >= 2 || now() + wait >= deadline - saveReserveMs) throw error;
        await new Promise(resolve => setTimeout(resolve, wait));
      }
    }
  };
  const days = await readDays();
  if (!days) throw new Error('ODDS_DAY_STATE_READ_INVALID');
  let day = days[0] || null;
  const state = day?.odds_collection?.revision === ODDS_COLLECTION_REVISION
    ? JSON.parse(JSON.stringify(day.odds_collection)) : { revision: ODDS_COLLECTION_REVISION, races: {}, totals: {} };
  state.races = state.races || {};
  state.totals = state.totals || {};
  // 新旧方式の実績は1日1回だけ集計して保持する(毎回の全件読取を避ける)。
  if (!state.mode_summary) {
    try {
      const rows = asArray(await sr.OddsSnapshot.filter({ race_date: raceDate }, '-captured_at', 600)) || [];
      state.mode_summary = { ...summarizeOddsModes(rows), computed_at: iso(now()) };
    } catch { /* 読めない場合は未集計のまま。欠損扱いにはしない。 */ }
  }
  const persist = async quality => {
    state.updated_at = iso(now());
    const fields = { odds_collection: state, ...(quality ? { odds_collection_quality: quality } : {}) };
    const saved = day?.id ? await sr.V8ResearchDay.update(day.id, fields)
      : await sr.V8ResearchDay.create({ race_date: raceDate, status: 'PENDING', ...fields });
    if (!saved?.id) throw new Error('ODDS_DAY_STATE_SAVE_UNCONFIRMED');
    day = { ...(day || {}), ...saved, id: saved.id };
    report.state_writes++;
  };
  const preserveEarlyAnchor = async (race, row, record = null) => {
    if (row.early_snapshot_id || now() >= deadline - saveReserveMs) return;
    const early = asArray(await sr.OddsSnapshot.filter({ race_id: race.id, stage: 'EARLY' }, '-captured_at', 1));
    if (!early) throw new Error('EARLY_ODDS_READ_INVALID');
    if (early[0]?.id) { row.early_snapshot_id = early[0].id; return; }
    if (!record) return;
    // An alias of the first actual observation, with its original timestamps.
    // It is never a new LIVE capture at the time recovery happens.
    const { id, created_date, updated_date, created_by, ...observation } = record;
    const anchor = await sr.OddsSnapshot.create({ ...observation, stage: 'EARLY',
      observation_key: record.observation_key + '|EARLY_ANCHOR' });
    if (!anchor?.id) throw new Error('EARLY_ODDS_SAVE_UNCONFIRMED');
    row.early_snapshot_id = anchor.id;
    report.snapshot_writes++;
  };
  const ready = new Set();
  try {
    for (const race of candidates) {
      if (now() >= deadline - saveReserveMs || report.request_attempts >= maxRequests) { report.deferred++; break; }
      const firstWindow = currentOddsSlot(race, now());
      if (!firstWindow.slot) continue;
      const key = race.race_key || race.id;
      const row = state.races[key] || (state.races[key] = { race_id: race.id, deadline: race.deadline, slots: {} });
      row.slots = row.slots || {};
      const plan = planOddsCapture({ race, now: now(), slotState: row.slots[firstWindow.slot] });
      if (plan.reason === 'ALREADY_CAPTURED' && row.early_snapshot_id) {
        if (race.exhibition_ready === true) ready.add(key);
        continue;
      }
      if (plan.reason === 'RETRY_BACKOFF') continue;
      // Recovery after snapshot save but before READY state save never refetches.
      // This read also runs after the last permitted attempt: a persisted
      // response must remain recoverable even if its READY write was interrupted.
      const prior = asArray(await sr.OddsSnapshot.filter({ observation_key: plan.observation_key, stage: 'FINAL' }, '-captured_at', 2));
      if (!prior) throw new Error('ODDS_SNAPSHOT_READ_INVALID');
      const recovered = prior.find(item => reusableOddsObservation(item, race, plan.observation_key, now()));
      if (recovered) {
        row.slots[plan.slot] = { ...row.slots[plan.slot], observation_key: plan.observation_key,
          status: 'READY', complete: true, snapshot_id: recovered.id, captured_at: recovered.captured_at,
          valid_combinations: recovered.valid_combinations, attempts: plan.attempts ?? row.slots[plan.slot]?.attempts ?? 0,
          last_status: COLLECTION_STATUS.REUSED, last_reason: null, next_retry_at: null };
        report.reused++;
        await preserveEarlyAnchor(race, row, recovered);
        await persist();
        if (race.exhibition_ready === true) ready.add(key);
        continue;
      }
      if (!plan.should_fetch) continue;
      if (now() >= deadline - saveReserveMs || now() >= plan.deadline - ODDS_CUTOFF_MS - 250) { report.deferred++; break; }
      const attemptAt = now(), attempts = plan.attempts + 1;
      row.slots[plan.slot] = { observation_key: plan.observation_key, status: 'PENDING', complete: false,
        attempts, last_attempt_at: iso(attemptAt), next_retry_at: iso(attemptAt + ODDS_RETRY_DELAY_MS), last_reason: 'REQUEST_STARTED' };
      await persist();
      report.request_attempts++;
      state.totals.request_attempts = Number(state.totals.request_attempts || 0) + 1;
      try {
        const workDeadline = Math.min(deadline - saveReserveMs, plan.deadline - ODDS_CUTOFF_MS);
        if (now() >= workDeadline) throw new Error('COLLECTOR_TIME_BUDGET');
        const requestStartedAt = now();
        report.http_requests++;
        state.totals.http_requests = Number(state.totals.http_requests || 0) + 1;
        const response = await fetchOdds(race, workDeadline);
        const receivedAt = now();
        if (!response || response.ok !== true) throw new Error(response?.reason || 'HTTP_OR_PARSE_FAILED');
        const observation = buildOddsObservation({ race, odds: response.odds_map,
          requestStartedAt, fetchedAt: response.fetched_at || iso(receivedAt),
          availableAt: iso(now()), sourceUrl: response.source_url });
        if (!observation.ok) {
          report.incomplete++;
          const inspection = observation.inspected;
          row.slots[plan.slot] = { ...row.slots[plan.slot], status: attempts >= ODDS_MAX_ATTEMPTS ? 'EXHAUSTED' : 'RETRY',
            last_status: classifyCollectionOutcome({ reason: observation.reason }),
            last_reason: observation.reason, expected_combinations: inspection?.expected_count ?? null,
            valid_combinations: inspection?.valid_count ?? null,
            missing_tickets: (inspection?.missing || []).slice(0, 12), invalid_tickets: (inspection?.invalid || []).slice(0, 12) };
          await persist();
          continue;
        }
        const record = observation.record;
        // If a slow request crossed a slot boundary, claim the response's real
        // slot and leave the prior one marked missed rather than backdating it.
        // A response inside its planned slot needs no second read: the read made
        // before the request already established that no observation existed,
        // and the collector holds the day's lease. Skipping it saves one list
        // request per captured race, which the app-wide read limit counts.
        let reusable = null;
        if (record.observation_key !== plan.observation_key) {
          const same = asArray(await sr.OddsSnapshot.filter({ observation_key: record.observation_key, stage: 'FINAL' }, '-captured_at', 2));
          if (!same) throw new Error('ODDS_SNAPSHOT_READ_INVALID');
          reusable = same.find(item => reusableOddsObservation(item, race, record.observation_key, now())) || null;
        }
        const created = reusable || await sr.OddsSnapshot.create(record);
        if (!created?.id) throw new Error('ODDS_SNAPSHOT_SAVE_UNCONFIRMED');
        if (!reusable) { report.saved++; report.snapshot_writes++; state.totals.saved = Number(state.totals.saved || 0) + 1; }
        else report.reused++;
        if (record.observation_slot !== plan.slot) row.slots[plan.slot] = {
          ...row.slots[plan.slot], status: 'MISSED', last_reason: 'REQUEST_CROSSED_SLOT_BOUNDARY' };
        row.slots[record.observation_slot] = { observation_key: record.observation_key, status: 'READY',
          attempts: record.observation_slot === plan.slot ? attempts : 1,
          complete: true, snapshot_id: created.id, captured_at: record.captured_at,
          fetched_at: record.fetched_at, available_at: record.available_at,
          valid_combinations: record.valid_combinations, expected_combinations: record.expected_combinations,
          content_hash: record.content_hash,
          last_status: reusable ? COLLECTION_STATUS.REUSED : COLLECTION_STATUS.ACQUIRED,
          last_reason: null, next_retry_at: null };
        await persist();
        if (race.exhibition_ready === true) ready.add(key);
        // Preserve the established first-odds anchor used for odds movement.
        await preserveEarlyAnchor(race, row, record);
      } catch (error) {
        report.failed++;
        const reason = String(error?.message || 'ODDS_FETCH_OR_SAVE_FAILED').slice(0, 160);
        const slot = row.slots[plan.slot];
        if (slot?.status !== 'READY') row.slots[plan.slot] = { ...slot,
          status: attempts >= ODDS_MAX_ATTEMPTS ? 'EXHAUSTED' : 'RETRY',
          last_status: classifyCollectionOutcome({ reason, http_status: httpStatusFromReason(reason) }),
          last_reason: reason };
        report.errors.push({ race_key: key, slot: plan.slot, reason });
        if (now() < deadline) await persist();
      }
    }
  } finally {
    report.ready_keys = [...ready];
    report.partial = report.failed > 0 || report.incomplete > 0 || report.deferred > 0;
    report.collection_quality = collectionSlotCoverage({ races, state, now: now(),
      legacyRaceKeys: state.mode_summary?.legacy_races || [] });
    if (state.mode_summary) report.collection_quality.modes = {
      current_observations: state.mode_summary.current_observations,
      legacy_observations: state.mode_summary.legacy_observations,
      current_race_count: state.mode_summary.current_race_count,
      legacy_race_count: state.mode_summary.legacy_race_count,
      computed_at: state.mode_summary.computed_at,
    };
    report.collection_quality.last_run = {
      request_attempts: report.request_attempts, http_requests: report.http_requests,
      saved: report.saved, reused: report.reused,
      incomplete: report.incomplete, failed: report.failed, deferred: report.deferred,
      snapshot_writes: report.snapshot_writes, state_writes: report.state_writes + 1,
    };
    // Reservation is made before every fetch, so completion state has its own
    // remaining budget. An unconfirmed save propagates instead of claiming success.
    await persist(report.collection_quality);
  }
  return report;
}