// A point-in-time, venue-specific partner distribution from saved official results.
// These are observed frequencies, not calibrated forecast probabilities.
import {hasCompleteResultDetails} from './v8ResultDetails.js';

export const VENUE_SUJI_REVISION = 'V8_VENUE_SUJI_1';
const DAY = 86400000;
const MIN_SAMPLE = 5;
const PRIOR_STRENGTH = 20;
const MAX_ADJUSTMENT = 6;
const METHODS = new Set(['ESCAPE', 'SASHI', 'MAKURI', 'MAKURISASHI']);
const SOURCES = new Set(['BOATCAST', 'LOCAL', 'TXT']);
// Only immutable snapshots produced or fully validated here may skip repeated
// payload hashing while ranking hundreds of tickets for the same forecast.
const TRUSTED_PROFILES = new WeakSet();
const COMPACT_PROFILES = new WeakMap();
const COMPACT_BASE_KEYS = ['revision', 'source', 'status', 'venue_code', 'target_race_date', 'as_of', 'available_at',
  'period_start', 'period_end', 'observed_period_start', 'observed_period_end', 'course_basis', 'conditioning',
  'validation_basis', 'sample_size', 'min_group_sample', 'prior_strength', 'max_adjustment', 'baseline', 'groups',
  'exclusions', 'content_hash_algorithm'];
const COMPACT_KEYS = new Set([...COMPACT_BASE_KEYS, 'representation', 'source_content_hash', 'source_ref_count',
  'latest_source_at', 'content_hash']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const methodKey = value => ({
  '逃げ': 'ESCAPE', '差し': 'SASHI', 'まくり': 'MAKURI', '捲り': 'MAKURI',
  'まくり差し': 'MAKURISASHI', '捲り差し': 'MAKURISASHI',
  ESCAPE: 'ESCAPE', SASHI: 'SASHI', MAKURI: 'MAKURI', MAKURISASHI: 'MAKURISASHI',
}[String(value || '').normalize('NFKC').trim()] || null);
const integer = value => typeof value === 'number' && Number.isInteger(value) ? value
  : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : null;
const course = value => { const n = integer(value); return n >= 1 && n <= 6 ? n : null; };
const venue = value => { const n = integer(value); return n >= 1 && n <= 24 ? String(n).padStart(2, '0') : null; };
const validDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const shiftDay = (value, offset) => new Date(Date.parse(value + 'T00:00:00Z') + offset * DAY).toISOString().slice(0, 10);
function time(value) {
  if (typeof value === 'number') return Number.isFinite(value) && Number.isFinite(new Date(value).getTime()) ? value : null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i.test(raw) || !validDay(raw.slice(0, 10))) return null;
  if (Number(raw.slice(11, 13)) > 23 || Number(raw.slice(14, 16)) > 59 || Number(raw.slice(17, 19)) > 59) return null;
  const normalized = raw.replace(/(\.\d{3})\d+/, '$1');
  const ms = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : normalized + 'Z');
  return Number.isFinite(ms) ? ms : null;
}
const iso = ms => new Date(ms).toISOString();
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
    : JSON.stringify(value);
// A reproducibility fingerprint, explicitly not an authenticity signature.
function fingerprint(value) {
  let hash = 14695981039346656037n;
  for (const byte of new TextEncoder().encode(canonical(value))) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 1099511628211n);
  return hash.toString(16).padStart(16, '0');
}
function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
const count = (object, key) => { object[key] = (object[key] || 0) + 1; };
const unique = list => [...new Set(list)].sort();
const zeroCounts = () => Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => [n, 0]));
const groupKey = (winner, method) => `${winner}_${method}`;

export function venueSujiPeriod(raceDate) {
  return validDay(raceDate) ? {period_start: shiftDay(raceDate, -90), period_end: shiftDay(raceDate, -1)} : null;
}

function availability(row, asOf) {
  const created = time(row?.created_date);
  if (created === null || created > asOf) return null;
  const times = [created];
  for (const key of ['updated_date', 'details_fetched_at', 'finished_at', 'fetched_at', 'recorded_at']) {
    if (row[key] == null || row[key] === '') continue;
    const value = time(row[key]);
    if (value === null || value > asOf || (key === 'updated_date' && value < created)) return null;
    times.push(value);
  }
  return Math.max(...times);
}

