import test from 'node:test';
import assert from 'node:assert/strict';
import {buildVenueSujiProfile, compactVenueSujiProfile, validateVenueSujiProfile, venueSujiAdjustment, venueSujiPeriod} from '../base44/shared/v8VenueSuji.js';

const AS_OF = '2026-11-29T01:00:00Z';
const context = {venueCode: '07', raceDate: '2026-11-29', asOf: AS_OF};
const clone = value => JSON.parse(JSON.stringify(value));
function fixture(index = 1, overrides = {}) {
  const date = overrides.date || '2026-11-28';
  const race = {id: `race-${index}`, race_key: `${date}_07_${String(index).padStart(2, '0')}`,
    race_date: date, venue_code: '07', race_number: index, status: 'finished',
    created_date: date + 'T00:00:00Z', updated_date: date + 'T09:00:00Z', ...overrides.race};
  const finish = overrides.finish || [3, 1, 4, 2, 5, 6];
  const courses = overrides.courses || [1, 2, 3, 4, 5, 6];
  const result = {id: `result-${index}`, race_id: race.id, source: 'BOATCAST', is_finished: true,
    result_status: 'RESULT_FINAL', details_complete: true, winning_method: 'まくり差し',
    created_date: date + 'T09:00:00Z', updated_date: date + 'T09:01:00Z', details_fetched_at: date + 'T09:00:00Z',
    result_trifecta: finish.slice(0, 3).join('-'), finish_order: finish,
    boats: [1, 2, 3, 4, 5, 6].map(boat => ({boat_number: boat, course: courses[boat - 1], finish_order: finish.indexOf(boat) + 1,
      winning_method: boat === finish[0] ? 'まくり差し' : null, f_flag: null})), ...overrides.result};
  return {race, result};
}
function profileFrom(fixtures, overrides = {}) {
  return buildVenueSujiProfile({...context, races: fixtures.map(row => row.race), results: fixtures.map(row => row.result), ...overrides});
}
const makeProfile = (n = 5) => profileFrom(Array.from({length: n}, (_, index) => fixture(index + 1)));
const adjustment = (profile, overrides = {}) => venueSujiAdjustment({profile, leaderCourse: 3, method: 'MAKURISASHI', secondCourse: 1, thirdCourse: 4, ...overrides});

test('builds actual entry-course conditional counts, rather than boat-number marginals', () => {
  const row = fixture(1, {courses: [1, 2, 4, 3, 5, 6]});
  const input = clone(row);
  const profile = profileFrom([row]);
  assert.equal(profile.sample_size, 1);
  assert.equal(profile.groups['4_MAKURISASHI'].pair_counts['1-3'], 1);
  assert.equal(profile.groups['3_MAKURISASHI'], undefined);
  assert.deepEqual(row, input);
  assert.ok(Object.isFrozen(profile.groups['4_MAKURISASHI'].pair_counts));
  assert.ok(validateVenueSujiProfile(profile, context));
});

test('strict rolling 90-day interval excludes same-day, future and other-venue races', () => {
  const period = venueSujiPeriod(context.raceDate);
  assert.deepEqual(period, {period_start: '2026-08-31', period_end: '2026-11-28'});
  const profile = profileFrom([
    fixture(1, {date: '2026-08-31'}), fixture(2, {date: '2026-08-30'}),
    fixture(3, {date: '2026-11-29'}), fixture(4, {date: '2026-11-30'}),
    fixture(5, {race: {venue_code: '06'}}),
  ]);
  assert.equal(profile.sample_size, 1);
  assert.equal(profile.exclusions.OUTSIDE_PRIOR_90_DAYS, 3);
  assert.equal(profile.exclusions.OTHER_VENUE, 1);
});

