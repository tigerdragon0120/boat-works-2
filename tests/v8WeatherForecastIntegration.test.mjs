import test from 'node:test';
import assert from 'node:assert/strict';
import {buildRaceForecast} from '../base44/shared/v8ForecastEngine.js';
import {buildVenueWeatherProfile, compactVenueWeatherProfile} from '../base44/shared/v8VenueWeather.js';

const DAY = '2026-11-30', PRE = '2026-11-30T00:00:00.000Z', FINAL = '2026-11-30T01:00:00.000Z';
const race = {id: 'weather-race', race_key: DAY + '_07_03', race_date: DAY, race_number: 3, venue_code: '07',
  deadline: '2026-11-30T01:20:00Z', status: 'scheduled', updated_date: '2026-11-29T10:00:00Z', is_womens: false};
const entries = Array.from({length: 6}, (_, index) => ({id: 'entry-' + (index + 1), race_id: race.id,
  race_key: race.race_key, race_date: DAY, boat_number: index + 1, registration_number: String(4501 + index),
  player_name: 'テスト選手' + index, national_win_rate: index === 2 ? 6.5 : 6.0,
  national_2rate: 40, local_win_rate: 6, avg_st: index === 2 ? .14 : .17,
  motor_f2_rate: 40, section_finishes: '3-3-3', updated_date: '2026-11-29T10:00:00Z'}));
const exhibition = () => entries.map((entry, index) => ({...entry, updated_date: '2026-11-30T00:50:00Z',
  exhibition_course: index + 1, exhibition_st: index === 2 ? .11 : .16, exhibition_time: 6.75}));
const weather = {id: 'weather-current', race_id: race.id, race_key: race.race_key, race_date: DAY, venue_code: '07',
  kind: 'PRE_REFERENCE', quality: 'COMPLETE', observed_at: '2026-11-30T00:55:00Z',
  created_date: '2026-11-30T00:55:01Z', source_scope: 'LATEST_AVAILABLE_RACE_REFERENCE',
  reference_race_number: 3, wind_speed: 4, wind_icon_code: 3, wave_height: 3};
function evidenceRow(i, count = 30) {
  const day = new Date(Date.parse('2026-11-29T00:00:00Z') - Math.floor(i / 12) * 86400000).toISOString().slice(0, 10);
  const n = i % 12 + 1, attack = i < count, boat = attack ? 3 : 1;
  return {id: 'evidence-' + i, race_id: 'history-race-' + i, race_key: day + '_07_' + String(n).padStart(2, '0'),
    race_date: day, venue_code: '07', race_number: n, result_trifecta: attack ? '3-1-4' : '1-3-4',
    winner_boat: boat, winner_course: boat, winning_method: attack ? 'まくり' : '逃げ',
    created_date: day + 'T09:02:00Z', updated_date: day + 'T09:02:00Z', captured_at: day + 'T09:01:00Z',
    result_finished_at: day + 'T09:00:00Z', weather_observed_at: day + 'T09:00:30Z',
    weather_kind: 'RESULT_ACTUAL', weather_source_scope: 'RESULT_PAGE_OWN_RACE', weather_quality: 'COMPLETE',
    wind_speed: 4, wind_icon_code: attack ? 3 : 5, wave_height: 3,
    source: {result_id: 'result-' + i, course_provenance: 'OFFICIAL_RESULT'},
    boat_results: [{boat_number: boat, actual_course: boat, course_verified: true}]};
}
function profile({sample = 90, conditionSample = 30, asOf = '2026-11-29T23:50:00Z', id = 'weather-profile'} = {}) {
  const full = buildVenueWeatherProfile({records: Array.from({length: sample}, (_, i) => evidenceRow(i, conditionSample)),
    venueCode: '07', raceDate: DAY, asOf});
  return {profile: compactVenueWeatherProfile(full), snapshot_id: id, snapshot_available_at: asOf};
}
function pre(venueWeatherProfile = profile()) {
  const outcome = buildRaceForecast({race, entries, stage: 'PRE', now: PRE, venueWeatherProfile});
  assert.equal(outcome.ok, true);
  return {...outcome.record, id: 'pre-weather', created_date: '2026-11-30T00:00:00.100Z'};
}
function final(extra = {}) {
  const outcome = buildRaceForecast({race, entries: exhibition(), stage: 'FINAL', now: FINAL, weather, baseline: pre(),
    venueWeatherProfile: profile(), ...extra});
  assert.equal(outcome.ok, true, outcome.reason);
  return outcome.record;
}
const scenarioScores = record => Object.fromEntries(record.scenarios.map(row => [row.key, row.score]));