function cancelledOrRefunded(race, result) {
  if (['CANCELLED', 'CANCELED', 'POSTPONED', 'VOID', 'REFUND'].some(status =>
    [race?.status, race?.schedule_status, result?.result_status].some(value => String(value || '').toUpperCase() === status))) return true;
  if (['is_cancelled', 'cancelled', 'is_refund', 'refund'].some(key => race?.[key] === true || result?.[key] === true)) return true;
  return ['scratched_boats', 'refund_boats', 'refunded_boats', 'refunds'].some(key =>
    [race?.[key], result?.[key]].some(value => value != null && (!Array.isArray(value) || value.length > 0)));
}

function parseOutcome(result, race, asOf) {
  if (typeof result?.id !== 'string' || !result.id || !SOURCES.has(result.source)) return {reason: 'UNSUPPORTED_RESULT_SOURCE'};
  const available = availability(result, asOf);
  if (available === null) return {reason: 'RESULT_UNAVAILABLE_AS_OF'};
  // Older BOATCAST writers did not stamp details_complete. Independently
  // validate their saved details below; an explicit failed check stays held.
  if (!['RESULT_FINAL', 'FINAL'].includes(result.result_status) || result.is_finished !== true ||
      (result.details_complete != null && result.details_complete !== true))
    return {reason: 'INCOMPLETE_OFFICIAL_RESULT'};
  if (cancelledOrRefunded(race, result)) return {reason: 'CANCELLED_OR_REFUNDED'};
  if (result.conflict_log != null && String(result.conflict_log).trim()) return {reason: 'RESULT_CONFLICT_REPORTED'};
  if (!hasCompleteResultDetails(result, race) || result.boats.length !== 6) return {reason: 'INVALID_FINISH_DETAILS'};
  if (result.boats.some(row => ['result_status', 'status', 'f_flag', 'l_flag', 'st'].some(key => {
    const flag = typeof row[key] === 'string' ? row[key].normalize('NFKC').trim().toUpperCase() : '';
    return /^(?:F|L)(?:\d+(?:\.\d+)?|\.\d+)?$/.test(flag) ||
      ['REFUND', 'RETURN', 'CANCELLED', 'CANCELED', 'VOID', 'LATE', 'FALSE_START'].includes(flag);
  }))) return {reason: 'NONFINISH_OR_REFUND_FLAG'};
  const byFinish = [...result.boats].sort((a, b) => integer(a.finish_order) - integer(b.finish_order));
  const courses = result.boats.map(row => course(row.course));
  if (courses.some(value => value === null) || new Set(courses).size !== 6 ||
      byFinish.some((row, index) => integer(row.finish_order) !== index + 1)) return {reason: 'INVALID_ENTRY_OR_FINISH'};
  const winner = byFinish[0];
  const suppliedMethods = [result.winning_method, winner.winning_method].filter(value => value != null && String(value).trim());
  const methods = suppliedMethods.map(methodKey);
  if (!methods.length || methods.some(value => !value)) return {reason: 'UNSUPPORTED_WINNING_METHOD'};
  if (new Set(methods).size !== 1) return {reason: 'CONFLICTING_WINNING_METHOD'};
  const finishOrder = byFinish.map(row => course(row.boat_number));
  // Some official writers persist [] when the optional summary is absent.
  // The full, independently checked boat rows still establish all six places.
  if (result.finish_order != null && (!Array.isArray(result.finish_order) ||
      result.finish_order.length > 0 && (result.finish_order.length !== 6 || result.finish_order.some((value, index) => course(value) !== finishOrder[index]))))
    return {reason: 'CONFLICTING_FINISH_ORDER'};
  const outcome = {
    result_trifecta: result.result_trifecta,
    finish_order: finishOrder,
    courses_by_boat: [...result.boats].sort((a, b) => integer(a.boat_number) - integer(b.boat_number)).map(row => course(row.course)),
    winner_course: course(winner.course), method: methods[0],
    second_course: course(byFinish[1].course), third_course: course(byFinish[2].course),
  };
  return {outcome, available};
}

function groupsFromRefs(refs) {
  const groups = {};
  for (const ref of refs) {
    const key = groupKey(ref.winner_course, ref.method);
    const group = groups[key] ||= {winner_course: ref.winner_course, method: ref.method, sample_size: 0,
      second_counts: zeroCounts(), third_counts: zeroCounts(), pair_counts: {}};
    group.sample_size++;
    count(group.second_counts, ref.second_course);
    count(group.third_counts, ref.third_course);
    count(group.pair_counts, `${ref.second_course}-${ref.third_course}`);
  }
  return groups;
}

