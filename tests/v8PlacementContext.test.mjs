import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPlacementContextProfile, evaluatePlacementContext,
  CONTEXT_PROFILE_REVISION, PLACEMENT_BASELINE_REVISION,
} from '../base44/shared/v8PlacementContext.js';

const AS_OF = '2026-12-02T00:00:00Z';
const HEAD = [1, 2, 3, 4, 5, 6].map(boat_number => ({
  boat_number, probability: [0.4, 0.15, 0.15, 0.12, 0.1, 0.08][boat_number - 1],
}));
const clone = value => structuredClone(value);
const day = index => new Date(Date.UTC(2026, 9, 1 + index)).toISOString().slice(0, 10);
function field(strong = true) {
  return [1, 2, 3, 4, 5, 6].map(number => ({
    boat_number: number, registration_number: String(4000 + number),
    player_class: 'A1', grade: 'A1', course_used: number,
    expected_course: number, observed_course: number,
    national_win_rate: strong ? (number === 3 ? 7 : 4.5) : (number === 3 ? 4.5 : 7),
    avg_st: number === 3 ? .13 : .18,
  }));
}
function row(index, { strong = true, winner = strong ? 3 : 1, weather = false, mode = 'LIVE' } = {}) {
  const date = day(index);
  const finish = [winner, ...[1, 2, 3, 4, 5, 6].filter(number => number !== winner)];
  return {
    race_key: date + '_03_01', race_date: date, venue_code: '03', stage: 'FINAL',
    forecast_key: 'FORECAST:' + date, record_mode: mode,
    built_at: '2026-12-01T20:00:00Z', coverage: { has_result: true },
    snapshot: {
      generated_at: date + 'T09:50:00Z', forecast_created_at: date + 'T09:50:01Z',
      input_as_of: date + 'T09:49:30Z', deadline: date + 'T10:00:00Z',
      result_finished_at: date + 'T10:05:00Z', fetched_at: date + 'T10:07:00Z',
      available_at: date + 'T10:07:00Z',
    },
    placement_baseline: { revision: PLACEMENT_BASELINE_REVISION, head: clone(HEAD) },
    boats: field(strong).map(boat => ({ ...boat, finish: finish.indexOf(boat.boat_number) + 1 })),
    result: { trifecta: finish.slice(0, 3).join('-'), refund: false },
    environment: weather ? {
      wind_speed: 4, wave_height: 5, wind_direction: 'N',
      observed_at: date + 'T09:49:00Z', fetched_at: date + 'T09:49:20Z',
    } : {},
  };
}
function evaluate(profile, boats = field(true), extra = {}) {
  return evaluatePlacementContext({ boats, profile, venueCode: '03',
    stage: 'FINAL', exhibitionComplete: true, asOf: AS_OF, baseHead: HEAD, ...extra });
}

test('empirical correction follows relative strength even when everyone is A1', () => {
  const rows = [
    ...Array.from({ length: 20 }, (_, index) => row(index, { strong: true })),
    ...Array.from({ length: 20 }, (_, index) => row(index + 20, { strong: false })),
  ];
  const profile = buildPlacementContextProfile({ rows, asOf: AS_OF });
  assert.equal(profile.revision, CONTEXT_PROFILE_REVISION);
  assert.equal(profile.race_count, 40);
  assert.equal(profile.sample_size, 240);
  const strong = evaluate(profile).boats.find(boat => boat.boat_number === 3);
  const weak = evaluate(profile, field(false)).boats.find(boat => boat.boat_number === 3);
  assert.ok(strong.score_adjustment > 0);
  assert.ok(weak.score_adjustment < 0);
  assert.equal(evaluate(profile).boats.length, 6);
  assert.ok(strong.score_adjustment <= 4);
  assert.ok(weak.score_adjustment >= -4);
});

test('one physical race is counted once even with PRE, FINAL, and result revisions', () => {
  const original = Array.from({ length: 20 }, (_, index) => row(index));
  const duplicated = original.flatMap(value => [
    value, clone(value), { ...clone(value), stage: 'PRE' },
    { ...clone(value), built_at: '2026-12-01T21:00:00Z' },
  ]);
  const first = buildPlacementContextProfile({ rows: original, asOf: AS_OF });
  const second = buildPlacementContextProfile({ rows: duplicated, asOf: AS_OF });
  assert.equal(second.race_count, 20);
  assert.equal(second.sample_size, 120);
  assert.equal(second.duplicate_rows_ignored, 60);
  assert.equal(first.sample_key, second.sample_key);
  assert.deepEqual(first.cells, second.cells);
});

test('identical frozen input sets keep a stable profile key across refresh times and order', () => {
  const rows = Array.from({ length: 20 }, (_, index) => row(index));
  const first = buildPlacementContextProfile({ rows, asOf: AS_OF });
  const second = buildPlacementContextProfile({ rows: [...rows].reverse(), asOf: '2026-12-03T00:00:00Z' });
  assert.equal(first.sample_key, second.sample_key);
  assert.equal(first.profile_id, second.profile_id);
  assert.notEqual(first.available_at, second.available_at);
});

