import test from 'node:test';
import assert from 'node:assert/strict';
import {outcomeTicketView, ticketMethodBreakdown} from '../src/components/liveV8/v8OutcomeTicketsView.js';
import {buildTrifectaProbability} from '../base44/shared/v8TrifectaProbability.js';
import {buildFinalTicketSelection} from '../base44/shared/v8FinalTickets.js';
import {buildJointCalibration, applyJointCalibration} from '../base44/shared/v8JointCalibration.js';

const clone = value => structuredClone(value);
const approx = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);
const freeze = value => {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};

function fixture({rates = [58,14,12,8,5,3], strongThird = true, missingShares = false} = {}) {
  const boats = rates.map((rate, index) => ({boat_number: index + 1, active: true,
    expected_course: index + 1, observed_course: index + 1, score: 50, base_score: 50,
    player_class: index === 0 || index === 2 ? 'A1' : 'B1',
    quality_without_course_finish: strongThird && index === 2 ? 75 : 50,
    course_first_evidence: {course_first_score: rate}, racer_parameters: {adjusted: {first_rate: rate}}}));
  const scenarios = boats.flatMap(boat => {
    const methods = boat.boat_number === 1 ? [['ESCAPE',1]]
      : boat.boat_number === 3 ? [['SASHI',.8],['MAKURI',.2]] : [['SASHI',1]];
    const head = .45 * boat.quality_without_course_finish + .55 * rates[boat.boat_number - 1];
    return methods.map(([method, weight]) => ({key: `${boat.boat_number}_${method}`, leader: boat.boat_number,
      method, score: head, head_model_basis: 'JOINT_SCENARIO_HEAD', tickets: [], ticket_rankings: [],
      empirical_evidence: {head_score: head, course_first_score: rates[boat.boat_number - 1],
        ...(boat.boat_number !== 3 ? {revision: 'V8_EMPIRICAL_SCENARIOS_1'} : {}),
        method_share: missingShares && boat.boat_number === 3 ? undefined : weight,
        method_basis: missingShares && boat.boat_number === 3 ? 'UNAVAILABLE' : 'RACER_AND_VENUE_HISTORY',
        method_score_adjustment: 0}}));
  });
  const probability_model = buildTrifectaProbability({boats, scenarios, stage: 'PRE'});
  return {id: 'saved-outcome', revision: 'V8_FORECAST_14_COURSE_MIXTURE', stage: 'PRE',
    generated_at: '2026-12-02T04:00:00Z', exhibition_complete: false, record_mode: 'LIVE',
    boats, scenarios, probability_model,
    final_selection: buildFinalTicketSelection({boats, scenarios, stage: 'PRE', probabilityModel: probability_model})};
}

test('main outcome rows preserve the exact saved selection and do not mutate its evidence', () => {
  const forecast = fixture(), before = clone(forecast), view = outcomeTicketView(freeze(forecast));
  assert.equal(view.available, true); assert.equal(view.status, 'SAVED');
  assert.equal(view.count, forecast.final_selection.ticket_count);
  assert.deepEqual(view.tickets.map(row => row.ticket), forecast.final_selection.tickets);
  assert.deepEqual(view.tickets.map(row => row.global_rank), forecast.final_selection.ranked_tickets.map(row => row.global_rank));
  assert.deepEqual(view.tickets.map(row => row.probability), forecast.final_selection.ranked_tickets.map(row => row.probability));
  assert.ok(view.tickets.every(row => row.probability_label === 'モデル内比重（未校正）'));
  assert.deepEqual(forecast, before);
});

test('scenario-specific eight tickets neither reserve overall slots nor change the all120 model', () => {
  const original = fixture(), changed = clone(original);
  for (const scenario of changed.scenarios) {
    scenario.tickets = Array(8).fill('6-5-4');
    scenario.ticket_rankings = Array(8).fill({ticket: '6-5-4', score: 1e9});
  }
  changed.research_tickets = ['6-5-4']; changed.top_scenario_key = '6_SASHI';
  const recalculated = buildTrifectaProbability({boats: changed.boats, scenarios: changed.scenarios, stage: 'PRE'});
  const selection = buildFinalTicketSelection({boats: changed.boats, scenarios: changed.scenarios,
    stage: 'PRE', probabilityModel: recalculated});
  assert.equal(selection.candidate_count, 120);
  assert.deepEqual(recalculated.combinations, original.probability_model.combinations);
  assert.deepEqual(selection.ranked_tickets, original.final_selection.ranked_tickets);
  assert.deepEqual(outcomeTicketView(changed).tickets, outcomeTicketView(original).tickets);
});

test('the view does not exclude an A1 inside boat or force an outside-head quota', () => {
  const forecast = fixture({strongThird: false});
  // Make all followers equal conditional scores, retaining a 58% inside mass.
  for (const scenario of forecast.scenarios) scenario.empirical_evidence.revision = 'V8_EMPIRICAL_SCENARIOS_1';
  forecast.probability_model = buildTrifectaProbability({boats: forecast.boats, scenarios: forecast.scenarios, stage: 'PRE'});
  forecast.final_selection = buildFinalTicketSelection({boats: forecast.boats, scenarios: forecast.scenarios,
    stage: 'PRE', probabilityModel: forecast.probability_model});
  const view = outcomeTicketView(forecast);
  assert.equal(forecast.boats[0].player_class, 'A1'); assert.equal(view.available, true);
  approx(forecast.probability_model.head.find(row => row.boat_number === 1).probability, .58);
  assert.ok(view.tickets.every(row => row.ticket.startsWith('1-')));
});

