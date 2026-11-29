import test from 'node:test';
import assert from 'node:assert/strict';
import {buildVenueWeatherProfile, compactVenueWeatherProfile, validateVenueWeatherProfile, venueWeatherPeriod,
  normalizeVenueWeatherCondition, venueWeatherRates, matchVenueWeather, applyVenueWeatherToScenarios} from '../base44/shared/v8VenueWeather.js';

const NOW = '2026-11-30T01:00:00Z';
const context = {venueCode: '07', raceDate: '2026-11-30', asOf: NOW};
const clone = value => structuredClone(value);
function fixture(index = 0, extra = {}) {
  const day = new Date(Date.parse('2026-11-29T00:00:00Z') - Math.floor(index / 12) * 86400000).toISOString().slice(0, 10);
  const n = index % 12 + 1;
  return {id: 'evidence-' + index, race_id: 'race-' + index, race_key: day + '_07_' + String(n).padStart(2, '0'),
    race_date: day, venue_code: '07', race_number: n, result_trifecta: '1-3-4', winner_boat: 1, winner_course: 1,
    winning_method: '逃げ', created_date: day + 'T09:02:00Z', updated_date: day + 'T09:02:00Z',
    captured_at: day + 'T09:01:00Z', result_finished_at: day + 'T09:00:00Z',
    weather_kind: 'RESULT_ACTUAL', weather_source_scope: 'RESULT_PAGE_OWN_RACE', weather_quality: 'COMPLETE',
    weather_observed_at: day + 'T09:00:30Z', wind_speed: 4, wind_icon_code: 3, wave_height: 3,
    source: {result_id: 'result-' + index, course_provenance: 'OFFICIAL_RESULT'},
    boat_results: [{boat_number: 1, actual_course: 1, course_verified: true}], ...extra};
}
const rows = (n, alter) => Array.from({length: n}, (_, i) => ({...fixture(i), ...alter?.(i)}));
const build = (records, extra = {}) => buildVenueWeatherProfile({...context, records, ...extra});
const race = {id: 'today', race_key: '2026-11-30_07_04', race_date: '2026-11-30', race_number: 4,
  venue_code: '07', deadline: '2026-11-30T02:00:00Z'};
const weather = {id: 'current-weather', race_id: race.id, race_key: race.race_key, venue_code: '07',
  kind: 'PRE_REFERENCE', observed_at: '2026-11-30T00:50:00Z', wind_speed: 4, wind_icon_code: 3, wave_height: 3};
const match = (profile, extra = {}) => matchVenueWeather({profile, weather, race, asOf: NOW, ...extra});
const winner = (boat, actualCourse, method) => ({winner_boat: boat, winner_course: actualCourse, winning_method: method,
  result_trifecta: [boat, ...[1, 2, 3, 4, 5, 6].filter(n => n !== boat).slice(0, 2)].join('-'),
  boat_results: [{boat_number: boat, actual_course: actualCourse, course_verified: true}]});