test('all available timestamps, including updates and detail fetches, obey asOf', () => {
  for (const key of ['created_date', 'updated_date', 'details_fetched_at', 'finished_at', 'recorded_at']) {
    const row = fixture(); row.result[key] = '2026-11-29T01:00:01Z';
    assert.equal(profileFrom([row]).sample_size, 0, key);
  }
  const row = fixture(); row.race.updated_date = '2026-11-29T01:00:01Z';
  assert.equal(profileFrom([row]).sample_size, 0);
  assert.equal(profileFrom([fixture()]).sample_size, 1);
  assert.equal(validateVenueSujiProfile(makeProfile(), {...context, asOf: '2026-11-29T00:59:59Z'}), null);
});

test('missing, malformed or backwards availability metadata is not guessed', () => {
  for (const value of [undefined, '', 'yesterday', '2026-02-30T09:00:00Z']) {
    const row = fixture(); row.result.created_date = value;
    assert.equal(profileFrom([row]).sample_size, 0);
  }
  const row = fixture(); row.result.updated_date = '2026-11-28T08:59:59Z';
  assert.equal(profileFrom([row]).sample_size, 0);
  row.result.updated_date = '2026-11-28T09:01:00.123456';
  assert.equal(profileFrom([row]).sample_size, 1);
});

test('identical duplicate results count once with all source IDs preserved', () => {
  const row = fixture(), duplicate = {...clone(row.result), id: 'result-duplicate', source: 'LOCAL'};
  const profile = profileFrom([row], {results: [row.result, duplicate, row.result]});
  assert.equal(profile.sample_size, 1);
  assert.deepEqual(profile.source_refs[0].result_ids, ['result-1', 'result-duplicate']);
  assert.deepEqual(profile.source_refs[0].result_sources, ['BOATCAST', 'LOCAL']);
  assert.ok(validateVenueSujiProfile(profile, context));
});

test('conflicting official outcomes, courses and methods hold the entire race', () => {
  const variants = [fixture(1, {finish: [3, 4, 1, 2, 5, 6]}).result,
    fixture(1, {courses: [2, 1, 3, 4, 5, 6]}).result,
    fixture(1, {result: {winning_method: 'まくり'}}).result];
  variants[2].boats[2].winning_method = 'まくり';
  for (const alternate of variants) {
    const row = fixture(); alternate.id = 'alternate';
    assert.equal(profileFrom([row], {results: [row.result, alternate]}).sample_size, 0);
  }
  const row = fixture(), duplicateRace = {...row.race, id: 'duplicate-race'};
  assert.equal(profileFrom([row], {races: [row.race, duplicateRace]}).sample_size, 0);
});

test('duplicate physical result IDs across different races are excluded', () => {
  const a = fixture(1), b = fixture(2); b.result.id = a.result.id;
  const profile = profileFrom([a, b]);
  assert.equal(profile.sample_size, 0);
  assert.equal(profile.exclusions.AMBIGUOUS_RESULT_IDENTITY, 2);
});

test('a physical race ID cannot silently identify two different races', () => {
  const a = fixture(1), b = fixture(2); b.race.id = a.race.id; b.result.race_id = a.race.id;
  const profile = profileFrom([a, b]);
  assert.equal(profile.sample_size, 0);
  assert.equal(profile.exclusions.AMBIGUOUS_RACE_IDENTITY, 2);
  assert.ok(validateVenueSujiProfile(profile, context));
});

test('a later race metadata update cannot legitimize a result dated before race day', () => {
  const row = fixture();
  row.result.created_date = '2026-11-27T08:00:00Z';
  row.result.updated_date = '2026-11-27T09:00:00Z';
  row.result.details_fetched_at = '2026-11-27T08:00:00Z';
  assert.equal(profileFrom([row]).sample_size, 0);
});

