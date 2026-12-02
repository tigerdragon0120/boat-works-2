import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Import the actual edited EV module while resolving the pure local calibration
// dependency. This does not copy or modify the engine or other agents' modules.
const jointSource = await readFile(new URL('../base44/shared/v8JointCalibration.js', import.meta.url), 'utf8');
const jointUrl = 'data:text/javascript;base64,' + Buffer.from(jointSource).toString('base64');
const { buildJointCalibration, validateJointCalibration, applyJointCalibration } = await import(jointUrl);
const evSource = (await readFile(new URL('../base44/shared/v8ExpectedValue.js', import.meta.url), 'utf8'))
  .replace("'./v8JointCalibration.js'", JSON.stringify(jointUrl));
const { computeExpectedRecovery, applyExpectedValueBuyGate, describeBuyWithExpectedValue,
  EXPECTED_VALUE_REVISION, MAX_ODDS_AGE_MS, DEADLINE_BUFFER_MS } = await import(
  'data:text/javascript;base64,' + Buffer.from(evSource).toString('base64'));

const REV = 'V8_TRIFECTA_PROB_4_JOINT', STAGE = 'FINAL';
const TRAINED_AT = '2026-11-01T00:00:00.000Z';
const NOW = '2026-12-02T01:00:00.000Z';
const iso = ms => new Date(ms).toISOString();
const clock = delta => iso(Date.parse(NOW) + delta);
const clone = value => structuredClone(value);
const allTickets = [];
for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) for (let c = 1; c <= 6; c++) {
  if (a !== b && a !== c && b !== c) allTickets.push(`${a}-${b}-${c}`);
}
function headOf(combinations) {
  return [1, 2, 3, 4, 5, 6].map(boat_number => {
    const probability = combinations.filter(row => Number(row.ticket[0]) === boat_number)
      .reduce((sum, row) => sum + row.probability, 0);
    return { boat_number, probability, marginal: probability };
  });
}
function rawModel() {
  const combinations = allTickets.map((ticket, index) => ({ ticket,
    probability: (index < 20 ? .65 : .07) * (index % 20 === 0 ? .55 : .45 / 19) }));
  return { revision: REV, stage: STAGE, status: 'READY', source: 'STORED',
    feature_revision: 'V8_CONTEXT_JOINT_2|STRICT_EV_TEST', head_temperature: 7, role_temperature: 10,
    calibration: 'UNCALIBRATED', probability_calibrated: false, combinations, head: headOf(combinations),
    active_boat_numbers: [1, 2, 3, 4, 5, 6] };
}
const trainingRows = Array.from({ length: 180 }, (_, index) => {
  const day = Math.floor(index / 15), raceIndex = index % 15;
  const generated = Date.parse('2026-10-01T08:00:00Z') + day * 86400000 + raceIndex * 300000;
  const deadline = generated + 180000, finished = deadline + 180000;
  const raceDate = iso(generated).slice(0, 10), venue = raceIndex < 12 ? '01' : '02';
  const raceKey = `${raceDate}_${venue}_${String(raceIndex % 12 + 1).padStart(2, '0')}`;
  return { race_key: raceKey, race_date: raceDate, venue_code: venue, stage: STAGE,
    forecast_id: 'forecast-' + index, forecast_key: raceKey + '|FINAL|1', forecast_revision: 'V8_FORECAST_13',
    record_mode: 'LIVE', built_at: iso(finished + 7000), research_version_key: 'research-' + index,
    coverage: { has_result: true }, snapshot: { generated_at: iso(generated), input_as_of: iso(generated - 5000),
      forecast_created_at: iso(generated + 500), deadline: iso(deadline), result_finished_at: iso(finished),
      fetched_at: iso(finished + 5000), available_at: iso(finished + 5000) },
    result: { trifecta: allTickets[index % 6 * 20 + Math.floor(index / 6) % 20], payout: 1000 },
    probability: rawModel() };
});
const calibration = buildJointCalibration({ rows: trainingRows, now: TRAINED_AT, stage: STAGE, modelRevision: REV });
assert.equal(calibration.status, 'VALIDATED', JSON.stringify(calibration.reasons));
assert.equal(validateJointCalibration(calibration, { asOf: NOW, stage: STAGE, modelRevision: REV }).ok, true);
function calibratedModel(base = rawModel()) {
  const output = applyJointCalibration(base, calibration, { asOf: NOW, stage: STAGE, modelRevision: REV });
  assert.equal(output.ok, true, JSON.stringify(output.reasons));
  return output.model;
}
function input(targetRecovery = 130) {
  const probabilities = calibratedModel(), tickets = allTickets.slice(0, 6);
  const byTicket = new Map(probabilities.combinations.map(row => [row.ticket, row.probability]));
  return { tickets, probabilities, odds: Object.fromEntries(tickets.map(ticket => [ticket, targetRecovery / 100 / byTicket.get(ticket)])),
    oddsCapturedAt: clock(-60000), oddsFetchedAt: clock(-59000), oddsAvailableAt: clock(-58000),
    oddsSnapshotId: 'odds-2026-12-02-03-01-FINAL-1', oddsRaceId: 'race-03-01', raceId: 'race-03-01',
    oddsStage: STAGE, now: NOW, deadline: clock(120000), calibration, stage: STAGE, modelRevision: REV };
}
const approximately = (actual, expected, epsilon = 1e-9) => assert.ok(Math.abs(actual - expected) <= epsilon,
  `expected ${actual} to equal ${expected}`);
