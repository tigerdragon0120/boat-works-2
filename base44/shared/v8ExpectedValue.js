import { validateJointCalibration, applyJointCalibration } from './v8JointCalibration.js';

// EV uses a verified FULL joint distribution and every actually purchased
// ticket. Non-purchased quotes are optional; a missing purchased quote never
// reduces the investment denominator. This module never promotes WATCH to BUY.
export const EXPECTED_VALUE_REVISION = 'V8_EXPECTED_VALUE_3_JOINT_STRICT';
export const MAX_ODDS_AGE_MS = 5 * 60 * 1000;
export const DEADLINE_BUFFER_MS = 60 * 1000;

const SCOPE = 'TRIFECTA_JOINT';
const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => finite(value) ? Math.round(value * 1000) / 1000 : null;
const text = value => typeof value === 'string' && value.trim().length ? value.trim() : null;
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const ticketText = row => typeof row === 'string' ? row : row?.ticket;
const legalTicket = value => typeof value === 'string' && /^[1-6]-[1-6]-[1-6]$/.test(value)
  && new Set(value.split('-')).size === 3;
const boatNumber = value => Number.isInteger(value) && value >= 1 && value <= 6;
const close = (a, b, tolerance = 1e-9) => finite(a) && finite(b)
  && Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b));
const amount = value => finite(value) ? value : typeof value === 'string'
  && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;

// Unknown timezones and impossible calendar dates are not usable provenance.
function time(value) {
  if (typeof value !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:0\d|1[0-4]):?[0-5]\d)$/.test(value)) return null;
  const date = value.slice(0, 10), day = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function jointDistribution(model) {
  const head = model?.head, combinations = model?.combinations;
  if (!Array.isArray(head) || head.length < 3 || head.length > 6) return { reason: 'HEAD_BOATS_INVALID' };
  const active = model.active_boat_numbers ?? head.map(row => row?.boat_number);
  if (!Array.isArray(active) || active.length !== head.length || !active.every(boatNumber)
    || new Set(active).size !== active.length) return { reason: 'ACTIVE_BOATS_INVALID' };
  if (Array.isArray(model.boats)) {
    const boats = model.boats.filter(row => row?.active !== false && !row?.is_absent && !row?.is_scratched)
      .map(row => row?.boat_number);
    if (boats.length !== active.length || new Set(boats).size !== active.length
      || !boats.every(number => active.includes(number))) return { reason: 'ACTIVE_BOATS_MISMATCH' };
  }
  const expected = active.length * (active.length - 1) * (active.length - 2);
  if (!Array.isArray(combinations) || combinations.length !== expected) return { reason: 'FULL_JOINT_DISTRIBUTION_MISSING' };
  const values = new Map(), marginals = new Map(active.map(number => [number, 0]));
  let sum = 0;
  for (const row of combinations) {
    if (!legalTicket(row?.ticket) || !row.ticket.split('-').every(number => active.includes(Number(number)))) {
      return { reason: 'JOINT_TICKET_INVALID' };
    }
    if (values.has(row.ticket)) return { reason: 'DUPLICATE_JOINT_TICKET' };
    if (!finite(row.probability) || row.probability < 0 || row.probability > 1) return { reason: 'JOINT_PROBABILITY_INVALID' };
    values.set(row.ticket, row.probability);
    const first = Number(row.ticket[0]);
    marginals.set(first, marginals.get(first) + row.probability);
    sum += row.probability;
  }
  if (Math.abs(sum - 1) > 1e-6) return { reason: 'JOINT_SUM_NOT_ONE' };
  const seen = new Set();
  for (const row of head) {
    if (!active.includes(row?.boat_number) || seen.has(row.boat_number)) return { reason: 'HEAD_BOATS_INVALID' };
    seen.add(row.boat_number);
    if (!finite(row.probability) || row.probability < 0 || row.probability > 1
      || !close(row.probability, marginals.get(row.boat_number), 1e-6)
      || (row.marginal != null && !close(row.marginal, marginals.get(row.boat_number), 1e-6))) {
      return { reason: 'HEAD_JOINT_MARGINAL_MISMATCH' };
    }
  }
  return { values, active, count: expected, sum };
}