test('invalid entry, finish, refunds, nonfinish and cancelled rows never enter the cohort', () => {
  const mutations = [
    row => {row.result.boats[0].course = 2;},
    row => {delete row.result.boats[0].course;},
    row => {row.result.result_trifecta = '3-4-1';},
    row => {row.result.boats[0].f_flag = 'F1';},
    row => {row.result.boats[0].st = 'F.01';},
    row => {row.result.boats[0].result_status = 'REFUND';},
    row => {row.result.boats[0].finish_order = 'F';},
    row => {row.race.scratched_boats = [6];},
    row => {row.result.refund_boats = [6];},
    row => {row.race.schedule_status = 'POSTPONED';},
    row => {row.result.details_complete = false;},
    row => {row.result.source = 'MANUAL';},
    row => {row.result.winning_method = '抜き'; row.result.boats[2].winning_method = '抜き';},
    row => {row.result.winning_method = '差し';},
    row => {row.result.conflict_log = 'contradictory source';},
    row => {row.result.finish_order = [3, 1, 4];},
  ];
  for (const mutate of mutations) {
    const row = fixture(); mutate(row);
    assert.equal(profileFrom([row]).sample_size, 0, mutate.toString());
  }
});

test('legacy official result details are independently validated when the completeness flag is absent', () => {
  for (const flag of [undefined, null]) {
    for (const summary of [undefined, null, []]) {
      const row = fixture(); row.result.details_complete = flag; row.result.finish_order = summary;
      const profile = profileFrom([row]);
      assert.equal(profile.sample_size, 1);
      assert.equal(profile.validation_basis, 'INDEPENDENT_SIX_BOAT_FINISH_COURSE_METHOD_AND_TRIFECTA_CHECK');
      assert.ok(validateVenueSujiProfile(profile, context));
    }
  }
  for (const mutate of [
    row => {row.result.details_complete = false;},
    row => {row.result.boats = []; row.result.winning_method = null;},
    row => {row.result.boats[0].course = null;},
    row => {row.result.finish_order = [3, 1, 4];},
    row => {row.result.finish_order = [3, 4, 1, 2, 5, 6];},
    row => {row.result.result_trifecta = '1-3-4';},
  ]) {
    const row = fixture(); delete row.result.details_complete; mutate(row);
    assert.equal(profileFrom([row]).sample_size, 0, mutate.toString());
  }
});

test('minimum sample and explicit shrinkage cap all venue adjustment effects', () => {
  const small = adjustment(makeProfile(4));
  assert.equal(small.score, 0);
  assert.equal(small.evidence.applied, false);
  const enough = adjustment(makeProfile(5));
  assert.equal(enough.score, 1.2);
  assert.equal(enough.evidence.shrinkage, 5 / 25);
  assert.equal(enough.evidence.conditional_pair_rate, 1);
  assert.equal(enough.evidence.probability_calibrated, false);
  assert.equal(adjustment(makeProfile(5), {thirdCourse: 5}).score, -1.2);
  assert.equal(adjustment(makeProfile(5), {method: 'まくり'}).score, 0);
  assert.equal(adjustment(makeProfile(5), {secondCourse: 3}).score, 0);
  assert.equal(adjustment(makeProfile(5), {method: 'まくり差し'}).score, 1.2);
  assert.ok(Math.abs(adjustment(makeProfile(12)).score) <= 6);
});

test('empty legitimate cohorts remain safe and do not invent venue parameters', () => {
  const profile = profileFrom([]);
  assert.equal(profile.status, 'INSUFFICIENT');
  assert.equal(profile.sample_size, 0);
  assert.deepEqual(profile.groups, {});
  assert.equal(adjustment(profile).score, 0);
  assert.ok(validateVenueSujiProfile(profile, context));
  assert.equal(buildVenueSujiProfile({...context, races: null, results: []}), null);
  assert.equal(buildVenueSujiProfile({...context, raceDate: '2026-02-30', races: [], results: []}), null);
});

test('snapshot identity, timing and content are mandatory at the boundary', () => {
  const profile = makeProfile();
  assert.equal(validateVenueSujiProfile(profile, {...context, venueCode: '08'}), null);
  assert.equal(validateVenueSujiProfile(profile, {...context, raceDate: '2026-11-30'}), null);
  assert.equal(validateVenueSujiProfile(profile), null);
  for (const modify of [
    row => {row.groups['3_MAKURISASHI'].pair_counts['1-4']++;},
    row => {row.source_refs[0].third_course = 6;},
    row => {row.available_at = '2026-11-29T02:00:00Z';},
    row => {row.content_hash = '0000000000000000';},
  ]) {
    const altered = clone(profile); modify(altered);
    assert.equal(validateVenueSujiProfile(altered, context), null);
    assert.equal(adjustment(altered).score, 0);
  }
  const validated = validateVenueSujiProfile(profile, context);
  assert.notEqual(validated, profile);
  assert.ok(Object.isFrozen(validated.source_refs[0].finish_order));
});

