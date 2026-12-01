// Expected recovery from the recorded stake, the payout odds including the
// stake, and a CALIBRATED probability. An uncalibrated model never produces an
// expected value, and it never changes a BUY decision.
export const EXPECTED_VALUE_REVISION = 'V8_EXPECTED_VALUE_1';

const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => finite(value) ? Math.round(value * 1000) / 1000 : null;
const time = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const ms = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : value + 'Z');
  return Number.isFinite(ms) ? ms : null;
};

/**
 * @param tickets     recorded tickets, each with its own stake (100 yen unit)
 * @param probabilities  model output (buildTrifectaProbability)
 * @param odds        combination -> payout odds including the stake
 * @param calibration { status: 'VALIDATED'|'UNCALIBRATED', ... } for this model revision
 */
export function computeExpectedRecovery({ tickets = [], probabilities = null, odds = null, oddsCapturedAt = null, deadline = null, calibration = null } = {}) {
  const base = { revision: EXPECTED_VALUE_REVISION, status: 'UNAVAILABLE', expected_recovery: null,
    probability_calibrated: false, buy_changed: false, reason: null };
  if (!Array.isArray(tickets) || !tickets.length) return { ...base, reason: 'NO_TICKETS' };
  if (!probabilities || probabilities.status !== 'READY') return { ...base, reason: 'PROBABILITY_UNAVAILABLE' };
  const captured = time(oddsCapturedAt), cutoff = time(deadline);
  // Odds captured at or after the deadline cannot price a pre-deadline decision.
  if (captured !== null && cutoff !== null && captured >= cutoff) return { ...base, reason: 'ODDS_AFTER_DEADLINE' };
  if (!odds || typeof odds !== 'object') return { ...base, reason: 'ODDS_UNAVAILABLE' };
  if (calibration?.status !== 'VALIDATED') {
    return { ...base, status: 'UNVALIDATED', reason: 'PROBABILITY_NOT_CALIBRATED',
      calibration_status: calibration?.status || 'MISSING', buy_changed: false };
  }
  const byTicket = new Map((probabilities.combinations || []).map(row => [row.ticket, row.probability]));
  let stake = 0, expectedReturn = 0, priced = 0;
  for (const row of tickets) {
    const ticket = typeof row === 'string' ? row : row?.ticket;
    const amount = typeof row === 'string' ? 100 : Number(row?.stake ?? 100);
    const probability = byTicket.get(ticket);
    const price = Number(odds[ticket]);
    if (!finite(probability) || !finite(price) || price <= 0 || !finite(amount) || amount <= 0) continue;
    stake += amount;
    expectedReturn += amount * probability * price;
    priced += 1;
  }
  if (!priced || stake <= 0) return { ...base, reason: 'NO_PRICED_TICKET' };
  return { revision: EXPECTED_VALUE_REVISION, status: 'VALIDATED', expected_recovery: round(expectedReturn / stake * 100),
    probability_calibrated: true, priced_tickets: priced, ticket_count: tickets.length,
    stake, expected_return: round(expectedReturn), buy_changed: false,
    calibration_status: 'VALIDATED', reason: null };
}

/**
 * The research value never rewrites the operative BUY decision. The record keeps
 * both the current status and whether an expected-value BUY was blocked because
 * the probabilities are not yet calibrated.
 */
export function describeBuyWithExpectedValue({ decision = null, expectedValue = null } = {}) {
  const status = decision?.status || null;
  return {
    decision_status: status, expected_value_status: expectedValue?.status || 'UNAVAILABLE',
    expected_recovery: expectedValue?.expected_recovery ?? null,
    buy_changed: false,
    note: expectedValue?.status === 'VALIDATED'
      ? '校正済み確率での期待回収率を記録。BUY判定の変更は別承認による。'
      : '確率が未校正のため期待値は未検証。未校正値でBUYを増やしません。',
  };
}