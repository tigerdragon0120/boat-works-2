// Pure, observed-history boundary. Boat numbers and actual entry courses are
// separate keys; neither a course nor a winning method is inferred here.
import {utcMs} from './v7FeatureObservation.js';

export const EMPIRICAL_HISTORY_REVISION = 'V8_EMPIRICAL_RACER_HISTORY_1';
export const ENTRY_TENDENCIES_REVISION = 'V8_ENTRY_TENDENCIES_1';
export const EMPIRICAL_METHODS = ['逃げ', '差し', 'まくり', 'まくり差し', '抜き', '恵まれ'];
const rank = value => Number.isInteger(value) && value >= 1 && value <= 6;
const round = value => Math.round(value * 1000) / 1000;
const methodCounts = () => Object.fromEntries(EMPIRICAL_METHODS.map(method => [method, 0]));
const courseCounts = () => Object.fromEntries(Array.from({length: 6}, (_, index) => [String(index + 1), 0]));
const placementKeys = ['first_count', 'second_count', 'third_count', 'fourth_count', 'fifth_count', 'sixth_count'];
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const jstDay = value => new Date(value + 9 * 3600000).toISOString().slice(0, 10);
const movementCounts = () => ({sample_size: 0, inward_count: 0, same_count: 0, outward_count: 0, course_counts: courseCounts()});

export function emptyEmpiricalTendencies() {
  return {
    courses: Object.fromEntries(Array.from({length: 6}, (_, index) => [String(index + 1), {
      course: index + 1, sample_size: 0, ...Object.fromEntries(placementKeys.map(key => [key, 0])),
      first_rate: null, second_rate: null, third_rate: null, top2_rate: null, top3_rate: null,
      method_known_races: 0, unknown_method_races: 0, known_method_wins: 0, unknown_method_wins: 0,
      winning_methods: methodCounts(), opponent_wins_by_method: methodCounts(),
      // joint rates use all races with a known winning method, including losses.
      // Shares describe this racer's wins with a known method only.
      method_joint_rates: Object.fromEntries(EMPIRICAL_METHODS.map(method => [method, null])),
      winning_method_shares: Object.fromEntries(EMPIRICAL_METHODS.map(method => [method, null])),
      avg_st: null, avg_st_sample_size: 0,
    }])),
    entry_tendencies: {
      revision: ENTRY_TENDENCIES_REVISION, ...movementCounts(),
      by_frame: Object.fromEntries(Array.from({length: 6}, (_, index) => [String(index + 1), movementCounts()])),
      source_ids: [],
    },
  };
}

// Called only after complete six-boat evidence validation, or the per-record
// boundary below. Do not pool this with overlapping BOATCAST WAKU10 samples.
export function summarizeEmpiricalRacerRecords(records = []) {
  const out = emptyEmpiricalTendencies();
  for (const record of records) {
    const course = out.courses[String(record.actual_course)];
    course.sample_size++;
    course[placementKeys[record.finish - 1]]++;
    if (record.race_winning_method) {
      course.method_known_races++;
      if (record.finish === 1) {
        course.known_method_wins++;
        course.winning_methods[record.race_winning_method]++;
      } else course.opponent_wins_by_method[record.race_winning_method]++;
    }
    const movement = record.actual_course < record.boat_number ? 'inward_count'
      : record.actual_course > record.boat_number ? 'outward_count' : 'same_count';
    for (const group of [out.entry_tendencies, out.entry_tendencies.by_frame[String(record.boat_number)]]) {
      group.sample_size++;
      group[movement]++;
      group.course_counts[String(record.actual_course)]++;
    }
    out.entry_tendencies.source_ids.push(record.evidence_id);
  }
  out.entry_tendencies.source_ids.sort();
  for (const course of Object.values(out.courses)) {
    const n = course.sample_size;
    course.unknown_method_races = n - course.method_known_races;
    course.unknown_method_wins = course.first_count - course.known_method_wins;
    if (!n) continue;
    course.first_rate = round(course.first_count / n * 100);
    course.second_rate = round(course.second_count / n * 100);
    course.third_rate = round(course.third_count / n * 100);
    course.top2_rate = round((course.first_count + course.second_count) / n * 100);
    course.top3_rate = round((course.first_count + course.second_count + course.third_count) / n * 100);
    for (const method of EMPIRICAL_METHODS) {
      course.method_joint_rates[method] = course.method_known_races ? round(course.winning_methods[method] / course.method_known_races * 100) : null;
      course.winning_method_shares[method] = course.known_method_wins ? round(course.winning_methods[method] / course.known_method_wins * 100) : null;
    }
  }
  return out;
}