/** Current mutable database rows can only prove their latest observed version.
 * A future updated_date invalidates that row for an earlier asOf, even if it was
 * originally created before asOf. Supply an actual earlier snapshot to replay it.
 */
export function buildVenueSujiProfile({races, results, venueCode, raceDate, asOf} = {}) {
  const code = venue(venueCode), at = time(asOf), period = venueSujiPeriod(raceDate);
  if (!code || at === null || !period || !Array.isArray(races) || !Array.isArray(results)) return null;
  const exclusions = {}, raceGroups = new Map(), resultGroups = new Map(), repeatedResultIds = new Set(), seenResultIds = new Map();
  const repeatedRaceIds = new Set(), seenRaceIds = new Map();
  for (const result of results) {
    if (!result?.race_id) continue;
    if (result.id && seenResultIds.has(result.id) && canonical(seenResultIds.get(result.id)) !== canonical(result)) repeatedResultIds.add(result.id);
    else if (result.id) seenResultIds.set(result.id, result);
    const group = resultGroups.get(result.race_id) || [];
    group.push(result); resultGroups.set(result.race_id, group);
  }
  for (const race of races) {
    if (race?.id && seenRaceIds.has(race.id) && canonical(seenRaceIds.get(race.id)) !== canonical(race)) repeatedRaceIds.add(race.id);
    else if (race?.id) seenRaceIds.set(race.id, race);
    if (venue(race?.venue_code) !== code) {count(exclusions, 'OTHER_VENUE'); continue;}
    if (!validDay(race.race_date) || race.race_date < period.period_start || race.race_date > period.period_end) {
      count(exclusions, 'OUTSIDE_PRIOR_90_DAYS'); continue;
    }
    const number = integer(race.race_number);
    const key = `${race.race_date}_${code}_${String(number).padStart(2, '0')}`;
    if (typeof race.id !== 'string' || !race.id || number < 1 || number > 12 || race.race_key !== key) {count(exclusions, 'INVALID_RACE_IDENTITY'); continue;}
    const group = raceGroups.get(key) || []; group.push(race); raceGroups.set(key, group);
  }
  const refs = [];
  for (const [key, raceRows] of raceGroups) {
    const distinctRows = new Map(raceRows.map(row => [canonical(row), row]));
    if (distinctRows.size !== 1 || raceRows.some(row => repeatedRaceIds.has(row.id))) {count(exclusions, 'AMBIGUOUS_RACE_IDENTITY'); continue;}
    const race = [...distinctRows.values()][0];
    const raceAvailable = availability(race, at);
    if (raceAvailable === null) {count(exclusions, 'RACE_UNAVAILABLE_AS_OF'); continue;}
    const rows = resultGroups.get(race.id) || [];
    if (!rows.length) {count(exclusions, 'NO_RESULT'); continue;}
    if (rows.some(row => repeatedResultIds.has(row.id))) {count(exclusions, 'AMBIGUOUS_RESULT_IDENTITY'); continue;}
    const parsed = rows.map(row => parseOutcome(row, race, at));
    // Never silently choose a good row when another saved result disagrees or is malformed.
    const invalid = parsed.find(value => value.reason);
    if (invalid) {count(exclusions, invalid.reason); continue;}
    if (new Set(parsed.map(value => canonical(value.outcome))).size !== 1) {count(exclusions, 'CONFLICTING_RESULTS'); continue;}
    const resultAvailable = Math.max(...parsed.map(value => value.available));
    const available = Math.max(raceAvailable, resultAvailable);
    if (resultAvailable < Date.parse(race.race_date + 'T00:00:00+09:00')) {count(exclusions, 'RESULT_BEFORE_RACE_DAY'); continue;}
    refs.push({race_id: race.id, race_key: key, race_date: race.race_date,
      race_available_at: iso(raceAvailable), result_available_at: iso(resultAvailable), available_at: iso(available),
      result_ids: unique(rows.map(row => row.id)), result_sources: unique(rows.map(row => row.source)),
      ...parsed[0].outcome});
  }
  refs.sort((a, b) => a.race_key.localeCompare(b.race_key));
  const profile = {
    revision: VENUE_SUJI_REVISION, source: 'SAVED_OFFICIAL_RESULTS', status: refs.length ? 'READY' : 'INSUFFICIENT',
    venue_code: code, target_race_date: raceDate, as_of: iso(at), available_at: iso(at), ...period,
    observed_period_start: refs[0]?.race_date || null, observed_period_end: refs.at(-1)?.race_date || null,
    course_basis: 'ACTUAL_ENTRY_COURSE', conditioning: 'WINNER_COURSE_AND_WINNING_METHOD',
    validation_basis: 'INDEPENDENT_SIX_BOAT_FINISH_COURSE_METHOD_AND_TRIFECTA_CHECK',
    sample_size: refs.length, min_group_sample: MIN_SAMPLE, prior_strength: PRIOR_STRENGTH,
    max_adjustment: MAX_ADJUSTMENT, baseline: 'UNIFORM_VALID_ORDERED_PAIRS',
    groups: groupsFromRefs(refs), source_refs: refs, exclusions,
    content_hash_algorithm: 'FNV1A64',
  };
  profile.content_hash = fingerprint(profile);
  TRUSTED_PROFILES.add(profile);
  return freeze(profile);
}