function calibrationIdentityMatches(model, record) {
  const identity = model.calibration_model;
  if (!identity || identity.scope !== SCOPE) return false;
  const keys = ['model_id', 'revision', 'model_revision', 'stage', 'feature_revision', 'version', 'calibration_key'];
  return keys.every(key => identity[key] === record[key])
    && time(identity.available_at) === time(record.available_at)
    && identity.parameter?.head_scale === record.parameter?.head_scale
    && identity.parameter?.conditional_scale === record.parameter?.conditional_scale
    && JSON.stringify(identity.parameter?.head_bias??null)===JSON.stringify(record.parameter?.head_bias??null);
}

function quoteRows(odds) {
  if (!odds || typeof odds !== 'object') return { reason: 'ODDS_UNAVAILABLE' };
  if (odds.__synthetic === true || odds.synthetic === true) return { reason: 'SYNTHETIC_ODDS_NOT_EXPECTED_VALUE' };
  const rows = Array.isArray(odds) ? odds.map(row => [row?.ticket, row]) : Object.entries(odds)
    .filter(([key]) => !['__synthetic', 'synthetic'].includes(key));
  const quotes = new Map();
  for (const [ticket, quote] of rows) {
    if (!legalTicket(ticket)) return { reason: 'ODDS_TICKET_INVALID' };
    if (quotes.has(ticket)) return { reason: 'DUPLICATE_ODDS_TICKET' };
    if (quote && typeof quote === 'object' && own(quote, 'ticket') && quote.ticket !== ticket) {
      return { reason: 'ODDS_TICKET_MISMATCH' };
    }
    quotes.set(ticket, quote);
  }
  return { quotes };
}

// A shared snapshot envelope supports the original number-valued odds API.
// Explicit per-quote metadata is never overwritten by the envelope. Conflicting
// aliases, including an explicit null, are rejected instead of silently chosen.
function quoteField(quote, names, fallback) {
  if (!quote || typeof quote !== 'object') return { value: fallback };
  const present = names.filter(name => own(quote, name));
  if (!present.length) return { value: fallback };
  const value = quote[present[0]];
  if (present.some(name => quote[name] !== value)) return { conflict: true };
  return { value };
}

function quoteEvidence(quote, envelope, decisionAt, ageLimit) {
  if (quote?.synthetic === true || quote?.__synthetic === true) return { reason: 'SYNTHETIC_ODDS_NOT_EXPECTED_VALUE' };
  const fields = {
    snapshot_id: quoteField(quote, ['snapshot_id', 'odds_snapshot_id'], envelope.snapshot_id),
    race_id: quoteField(quote, ['race_id', 'odds_race_id'], envelope.race_id),
    stage: quoteField(quote, ['stage', 'odds_stage'], envelope.stage),
    captured_at: quoteField(quote, ['captured_at', 'odds_captured_at'], envelope.captured_at),
    fetched_at: quoteField(quote, ['fetched_at', 'odds_fetched_at'], envelope.fetched_at),
    available_at: quoteField(quote, ['available_at', 'odds_available_at'], envelope.available_at),
  };
  if (Object.values(fields).some(field => field.conflict)) return { reason: 'ODDS_METADATA_CONFLICT' };
  const evidence = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value]));
  if (!text(evidence.snapshot_id) || evidence.snapshot_id !== envelope.snapshot_id) return { reason: 'ODDS_SNAPSHOT_MISMATCH' };
  if (!text(evidence.race_id) || evidence.race_id !== envelope.race_id) return { reason: 'ODDS_RACE_MISMATCH' };
  if (evidence.stage !== envelope.stage) return { reason: 'ODDS_STAGE_MISMATCH' };
  for (const [key, label] of [['captured_at', 'CAPTURED'], ['fetched_at', 'FETCHED'], ['available_at', 'AVAILABLE']]) {
    const ms = time(evidence[key]);
    if (ms == null) return { reason: `ODDS_${label}_AT_UNKNOWN` };
    if (ms > decisionAt) return { reason: `ODDS_${label}_AFTER_DECISION` };
  }
  if (time(evidence.captured_at) > time(evidence.fetched_at)
    || time(evidence.fetched_at) > time(evidence.available_at)) return { reason: 'ODDS_TIMESTAMP_ORDER_INVALID' };
  const age = decisionAt - time(evidence.captured_at);
  if (age > ageLimit) return { reason: 'ODDS_STALE', odds_age_ms: age };
  return { evidence, age };
}

/**
 * calibrationCheck remains accepted for source compatibility, but is never
 * evidence. Validation is performed here using the record and decision time.
 */
