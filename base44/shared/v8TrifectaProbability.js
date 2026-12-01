// Full 120-combination conditional trifecta model:
//   P(i,j,k) = P(i) * P(j | i) * P(k | i, j)
// Each conditional is normalised over the boats that are still available, so the
// 120 combinations sum to 1 and the head marginal of every boat equals P(i) by
// construction. Winning-method evidence is NOT multiplied in: methods rank
// scenarios elsewhere, and mixing them here would count the same evidence twice.
//
// These are research values. They are uncalibrated until a calibration record
// built from pre-deadline predictions says otherwise.
import { roleAdjustedBoatScore } from './v8RacerParameters.js';

export const TRIFECTA_PROBABILITY_REVISION = 'V8_TRIFECTA_PROB_1';
export const HEAD_TEMPERATURE = 7;
export const ROLE_TEMPERATURE = 10;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => finite(value) ? Math.round(value * 1e8) / 1e8 : null;

function softmax(rows, temperature) {
  const values = rows.filter(row => finite(row.value));
  if (!values.length) return new Map();
  const max = Math.max(...values.map(row => row.value));
  const t = finite(temperature) && temperature > 0 ? temperature : 1;
  const weights = values.map(row => [row.key, Math.exp((row.value - max) / t)]);
  const total = weights.reduce((sum, [, weight]) => sum + weight, 0);
  return new Map(weights.map(([key, weight]) => [key, weight / total]));
}

/**
 * @param boats      scored boats (active only) with `score`, `boat_number`
 * @param placement  output of buildClassPlacement (unused for the maths, kept for audit)
 */
export function buildTrifectaProbability({ boats = [], placement = null, stage, exhibitionComplete = false, headTemperature = HEAD_TEMPERATURE, roleTemperature = ROLE_TEMPERATURE } = {}) {
  const active = (Array.isArray(boats) ? boats : [])
    .filter(boat => boat && boat.active !== false && Number.isInteger(boat.boat_number) && finite(boat.score))
    .sort((a, b) => a.boat_number - b.boat_number);
  const base = {
    revision: TRIFECTA_PROBABILITY_REVISION, status: 'UNAVAILABLE', stage: stage || null,
    exhibition_complete: exhibitionComplete === true,
    head_temperature: headTemperature, role_temperature: roleTemperature,
    calibration: 'UNCALIBRATED', probability_calibrated: false,
    score_type: 'RESEARCH_CONDITIONAL_PROBABILITY', boats: [], head: [], combinations: [],
    checks: null, placement_revision: placement?.revision || null,
    note: '校正前の研究値です。BUY判定には使用しません。',
  };
  if (active.length < 3) return base;
  const headWeights = softmax(active.map(boat => ({ key: boat.boat_number, value: boat.score })), headTemperature);
  const roleStrength = (boat, finish) => {
    const recent = boat.empirical_parameters?.role_adjustments?.[finish];
    return roleAdjustedBoatScore(boat, finish) + (finite(recent) ? recent : 0);
  };
  const conditional = (given, finish, remaining) => softmax(
    remaining.map(boat => ({ key: boat.boat_number, value: roleStrength(boat, finish) })), roleTemperature);
  const combinations = [];
  const headTotals = new Map(active.map(boat => [boat.boat_number, 0]));
  for (const first of active) {
    const pFirst = headWeights.get(first.boat_number);
    if (!finite(pFirst)) continue;
    const afterFirst = active.filter(boat => boat.boat_number !== first.boat_number);
    const secondWeights = conditional(first, 2, afterFirst);
    for (const second of afterFirst) {
      const pSecond = secondWeights.get(second.boat_number);
      if (!finite(pSecond)) continue;
      const afterSecond = afterFirst.filter(boat => boat.boat_number !== second.boat_number);
      const thirdWeights = conditional([first, second], 3, afterSecond);
      for (const third of afterSecond) {
        const pThird = thirdWeights.get(third.boat_number);
        if (!finite(pThird)) continue;
        const probability = pFirst * pSecond * pThird;
        headTotals.set(first.boat_number, headTotals.get(first.boat_number) + probability);
        combinations.push({ ticket: `${first.boat_number}-${second.boat_number}-${third.boat_number}`, probability: round(probability) });
      }
    }
  }
  combinations.sort((a, b) => b.probability - a.probability || a.ticket.localeCompare(b.ticket));
  const total = combinations.reduce((sum, row) => sum + row.probability, 0);
  const head = active.map(boat => ({
    boat_number: boat.boat_number, probability: round(headWeights.get(boat.boat_number) || 0),
    marginal: round(headTotals.get(boat.boat_number) || 0),
  })).sort((a, b) => b.probability - a.probability || a.boat_number - b.boat_number);
  const marginalError = Math.max(...head.map(row => Math.abs((row.probability || 0) - (row.marginal || 0))));
  return {
    ...base, status: 'READY',
    boats: active.map(boat => ({ boat_number: boat.boat_number, score: round(boat.score),
      second_strength: round(roleStrength(boat, 2)), third_strength: round(roleStrength(boat, 3)) })),
    head, combinations,
    checks: { combination_count: combinations.length, expected_combinations: active.length * (active.length - 1) * (active.length - 2),
      probability_sum: round(total), head_marginal_max_error: round(marginalError) },
    top: combinations[0] ? { ticket: combinations[0].ticket, probability: combinations[0].probability } : null,
  };
}

/** Sum check used by tests and by the research table: 120 combinations sum to 1. */
export function validateTrifectaDistribution(model, tolerance = 1e-6) {
  if (!model || model.status !== 'READY') return { ok: false, reason: 'MODEL_UNAVAILABLE' };
  const sum = (model.combinations || []).reduce((total, row) => total + row.probability, 0);
  if (Math.abs(sum - 1) > tolerance) return { ok: false, reason: 'SUM_NOT_ONE', sum };
  const expected = (model.checks?.expected_combinations) || 0;
  if ((model.combinations || []).length !== expected) return { ok: false, reason: 'COMBINATION_COUNT', count: model.combinations.length };
  const duplicated = (model.combinations || []).some(row => new Set(row.ticket.split('-')).size !== 3);
  if (duplicated) return { ok: false, reason: 'DUPLICATE_BOAT' };
  if ((model.checks?.head_marginal_max_error || 0) > tolerance) return { ok: false, reason: 'HEAD_MARGINAL_MISMATCH' };
  return { ok: true, sum };
}