const resultFor = (mutate, targetRecovery = 130) => { const value = input(targetRecovery); mutate(value); return computeExpectedRecovery(value); };

test('actual full joint calibration and all selected quotes produce stake-weighted EV', () => {
  const value = input();
  value.tickets = value.tickets.map((ticket, i) => ({ ticket, stake: (i + 1) * 100 }));
  const original = clone(value);
  const result = computeExpectedRecovery(value);
  assert.equal(result.status, 'VALIDATED', JSON.stringify(result));
  assert.equal(result.revision, EXPECTED_VALUE_REVISION);
  assert.equal(result.calibration_scope, 'TRIFECTA_JOINT');
  assert.equal(result.stake, 2100);
  approximately(result.expected_return, 2730);
  approximately(result.expected_recovery_exact, 130);
  assert.equal(result.validation.combination_count, 120);
  assert.equal(result.odds.selected_quote_count, 6);
  assert.equal(result.odds.supplied_quote_count, 6);
  assert.equal(result.allocation[0].probability, value.probabilities.combinations.find(row => row.ticket === value.tickets[0].ticket).probability);
  assert.deepEqual(value, original, 'does not mutate probability, calibration, stakes or quotes');
});

test('supplied calibrationCheck cannot certify missing, invalid or head-only calibration', () => {
  for (const mutate of [value => { value.calibration = null; },
    value => { value.calibration = { ...calibration, status: 'REJECTED' }; },
    value => { value.calibration = { ...calibration, scope: 'HEAD_ONLY', calibration_scope: 'HEAD_ONLY' }; },
    value => { value.calibration = { ...calibration, version: 'forged' }; }]) {
    const result = resultFor(value => { value.calibrationCheck = { ok: true, reasons: [] }; mutate(value); });
    assert.equal(result.status, 'UNVALIDATED');
    assert.equal(result.reason, 'CALIBRATION_NOT_VALIDATED');
    assert.equal(result.probability_calibrated, false);
  }
  const result = resultFor(value => { value.calibrationCheck = { ok: false }; });
  assert.equal(result.status, 'VALIDATED', 'internally validated evidence, not caller check, is authoritative');
});

