// Full 120-combination conditional trifecta model:
//   P(i,j,k) = P(i) * P(j | i) * P(k | i, j)
//
// The head follows the model that actually selects the tickets: the adopted
// scenario (empirical head) score, not the raw boat score. When no scenario
// exists the boat score is used and the basis says so, so a head can never drift
// away from the scenario that produced the ticket list.
//
// The conditional term genuinely uses `given`: the second-place distribution for
// a head comes from that head's own scenario ticket rankings (head x winning
// method opponent evaluation), and the third-place distribution is conditioned on
// the chosen second. Each conditional is normalised over the boats still
// available, so the 120 combinations sum to 1 and every head marginal equals
// P(i) by construction.
//
// These are research values. Softmax output is NOT calibrated: the record stays
// UNCALIBRATED until a validated calibration model (v8Calibration) says otherwise.
import { roleAdjustedBoatScore } from './v8RacerParameters.js';

export const TRIFECTA_PROBABILITY_REVISION = 'V8_TRIFECTA_PROB_2';
export const HEAD_TEMPERATURE = 7;
export const ROLE_TEMPERATURE = 10;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => finite(value) ? Math.round(value * 1e8) / 1e8 : null;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function softmax(rows, temperature) {
  const values = rows.filter(row => finite(row.value));
  if (!values.length) return new Map();
  const max = Math.max(...values.map(row => row.value));
  const t = finite(temperature) && temperature > 0 ? temperature : 1;
  const weights = values.map(row => [row.key, Math.exp((row.value - max) / t)]);
  const total = weights.reduce((sum, [, weight]) => sum + weight, 0);
  return new Map(weights.map(([key, weight]) => [key, weight / total]));
}

const METHOD_BIAS = {
  ESCAPE: (boat, head) => boat.boat_number === head ? 0 : clamp(100 - boat.course * 8, 0, 100) * .1,
  SASHI: (boat, head, inside) => boat.boat_number === inside ? 12 : boat.course < 4 ? 4 : 0,
  MAKURI: (boat, head, inside) => boat.course > 1 ? 10 / (boat.course - 1) : -10,
  MAKURISASHI: (boat, head, inside) => boat.boat_number === inside ? 12 : boat.course > 1 ? 6 / (boat.course - 1) : -2,
};

/**
 * @param boats      scored boats (active) with `score`, `boat_number`
 * @param scenarios  adopted scenario list (head score + ticket rankings)
 * @param placement  buildClassPlacement output (audit only)
 * @param calibration validated head calibration (head_scale) or null
 * @param researchTickets recorded ticket list, for the top-6/12 agreement record
 */