export function computeExpectedRecovery({ tickets = [], probabilities = null, odds = null,
  oddsCapturedAt = null, oddsFetchedAt = null, oddsAvailableAt = null, oddsSnapshotId = null,
  raceId = null, oddsRaceId = null, oddsStage = null,
  now = null, deadline = null, maxAgeMs = MAX_ODDS_AGE_MS,
  calibration = null, calibrationCheck = null, stage = null, modelRevision = null } = {}) {
  void calibrationCheck;
  const base = { revision: EXPECTED_VALUE_REVISION, status: 'UNAVAILABLE', expected_recovery: null,
    expected_recovery_exact: null, probability_calibrated: false, expected_value_used: false,
    calibration_scope: null, buy_changed: false, reason: null, reasons: [] };
  const fail = (reason, extra = {}) => ({ ...base, ...extra, reason, reason_primary: reason,
    reasons: [...new Set([reason, ...(extra.reasons || [])])] });
  if (!Array.isArray(tickets) || !tickets.length) return fail('NO_TICKETS');
  const list = tickets.map(ticketText);
  if (list.some(ticket => !legalTicket(ticket))) return fail('TICKET_INVALID');
  if (new Set(list).size !== list.length) return fail('DUPLICATE_TICKETS');
  const stakes = tickets.map(row => typeof row === 'string' || !own(row, 'stake') ? 100 : amount(row.stake));
  if (stakes.some(stake => !finite(stake) || stake <= 0)) return fail('STAKE_INVALID');
  const stake = stakes.reduce((sum, value) => sum + value, 0);
  if (!finite(stake) || stake <= 0) return fail('STAKE_NOT_POSITIVE');
  const investment = { stake, ticket_count: list.length };
  if (!probabilities || probabilities.status !== 'READY') return fail('PROBABILITY_UNAVAILABLE', investment);
  const decisionAt = finite(now) ? now : time(now);
  if (decisionAt == null || !Number.isFinite(new Date(decisionAt).getTime())) return fail('DECISION_TIME_UNKNOWN', investment);
  const decisionText = new Date(decisionAt).toISOString();
  const actualStage = stage ?? probabilities.stage, revision = modelRevision ?? probabilities.revision;
  if (actualStage !== probabilities.stage) return fail('PROBABILITY_STAGE_MISMATCH', investment);
  if (revision !== probabilities.revision) return fail('PROBABILITY_REVISION_MISMATCH', investment);
  const check = validateJointCalibration(calibration, { asOf: decisionText, stage: actualStage, modelRevision: revision });
  if (!check.ok) return fail('CALIBRATION_NOT_VALIDATED', { ...investment, status: 'UNVALIDATED',
    calibration_status: calibration?.status || 'MISSING', reasons: check.reasons });
  if (probabilities.probability_calibrated !== true || probabilities.calibration_scope !== SCOPE
    || probabilities.calibration !== 'CALIBRATED_MODEL_APPLIED') return fail('PROBABILITY_NOT_JOINT_CALIBRATED', investment);
  if (!calibrationIdentityMatches(probabilities, calibration)) return fail('CALIBRATION_MODEL_MISMATCH', investment);
  const distribution = jointDistribution(probabilities);
  if (distribution.reason) return fail(distribution.reason, investment);
  // Reapply to the preserved raw joint model. Matching a saved flag or version
  // is insufficient if the actual probabilities were not transformed.
  const applied = applyJointCalibration(probabilities, calibration, { asOf: decisionText, stage: actualStage, modelRevision: revision });
  if (!applied.ok || applied.model?.probability_calibrated !== true) return fail('CALIBRATION_APPLICATION_INVALID', {
    ...investment, reasons: applied.reasons || [] });
  const reapplied = jointDistribution(applied.model);
  if (reapplied.reason || reapplied.count !== distribution.count
    || [...distribution.values].some(([ticket, probability]) => !close(probability, reapplied.values?.get(ticket)))) {
    return fail('CALIBRATED_PROBABILITIES_MISMATCH', investment);
  }
  if (list.some(ticket => !distribution.values.has(ticket))) return fail('TICKET_OUTSIDE_ACTIVE_DISTRIBUTION', investment);

  const cutoff = time(deadline);
  if (cutoff == null) return fail('DEADLINE_UNKNOWN', investment);
  if (decisionAt > cutoff - DEADLINE_BUFFER_MS) return fail('DECISION_TOO_CLOSE_TO_DEADLINE', investment);
  if (!finite(maxAgeMs) || maxAgeMs < 0) return fail('MAX_ODDS_AGE_INVALID', investment);
  const ageLimit = Math.min(maxAgeMs, MAX_ODDS_AGE_MS);
  if (!text(raceId) || !text(oddsRaceId) || raceId !== oddsRaceId) return fail('ODDS_RACE_MISMATCH', investment);
  if (!text(oddsSnapshotId)) return fail('ODDS_SNAPSHOT_ID_MISSING', investment);
  if (oddsStage !== actualStage) return fail('ODDS_STAGE_MISMATCH', investment);
  const envelope = { captured_at: oddsCapturedAt, fetched_at: oddsFetchedAt, available_at: oddsAvailableAt,
    snapshot_id: oddsSnapshotId, race_id: oddsRaceId, stage: oddsStage };
  const envelopeCheck = quoteEvidence(null, envelope, decisionAt, ageLimit);
  if (envelopeCheck.reason) return fail(envelopeCheck.reason, { ...investment, odds_age_ms: envelopeCheck.odds_age_ms });
  const indexed = quoteRows(odds);
  if (indexed.reason) return fail(indexed.reason, investment);
  const missing = [], priced = [];
  let maximumAge = envelopeCheck.age;
  list.forEach((ticket, index) => {
    if (!indexed.quotes.has(ticket)) { missing.push({ ticket, reason: 'ODDS_MISSING' }); return; }
    const quote = indexed.quotes.get(ticket), evidence = quoteEvidence(quote, envelope, decisionAt, ageLimit);
    if (evidence.reason) { missing.push({ ticket, reason: evidence.reason }); return; }
    const price = amount(quote && typeof quote === 'object' ? quote.odds : quote);
    if (!finite(price) || price < 1) { missing.push({ ticket, reason: 'ODDS_INVALID' }); return; }
    const probability = distribution.values.get(ticket), expectedReturn = stakes[index] * probability * price;
    if (!finite(expectedReturn)) { missing.push({ ticket, reason: 'EXPECTED_RETURN_INVALID' }); return; }
    maximumAge = Math.max(maximumAge, evidence.age);
    priced.push({ ticket, stake: stakes[index], probability, odds: price, expected_return: expectedReturn,
      quote: evidence.evidence });
  });
  if (missing.length) return fail('TICKET_NOT_FULLY_PRICED', { ...investment, missing,
    priced_tickets: priced.length, reasons: missing.map(row => row.reason) });
  const expectedReturn = priced.reduce((sum, row) => sum + row.expected_return, 0);
  const recovery = expectedReturn / stake * 100;
  if (!finite(expectedReturn) || !finite(recovery)) return fail('EXPECTED_RETURN_INVALID', investment);
  return {
    ...base, ...investment, status: 'VALIDATED', probability_calibrated: true, calibration_scope: SCOPE,
    expected_recovery: round(recovery), expected_recovery_exact: recovery, expected_return: expectedReturn,
    priced_tickets: priced.length, allocation: priced,
    validation: { joint_distribution: true, calibration_record: true, calibration_application: true,
      selected_quotes_complete: true, quote_identity: true, predeadline: true,
      combination_count: distribution.count, active_boats: distribution.active, probability_sum: distribution.sum },
    decision_at: decisionText, deadline, deadline_buffer_ms: DEADLINE_BUFFER_MS,
    odds: { ...envelope, age_ms: maximumAge, max_age_ms: ageLimit, includes_stake: true,
      selected_quote_count: priced.length, supplied_quote_count: indexed.quotes.size },
    calibration: { calibration_key: calibration.calibration_key, model_id: calibration.model_id,
      revision: calibration.revision, model_revision: calibration.model_revision, version: calibration.version,
      stage: calibration.stage, scope: SCOPE, feature_revision: calibration.feature_revision,
      available_at: calibration.available_at, head_scale: calibration.parameter.head_scale,
      conditional_scale: calibration.parameter.conditional_scale, metrics: calibration.metrics },
    calibration_status: 'VALIDATED',
  };
}