test('calibration identity, version, feature, scales and availability must match the actual model', () => {
  for (const [key, replacement] of [['model_id', 'other'], ['revision', 'old'], ['model_revision', 'old-model'],
    ['stage', 'PRE'], ['scope', 'HEAD_ONLY'], ['feature_revision', 'other'], ['version', 'other'],
    ['calibration_key', 'other'], ['available_at', '2026-10-31T00:00:00Z']]) {
    const result = resultFor(value => { value.probabilities.calibration_model[key] = replacement; });
    assert.equal(result.reason, 'CALIBRATION_MODEL_MISMATCH', key);
  }
  assert.equal(resultFor(value => { value.probabilities.calibration_model.parameter.conditional_scale = 99; }).reason,
    'CALIBRATION_MODEL_MISMATCH');
  assert.equal(resultFor(value => { value.probabilities.feature_revision = 'other'; }).reason, 'CALIBRATION_APPLICATION_INVALID');
  assert.equal(resultFor(value => { value.probabilities.head_temperature = 8; }).reason, 'CALIBRATION_APPLICATION_INVALID');
  assert.equal(resultFor(value => { value.stage = 'PRE'; }).reason, 'PROBABILITY_STAGE_MISMATCH');
  assert.equal(resultFor(value => { value.modelRevision = 'old'; }).reason, 'PROBABILITY_REVISION_MISMATCH');
});

test('validated V3 calibration cannot certify V4 expected value or enable its calibrated BUY flags', () => {
  const legacyRevision = 'V8_TRIFECTA_PROB_3_JOINT';
  const legacyRows = clone(trainingRows);
  for (const row of legacyRows) {
    row.probability.revision = legacyRevision;
    row.probability.feature_revision = 'V8_CONTEXT_JOINT_1|STRICT_EV_TEST';
  }
  const legacyCalibration = buildJointCalibration({ rows: legacyRows, now: TRAINED_AT,
    stage: STAGE, modelRevision: legacyRevision });
  assert.equal(legacyCalibration.status, 'VALIDATED');
  assert.equal(validateJointCalibration(legacyCalibration, {
    asOf: NOW, stage: STAGE, modelRevision: legacyRevision,
  }).ok, true, 'the old artifact is valid for its own model, not forged');
  const result = resultFor(value => { value.calibration = legacyCalibration; });
  assert.equal(result.status, 'UNVALIDATED');
  assert.equal(result.reason, 'CALIBRATION_NOT_VALIDATED');
  assert.ok(result.reasons.includes('PROBABILITY_MODEL_REVISION_MISMATCH'));
  assert.equal(result.expected_recovery, null);
  const gated = applyExpectedValueBuyGate({ decision: { status: 'BUY', reasons: [] }, expectedValue: result });
  assert.equal(gated.applied, false);
  assert.equal(gated.decision.probability_calibrated, false);
  assert.equal(gated.decision.expected_value_used, false);
});

test('the current 120 probabilities must equal calibration reapplied to the saved raw joint distribution', () => {
  const result = resultFor(value => {
    const rows = value.probabilities.combinations.filter(row => row.ticket[0] === '1');
    const delta = Math.min(rows[0].probability, rows[1].probability) / 3;
    rows[0].probability += delta; rows[1].probability -= delta;
    value.probabilities.checks = { probability_sum: 1, head_marginal_max_error: 0 };
  });
  assert.equal(result.reason, 'CALIBRATED_PROBABILITIES_MISMATCH');
  assert.equal(resultFor(value => { delete value.probabilities.base_combinations; }).reason, 'CALIBRATION_APPLICATION_INVALID');
});