test('same source rows produce the same immutable snapshot regardless of input ordering', () => {
  const rows = Array.from({length: 5}, (_, index) => fixture(index + 1));
  const forward = profileFrom(rows), reverse = profileFrom([...rows].reverse());
  assert.equal(forward.content_hash, reverse.content_hash);
  assert.deepEqual(forward, reverse);
  assert.throws(() => {forward.groups['3_MAKURISASHI'].sample_size = 200;}, TypeError);
});

test('compact counts preserve every adjustment and source identity without copying race lists', () => {
  const full = makeProfile(12), before = clone(full), compact = compactVenueSujiProfile(full);
  assert.equal(compact.representation, 'COUNTS_ONLY');
  assert.equal(Object.hasOwn(compact, 'source_refs'), false);
  assert.equal(compact.source_content_hash, full.content_hash);
  assert.equal(compact.source_ref_count, 12);
  assert.equal(compact.latest_source_at, '2026-11-28T09:01:00.000Z');
  assert.notEqual(compact.content_hash, full.content_hash);
  assert.deepEqual(compactVenueSujiProfile(compact), compact);
  assert.deepEqual(compactVenueSujiProfile(clone(compact)), compact);
  assert.deepEqual(validateVenueSujiProfile(compact, context), compact);
  assert.deepEqual(full, before);
  assert.ok(Object.isFrozen(compact.groups['3_MAKURISASHI'].pair_counts));
  for (const method of ['ESCAPE', 'SASHI', 'MAKURI', 'MAKURISASHI']) {
    for (const leaderCourse of [1, 2, 3, 4, 5, 6]) for (const secondCourse of [1, 2, 3, 4, 5, 6]) for (const thirdCourse of [1, 2, 3, 4, 5, 6]) {
      if (new Set([leaderCourse, secondCourse, thirdCourse]).size !== 3) continue;
      const options = {leaderCourse, secondCourse, thirdCourse, method};
      assert.deepEqual(venueSujiAdjustment({profile: compact, ...options}), venueSujiAdjustment({profile: full, ...options}));
    }
  }
});

test('90-day 1080-race source evidence stays in one full snapshot; forecast counts remain under 20KB', () => {
  const rows = [], methods = ['逃げ', '差し', 'まくり', 'まくり差し'];
  for (let offset = 1; offset <= 90; offset++) {
    const date = new Date(Date.parse(context.raceDate + 'T00:00:00Z') - offset * 86400000).toISOString().slice(0, 10);
    for (let number = 1; number <= 12; number++) {
      const id = date + '-' + number, winner = (offset + number) % 6 + 1;
      const followers = [1, 2, 3, 4, 5, 6].filter(value => value !== winner);
      const rotate = (offset * number) % 5;
      const finish = [winner, ...followers.slice(rotate), ...followers.slice(0, rotate)];
      const row = fixture(number, {date, finish, race: {id: 'r-' + id}, result: {id: 'z-' + id}});
      row.result.winning_method = methods[(offset + Math.floor(number / 6)) % 4];
      row.result.boats.find(boat => boat.finish_order === 1).winning_method = row.result.winning_method;
      rows.push(row);
    }
  }
  const full = profileFrom(rows), compact = compactVenueSujiProfile(full);
  assert.equal(full.sample_size, 1080);
  assert.ok(compact);
  const bytes = value => Buffer.byteLength(JSON.stringify(value));
  assert.ok(bytes(full) > 400000);
  assert.ok(bytes(compact) < 20000, `compact is ${bytes(compact)} bytes`);
  assert.ok(bytes(compact) < bytes(full) / 20);
  assert.equal(compact.source_ref_count, 1080);
  assert.ok(validateVenueSujiProfile(compact, context));
});