function usableExpectedValue(value) {
  if (value?.revision !== EXPECTED_VALUE_REVISION || value.status !== 'VALIDATED'
    || value.probability_calibrated !== true || value.calibration_scope !== SCOPE
    || value.calibration_status !== 'VALIDATED' || value.calibration?.scope !== SCOPE
    || !finite(value.expected_recovery_exact) || value.expected_recovery_exact < 0
    || !finite(value.stake) || value.stake <= 0 || !finite(value.expected_return) || value.expected_return < 0) return false;
  const check = value.validation;
  if (!check || !['joint_distribution', 'calibration_record', 'calibration_application',
    'selected_quotes_complete', 'quote_identity', 'predeadline'].every(key => check[key] === true)) return false;
  const rows = value.allocation;
  if (!Array.isArray(rows) || !rows.length || rows.length !== value.ticket_count || rows.length !== value.priced_tickets
    || new Set(rows.map(row => row?.ticket)).size !== rows.length) return false;
  if (rows.some(row => !legalTicket(row?.ticket) || !finite(row.stake) || row.stake <= 0
    || !finite(row.probability) || row.probability < 0 || row.probability > 1
    || !finite(row.odds) || row.odds < 1 || !close(row.expected_return, row.stake * row.probability * row.odds))) return false;
  return close(rows.reduce((sum, row) => sum + row.stake, 0), value.stake)
    && close(rows.reduce((sum, row) => sum + row.expected_return, 0), value.expected_return)
    && close(value.expected_return / value.stake * 100, value.expected_recovery_exact);
}