test('partial, duplicate, NaN, negative and inconsistent actual distributions fail independently of saved checks', () => {
  const mutations = [
    [value => { value.probabilities.combinations.pop(); }, 'FULL_JOINT_DISTRIBUTION_MISSING'],
    [value => { value.probabilities.combinations[1].ticket = value.probabilities.combinations[0].ticket; }, 'DUPLICATE_JOINT_TICKET'],
    [value => { value.probabilities.combinations[0].probability = NaN; }, 'JOINT_PROBABILITY_INVALID'],
    [value => { value.probabilities.combinations[0].probability = -.01; }, 'JOINT_PROBABILITY_INVALID'],
    [value => { value.probabilities.head[0].probability += .01; }, 'HEAD_JOINT_MARGINAL_MISMATCH'],
    [value => { value.probabilities.active_boat_numbers = [1, 2, 3, 4, 5, 5]; }, 'ACTIVE_BOATS_INVALID'],
  ];
  for (const [mutate, reason] of mutations) assert.equal(resultFor(mutate).reason, reason);
});

test('future calibration is rejected against the actual decision clock', () => {
  const result = resultFor(value => {
    value.calibration = { ...calibration, available_at: clock(1) };
    value.probabilities.calibration_model.available_at = clock(1);
    value.calibrationCheck = { ok: true };
  });
  assert.equal(result.status, 'UNVALIDATED');
  assert.ok(result.reasons.includes('CALIBRATION_FROM_FUTURE'));
});

test('a selected missing or invalid price never shrinks the investment denominator', () => {
  const missing = resultFor(value => { delete value.odds[value.tickets[5]]; });
  assert.equal(missing.status, 'UNAVAILABLE');
  assert.equal(missing.reason, 'TICKET_NOT_FULLY_PRICED');
  assert.equal(missing.stake, 600);
  assert.equal(missing.ticket_count, 6);
  assert.equal(missing.priced_tickets, 5);
  assert.equal(missing.expected_recovery, null);
  for (const quote of [null, '', false, 0, .99, NaN, Infinity]) {
    const result = resultFor(value => { value.odds[value.tickets[0]] = quote; });
    assert.equal(result.reason, 'TICKET_NOT_FULLY_PRICED', String(quote));
    assert.equal(result.stake, 600);
  }
});

test('zero probability and decimal payout odds of exactly one are legitimate values', () => {
  const value = input(), raw = rawModel();
  raw.combinations[1].probability += raw.combinations[0].probability;
  raw.combinations[0].probability = 0;
  raw.head = headOf(raw.combinations);
  value.probabilities = calibratedModel(raw);
  value.tickets = [allTickets[0], allTickets[1]];
  value.odds = { [allTickets[0]]: 1, [allTickets[1]]: '1.00' };
  const result = computeExpectedRecovery(value);
  assert.equal(result.status, 'VALIDATED');
  assert.equal(result.allocation[0].probability, 0);
  assert.equal(result.allocation[0].expected_return, 0);
  assert.equal(result.allocation[0].odds, 1);
  assert.equal(result.stake, 200);
});

test('captured, fetched and available clocks are all mandatory and cannot come from the future', () => {
  for (const [field, label] of [['oddsCapturedAt', 'CAPTURED'], ['oddsFetchedAt', 'FETCHED'], ['oddsAvailableAt', 'AVAILABLE']]) {
    assert.equal(resultFor(value => { value[field] = null; }).reason, `ODDS_${label}_AT_UNKNOWN`);
    assert.equal(resultFor(value => { value[field] = clock(1); }).reason, `ODDS_${label}_AFTER_DECISION`);
    assert.equal(resultFor(value => { value[field] = '2026-12-02T01:00:00'; }).reason, `ODDS_${label}_AT_UNKNOWN`);
  }
  assert.equal(resultFor(value => { value.oddsFetchedAt = clock(-61000); }).reason, 'ODDS_TIMESTAMP_ORDER_INVALID');
  assert.equal(resultFor(value => { value.oddsAvailableAt = clock(-60000); }).reason, 'ODDS_TIMESTAMP_ORDER_INVALID');
});

