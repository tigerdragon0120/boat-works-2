// Expected recovery from the recorded stake, the payout odds including the stake
// and a CALIBRATED probability distribution.
//
// A value is VALIDATED only when every part of the chain is verifiable:
//   * a calibration model record that matches this probability model, stage and
//     revision, and was finalised before the decision time (v8Calibration),
//   * a usable odds snapshot: captured before the deadline, not in the future of
//     the decision, no older than MAX_ODDS_AGE_MS, single snapshot identity,
//   * every selected ticket priced with a finite probability and odds > 1.
// A missing price is never silently dropped from the stake denominator, and a
// synthetic/aggregate odds figure is never treated as an expected value.
export const EXPECTED_VALUE_REVISION = 'V8_EXPECTED_VALUE_2';
export const MAX_ODDS_AGE_MS = 15 * 60 * 1000;

const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => finite(value) ? Math.round(value * 1000) / 1000 : null;
const time = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const ms = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : value + 'Z');
  return Number.isFinite(ms) ? ms : null;
};
const ticketText = row => typeof row === 'string' ? row : typeof row?.ticket === 'string' ? row.ticket : null;
const legalTicket = value => typeof value === 'string' && /^[1-6]-[1-6]-[1-6]$/.test(value)
  && new Set(value.split('-')).size === 3;

/**
 * @param now  the decision time (required): odds and calibration must already
 *             exist at this instant and must not be stale.
 * @param calibrationCheck  result of validateCalibration() for this model/stage
 */
export function computeExpectedRecovery({ tickets = [], probabilities = null, odds = null,
  oddsCapturedAt = null, oddsFetchedAt = null, oddsAvailableAt = null, oddsSnapshotId = null,
  now = null, deadline = null, maxAgeMs = MAX_ODDS_AGE_MS,
  calibration = null, calibrationCheck = null, stage = null, modelRevision = null } = {}) {
  const base = { revision: EXPECTED_VALUE_REVISION, status: 'UNAVAILABLE', expected_recovery: null,
    probability_calibrated: false, buy_changed: false, reason: null, reasons: [] };
  const fail = (reason, extra = {}) => ({ ...base, reason, reasons: [reason, ...(extra.reasons || [])], ...extra, reason_primary: reason });
  if (!Array.isArray(tickets) || !tickets.length) return fail('NO_TICKETS');
  const list = tickets.map(ticketText);
  if (list.some(ticket => !legalTicket(ticket))) return fail('TICKET_INVALID');
  if (new Set(list).size !== list.length) return fail('DUPLICATE_TICKETS');
  if (!probabilities || probabilities.status !== 'READY') return fail('PROBABILITY_UNAVAILABLE');
  if (probabilities.probability_calibrated !== true) return fail('PROBABILITY_NOT_CALIBRATED');
  const decisionAt = time(now);
  if (decisionAt == null) return fail('DECISION_TIME_UNKNOWN');
  // --- calibration identity -------------------------------------------------
  const check = calibrationCheck || null;
  if (!calibration || !check || check.ok !== true) {
    return { ...fail('CALIBRATION_NOT_VALIDATED'), status: 'UNVALIDATED',
      calibration_status: calibration?.status || 'MISSING', reasons: check?.reasons || ['CALIBRATION_MISSING'],
      calibration: { model_id: calibration?.model_id || null, version: calibration?.version ?? null,
        stage: calibration?.stage || null, available_at: calibration?.available_at || null } };
  }
  if (calibration.model_id !== probabilities.calibration_model?.model_id
    || (calibration.calibration_key || null) !== (probabilities.calibration_model?.calibration_key || null)) {
    return fail('CALIBRATION_MODEL_MISMATCH');
  }
  if (stage != null && calibration.stage !== stage) return fail('CALIBRATION_STAGE_MISMATCH');
  if (modelRevision != null && calibration.model_revision !== modelRevision) return fail('CALIBRATION_REVISION_MISMATCH');
  const available = time(calibration.available_at);
  if (available == null) return fail('CALIBRATION_AVAILABLE_AT_UNKNOWN');
  if (available > decisionAt) return fail('CALIBRATION_FROM_FUTURE');
  // --- odds timing ----------------------------------------------------------
  if (!odds || typeof odds !== 'object') return fail('ODDS_UNAVAILABLE');
  if (odds.__synthetic === true || odds.synthetic === true) return fail('SYNTHETIC_ODDS_NOT_EXPECTED_VALUE');
  const captured = time(oddsCapturedAt), cutoff = time(deadline), fetched = time(oddsFetchedAt), availableOdds = time(oddsAvailableAt);
  if (captured == null) return fail('ODDS_CAPTURED_AT_UNKNOWN');
  if (cutoff == null) return fail('DEADLINE_UNKNOWN');
  if (captured >= cutoff) return fail('ODDS_AFTER_DEADLINE');
  if (captured > decisionAt) return fail('ODDS_CAPTURED_AFTER_DECISION');
  if (fetched != null && fetched > decisionAt) return fail('ODDS_FETCHED_AFTER_DECISION');
  if (availableOdds != null && availableOdds > decisionAt) return fail('ODDS_AVAILABLE_AFTER_DECISION');
  const usableAt = Math.max(captured, fetched ?? captured, availableOdds ?? captured);
  if (decisionAt - usableAt > maxAgeMs) return fail('ODDS_STALE', { odds_age_ms: decisionAt - usableAt });
  // --- every selected ticket must be priced --------------------------------
  const byTicket = new Map((probabilities.combinations || [])
    .filter(row => typeof row?.ticket === 'string' && finite(row.probability))
    .map(row => [row.ticket, row.probability]));
  const missing = [], priced = [];
  for (const row of tickets) {
    const ticket = ticketText(row);
    const amount = typeof row === 'string' ? 100 : Number(row?.stake ?? 100);
    const probability = byTicket.get(ticket);
    const price = Number(odds[ticket]);
    if (!finite(amount) || amount <= 0) { missing.push({ ticket, reason: 'STAKE_INVALID' }); continue; }
    if (!finite(probability) || probability <= 0 || probability > 1) { missing.push({ ticket, reason: 'PROBABILITY_INVALID' }); continue; }
    if (!finite(price) || price <= 1) { missing.push({ ticket, reason: 'ODDS_INVALID' }); continue; }
    priced.push({ ticket, stake: amount, probability, odds: price, expected_return: amount * probability * price });
  }
  if (missing.length) {
    return fail('TICKET_NOT_FULLY_PRICED', { missing, priced_tickets: priced.length, ticket_count: tickets.length,
      status: 'UNAVAILABLE' });
  }
  const stake = priced.reduce((sum, row) => sum + row.stake, 0);
  const expectedReturn = priced.reduce((sum, row) => sum + row.expected_return, 0);
  if (!finite(stake) || stake <= 0) return fail('STAKE_NOT_POSITIVE');
  return {
    revision: EXPECTED_VALUE_REVISION, status: 'VALIDATED', expected_recovery: round(expectedReturn / stake * 100),
    probability_calibrated: true, priced_tickets: priced.length, ticket_count: tickets.length,
    stake, expected_return: round(expectedReturn), buy_changed: false,
    allocation: priced.map(row => ({ ticket: row.ticket, stake: row.stake, probability: round(row.probability),
      odds: row.odds, expected_return: round(row.expected_return) })),
    odds: { captured_at: oddsCapturedAt, fetched_at: oddsFetchedAt || null, available_at: oddsAvailableAt || null,
      snapshot_id: oddsSnapshotId || null, age_ms: decisionAt - usableAt, includes_stake: true },
    calibration: { calibration_key: calibration.calibration_key || null, model_id: calibration.model_id,
      model_revision: calibration.model_revision, version: calibration.version ?? null, stage: calibration.stage,
      available_at: calibration.available_at, head_scale: calibration.parameter?.head_scale ?? null,
      metrics: calibration.metrics || null },
    calibration_status: 'VALIDATED', reason: null, reasons: [],
  };
}