export function buildTrifectaProbability({ boats = [], scenarios = null, placement = null, stage, exhibitionComplete = false,
  headTemperature = HEAD_TEMPERATURE, roleTemperature = ROLE_TEMPERATURE, calibration = null, researchTickets = [] } = {}) {
  const active = (Array.isArray(boats) ? boats : [])
    .filter(boat => boat && boat.active !== false && Number.isInteger(boat.boat_number) && finite(boat.score))
    .sort((a, b) => a.boat_number - b.boat_number);
  const scale = finite(calibration?.parameter?.head_scale) && calibration.parameter.head_scale > 0
    ? calibration.parameter.head_scale : null;
  const headTemperatureApplied = scale ? headTemperature / scale : headTemperature;
  const base = {
    revision: TRIFECTA_PROBABILITY_REVISION, status: 'UNAVAILABLE', stage: stage || null,
    exhibition_complete: exhibitionComplete === true,
    head_temperature: headTemperature, head_temperature_applied: round(headTemperatureApplied),
    role_temperature: roleTemperature,
    calibration: scale ? 'CALIBRATED_MODEL_APPLIED' : 'UNCALIBRATED', probability_calibrated: !!scale,
    calibration_model: scale ? { model_id: calibration?.model_id || null, version: calibration?.version ?? null,
      calibration_key: calibration?.calibration_key || null, available_at: calibration?.available_at || null } : null,
    score_type: 'RESEARCH_CONDITIONAL_PROBABILITY', boats: [], head: [], combinations: [],
    head_basis: null, conditional_basis: null, given_used: false,
    checks: null, placement_revision: placement?.revision || null,
    note: '校正前の研究値です。ソフトマックスは校正済みを意味しません。',
  };
  if (active.length < 3) return base;
  const scenarioRows = Array.isArray(scenarios) ? scenarios.filter(row => row && finite(row.score) && Number.isInteger(row.leader)) : [];
  const headValues = new Map();
  for (const boat of active) {
    const own = scenarioRows.filter(row => row.leader === boat.boat_number);
    const best = own.sort((a, b) => b.score - a.score)[0];
    headValues.set(boat.boat_number, { value: best ? best.score : boat.score, scenario_key: best?.key || null });
  }
  const headWeights = softmax(active.map(boat => ({ key: boat.boat_number, value: headValues.get(boat.boat_number).value })), headTemperatureApplied);
  const roleStrength = (boat, finish) => {
    const recent = boat.empirical_parameters?.role_adjustments?.[finish];
    return roleAdjustedBoatScore(boat, finish) + (finite(recent) ? recent : 0);
  };
  const insideBoat = active.find(boat => (boat.observed_course ?? boat.expected_course) === 1)?.boat_number ?? null;
  const bestScenario = boatNumber => scenarioRows.filter(row => row.leader === boatNumber).sort((a, b) => b.score - a.score)[0] || null;
  // Head x method opponent evaluation already computed for the adopted scenario.
  const ticketScores = scenario => {
    const rows = Array.isArray(scenario?.ticket_rankings) ? scenario.ticket_rankings : [];
    return rows.filter(row => typeof row?.ticket === 'string' && finite(row.conditional_score ?? row.score))
      .map(row => ({ ticket: row.ticket, score: row.conditional_score ?? row.score }));
  };
  let conditionalBasis = 'SCENARIO_TICKET_RANKINGS';
  const secondWeights = new Map(), thirdWeights = new Map();
  for (const first of active) {
    const scenario = bestScenario(first.boat_number);
    const tickets = ticketScores(scenario);
    const prefix = first.boat_number + '-';
    const rows = active.filter(boat => boat.boat_number !== first.boat_number);
    if (tickets.length) {
      const bySecond = new Map();
      for (const row of tickets) if (row.ticket.startsWith(prefix)) {
        const second = Number(row.ticket.split('-')[1]);
        bySecond.set(second, Math.max(bySecond.get(second) ?? -Infinity, row.score));
      }
      secondWeights.set(first.boat_number, softmax(rows.map(boat => ({ key: boat.boat_number,
        value: bySecond.has(boat.boat_number) ? bySecond.get(boat.boat_number) : null })), roleTemperature));
      for (const second of rows) {
        const pairPrefix = `${first.boat_number}-${second.boat_number}-`;
        const byThird = new Map();
        for (const row of tickets) if (row.ticket.startsWith(pairPrefix)) {
          byThird.set(Number(row.ticket.split('-')[2]), row.score);
        }
        const remaining = rows.filter(boat => boat.boat_number !== second.boat_number);
        thirdWeights.set(`${first.boat_number}|${second.boat_number}`, softmax(remaining.map(boat => ({ key: boat.boat_number,
          value: byThird.has(boat.boat_number) ? byThird.get(boat.boat_number) : null })), roleTemperature));
      }
    } else {
      conditionalBasis = 'ROLE_STRENGTH_WITH_METHOD_FALLBACK';
      const method = scenario?.method || null;
      const bias = boat => METHOD_BIAS[method] ? METHOD_BIAS[method](boat, first.boat_number, insideBoat) : 0;
      secondWeights.set(first.boat_number, softmax(rows.map(boat => ({ key: boat.boat_number,
        value: roleStrength(boat, 2) + bias(boat) })), roleTemperature));
      for (const second of rows) {
        const remaining = rows.filter(boat => boat.boat_number !== second.boat_number);
        thirdWeights.set(`${first.boat_number}|${second.boat_number}`, softmax(remaining.map(boat => ({ key: boat.boat_number,
          value: roleStrength(boat, 3) + bias(boat) })), roleTemperature));
      }
    }
  }
  const combinations = [];
  const headTotals = new Map(active.map(boat => [boat.boat_number, 0]));
  for (const first of active) {
    const pFirst = headWeights.get(first.boat_number);
    if (!finite(pFirst)) continue;
    const afterFirst = active.filter(boat => boat.boat_number !== first.boat_number);
    const seconds = secondWeights.get(first.boat_number);
    for (const second of afterFirst) {
      const pSecond = seconds?.get(second.boat_number);
      if (!finite(pSecond)) continue;
      const thirds = thirdWeights.get(`${first.boat_number}|${second.boat_number}`);
      for (const third of afterFirst.filter(boat => boat.boat_number !== second.boat_number)) {
        const pThird = thirds?.get(third.boat_number);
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
    head_basis: headValues.get(boat.boat_number).scenario_key ? 'SCENARIO_HEAD' : 'BOAT_SCORE_FALLBACK',
  })).sort((a, b) => b.probability - a.probability || a.boat_number - b.boat_number);
  const marginalError = Math.max(...head.map(row => Math.abs((row.probability || 0) - (row.marginal || 0))));
  const distributionTop6 = combinations.slice(0, 6).map(row => row.ticket);
  const distributionTop12 = combinations.slice(0, 12).map(row => row.ticket);
  const recorded = (Array.isArray(researchTickets) ? researchTickets : []).filter(row => typeof row === 'string');
  return {
    ...base, status: 'READY',
    head_basis: head.every(row => row.head_basis === 'SCENARIO_HEAD') ? 'SCENARIO_HEAD' : 'MIXED',
    conditional_basis: conditionalBasis, given_used: true,
    boats: active.map(boat => ({ boat_number: boat.boat_number, score: round(boat.score),
      head_value: round(headValues.get(boat.boat_number).value),
      scenario_key: headValues.get(boat.boat_number).scenario_key,
      second_strength: round(roleStrength(boat, 2)), third_strength: round(roleStrength(boat, 3)) })),
    head, combinations,
    top: combinations[0] ? { ticket: combinations[0].ticket, probability: combinations[0].probability } : null,
    top6: distributionTop6, top12: distributionTop12,
    agreement: { recorded_tickets: recorded.length, recorded_top6: recorded.slice(0, 6),
      distribution_top6: distributionTop6, overlap6: recorded.slice(0, 6).filter(ticket => distributionTop6.includes(ticket)).length,
      same_model: conditionalBasis === 'SCENARIO_TICKET_RANKINGS' },
    checks: { combination_count: combinations.length, expected_combinations: active.length * (active.length - 1) * (active.length - 2),
      probability_sum: round(total), head_marginal_max_error: round(marginalError) },
  };
}