test('the five-minute freshness boundary uses captured time and cannot be relaxed by the caller', () => {
  assert.equal(MAX_ODDS_AGE_MS, 300000);
  const edge = resultFor(value => { value.oddsCapturedAt = clock(-300000); });
  assert.equal(edge.status, 'VALIDATED');
  assert.equal(edge.odds.age_ms, 300000);
  assert.equal(resultFor(value => { value.oddsCapturedAt = clock(-300001); }).reason, 'ODDS_STALE');
  assert.equal(resultFor(value => { value.oddsCapturedAt = clock(-600000); value.oddsFetchedAt = NOW;
    value.oddsAvailableAt = NOW; value.maxAgeMs = 3600000; }).reason, 'ODDS_STALE');
  assert.equal(resultFor(value => { value.maxAgeMs = 59999; }).reason, 'ODDS_STALE');
});

test('decision at exactly deadline minus sixty seconds is accepted and one millisecond later is refused', () => {
  assert.equal(DEADLINE_BUFFER_MS, 60000);
  assert.equal(resultFor(value => { value.deadline = clock(60000); }).status, 'VALIDATED');
  assert.equal(resultFor(value => { value.deadline = clock(59999); }).reason, 'DECISION_TOO_CLOSE_TO_DEADLINE');
  assert.equal(resultFor(value => { value.deadline = NOW; }).reason, 'DECISION_TOO_CLOSE_TO_DEADLINE');
  assert.equal(resultFor(value => { value.deadline = null; }).reason, 'DEADLINE_UNKNOWN');
});

test('the snapshot, race and stage must be identified and match at shared and per-quote levels', () => {
  for (const [field, replacement, reason] of [
    ['oddsSnapshotId', null, 'ODDS_SNAPSHOT_ID_MISSING'], ['raceId', null, 'ODDS_RACE_MISMATCH'],
    ['oddsRaceId', 'other-race', 'ODDS_RACE_MISMATCH'], ['oddsStage', 'PRE', 'ODDS_STAGE_MISMATCH'],
  ]) assert.equal(resultFor(value => { value[field] = replacement; }).reason, reason);
  for (const [field, replacement, reason] of [
    ['snapshot_id', 'other', 'ODDS_SNAPSHOT_MISMATCH'], ['race_id', 'other', 'ODDS_RACE_MISMATCH'],
    ['stage', 'PRE', 'ODDS_STAGE_MISMATCH'], ['odds_fetched_at', clock(1), 'ODDS_FETCHED_AFTER_DECISION'],
    ['available_at', null, 'ODDS_AVAILABLE_AT_UNKNOWN'], ['captured_at', clock(-300001), 'ODDS_STALE'],
  ]) {
    const result = resultFor(value => { const ticket = value.tickets[0]; value.odds[ticket] = { odds: value.odds[ticket], [field]: replacement }; });
    assert.equal(result.reason, 'TICKET_NOT_FULLY_PRICED');
    assert.equal(result.missing[0].reason, reason);
  }
  const conflict = resultFor(value => { const ticket = value.tickets[0]; value.odds[ticket] = {
    odds: value.odds[ticket], fetched_at: value.oddsFetchedAt, odds_fetched_at: clock(-1) }; });
  assert.equal(conflict.missing[0].reason, 'ODDS_METADATA_CONFLICT');
});

test('unique quote arrays and old number maps both work; duplicate, synthetic and ticket-mismatched quotes do not', () => {
  const value = input();
  value.odds = value.tickets.map(ticket => ({ ticket, odds: value.odds[ticket], snapshot_id: value.oddsSnapshotId,
    race_id: value.raceId, stage: STAGE, odds_captured_at: value.oddsCapturedAt,
    odds_fetched_at: value.oddsFetchedAt, available_at: value.oddsAvailableAt }));
  assert.equal(computeExpectedRecovery(value).status, 'VALIDATED');
  value.odds.push(clone(value.odds[0]));
  assert.equal(computeExpectedRecovery(value).reason, 'DUPLICATE_ODDS_TICKET');
  assert.equal(resultFor(input => { input.odds.synthetic = true; }).reason, 'SYNTHETIC_ODDS_NOT_EXPECTED_VALUE');
  assert.equal(resultFor(input => { input.odds[input.tickets[0]] = { ticket: input.tickets[1], odds: 100 }; }).reason,
    'ODDS_TICKET_MISMATCH');
});