test('method shares normalize weighted pair contributions, not the head-level method prior', () => {
  const forecast = fixture(), ticket = '3-1-2';
  const evidence = forecast.probability_model.ticket_method_evidence[ticket];
  const view = ticketMethodBreakdown(forecast, ticket);
  assert.equal(view.available, true); assert.equal(view.calibrated_basis, false);
  approx(view.components.reduce((sum, row) => sum + row.share, 0), 1);
  for (const component of view.components) {
    const saved = evidence.components.find(row => row.method === component.method);
    approx(component.share, saved.weighted_conditional_probability / evidence.conditional_probability);
  }
  const sashi = view.components.find(row => row.method === 'SASHI');
  assert.ok(Math.abs(sashi.share - sashi.method_weight) > .01);
  assert.equal(sashi.label, '差し'); assert.equal(sashi.source_label, '選手と場の実績');
  assert.equal(view.single_method, false);
});

test('single-method share means one path for that ticket, not 100% race probability', () => {
  const forecast = fixture(), view = ticketMethodBreakdown(forecast, '1-2-3');
  assert.equal(view.available, true); assert.equal(view.single_method, true);
  assert.equal(view.components[0].label, '逃げ'); assert.equal(view.components[0].share, 1);
  assert.ok(forecast.probability_model.combinations.find(row => row.ticket === '1-2-3').probability < .1);
  assert.ok(outcomeTicketView(forecast).notes.some(note => note.includes('レース全体')));
  forecast.boats[0].expected_course = 2;
  assert.equal(ticketMethodBreakdown(forecast, '1-2-3').code, 'ESCAPE_COURSE_UNCONFIRMED');
  forecast.boats = {};
  assert.equal(ticketMethodBreakdown(forecast, '1-2-3').available, false);
});

test('uniform missing-data and conditional role fallbacks retain honest source labels', () => {
  const forecast = fixture({missingShares: true}), ticket = '3-1-2';
  let view = ticketMethodBreakdown(forecast, ticket);
  assert.equal(view.available, true);
  assert.ok(view.components.every(row => row.source_label === '資料不足のため均等補完'));
  assert.ok(view.notes.some(note => note.includes('均等')));
  forecast.probability_model.ticket_method_evidence[ticket].components[0].conditional_basis = 'ROLE_DATA_FALLBACK';
  view = ticketMethodBreakdown(forecast, ticket);
  assert.equal(view.available, true); assert.ok(view.notes.some(note => note.includes('相手評価')));
});

test('a missing method explanation never deletes a valid saved selected ticket', () => {
  const forecast = fixture(), ticket = forecast.final_selection.tickets[0];
  delete forecast.probability_model.ticket_method_evidence[ticket];
  const view = outcomeTicketView(forecast), row = view.tickets.find(row => row.ticket === ticket);
  assert.equal(view.available, true); assert.deepEqual(view.tickets.map(row => row.ticket), forecast.final_selection.tickets);
  assert.equal(row.method_breakdown.available, false); assert.equal(row.method_breakdown.status, 'MISSING');
});

test('legacy selections retain original order but never claim new method evidence or unauthenticated probabilities', () => {
  const forecast = fixture();
  forecast.final_selection.policy_revision = 'V8_RULE_BUY_5_EMPIRICAL';
  const view = outcomeTicketView(forecast);
  assert.equal(view.available, true); assert.ok(view.tickets.every(row => row.probability === null));
  forecast.probability_model.revision = 'V8_TRIFECTA_PROB_3_JOINT';
  assert.equal(ticketMethodBreakdown(forecast, '3-1-2').status, 'UNSUPPORTED');
  delete forecast.final_selection;
  forecast.research_tickets = ['3-1-2'];
  assert.equal(outcomeTicketView(forecast).available, false);
  assert.deepEqual(outcomeTicketView(forecast).tickets, []);
});

test('invalid selected order fails closed instead of silently replacing the saved choice with a new ranking', () => {
  const forecast = fixture(); forecast.final_selection.tickets.reverse();
  const view = outcomeTicketView(forecast);
  assert.equal(view.available, false); assert.equal(view.status, 'INVALID'); assert.deepEqual(view.tickets, []);
});

