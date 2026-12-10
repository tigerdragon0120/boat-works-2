import test from 'node:test';
import assert from 'node:assert/strict';
import {payoutBand, relativeWindClass, buildRaceSample, sampleFeatures} from '../base44/shared/v9RaceSample.js';
import {mergeSample, summarizeStats, statsFromRows} from '../base44/shared/v9ConditionStats.js';
import {fitHeadModel} from '../base44/shared/v9HeadLearning.js';
import {conditionOf, similarAnalysis, similarity} from '../base44/shared/v9SimilarRaces.js';

const DAY = 86400000;
const shift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * DAY).toISOString().slice(0, 10);

const race = (over = {}) => ({id: 'r1', race_key: '2026-12-09_12_05', race_date: '2026-12-09', venue_code: '12',
  venue_name: '住之江', race_number: 5, grade: 'G1', is_womens: false, series_day: 3,
  program_role: '準優勝戦', race_type: '準優', status: 'finished', ...over});

const boats = (courses = [1, 2, 3, 4, 5, 6]) => courses.map((course, index) => ({
  boat_number: index + 1, course_used: course, course_observed: course,
  national_win_rate: 7.5 - index * 0.4, local_win_rate: 7 - index * 0.3, motor_2rate: 35 + index,
  avg_st: 0.15 + index * 0.005, exhibition_time: 6.75, exhibition_st: 0.14, grade: 'B1',
}));

const research = (over = {}) => ({
  research_key: '2026-12-09_12_05|FINAL|F1', race_key: '2026-12-09_12_05', race_id: 'r1', stage: 'FINAL',
  record_mode: 'LIVE', revision: 'V8_TEST', revisions: {research_table: 'T1'},
  environment: {wind_direction: '向かい風', wind_speed: 5, wave_height: 4, tide: null,
    used_for_scoring: true, venue_weather_status: 'READY'},
  boats: boats(),
  result: {trifecta: '1-3-4', payout: 5200, winning_method: '逃げ', details_complete: true, refund: false,
    boats: [{boat_number: 1, finish: 1, course: 1, st: 0.14}, {boat_number: 3, finish: 2, course: 3, st: 0.15},
      {boat_number: 4, finish: 3, course: 4, st: 0.16}, {boat_number: 2, finish: 4, course: 2, st: 0.17},
      {boat_number: 5, finish: 5, course: 5, st: 0.18}, {boat_number: 6, finish: 6, course: 6, st: 0.19}]},
  ...over,
});

test('payout bands follow the official split points', () => {
  assert.equal(payoutBand(999), 'LT1000');
  assert.equal(payoutBand(1000), '1000_2999');
  assert.equal(payoutBand(2999), '1000_2999');
  assert.equal(payoutBand(3000), '3000_4999');
  assert.equal(payoutBand(9999), '5000_9999');
  assert.equal(payoutBand(10000), '10000_29999');
  assert.equal(payoutBand(30000), '30000_99999');
  assert.equal(payoutBand(100000), 'GE100000');
  assert.equal(payoutBand(0), null);
  assert.equal(payoutBand(null), null);
});

test('only a relative wind statement is converted; compass codes are not guessed', () => {
  assert.equal(relativeWindClass('RELATIVE_TEXT', '向かい風'), 'HEADWIND');
  assert.equal(relativeWindClass('RELATIVE_TEXT', '追い風'), 'TAILWIND');
  assert.equal(relativeWindClass('RELATIVE_TEXT', '横風'), 'CROSSWIND');
  assert.equal(relativeWindClass('CALM', null), 'CALM');
  assert.equal(relativeWindClass('COMPASS_TEXT', '北'), 'UNRESOLVED');
  assert.equal(relativeWindClass('OFFICIAL_ICON', '公式風向コード 5'), 'UNRESOLVED');
});

test('a sample needs a confirmed payout and per-boat finishing detail', () => {
  assert.equal(buildRaceSample({race: race(), research: research({result: {...research().result, payout: null}})}).reason,
    'RESULT_INCOMPLETE');
  assert.equal(buildRaceSample({race: race(), research: research({record_mode: 'REPLAY'})}).reason, 'REPLAY_EXCLUDED');
  assert.equal(buildRaceSample({race: race(), research: research({result: {...research().result, boats: []}})}).reason,
    'RESULT_DETAILS_PENDING');
});