test('invalid or duplicate selected tickets and stakes are never silently discarded', () => {
  assert.equal(resultFor(value => { value.tickets[0] = '1-1-2'; }).reason, 'TICKET_INVALID');
  assert.equal(resultFor(value => { value.tickets[0] = value.tickets[1]; }).reason, 'DUPLICATE_TICKETS');
  for (const stake of [null, '', false, 0, -100, NaN, Infinity]) {
    assert.equal(resultFor(value => { value.tickets[0] = { ticket: value.tickets[0], stake }; }).reason, 'STAKE_INVALID');
  }
});

test('BUY gate uses full precision, sets calibrated/EV flags and does not introduce an A1 exclusion', () => {
  const pass = computeExpectedRecovery(input(130));
  const passed = applyExpectedValueBuyGate({ decision: { status: 'BUY', player_class: 'A1', reasons: [] }, expectedValue: pass });
  assert.equal(passed.decision.status, 'BUY');
  assert.equal(passed.decision.expected_value_gate.status, 'PASS');
  assert.equal(passed.decision.probability_calibrated, true);
  assert.equal(passed.decision.expected_value_used, true);
  assert.equal(passed.decision.player_class, 'A1');
  const marginal = computeExpectedRecovery(input(99.99999));
  assert.equal(marginal.expected_recovery, 100);
  assert.ok(marginal.expected_recovery_exact < 100);
  const blocked = applyExpectedValueBuyGate({ decision: { status: 'BUY', reasons: ['original'] }, expectedValue: marginal });
  assert.equal(blocked.decision.status, 'WATCH');
  assert.equal(blocked.decision.previous_status, 'BUY');
  assert.equal(blocked.decision.expected_value_gate.status, 'BLOCKED');
  assert.equal(blocked.decision.probability_calibrated, true);
  assert.equal(blocked.decision.expected_value_used, true);
  assert.equal(blocked.decision.reasons[0], 'original');
  const explanation = describeBuyWithExpectedValue({ decision: blocked.decision, expectedValue: marginal, calibration });
  assert.equal(explanation.expected_value_used, true);
  assert.equal(explanation.buy_changed, true);
});

test('missing or status-only forged EV retains legacy BUY without false flags; WATCH is never promoted', () => {
  for (const expectedValue of [null, { status: 'VALIDATED', expected_recovery: 150 },
    { ...computeExpectedRecovery(input()), validation: null }]) {
    const gated = applyExpectedValueBuyGate({ decision: { status: 'BUY', probability_calibrated: true, expected_value_used: true }, expectedValue });
    assert.equal(gated.decision.status, 'BUY');
    assert.equal(gated.applied, false);
    assert.equal(gated.decision.expected_value_gate.status, 'FALLBACK');
    assert.equal(gated.decision.probability_calibrated, false);
    assert.equal(gated.decision.expected_value_used, false);
  }
  for (const status of ['WATCH', 'WAIT', 'REPLAY', 'SKIP']) {
    const decision = { status, reasons: ['original'], probability_calibrated: false, expected_value_used: false };
    const expectedValue = computeExpectedRecovery(input(150));
    const gated = applyExpectedValueBuyGate({ decision, expectedValue });
    assert.deepEqual(gated.decision, decision);
    assert.equal(gated.applied, false);
    const explanation = describeBuyWithExpectedValue({ decision, expectedValue, calibration });
    assert.equal(explanation.expected_value_used, false);
    assert.match(explanation.note, /BUYへ変更しません/);
  }
});