// Recompute the non-authenticating checksum only to exercise independent shape,
// chronology and count checks rather than merely testing checksum mismatches.
function refreshFingerprint(profile) {
  const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
    : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
      : JSON.stringify(value);
  const {content_hash, ...content} = profile;
  let hash = 14695981039346656037n;
  for (const byte of new TextEncoder().encode(canonical(content))) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 1099511628211n);
  profile.content_hash = hash.toString(16).padStart(16, '0');
  return profile;
}

test('compact snapshots reject future evidence, illegal pair distributions and inconsistent totals even with a matching checksum', () => {
  const compact = compactVenueSujiProfile(makeProfile(5));
  assert.equal(validateVenueSujiProfile(compact, {...context, asOf: '2026-11-29T00:59:59Z'}), null);
  assert.equal(validateVenueSujiProfile(compact, {...context, venueCode: '08'}), null);
  assert.equal(validateVenueSujiProfile(compact, {...context, raceDate: '2026-11-30'}), null);
  for (const mutate of [
    row => {row.latest_source_at = '2026-11-29T01:00:01.000Z';},
    row => {row.latest_source_at = '2026-11-27T00:00:00.000Z';},
    row => {row.source_content_hash = 'not-a-full-source-hash';},
    row => {row.source_ref_count++;},
    row => {row.sample_size++; row.source_ref_count++;},
    row => {row.observed_period_start = '2026-08-30';},
    row => {row.observed_period_end = '2026-11-29';},
    row => {row.groups['4_MAKURISASHI'] = row.groups['3_MAKURISASHI']; delete row.groups['3_MAKURISASHI'];},
    row => {row.groups['3_MAKURISASHI'].winner_course = null;},
    row => {row.groups['3_MAKURISASHI'].method = 'UNKNOWN';},
    row => {row.groups['3_MAKURISASHI'].pair_counts = {'1-1': 5};},
    row => {row.groups['3_MAKURISASHI'].pair_counts = {'3-1': 5};},
    row => {row.groups['3_MAKURISASHI'].pair_counts = {'1-7': 5};},
    row => {row.groups['3_MAKURISASHI'].pair_counts['1-4'] = -1;},
    row => {row.groups['3_MAKURISASHI'].pair_counts['1-4'] = 4;},
    row => {row.groups['3_MAKURISASHI'].second_counts['1'] = 3;},
    row => {row.groups['3_MAKURISASHI'].third_counts['4'] = 3;},
    row => {row.exclusions = {INVALID: -1};},
    row => {row.source_refs = [];},
    row => {row.extra = 'unbounded payload';},
  ]) {
    const altered = refreshFingerprint(clone(compact)); mutate(altered); refreshFingerprint(altered);
    assert.equal(validateVenueSujiProfile(altered, context), null, mutate.toString());
    assert.equal(compactVenueSujiProfile(altered), null, mutate.toString());
    assert.equal(adjustment(altered).score, 0, mutate.toString());
  }
  const corrupted = clone(compact); corrupted.content_hash = '0000000000000000';
  assert.equal(compactVenueSujiProfile(corrupted), null);
});

test('empty compact cohorts remain valid neutral snapshots with no invented observation time', () => {
  const full = profileFrom([]), compact = compactVenueSujiProfile(full);
  assert.equal(compact.status, 'INSUFFICIENT');
  assert.equal(compact.source_ref_count, 0);
  assert.equal(compact.latest_source_at, null);
  assert.equal(compact.observed_period_start, null);
  assert.equal(compact.observed_period_end, null);
  assert.ok(validateVenueSujiProfile(compact, context));
  assert.deepEqual(adjustment(compact), adjustment(full));
  const altered = clone(compact); altered.latest_source_at = AS_OF; refreshFingerprint(altered);
  assert.equal(validateVenueSujiProfile(altered, context), null);
});