test('boat number and actual entry course stay separate facts', () => {
  // Boat 5 starts from course 1 and wins: the head boat is 5, the head course is 1.
  const courses = [2, 3, 4, 5, 1, 6];
  const rows = research({
    boats: boats(courses),
    result: {trifecta: '5-1-2', payout: 15800, winning_method: 'まくり', details_complete: true, refund: false,
      boats: [{boat_number: 5, finish: 1, course: 1, st: 0.13}, {boat_number: 1, finish: 2, course: 2, st: 0.14},
        {boat_number: 2, finish: 3, course: 3, st: 0.15}]},
  });
  const built = buildRaceSample({race: race(), research: rows});
  assert.equal(built.ok, true);
  assert.equal(built.sample.head_boat, 5);
  assert.equal(built.sample.head_course, 1);
  assert.equal(built.sample.boats.find(row => row.boat_number === 5).course, 1);
  assert.equal(built.sample.boats.find(row => row.boat_number === 5).result_course, 1);
  assert.equal(built.sample.payout_band, '10000_29999');
  assert.equal(built.sample.winning_method, 'MAKURI');
  assert.equal(built.sample.learning.usable, true);
});

test('missing weather is stored as missing, never as zero', () => {
  const built = buildRaceSample({race: race(), research: research({environment: {}}) });
  assert.equal(built.ok, true);
  assert.equal(built.sample.environment.wind_speed, null);
  assert.equal(built.sample.environment.wind_speed_band, null);
  assert.equal(built.sample.environment.wind_key, 'MISSING');
  // Weather is a condition-analysis input, not a head-model requirement: it is
  // reported as a warning and the race is still learnable.
  assert.ok(built.sample.learning.warnings.includes('WEATHER_NOT_SAVED'));
  assert.equal(built.sample.learning.usable, true);
});

test('condition counters count bands, courses and venues incrementally', () => {
  const first = buildRaceSample({race: race(), research: research()}).sample;
  const second = buildRaceSample({
    race: race({id: 'r2', race_key: '2026-12-09_12_06', race_number: 6}),
    research: research({race_key: '2026-12-09_12_06', race_id: 'r2', result: {
      trifecta: '3-1-2', payout: 42000, winning_method: 'まくり', details_complete: true,
      boats: [{boat_number: 3, finish: 1, course: 3}, {boat_number: 1, finish: 2, course: 1}, {boat_number: 2, finish: 3, course: 2}]}}),
  }).sample;
  const stats = new Map();
  mergeSample(stats, first);
  mergeSample(stats, second);
  const global = stats.get('GLOBAL');
  assert.equal(global.races, 2);
  assert.equal(global.band_counts['5000_9999'], 1);
  assert.equal(global.band_counts['30000_99999'], 1);
  assert.equal(global.head_course_counts['1'], 1);
  assert.equal(global.head_course_counts['3'], 1);
  assert.equal(global.outside_win, 1);
  assert.equal(stats.get('VENUE|12').races, 2);
  const summary = summarizeStats([...stats.values()]);
  assert.equal(summary.races, 2);
  assert.equal(summary.outside_win_rate, 50);
  assert.equal(summary.venues[0].venue_code, '12');
  assert.equal(summary.head_course.find(row => row.course === 1).races, 1);
  // Re-reading stored rows keeps the same totals (no implicit recount).
  const reloaded = summarizeStats([...stats.values()]);
  assert.equal(reloaded.races, 2);
  assert.equal(statsFromRows([...stats.values()]).get('GLOBAL').races, 2);
});