test('bad products, normalization, head identity, sources and representative methods do not yield numeric claims', () => {
  const changes = [
    row => { row.head_boat = 2; },
    row => { row.probability_basis = 'AFTER_JOINT_CALIBRATION'; },
    row => { row.components[0].weighted_conditional_probability += .01; },
    row => { row.components[0].method_weight = NaN; },
    row => { row.components[0].conditional_probability = -1; },
    row => { row.components[0].weight_source = 'UNKNOWN_SOURCE'; },
    row => { row.components[0].scenario_key = '2_SASHI'; },
    row => { row.components.push(clone(row.components[0])); },
    row => { row.conditional_probability += .02; },
    row => { row.representative_method = 'ESCAPE'; },
    row => { row.components.forEach(component => { component.method_weight *= .5; component.weighted_conditional_probability *= .5; }); row.conditional_probability *= .5; },
  ];
  for (const change of changes) {
    const forecast = fixture(); change(forecast.probability_model.ticket_method_evidence['3-1-2']);
    const view = ticketMethodBreakdown(forecast, '3-1-2');
    assert.equal(view.available, false, String(change)); assert.deepEqual(view.components, []);
  }
});

test('raw model, forecast stage and current uncalibrated model must agree', () => {
  for (const change of [
    forecast => { forecast.probability_model.stage = 'FINAL'; },
    forecast => { forecast.probability_model.base_combinations.pop(); },
    forecast => { forecast.probability_model.base_combinations[0].probability += .001; forecast.probability_model.base_combinations[1].probability -= .001; },
  ]) {
    const forecast = fixture(); change(forecast);
    assert.equal(ticketMethodBreakdown(forecast, '3-1-2').available, false);
  }
});

test('zero mass and missing winning-method role fallbacks never produce NaN or a fabricated method', () => {
  const forecast = fixture({rates: [58,14,12,8,8,0]});
  let view = ticketMethodBreakdown(forecast, '6-1-2');
  assert.equal(view.status, 'ZERO_MASS'); assert.deepEqual(view.components, []);
  forecast.probability_model = buildTrifectaProbability({boats: forecast.boats, scenarios: [], stage: 'PRE'});
  view = ticketMethodBreakdown(forecast, '3-1-2');
  assert.equal(view.code, 'METHOD_UNAVAILABLE_ROLE_FALLBACK'); assert.deepEqual(view.components, []);
  assert.equal(ticketMethodBreakdown(null, '3-1-2').available, false);
  assert.equal(ticketMethodBreakdown(forecast, '3-3-2').code, 'INVALID_TICKET');
});

test('real joint calibration changes outcome probabilities but leaves method shares explicitly raw', () => {
  const forecast = fixture(), original = clone(forecast), model = forecast.probability_model;
  const iso = value => new Date(value).toISOString();
  const rows = Array.from({length: 120}, (_, index) => {
    const generated = Date.parse('2026-11-01T02:00:00Z') + Math.floor(index / 12) * 86400000 + index % 12 * 600000;
    const deadline = generated + 180000, finished = deadline + 180000, date = iso(generated).slice(0,10);
    const key = `${date}_01_${String(index % 12 + 1).padStart(2,'0')}`;
    return {race_key: key, race_date: date, venue_code: '01', stage: 'PRE', record_mode: 'LIVE',
      forecast_id: 'history-' + index, forecast_key: key + '|PRE', forecast_revision: forecast.revision,
      built_at: iso(finished + 7000), coverage: {has_result: true}, probability: {...clone(model), source: 'STORED'},
      snapshot: {generated_at: iso(generated), input_as_of: iso(generated - 1000), forecast_created_at: iso(generated + 500),
        deadline: iso(deadline), result_finished_at: iso(finished), fetched_at: iso(finished + 1000), available_at: iso(finished + 1000)},
      result: {trifecta: model.combinations[0].ticket, payout: 1000}};
  });
  const calibration = buildJointCalibration({rows, now: '2026-11-21T02:00:00Z', stage: 'PRE', modelRevision: model.revision});
  assert.equal(calibration.status, 'VALIDATED', JSON.stringify(calibration.reasons));
  const applied = applyJointCalibration(model, calibration, {asOf: forecast.generated_at, stage: 'PRE', modelRevision: model.revision});
  assert.equal(applied.ok, true, JSON.stringify(applied.reasons)); forecast.probability_model = applied.model;
  forecast.provenance = {calibration_key: calibration.calibration_key + '@' + calibration.version, calibration_status: 'VALIDATED'};
  forecast.final_selection = buildFinalTicketSelection({boats: forecast.boats, scenarios: forecast.scenarios,
    stage: 'PRE', probabilityModel: applied.model});
  const view = outcomeTicketView(forecast), ticket = '3-1-2', breakdown = ticketMethodBreakdown(forecast, ticket);
  assert.equal(view.available, true); assert.equal(view.selection.probability_calibrated, true);
  assert.ok(view.tickets.every(row => row.probability_label === 'モデル確率（校正済み）'));
  assert.equal(breakdown.available, true); assert.equal(breakdown.calibrated_basis, false);
  assert.equal(breakdown.basis, 'BEFORE_JOINT_CALIBRATION');
  assert.deepEqual(breakdown.components, ticketMethodBreakdown(original, ticket).components);
  assert.ok(breakdown.notes.some(note => note.includes('校正前')));
  assert.notEqual(applied.model.combinations.find(row => row.ticket === ticket).probability,
    model.combinations.find(row => row.ticket === ticket).probability);
});