/** Existing rule-based BUY may be kept or downgraded; no other status is promoted. */
export function applyExpectedValueBuyGate({ decision = null, expectedValue = null } = {}) {
  if (!decision) return { decision, applied: false, reason: 'NO_DECISION' };
  if (decision.status !== 'BUY') return { decision, applied: false, reason: 'NOT_BUY' };
  if (!usableExpectedValue(expectedValue)) {
    const reason = expectedValue?.reason || 'EXPECTED_VALUE_UNAVAILABLE';
    return { decision: { ...decision, probability_calibrated: false, expected_value_used: false,
      buy_policy: 'LEGACY_RULE_UNCALIBRATED', expected_value_gate: { status: 'FALLBACK', reason,
        detail: '全組合せの校正済み確率と購入対象の価格を確認できないため、既存のBUYルールで判定しています。' } },
      applied: false, reason };
  }
  const recovery = expectedValue.expected_recovery_exact;
  const evaluated = { ...decision, probability_calibrated: true, expected_value_used: true,
    calibration_scope: SCOPE, buy_policy: 'CALIBRATED_EXPECTED_VALUE' };
  const gate = { expected_recovery: expectedValue.expected_recovery,
    expected_recovery_exact: recovery, required: 100, calibration_scope: SCOPE,
    calibration_key: expectedValue.calibration.calibration_key, calibration_version: expectedValue.calibration.version };
  if (recovery >= 100) return { decision: { ...evaluated, expected_value_gate: { ...gate, status: 'PASS' } },
    applied: true, reason: null };
  return { decision: { ...evaluated, status: 'WATCH', previous_status: 'BUY',
    reasons: [...(Array.isArray(decision.reasons) ? decision.reasons : []),
      `校正済み確率での期待回収率が100%未満（表示値${round(recovery)}%）のためBUYからWATCHへ変更`],
    expected_value_gate: { ...gate, status: 'BLOCKED' } }, applied: true, reason: 'EXPECTED_RECOVERY_BELOW_100' };
}

export function describeBuyWithExpectedValue({ decision = null, expectedValue = null, calibration = null } = {}) {
  const status = decision?.status || null, gate = decision?.expected_value_gate || null;
  const used = decision?.expected_value_used === true && ['PASS', 'BLOCKED'].includes(gate?.status)
    && usableExpectedValue(expectedValue);
  return {
    decision_status: status, previous_status: decision?.previous_status ?? null,
    expected_value_status: expectedValue?.status || 'UNAVAILABLE',
    expected_recovery: expectedValue?.expected_recovery ?? null,
    probability_calibrated: used, expected_value_used: used,
    buy_policy: decision?.buy_policy || 'LEGACY_RULE_UNCALIBRATED',
    buy_gate: gate?.status || (status === 'BUY' ? 'FALLBACK' : 'NOT_APPLICABLE'),
    buy_changed: decision?.previous_status === 'BUY' && status === 'WATCH',
    calibration: calibration ? { calibration_key: calibration.calibration_key || null, version: calibration.version ?? null,
      available_at: calibration.available_at || null, stage: calibration.stage || null } : null,
    note: used ? '全組合せを校正した確率と購入対象の全価格による期待回収率を、既存BUYの維持・見送り判定に使用しています。'
      : usableExpectedValue(expectedValue) ? '期待回収率を計算済みです。既存の判定を維持し、期待回収率だけでBUYへ変更しません。'
        : `校正済み確率と価格の条件を確認できないため既存ルールを維持しています（理由: ${expectedValue?.reason || 'EXPECTED_VALUE_UNAVAILABLE'}）。`,
  };
}