/**
 * The operative BUY policy. A validated expected value is now part of the BUY
 * decision: a BUY whose calibrated expected recovery is below 100% is downgraded
 * to WATCH with the measured reason. When no validated calibration exists the
 * legacy rule stands, and the record states that fallback explicitly (it is a
 * data condition, not a missing approval).
 */
export function applyExpectedValueBuyGate({ decision = null, expectedValue = null } = {}) {
  if (!decision) return { decision, applied: false, reason: 'NO_DECISION' };
  const status = decision.status || null;
  if (status !== 'BUY') return { decision, applied: false, reason: 'NOT_BUY' };
  if (expectedValue?.status !== 'VALIDATED') {
    return { decision: { ...decision, buy_policy: 'LEGACY_RULE_UNCALIBRATED',
      expected_value_gate: { status: 'FALLBACK', reason: expectedValue?.reason || 'EXPECTED_VALUE_UNAVAILABLE',
        detail: '校正済みモデルが未確定のため、既存のBUYルールで判定しています。' } },
    applied: false, reason: expectedValue?.reason || 'EXPECTED_VALUE_UNAVAILABLE' };
  }
  const recovery = expectedValue.expected_recovery;
  if (finite(recovery) && recovery >= 100) {
    return { decision: { ...decision, buy_policy: 'CALIBRATED_EXPECTED_VALUE',
      expected_value_gate: { status: 'PASS', expected_recovery: recovery } }, applied: true, reason: null };
  }
  return {
    decision: { ...decision, status: 'WATCH', buy_policy: 'CALIBRATED_EXPECTED_VALUE',
      previous_status: status,
      reasons: [...(decision.reasons || []), `校正済み確率での期待回収率が${round(recovery)}%のためBUYからWATCHへ変更`],
      expected_value_gate: { status: 'BLOCKED', expected_recovery: recovery, required: 100 } },
    applied: true, reason: 'EXPECTED_RECOVERY_BELOW_100',
  };
}

export function describeBuyWithExpectedValue({ decision = null, expectedValue = null, calibration = null } = {}) {
  const status = decision?.status || null;
  const gate = decision?.expected_value_gate || null;
  return {
    decision_status: status, previous_status: decision?.previous_status ?? null,
    expected_value_status: expectedValue?.status || 'UNAVAILABLE',
    expected_recovery: expectedValue?.expected_recovery ?? null,
    buy_policy: decision?.buy_policy || (expectedValue?.status === 'VALIDATED' ? 'CALIBRATED_EXPECTED_VALUE' : 'LEGACY_RULE_UNCALIBRATED'),
    buy_gate: gate?.status || (status === 'BUY' ? 'FALLBACK' : 'NOT_APPLICABLE'),
    buy_changed: decision?.previous_status === 'BUY' && status === 'WATCH',
    calibration: calibration ? { calibration_key: calibration.calibration_key || null, version: calibration.version ?? null,
      available_at: calibration.available_at || null, stage: calibration.stage || null } : null,
    note: expectedValue?.status === 'VALIDATED'
      ? '校正済み確率での期待回収率をBUY判定に使用しています。'
      : `校正済みモデルを確認できないため既存のBUYルールで判定しています（理由: ${expectedValue?.reason || 'EXPECTED_VALUE_UNAVAILABLE'}）。`,
  };
}