function cleanRecord(record, registrationNumber, cutoff) {
  const finished = utcMs(record?.result_finished_at), captured = utcMs(record?.captured_at), available = utcMs(record?.available_at);
  const key = record?.race_key, date = record?.race_date;
  if (!record?.evidence_id || !record.race_id || !validDate(date)
    || typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}_\d{2}_\d{2}$/.test(key)
    || key.slice(0, 10) !== date || !Number.isInteger(Number(key.slice(11, 13)))
    || Number(key.slice(11, 13)) < 1 || Number(key.slice(11, 13)) > 24
    || Number(key.slice(14, 16)) < 1 || Number(key.slice(14, 16)) > 12
    || String(record.venue_code).padStart(2, '0') !== key.slice(11, 13)
    || String(record.registration_number) !== registrationNumber
    || !rank(record.boat_number) || !rank(record.actual_course) || !rank(record.finish)
    || !rank(record.winner_boat) || !rank(record.winner_course)
    || record.course_verified !== true || record.course_source !== 'OFFICIAL_RESULT'
    || finished == null || captured == null || available == null
    || finished > captured || captured > available || available > cutoff || date > jstDay(cutoff)
    || finished < Date.parse(date + 'T00:00:00+09:00')) return null;
  const raceMethod = record.race_winning_method ?? null, ownMethod = record.winning_method ?? null;
  if (raceMethod !== null && !EMPIRICAL_METHODS.includes(raceMethod)
    || ownMethod !== null && !EMPIRICAL_METHODS.includes(ownMethod)
    || (record.finish === 1) !== (record.boat_number === record.winner_boat)
    || record.finish === 1 && record.actual_course !== record.winner_course
    || record.finish !== 1 && record.actual_course === record.winner_course
    || ownMethod !== (record.finish === 1 ? raceMethod : null)) return null;
  return {
    evidence_id: record.evidence_id, race_id: record.race_id, race_key: key, race_date: date,
    venue_code: key.slice(11, 13), registration_number: registrationNumber,
    result_finished_at: new Date(finished).toISOString(), captured_at: new Date(captured).toISOString(),
    available_at: new Date(available).toISOString(), boat_number: record.boat_number,
    actual_course: record.actual_course, course_verified: true, course_source: 'OFFICIAL_RESULT',
    finish: record.finish, winner_boat: record.winner_boat, winner_course: record.winner_course,
    winning_method: ownMethod, race_winning_method: raceMethod,
  };
}

/** Recount selected records, never consume a caller's supplied empirical rates. */
export function validatedEmpiricalRacerHistory(value, {registrationNumber, race, asOf} = {}) {
  const history = value?.empirical_history || value, registration = String(registrationNumber ?? '').trim();
  const at = utcMs(asOf), deadline = utcMs(race?.deadline);
  const cutoff = at == null ? null : deadline == null ? at : Math.min(at, deadline - 60000);
  const summary = {read_count: 0, accepted_count: 0, rejected_count: 0, duplicate_races: 0, excluded_target_count: 0, excluded_future_count: 0};
  const empty = () => ({revision: EMPIRICAL_HISTORY_REVISION, status: 'NO_DATA', records: [], source_ids: [],
    registration_number: registration, as_of: cutoff == null ? null : new Date(cutoff).toISOString(),
    ...emptyEmpiricalTendencies(), summary});
  if (history?.revision !== EMPIRICAL_HISTORY_REVISION || history.source !== 'V8PatternEvidence'
    || value?.source != null && value.source !== 'V8PatternEvidence'
    || !/^\d{4}$/.test(registration) || value?.registration_number != null && String(value.registration_number) !== registration
    || cutoff == null || !Array.isArray(history.records)) return empty();
  summary.read_count = history.records.length;
  const groups = new Map();
  for (const record of history.records) {
    if (race?.id && record?.race_id === race.id || race?.race_key && record?.race_key === race.race_key) {
      summary.excluded_target_count++; continue;
    }
    if ([record?.available_at, record?.captured_at, record?.result_finished_at].some(value => utcMs(value) > cutoff)
      || validDate(record?.race_date) && (record.race_date > jstDay(cutoff) || validDate(race?.race_date) && record.race_date > race.race_date)) {
      summary.excluded_future_count++; continue;
    }
    const group = groups.get(record?.race_key) || [];
    group.push(record); groups.set(record?.race_key, group);
  }
  const records = [];
  for (const group of groups.values()) {
    // Supersession is resolved against the full six-boat ledger by the reader.
    // A downstream duplicate cannot choose its preferred individual outcome.
    if (group.length !== 1) {summary.duplicate_races++; continue;}
    const record = cleanRecord(group[0], registration, cutoff);
    if (record) records.push(record); else summary.rejected_count++;
  }
  const ids = new Map(), raceIds = new Map();
  for (const record of records) {
    ids.set(record.evidence_id, (ids.get(record.evidence_id) || 0) + 1);
    raceIds.set(record.race_id, (raceIds.get(record.race_id) || 0) + 1);
  }
  const unique = records.filter(record => ids.get(record.evidence_id) === 1 && raceIds.get(record.race_id) === 1);
  summary.rejected_count += records.length - unique.length;
  unique.sort((a, b) => utcMs(a.result_finished_at) - utcMs(b.result_finished_at) || a.race_key.localeCompare(b.race_key));
  summary.accepted_count = unique.length;
  return {...empty(), status: unique.length ? 'READY' : 'NO_DATA', records: unique,
    source_ids: unique.map(record => record.evidence_id).sort(), ...summarizeEmpiricalRacerRecords(unique)};
}