/**
 * Recompute every invariant from the stored arrays themselves. The saved
 * `checks` block is never trusted: a fabricated check, a NaN, a negative value,
 * a duplicated ticket or a mismatched marginal all fail here.
 */
export function validateTrifectaDistribution(model, tolerance = 1e-6) {
  if (!model || model.status !== 'READY') return { ok: false, reason: 'MODEL_UNAVAILABLE' };
  const combinations = Array.isArray(model.combinations) ? model.combinations : [];
  const head = Array.isArray(model.head) ? model.head : [];
  const boats = head.map(row => Number(row?.boat_number)).filter(number => Number.isInteger(number) && number >= 1 && number <= 6);
  if (!boats.length || new Set(boats).size !== boats.length) return { ok: false, reason: 'HEAD_BOATS_INVALID' };
  const expected = boats.length * (boats.length - 1) * (boats.length - 2);
  if (combinations.length !== expected) return { ok: false, reason: 'COMBINATION_COUNT', count: combinations.length, expected };
  const seen = new Set();
  const marginal = new Map(boats.map(number => [number, 0]));
  const perHead = new Map(boats.map(number => [number, 0]));
  let sum = 0;
  for (const row of combinations) {
    const ticket = typeof row?.ticket === 'string' ? row.ticket : '';
    const parts = ticket.split('-').map(Number);
    if (parts.length !== 3 || parts.some(number => !Number.isInteger(number) || !boats.includes(number))
      || new Set(parts).size !== 3) return { ok: false, reason: 'ILLEGAL_TICKET', ticket };
    if (seen.has(ticket)) return { ok: false, reason: 'DUPLICATE_TICKET', ticket };
    seen.add(ticket);
    const probability = row?.probability;
    if (!finite(probability)) return { ok: false, reason: 'PROBABILITY_NOT_FINITE', ticket };
    if (probability < 0) return { ok: false, reason: 'PROBABILITY_NEGATIVE', ticket };
    if (probability > 1) return { ok: false, reason: 'PROBABILITY_ABOVE_ONE', ticket };
    sum += probability;
    marginal.set(parts[0], marginal.get(parts[0]) + probability);
    perHead.set(parts[0], perHead.get(parts[0]) + 1);
  }
  const perHeadExpected = (boats.length - 1) * (boats.length - 2);
  for (const [number, count] of perHead) if (count !== perHeadExpected) {
    return { ok: false, reason: 'HEAD_COMBINATION_COUNT', boat_number: number, count, expected: perHeadExpected };
  }
  if (Math.abs(sum - 1) > tolerance) return { ok: false, reason: 'SUM_NOT_ONE', sum };
  let maxError = 0;
  for (const row of head) {
    const number = Number(row?.boat_number);
    const probability = row?.probability;
    if (!finite(probability) || probability < 0 || probability > 1) return { ok: false, reason: 'HEAD_PROBABILITY_INVALID', boat_number: number };
    maxError = Math.max(maxError, Math.abs(probability - (marginal.get(number) || 0)));
  }
  if (maxError > tolerance) return { ok: false, reason: 'HEAD_MARGINAL_MISMATCH', max_error: maxError };
  return { ok: true, sum, combination_count: combinations.length, head_marginal_max_error: maxError };
}