test('complete FINAL propagates historical weather differences once into joint head and ticket probabilities', () => {
  const without = final({weather: null}), withWeather = final();
  assert.equal(withWeather.weather_evidence.status, 'READY');
  assert.equal(withWeather.weather_evidence.applied, true);
  assert.equal(withWeather.provenance.weather_used_for_scoring, true);
  assert.equal(withWeather.conditions.used_for_scoring, true);
  const oldEscape = without.scenarios.find(row => row.key === '1_ESCAPE');
  const newEscape = withWeather.scenarios.find(row => row.key === '1_ESCAPE');
  const oldAttack = without.scenarios.find(row => row.key === '3_MAKURI');
  const newAttack = withWeather.scenarios.find(row => row.key === '3_MAKURI');
  assert.equal(newEscape.score, oldEscape.score - 10);
  assert.equal(newAttack.score, oldAttack.score + 10);
  assert.notDeepEqual(withWeather.research_ticket_rankings, without.research_ticket_rankings);
  const beforeInside = without.final_selection.role_evidence.find(row => row.boat_number === 1);
  const afterInside = withWeather.final_selection.role_evidence.find(row => row.boat_number === 1);
  const beforeAttack = without.final_selection.role_evidence.find(row => row.boat_number === 3);
  const afterAttack = withWeather.final_selection.role_evidence.find(row => row.boat_number === 3);
  // The scenario evidence keeps the measured weather step. The joint model
  // mixes all methods and must propagate that step once into head odds.
  assert.equal(afterInside.first_score, beforeInside.first_score - 10);
  assert.ok(afterAttack.first_score > beforeAttack.first_score);
  const beforeModel = without.probability_model, afterModel = withWeather.probability_model;
  assert.equal(beforeModel.status, 'READY'); assert.equal(afterModel.status, 'READY');
  assert.equal(beforeModel.probability_calibrated, false);
  assert.equal(afterModel.probability_calibrated, false);
  assert.equal(afterModel.head_temperature, beforeModel.head_temperature);
  const beforeHeads = new Map(beforeModel.head.map(row => [row.boat_number, row.probability]));
  const afterHeads = new Map(afterModel.head.map(row => [row.boat_number, row.probability]));
  const expectedMass = afterModel.head.map(head => {
    const methods = withWeather.scenarios.filter(row => row.leader === head.boat_number);
    const shares = methods.map(row => row.empirical_evidence.method_share);
    const total = shares.reduce((sum, value) => sum + value, 0);
    const weightedWeather = methods.reduce((sum, row, index) => sum
      + shares[index] / total * row.weather_evidence.score_adjustment, 0);
    return {number: head.boat_number,
      weight: beforeHeads.get(head.boat_number) * Math.exp(weightedWeather / afterModel.head_temperature)};
  });
  const denominator = expectedMass.reduce((sum, row) => sum + row.weight, 0);
  for (const row of expectedMass) {
    assert.ok(Math.abs(afterHeads.get(row.number) - row.weight / denominator) < 1e-10,
      `weather reaches head ${row.number} exactly once`);
  }
  assert.ok(afterHeads.get(1) < beforeHeads.get(1));
  assert.ok(afterHeads.get(3) > beforeHeads.get(3));
  const beforeTickets = new Map(beforeModel.combinations.map(row => [row.ticket, row.probability]));
  const afterTickets = new Map(afterModel.combinations.map(row => [row.ticket, row.probability]));
  assert.equal(afterTickets.size, 120);
  for (const [ticket, probability] of afterTickets) {
    const number = Number(ticket[0]);
    const expected = beforeTickets.get(ticket) * afterHeads.get(number) / beforeHeads.get(number);
    assert.ok(Math.abs(probability - expected) < 1e-10, `weather is not reapplied to followers of ${ticket}`);
  }
  // A common head multiplier can change absolute probabilities while leaving
  // the relative rank indices and selected ticket order unchanged.
  for (const row of withWeather.final_selection.ranked_tickets) {
    assert.ok(Math.abs(row.probability - afterTickets.get(row.ticket)) < 1e-10);
  }
  assert.ok(withWeather.final_selection.tickets.length >= 6 && withWeather.final_selection.tickets.length <= 12);
  assert.deepEqual(withWeather.decision.tickets, withWeather.final_selection.tickets);
  const explanation = withWeather.comparison.weather_changes.find(row => row.scenario_id === '1_ESCAPE');
  assert.equal(explanation.weather_adjustment, -10);
  assert.equal(explanation.score_before_weather, oldEscape.score);
  assert.equal(explanation.final_score, newEscape.score);
  assert.equal(withWeather.weather_evidence.scenario_rates['3_MAKURI'].denominator, 30);
  assert.equal(withWeather.score_type, 'UNCALIBRATED_RESEARCH_SCORE');
});
test('PRE freezes the historical profile without using current or result weather', () => {
  const args = {race, entries, stage: 'PRE', now: PRE, venueWeatherProfile: profile()};
  const clean = buildRaceForecast(args).record;
  const contaminated = buildRaceForecast({...args, weather: {...weather, kind: 'RESULT_ACTUAL', wind_speed: 99}}).record;
  assert.deepEqual(contaminated.scenarios, clean.scenarios);
  assert.deepEqual(contaminated.research_tickets, clean.research_tickets);
  assert.equal(contaminated.weather_evidence.status, 'AWAITING_CURRENT_WEATHER');
  assert.equal(contaminated.weather_evidence.applied, false);
  assert.ok(contaminated.venue_weather_profile.profile);
  assert.equal(contaminated.venue_weather_profile.profile.source_refs, undefined);
  assert.equal(contaminated.conditions.wind_speed, null);
});
test('DAY_BEFORE retains only historical context and never applies tomorrow current weather', () => {
  const saved = profile({asOf: '2026-11-29T09:50:00Z'});
  const args = {race, entries, stage: 'DAY_BEFORE', now: '2026-11-29T10:00:00Z', venueWeatherProfile: saved};
  const clean = buildRaceForecast(args), supplied = buildRaceForecast({...args, weather});
  assert.equal(clean.ok, true); assert.equal(supplied.ok, true);
  assert.deepEqual(supplied.record.scenarios, clean.record.scenarios);
  assert.deepEqual(supplied.record.research_tickets, clean.record.research_tickets);
  assert.equal(supplied.record.weather_evidence.applied, false);
  assert.equal(supplied.record.weather_evidence.current_weather, null);
  assert.equal(supplied.record.conditions.wind_speed, null);
  assert.equal(supplied.record.venue_weather_profile.snapshot_id, saved.snapshot_id);
});
test('FINAL reuses baseline history and marks a newer profile as available without attributing it to exhibition', () => {
  const baseline = pre(), original = JSON.stringify(baseline);
  const replacement = profile({sample: 100, conditionSample: 40, asOf: '2026-11-30T00:40:00Z', id: 'new-profile'});
  const result = final({baseline, venueWeatherProfile: replacement});
  assert.equal(result.weather_evidence.profile_basis, 'BASELINE_SNAPSHOT');
  assert.equal(result.weather_evidence.newer_profile_available, true);
  assert.equal(result.weather_evidence.history_changed, false);
  assert.equal(result.venue_weather_profile.snapshot_id, baseline.venue_weather_profile.snapshot_id);
  assert.equal(result.venue_weather_profile.profile.source_content_hash, baseline.venue_weather_profile.profile.source_content_hash);
  assert.equal(result.weather_evidence.scenario_rates['3_MAKURI'].denominator, 30);
  assert.equal(JSON.stringify(baseline), original);
});
test('a profile added after PRE is explicitly classified as a non-exhibition input change', () => {
  const baseline = pre(null), result = final({baseline});
  assert.equal(result.weather_evidence.profile_basis, 'CURRENT_SNAPSHOT');
  assert.equal(result.comparison.weather_history_changed, true);
  assert.ok(result.comparison.non_exhibition_global_changes.includes('venue_weather_profile'));
  assert.equal(result.comparison.non_exhibition_inputs_changed, true);
});
test('small samples and absent evidence leave scenario/ticket ranking unchanged', () => {
  const small = profile({sample: 89, conditionSample: 29}), baseline = pre(small);
  const held = final({baseline, venueWeatherProfile: small}), unchanged = final({baseline, venueWeatherProfile: small, weather: null});
  assert.equal(held.weather_evidence.status, 'INSUFFICIENT_SAMPLE');
  assert.equal(held.weather_evidence.applied, false);
  assert.deepEqual(scenarioScores(held), scenarioScores(unchanged));
  assert.deepEqual(held.research_tickets, unchanged.research_tickets);
  assert.deepEqual(held.final_selection.tickets, unchanged.final_selection.tickets);
});
test('future/result/unverified-reference weather is excluded from score, saved conditions and source provenance', () => {
  const unchanged = final({weather: null});
  for (const candidate of [{...weather, kind: 'RESULT_ACTUAL'},
    {...weather, created_date: '2026-11-30T01:00:01Z'},
    {...weather, observed_at: '2026-11-30T01:00:01Z'},
    {...weather, quality: 'REJECTED'},
    {...weather, reference_race_number: 2},
  ]) {
    const held = final({weather: candidate});
    assert.equal(held.weather_evidence.applied, false);
    assert.deepEqual(scenarioScores(held), scenarioScores(unchanged));
    assert.deepEqual(held.final_selection.tickets, unchanged.final_selection.tickets);
    assert.equal(held.conditions.wind_speed, null);
    assert.ok(Date.parse(held.input_as_of) <= Date.parse(FINAL));
  }
});
test('snapshot availability cannot precede profile availability or occur after forecast time', () => {
  for (const mutate of [
    value => {value.snapshot_available_at = '2026-11-29T23:49:59Z';},
    value => {value.snapshot_available_at = '2026-11-30T01:00:01Z';},
    value => {value.snapshot_id = null;},
  ]) {
    const supplied = profile(); mutate(supplied);
    const result = final({baseline: pre(null), venueWeatherProfile: supplied});
    assert.equal(result.venue_weather_profile, null);
    assert.equal(result.weather_evidence.applied, false);
  }
});
test('incomplete exhibition holds weather scoring even when current weather and history are available', () => {
  const partialEntries = exhibition(); partialEntries[5].exhibition_course = null;
  const record = final({entries: partialEntries});
  assert.equal(record.exhibition_complete, false);
  assert.equal(record.weather_evidence.applied, false);
  assert.equal(record.conditions.used_for_scoring, false);
  assert.ok(record.scenarios.every(row => row.weather_evidence.score_adjustment === 0));
  assert.notEqual(record.decision.status, 'BUY');
});