// Validate the bounded aggregate representation without pretending it still
// contains source rows. The immutable DB snapshot retains those rows and its
// original fingerprint; authorization is provided by storage/RLS, not this hash.
function validCompactCounts(profile, built) {
  if (Object.keys(profile).length !== COMPACT_KEYS.size || Object.keys(profile).some(key => !COMPACT_KEYS.has(key)) ||
      typeof profile.source_content_hash !== 'string' || !/^[0-9a-f]{16}$/.test(profile.source_content_hash) || profile.source_ref_count !== profile.sample_size ||
      !Number.isSafeInteger(profile.sample_size) || profile.sample_size < 0 || profile.sample_size > 90 * 12 ||
      !object(profile.groups) || Object.keys(profile.groups).length > 24 || !object(profile.exclusions) ||
      Object.keys(profile.exclusions).length > 32 || Object.keys(profile.exclusions).some(key => key.length > 80) ||
      Object.values(profile.exclusions).some(value => !Number.isSafeInteger(value) || value < 0) ||
      iso(time(profile.as_of)) !== profile.as_of || iso(time(profile.available_at)) !== profile.available_at) return false;
  let total = 0;
  for (const [key, group] of Object.entries(profile.groups)) {
    if (!object(group) || !Number.isInteger(group.winner_course) || course(group.winner_course) !== group.winner_course || !METHODS.has(group.method) ||
        key !== groupKey(group.winner_course, group.method) || !Number.isSafeInteger(group.sample_size) ||
        group.sample_size < 1 || group.sample_size > profile.sample_size || !object(group.pair_counts) ||
        Object.keys(group).sort().join(',') !== 'method,pair_counts,sample_size,second_counts,third_counts,winner_course') return false;
    const second = zeroCounts(), third = zeroCounts();
    let pairs = 0;
    for (const [pair, n] of Object.entries(group.pair_counts)) {
      if (!/^[1-6]-[1-6]$/.test(pair) || !Number.isSafeInteger(n) || n < 1 || n > group.sample_size) return false;
      const [a, b] = pair.split('-').map(Number);
      if (a === b || a === group.winner_course || b === group.winner_course) return false;
      second[a] += n; third[b] += n; pairs += n;
    }
    if (pairs !== group.sample_size || canonical(group.second_counts) !== canonical(second) ||
        canonical(group.third_counts) !== canonical(third)) return false;
    total += group.sample_size;
  }
  if (total !== profile.sample_size) return false;
  const latest = time(profile.latest_source_at), start = profile.observed_period_start, end = profile.observed_period_end;
  if (profile.sample_size === 0) return start === null && end === null && profile.latest_source_at === null;
  return validDay(start) && validDay(end) && start >= profile.period_start && end <= profile.period_end && start <= end &&
    profile.sample_size <= (Math.round((Date.parse(end) - Date.parse(start)) / DAY) + 1) * 12 &&
    latest !== null && latest <= built && latest >= Date.parse(end + 'T00:00:00+09:00') && iso(latest) === profile.latest_source_at;
}