test('same-condition rates use every eligible race, including non-scenario winning methods', () => {
  const profile = build(rows(40, i => i < 20 ? {} : i < 30 ? winner(3, 3, 'まくり') :
    i < 35 ? winner(4, 4, 'まくり差し') : winner(2, 2, i < 38 ? '抜き' : '恵まれ')));
  const group = profile.groups.find(group => group.level === 'WIND_WAVE');
  const rates = venueWeatherRates(group);
  assert.equal(rates.sample_size, 40);
  assert.equal(rates.inside.rate, 0.5);
  assert.equal(rates.scenarios['3_MAKURI'].rate, 0.25);
  assert.equal(rates.scenarios['4_MAKURISASHI'].rate, 0.125);
  assert.equal(Object.values(rates.scenarios).reduce((sum, row) => sum + row.count, 0), 40);
  assert.equal(rates.scenarios['2_NUKI'].count, 3);
  assert.equal(rates.scenarios['2_MEGUMARE'].count, 2);
  assert.ok(rates.scenarios['3_MAKURI'].interval_95[0] < 0.25);
  assert.ok(rates.scenarios['3_MAKURI'].interval_95[1] > 0.25);
});
test('actual course is not inferred from boat number and one-course win is distinct from escape', () => {
  const profile = build([fixture(0, winner(4, 1, '逃げ')), fixture(1, winner(1, 3, 'まくり')),
    fixture(2, winner(2, 1, '抜き'))]);
  assert.equal(profile.baseline.course_counts['1'], 2);
  assert.equal(profile.baseline.scenario_counts['1_ESCAPE'], 1);
  assert.equal(profile.baseline.scenario_counts['3_MAKURI'], 1);
  const absent = fixture(3); delete absent.winner_course; absent.boat_results[0].course_verified = false;
  assert.equal(build([absent]).sample_size, 0);
});
test('diagnostics distinguish weather available from actual-course and method eligibility', () => {
  const a = fixture(0), b = fixture(1), c = fixture(2), d = fixture(3);
  delete a.winner_course; a.boat_results[0].course_verified = false;
  b.winning_method = null;
  c.weather_kind = undefined;
  const profile = build([a, b, c, d]);
  assert.deepEqual(profile.diagnostics, {race_count: 4, confirmed_result_count: 4, weather_result_count: 3,
    eligible_count: 1, missing_weather_count: 1, missing_course_count: 1, missing_method_count: 1, conflict_count: 0});
  assert.equal(profile.sample_size, 2);
  assert.equal(profile.weather_sample_size, 1);
});
test('wind and wave zero are observed values; missing wave is not zero; direction systems stay separate', () => {
  assert.equal(normalizeVenueWeatherCondition({wind_speed: 0}).direction_key, 'CALM');
  assert.equal(normalizeVenueWeatherCondition({wind_speed: 0, wave_height: 0}).wave_height_band, '0_2');
  assert.equal(normalizeVenueWeatherCondition({wind_speed: 0}).wave_height_band, null);
  assert.equal(normalizeVenueWeatherCondition({wind_speed: 4, wind_icon_code: 0}).ok, false);
  assert.equal(normalizeVenueWeatherCondition({wind_speed: 4, wind_dir: '無 風'}).ok, false);
  assert.notEqual(normalizeVenueWeatherCondition({wind_speed: 4, wind_dir: '追い風'}).direction_key,
    normalizeVenueWeatherCondition({wind_speed: 4, wind_icon_code: 3}).direction_key);
  const profile = build(rows(30, () => ({wind_speed: 0, wind_icon_code: undefined, wave_height: undefined})));
  assert.equal(profile.weather_sample_size, 30);
  assert.equal(profile.groups.length, 1);
  assert.equal(profile.groups[0].level, 'WIND');
});
test('prior 90 days, availability, venue and explicit result weather are enforced', () => {
  assert.deepEqual(venueWeatherPeriod('2026-11-30'), {period_start: '2026-09-01', period_end: '2026-11-29'});
  const today = fixture(0, {race_date: '2026-11-30', race_key: '2026-11-30_07_01'});
  const old = fixture(1, {race_date: '2026-08-31', race_key: '2026-08-31_07_02'});
  assert.equal(build([today, old]).sample_size, 0);
  for (const field of ['created_date', 'updated_date', 'captured_at', 'result_finished_at', 'weather_observed_at']) {
    assert.equal(build([fixture(0, {[field]: '2026-11-30T01:00:01Z'})]).sample_size, 0, field);
  }
  const wrongWeather = build([fixture(0, {weather_kind: 'PRE_REFERENCE'})]);
  assert.equal(wrongWeather.sample_size, 1);
  assert.equal(wrongWeather.weather_sample_size, 0);
  assert.equal(build([fixture(0, {venue_code: '08'})]).sample_size, 0);
});
test('identical duplicates count once; conflicting records and outcomes do not get selected optimistically', () => {
  const a = fixture(0);
  assert.equal(build([a, clone(a)]).sample_size, 1);
  const b = {...clone(a), id: 'second', ...winner(3, 3, 'まくり')};
  assert.equal(build([a, b]).sample_size, 0);
  const c = {...clone(a), wind_speed: 8};
  assert.equal(build([a, c]).sample_size, 0);
  const missing = fixture(0, {id: 'old-version', winner_course: null, boat_results: []});
  assert.equal(build([missing, a]).sample_size, 1);
});
test('invalid and refunded outcomes are excluded from historical percentages', () => {
  for (const extra of [{result_trifecta: '1-1-3'}, {winner_boat: 4}, {data_quality: 'REFUND'},
    {winning_method: '?'}, {winner_course: 3}, {source: {result_id: 'x', course_provenance: 'UNVERIFIED_HISTORY'}}]) {
    assert.equal(build([fixture(0, extra)]).sample_size, 0);
  }
});
test('full and compact profiles validate without copying source rows into forecast payloads', () => {
  const profile = build(rows(36));
  assert.ok(validateVenueWeatherProfile(profile, context));
  const compact = compactVenueWeatherProfile(profile);
  assert.equal(compact.source_refs, undefined);
  assert.equal(compact.source_ref_count, 36);
  assert.equal(compact.source_content_hash, profile.content_hash);
  assert.ok(validateVenueWeatherProfile(compact, context));
  assert.deepEqual(match(profile), match(compact));
  assert.equal(validateVenueWeatherProfile(profile, {...context, asOf: '2026-11-30T00:59:59Z'}), null);
  assert.equal(validateVenueWeatherProfile(profile, {...context, venueCode: '08'}), null);
  const changed = clone(profile); changed.groups[0].sample_size++;
  assert.equal(validateVenueWeatherProfile(changed, context), null);
  assert.ok(Object.isFrozen(compact.groups[0]));
});
test('too few matching conditions preserve scores and expose sample size', () => {
  const evidence = match(build(rows(29)));
  assert.equal(evidence.status, 'INSUFFICIENT_SAMPLE');
  assert.equal(evidence.sample_size, 29);
  assert.equal(evidence.applied, false);
  assert.equal(evidence.score_adjustments['1_ESCAPE'], 0);
  assert.equal(evidence.scenario_rates['1_ESCAPE'].observed_rate, 1);
  assert.equal(venueWeatherRates(build(rows(29)).groups[0]).display_rates, false);
});
test('missing optional weather preserves the existing order of tied scenarios', () => {
  const scenarios = [{key: '3_MAKURI', leader: 3, method: 'MAKURI', score: 50},
    {key: '1_ESCAPE', leader: 1, method: 'ESCAPE', score: 50}];
  const output = applyVenueWeatherToScenarios({scenarios, boats: [], evidence: null});
  assert.deepEqual(output.map(row => row.key), scenarios.map(row => row.key));
  assert.deepEqual(output.map(row => row.score), [50, 50]);
});
test('wave-specific sample falls back to matching wind, then holds rather than borrowing another venue/direction', () => {
  const profile = build(rows(40, i => ({wave_height: i < 10 ? 3 : 8})));
  const evidence = match(profile);
  assert.equal(evidence.status, 'READY');
  assert.equal(evidence.selected_level, 'WIND');
  assert.equal(evidence.sample_size, 40);
  assert.equal(evidence.backoff_reason, 'EXACT_WAVE_SAMPLE_INSUFFICIENT');
  assert.equal(match(profile, {weather: {...weather, wind_icon_code: 4}}).status, 'NO_MATCHING_CONDITION');
  const exact = match(profile, {weather: {...weather, wave_height: 8}});
  assert.equal(exact.selected_level, 'WIND_WAVE');
  assert.equal(exact.sample_size, 30);
});
test('scenario adjustment compares condition to same-venue baseline, shrinks and caps magnitude', () => {
  const profile = build(rows(90, i => i < 30 ? {...(i < 10 ? {} : winner(3, 3, 'まくり')), wind_icon_code: 3}
    : {wind_icon_code: 5}));
  const evidence = match(profile);
  assert.equal(evidence.scenario_rates['1_ESCAPE'].count, 10);
  assert.equal(evidence.scenario_rates['1_ESCAPE'].denominator, 30);
  assert.equal(evidence.scenario_rates['1_ESCAPE'].venue_baseline_rate, 70 / 90);
  assert.equal(evidence.score_adjustments['1_ESCAPE'], -10);
  assert.equal(evidence.score_adjustments['3_MAKURI'], 10);
  assert.equal(evidence.probability_calibrated, false);
  const scenarios = [{key: '1_ESCAPE', leader: 1, method: 'ESCAPE', score: 63},
    {key: '4_MAKURI', leader: 4, method: 'MAKURI', score: 40}];
  const adjusted = applyVenueWeatherToScenarios({scenarios, evidence, stage: 'FINAL', exhibitionComplete: true,
    boats: [{boat_number: 1, observed_course: 1, expected_course: 1}, {boat_number: 4, observed_course: 3, expected_course: 4}]});
  assert.equal(adjusted.find(row => row.key === '1_ESCAPE').score, 53);
  assert.equal(adjusted.find(row => row.key === '4_MAKURI').score, 50);
  assert.equal(scenarios[0].score, 63);
  assert.equal(adjusted[1].weather_evidence.course, 3);
});
test('absent weather, rejected/future/result inputs and observations after deadline never alter a scenario', () => {
  const profile = build(rows(40));
  for (const candidate of [null, {...weather, kind: 'RESULT_ACTUAL'}, {...weather, race_id: 'other'},
    {...weather, observed_at: '2026-11-30T01:00:01Z'}, {...weather, source_scope: 'RESULT_PAGE_OWN_RACE'},
    {...weather, observed_at: '2026-11-29T23:00:00Z'}, {...weather, created_date: '2026-11-30T01:00:01Z'}]) {
    assert.notEqual(match(profile, {weather: candidate}).status, 'READY');
  }
  assert.equal(match(profile, {race: {...race, deadline: '2026-11-30T00:50:00Z'}}).status, 'WEATHER_OBSERVED_AFTER_DEADLINE');
});
test('previous-race reference requires actual display time and carries reduced influence', () => {
  const profile = build(rows(90, i => i < 30 ? winner(3, 3, 'まくり') : {wind_icon_code: 4}));
  const reference = {...weather, source_scope: 'LATEST_AVAILABLE_RACE_REFERENCE', reference_race_number: 3};
  assert.equal(match(profile, {weather: reference}).status, 'REFERENCE_WEATHER_TIME_UNKNOWN');
  const evidence = match(profile, {weather: {...reference, source_display_time: '2026-11-30T00:40:00Z'}});
  assert.equal(evidence.reference_scope, 'RECENT_RACE_REFERENCE');
  assert.equal(evidence.reference_weight, 0.5);
  assert.equal(match(profile, {weather: {...reference, reference_race_number: 5}}).status, 'REFERENCE_RACE_INVALID_OR_FUTURE');
});