const rng = seed => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const shuffle = (values, random) => {
  const copy = [...values];
  for (let i = copy.length - 1; i > 0; i -= 1) { const j = Math.floor(random() * (i + 1)); [copy[i], copy[j]] = [copy[j], copy[i]]; }
  return copy;
};
const synthetic = ({days = 45, perDay = 6, seed = 7, randomHead = false}) => {
  const random = rng(seed);
  const end = '2026-12-09';
  const rows = [];
  for (let d = days - 1; d >= 0; d -= 1) {
    const date = shift(end, -d);
    for (let r = 0; r < perDay; r += 1) {
      const values = shuffle([9, 7.5, 6, 4.5, 3, 1.5], random);
      const courses = [1, 2, 3, 4, 5, 6];
      const headCourse = randomHead ? 1 + Math.floor(random() * 6) : courses[values.indexOf(9)];
      rows.push({
        sample_key: `${date}_12_0${r}|T`, race_key: `${date}_12_0${r}`, race_date: date, venue_code: '12',
        payout: 5000, payout_band: '5000_9999', head_course: headCourse, winning_method: 'ESCAPE',
        learning: {usable: true, missing: []},
        boats: courses.map(course => ({
          boat_number: course, course, finish: course === headCourse ? 1 : 2 + (course % 4),
          national_win_rate: values[course - 1], local_win_rate: values[course - 1], motor_2rate: null, avg_st: null,
        })),
      });
    }
  }
  return rows;
};

test('too little data never produces a validated model', () => {
  const model = fitHeadModel({samples: synthetic({days: 3})});
  assert.equal(model.status, 'INSUFFICIENT_DATA');
  assert.equal(model.parameter.production_use, false);
  assert.equal(model.parameter.activation, 'SHADOW_ONLY');
});

test('a feature that carries the result beats the course-only baseline on the later period', () => {
  const model = fitHeadModel({samples: synthetic({})});
  assert.equal(model.status, 'VALIDATED');
  assert.ok(model.metrics.eval_top1 > model.metrics.baseline_eval_top1);
  assert.ok(model.metrics.eval_logloss < model.metrics.baseline_eval_logloss);
  // The record must state that it is not used in production.
  assert.equal(model.parameter.production_use, false);
  assert.equal(model.parameter.selected_on, 'TRAIN_LOGLOSS');
  assert.ok(model.sample_key.startsWith('V9_LEARN|'));
});

test('an uninformative feature set is rejected, not promoted', () => {
  for (const seed of [31, 5]) {
    const model = fitHeadModel({samples: synthetic({seed, randomHead: true})});
    assert.equal(model.status, 'REJECTED');
    assert.equal(model.parameter.production_use, false);
  }
});

test('similar races prefer the same venue and similar conditions, then widen the tier', () => {
  const target = conditionOf({venue_code: '12', grade: 'G1', is_womens: false,
    environment: {wind_key: 'HEADWIND', wind_speed_band: '5_7', wave_height_band: '3_5'},
    boats: boats(), series_day: 3, program_role: '準優勝戦'});
  const close = {sample_key: 'a', race_key: 'a', race_date: '2026-12-08', venue_code: '12', payout: 12000,
    payout_band: '10000_29999', head_course: 3, winning_method: 'MAKURI',
    environment: {wind_key: 'HEADWIND', wind_speed_band: '5_7', wave_height_band: '3_5'},
    boats: boats(), grade: 'G1', is_womens: false, series_day: 3, program_role: '準優勝戦'};
  const far = {...close, sample_key: 'b', race_key: 'b', venue_code: '01', head_course: 1,
    environment: {wind_key: 'TAILWIND', wind_speed_band: '0_2', wave_height_band: '0_2'}};
  assert.ok(similarity(target, conditionOf(close)) > similarity(target, conditionOf(far)));
  const analysis = similarAnalysis({target, samples: [far, close], minSample: 1, limit: 5});
  assert.equal(analysis.tier, 'SAME_VENUE_CLOSE_CONDITIONS');
  assert.equal(analysis.rows[0].race_key, 'a');
  assert.equal(analysis.summary.races, 1);
  assert.equal(analysis.summary.bands.find(row => row.band === '10000_29999').races, 1);
  const wide = similarAnalysis({target, samples: [far], minSample: 1, limit: 5});
  assert.equal(wide.tier, 'ALL_VENUES');
  assert.equal(wide.rows.length, 1);
});

test('sample features require usable, complete boat rows', () => {
  const built = buildRaceSample({race: race(), research: research()}).sample;
  const features = sampleFeatures(built);
  assert.equal(features.boats.length, 6);
  assert.equal(features.head, 1);
  assert.equal(sampleFeatures({...built, learning: {usable: false}}), null);
});