/** Returns a detached immutable snapshot, or null. Context is mandatory. */
export function validateVenueSujiProfile(input, {venueCode, raceDate, asOf} = {}) {
  const code = venue(venueCode), at = time(asOf), period = venueSujiPeriod(raceDate);
  if (!input || typeof input !== 'object' || !code || at === null || !period) return null;
  let profile;
  try {profile = JSON.parse(JSON.stringify(input));} catch {return null;}
  const {content_hash: hash, ...content} = profile;
  if (typeof hash !== 'string' || profile.content_hash_algorithm !== 'FNV1A64' || fingerprint(content) !== hash) return null;
  const built = time(profile.as_of), available = time(profile.available_at);
  if (profile.revision !== VENUE_SUJI_REVISION || profile.source !== 'SAVED_OFFICIAL_RESULTS' ||
      profile.venue_code !== code || profile.target_race_date !== raceDate ||
      profile.period_start !== period.period_start || profile.period_end !== period.period_end ||
      built === null || available === null || built > available || available > at ||
      profile.course_basis !== 'ACTUAL_ENTRY_COURSE' || profile.conditioning !== 'WINNER_COURSE_AND_WINNING_METHOD' ||
      profile.validation_basis !== 'INDEPENDENT_SIX_BOAT_FINISH_COURSE_METHOD_AND_TRIFECTA_CHECK' ||
      profile.min_group_sample !== MIN_SAMPLE || profile.prior_strength !== PRIOR_STRENGTH || profile.max_adjustment !== MAX_ADJUSTMENT ||
      profile.baseline !== 'UNIFORM_VALID_ORDERED_PAIRS' || profile.status !== (profile.sample_size ? 'READY' : 'INSUFFICIENT')) return null;
  if (profile.representation === 'COUNTS_ONLY') {
    if (!validCompactCounts(profile, built)) return null;
    TRUSTED_PROFILES.add(profile);
    return freeze(profile);
  }
  if (profile.representation != null && profile.representation !== 'FULL' || !Array.isArray(profile.source_refs) ||
      profile.sample_size !== profile.source_refs.length) return null;
  const raceIds = new Set(), raceKeys = new Set(), resultIds = new Set();
  for (const ref of profile.source_refs) {
    if (!object(ref)) return null;
    const observed = time(ref.available_at), raceObserved = time(ref.race_available_at), resultObserved = time(ref.result_available_at);
    if (typeof ref.race_id !== 'string' || !ref.race_id || raceIds.has(ref.race_id) || !validDay(ref.race_date) ||
        ref.race_date < period.period_start || ref.race_date > period.period_end ||
        !new RegExp(`^${ref.race_date}_${code}_(0[1-9]|1[0-2])$`).test(ref.race_key) || raceKeys.has(ref.race_key) ||
        [observed, raceObserved, resultObserved].some(value => value === null || value > built) ||
        observed !== Math.max(raceObserved, resultObserved) || resultObserved < Date.parse(ref.race_date + 'T00:00:00+09:00') ||
        !Array.isArray(ref.result_ids) || !ref.result_ids.length || ref.result_ids.some(id => typeof id !== 'string' || !id || resultIds.has(id)) ||
        new Set(ref.result_ids).size !== ref.result_ids.length ||
        !Array.isArray(ref.result_sources) || !ref.result_sources.length || ref.result_sources.some(source => !SOURCES.has(source)) ||
        !Array.isArray(ref.finish_order) || ref.finish_order.length !== 6 || ref.finish_order.some(value => course(value) !== value) || new Set(ref.finish_order).size !== 6 ||
        !Array.isArray(ref.courses_by_boat) || ref.courses_by_boat.length !== 6 || ref.courses_by_boat.some(value => course(value) !== value) || new Set(ref.courses_by_boat).size !== 6 ||
        ref.result_trifecta !== ref.finish_order.slice(0, 3).join('-') || !METHODS.has(ref.method) ||
        ['winner_course', 'second_course', 'third_course'].some((key, index) => ref[key] !== ref.courses_by_boat[ref.finish_order[index] - 1])) return null;
    raceIds.add(ref.race_id); raceKeys.add(ref.race_key); ref.result_ids.forEach(id => resultIds.add(id));
  }
  const refs = [...profile.source_refs].sort((a, b) => a.race_key.localeCompare(b.race_key));
  if (profile.observed_period_start !== (refs[0]?.race_date || null) || profile.observed_period_end !== (refs.at(-1)?.race_date || null) ||
      canonical(profile.groups) !== canonical(groupsFromRefs(refs)) || !profile.exclusions || typeof profile.exclusions !== 'object' ||
      Object.values(profile.exclusions).some(value => !Number.isInteger(value) || value < 0)) return null;
  TRUSTED_PROFILES.add(profile);
  return freeze(profile);
}