test('baseline1 residual history is excluded from the baseline2 cohort', () => {
  const current = Array.from({ length: 20 }, (_, index) => row(index));
  const legacy = Array.from({ length: 20 }, (_, index) => {
    const value = row(index + 20, { strong: false });
    value.placement_baseline.revision = 'V8_PLACEMENT_BASELINE_1';
    return value;
  });
  const expected = buildPlacementContextProfile({ rows: current, asOf: AS_OF });
  const mixed = buildPlacementContextProfile({ rows: [...current, ...legacy], asOf: AS_OF });
  assert.equal(mixed.baseline_revision, 'V8_PLACEMENT_BASELINE_2');
  assert.equal(mixed.race_count, current.length);
  assert.equal(mixed.rejections.BASELINE_REVISION_MISMATCH, legacy.length);
  assert.deepEqual(mixed.cells, expected.cells);
  assert.equal(mixed.sample_key, expected.sample_key);
  const oldOnly = buildPlacementContextProfile({ rows: legacy, asOf: AS_OF });
  assert.equal(oldOnly.race_count, 0);
  assert.equal(oldOnly.status, 'UNAVAILABLE');
});

test('legacy context profiles and mismatched baseline revisions cannot apply a residual correction', () => {
  const profile = buildPlacementContextProfile({
    rows: Array.from({ length: 20 }, (_, index) => row(index)), asOf: AS_OF,
  });
  assert.ok(evaluate(profile).boats.some(boat => boat.score_adjustment !== 0));
  for (const [legacy, reason] of [
    [{ ...profile, revision: 'V8_PLACEMENT_CONTEXT_1', baseline_revision: 'V8_PLACEMENT_BASELINE_1' },
      'PROFILE_REVISION_MISMATCH'],
    [{ ...profile, baseline_revision: 'V8_PLACEMENT_BASELINE_1' }, 'PROFILE_BASELINE_MISMATCH'],
  ]) {
    const result = evaluate(legacy);
    assert.equal(result.status, 'NEUTRAL');
    assert.ok(result.reasons.includes(reason));
    assert.ok(result.boats.every(boat => boat.score_adjustment === 0));
    assert.equal(result.applied, false);
  }
});

test('a finished result acquired after asOf cannot enter the profile', () => {
  const future = row(0);
  future.snapshot.available_at = '2026-12-03T00:00:00Z';
  future.snapshot.fetched_at = '2026-12-03T00:00:00Z';
  const profile = buildPlacementContextProfile({ rows: [future], asOf: AS_OF, minSamples: 1 });
  assert.equal(profile.race_count, 0);
  assert.equal(profile.rejections.RESULT_NOT_AVAILABLE_BEFORE_AS_OF, 1);
});

test('future or unknown profile and decision times are neutral', () => {
  const profile = buildPlacementContextProfile({ rows: [row(0)], asOf: AS_OF, minSamples: 1 });
  const future = evaluate({ ...profile, available_at: '2026-12-03T00:00:00Z' });
  assert.ok(future.reasons.includes('PROFILE_FROM_FUTURE'));
  assert.ok(future.boats.every(boat => boat.score_adjustment === 0));
  assert.ok(evaluate(profile, field(), { asOf: null }).reasons.includes('AS_OF_UNKNOWN'));
  assert.ok(evaluate({ ...profile, available_at: null }).reasons.includes('PROFILE_TIMESTAMPS_MISSING'));
});

test('live provenance is required and replay rows are not mixed into live counts', () => {
  const replay = row(0, { mode: 'REPLAY' });
  const missingTime = row(1);
  missingTime.snapshot.forecast_created_at = null;
  const lateForecast = row(2);
  lateForecast.snapshot.forecast_created_at = day(2) + 'T10:00:01Z';
  const oldLive = row(3, { mode: null });
  const profile = buildPlacementContextProfile({ rows: [replay, missingTime, lateForecast, oldLive], asOf: AS_OF, minSamples: 1 });
  assert.equal(profile.race_count, 1);
  assert.equal(profile.rejections.NOT_LIVE, 1);
  assert.equal(profile.rejections.INPUT_TIMESTAMPS_MISSING, 1);
  assert.equal(profile.rejections.INPUT_NOT_FROZEN_PRE_DEADLINE, 1);
});

test('inside opponents follow entry courses, not boat numbers', () => {
  const profile = buildPlacementContextProfile({ rows: [], asOf: AS_OF });
  const ordinary = evaluate(profile).boats.find(boat => boat.boat_number === 3);
  assert.deepEqual(ordinary.features.inside_boats, [1, 2]);
  const swapped = field().map(boat => ({ ...boat,
    observed_course: boat.boat_number === 1 ? 3 : boat.boat_number === 3 ? 1 : boat.boat_number,
  }));
  const moved = evaluate(profile, swapped).boats.find(boat => boat.boat_number === 3);
  assert.equal(moved.course, 1);
  assert.deepEqual(moved.features.inside_boats, []);
  assert.equal(moved.features.comparison_basis, 'OUTSIDE_OPPONENTS');
});

test('no or insufficient context history stays neutral with stated reasons', () => {
  const empty = evaluate(buildPlacementContextProfile({ rows: [], asOf: AS_OF }));
  assert.ok(empty.boats.every(boat => boat.score_adjustment === 0));
  const thin = buildPlacementContextProfile({ rows: [row(0)], asOf: AS_OF });
  assert.equal(thin.status, 'INSUFFICIENT_SAMPLE');
  assert.ok(evaluate(thin).boats.every(boat => boat.score_adjustment === 0));
});

test('FINAL residuals are not silently reused for PRE', () => {
  const profile = buildPlacementContextProfile({
    rows: Array.from({ length: 20 }, (_, index) => row(index)), asOf: AS_OF,
  });
  const pre = evaluate(profile, field(), { stage: 'PRE', exhibitionComplete: false });
  assert.equal(pre.status, 'INSUFFICIENT_SAMPLE');
  assert.ok(pre.boats.every(boat => boat.score_adjustment === 0));
});

test('win-rate points remain points and are never turned into a first-place percentage', () => {
  const boats = field().map(boat => ({ ...boat, national_win_rate: 6.5 }));
  const result = evaluate(buildPlacementContextProfile({ rows: [], asOf: AS_OF }), boats);
  assert.ok(result.boats.every(boat => boat.features.win_rate_point === 6.5));
  assert.ok(result.boats.every(boat => !Object.hasOwn(boat, 'course_first_rate')));
  assert.ok(result.boats.every(boat => boat.features.relative_ability_point_gap === 0));
});

test('weather-specific cells require pre-decision observed and available times', () => {
  const rows = Array.from({ length: 20 }, (_, index) => row(index, { weather: true }));
  const profile = buildPlacementContextProfile({ rows, asOf: AS_OF });
  const good = evaluate(profile, field(), { weatherEvidence: { current_weather: {
    wind_speed: 4, wave_height: 5, wind_dir: 'N',
    observed_at: '2026-12-01T23:59:00Z', fetched_at: '2026-12-01T23:59:10Z',
  } } });
  assert.equal(good.boats.find(boat => boat.boat_number === 3).basis, 'VENUE_WEATHER_RELATIVE_CONFIGURATION');
  const unknownTime = evaluate(profile, field(), { weatherEvidence: { current_weather: {
    wind_speed: 4, wave_height: 5, wind_dir: 'N',
  } } });
  assert.equal(unknownTime.environment.reason, 'WEATHER_OBSERVATION_TIME_UNKNOWN');
  assert.notEqual(unknownTime.boats[0].basis, 'VENUE_WEATHER_RELATIVE_CONFIGURATION');
  const after = evaluate(profile, field(), { weatherEvidence: { current_weather: {
    wind_speed: 4, wave_height: 5, wind_dir: 'N',
    observed_at: '2026-12-01T23:59:00Z', fetched_at: '2026-12-02T00:01:00Z',
  } } });
  assert.equal(after.environment.reason, 'WEATHER_FROM_FUTURE');
});

test('perfect baseline predictions receive no duplicate grade or ability bonus', () => {
  const rows = Array.from({ length: 20 }, (_, index) => {
    const value = row(index, { winner: 3 });
    value.placement_baseline.head = HEAD.map(item => ({ ...item, probability: item.boat_number === 3 ? 1 : 0 }));
    return value;
  });
  const profile = buildPlacementContextProfile({ rows, asOf: AS_OF });
  const result = evaluate(profile, field(), { baseHead: rows[0].placement_baseline.head });
  assert.ok(result.boats.every(boat => boat.score_adjustment === 0));
  assert.ok(result.boats.every(boat => boat.probability_delta === 0));
  assert.equal(result.probability_calibrated, false);
});

test('invalid mappings, result labels, and baseline distributions are rejected', () => {
  const duplicateCourse = row(0);
  duplicateCourse.boats[1].course_used = 1;
  const wrongResult = row(1);
  wrongResult.result.trifecta = '1-2-3';
  const badBaseline = row(2);
  badBaseline.placement_baseline.head[0].probability = 1;
  const profile = buildPlacementContextProfile({ rows: [duplicateCourse, wrongResult, badBaseline], asOf: AS_OF });
  assert.equal(profile.race_count, 0);
  assert.equal(profile.rejections.COURSE_MAPPING_INVALID, 1);
  assert.equal(profile.rejections.RESULT_BOAT_MISMATCH, 1);
  assert.equal(profile.rejections.BASELINE_DISTRIBUTION_INVALID, 1);
});