/** Freeze only the bounded counts in forecasts; retain complete source_refs once
 * in V8VenueSujiSnapshot, referenced by the caller's snapshot wrapper. A caller
 * still validates the actual forecast asOf before invoking this conversion.
 */
export function compactVenueSujiProfile(input) {
  const valid = input && TRUSTED_PROFILES.has(input) ? input : validateVenueSujiProfile(input, {
    venueCode: input?.venue_code, raceDate: input?.target_race_date, asOf: input?.available_at,
  });
  if (!valid) return null;
  if (valid.representation === 'COUNTS_ONLY') return valid;
  if (COMPACT_PROFILES.has(valid)) return COMPACT_PROFILES.get(valid);
  const compact = Object.fromEntries(COMPACT_BASE_KEYS.map(key => [key, valid[key]]));
  compact.as_of = iso(time(valid.as_of)); compact.available_at = iso(time(valid.available_at));
  compact.representation = 'COUNTS_ONLY';
  compact.source_content_hash = valid.content_hash;
  compact.source_ref_count = valid.source_refs.length;
  compact.latest_source_at = valid.source_refs.length ? iso(Math.max(...valid.source_refs.map(ref => time(ref.available_at)))) : null;
  compact.content_hash = fingerprint(compact);
  if (!validCompactCounts(compact, time(compact.as_of))) return null;
  TRUSTED_PROFILES.add(compact);
  freeze(compact);
  COMPACT_PROFILES.set(valid, compact);
  return compact;
}

export function venueSujiAdjustment({profile, leaderCourse, method, secondCourse, thirdCourse} = {}) {
  const inactive = reason => ({score: 0, reasons: [], evidence: {applied: false, reason}});
  const winner = course(leaderCourse), second = course(secondCourse), third = course(thirdCourse), normalizedMethod = methodKey(method);
  if (!winner || !second || !third || new Set([winner, second, third]).size !== 3 || !normalizedMethod) return inactive('INVALID_CONDITION');
  // The caller must also validate against the actual forecast asOf. This check
  // catches corrupt persisted payloads without treating wall-clock time as data.
  const valid = profile && TRUSTED_PROFILES.has(profile) ? profile
    : validateVenueSujiProfile(profile, {venueCode: profile?.venue_code, raceDate: profile?.target_race_date, asOf: profile?.available_at});
  if (!valid) return inactive('INVALID_PROFILE');
  const sourceHash = valid.representation === 'COUNTS_ONLY' ? valid.source_content_hash : valid.content_hash;
  const group = valid.groups[groupKey(winner, normalizedMethod)];
  const n = group?.sample_size || 0;
  if (n < MIN_SAMPLE) return {score: 0, reasons: [], evidence: {applied: false, reason: 'INSUFFICIENT_CONDITIONAL_SAMPLE',
    group_sample_size: n, min_group_sample: MIN_SAMPLE, content_hash: sourceHash}};
  const pairCount = group.pair_counts[`${second}-${third}`] || 0;
  const rate = pairCount / n, shrinkage = n / (n + PRIOR_STRENGTH);
  // There are 5*4 valid ordered partner pairs. Uniform is an explicit neutral
  // reference, not a hand-written venue prior. No wind/tide values are inferred.
  const raw = MAX_ADJUSTMENT * (rate - 1 / 20) / (1 / 20);
  const score = Math.round(Math.max(-MAX_ADJUSTMENT, Math.min(MAX_ADJUSTMENT, raw)) * shrinkage * 10000) / 10000;
  return {score, reasons: [`同場・実進入${winner}コース・同決まり手の相手${second}-${third}は${pairCount}/${n}走（小標本補正あり）`], evidence: {
    applied: true, winner_course: winner, method: normalizedMethod, second_course: second, third_course: third,
    group_sample_size: n, pair_count: pairCount, conditional_pair_rate: rate, shrinkage,
    probability_calibrated: false, baseline: valid.baseline, content_hash: sourceHash,
    period_start: valid.period_start, period_end: valid.period_end, sample_size: valid.sample_size,
  }};
}
