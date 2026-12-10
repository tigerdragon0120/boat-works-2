// V9 head-model learning: a small, deterministic fit over settled samples with a
// strict time split. Coefficients are chosen on the TRAIN period only and the
// candidate is then scored once on the later EVAL period against the plain
// course-prior baseline. Nothing here is applied to production forecasts or to
// the BUY decision; a VALIDATED row is a candidate record for review.
import {sampleFeatures} from './v9RaceSample.js';

export const V9_LEARNING_REVISION = 'V9_HEAD_LEARNING_1';
export const V9_LEARNING_ENGINE = 'V9_HEAD_LEARNING';
// The published course win shares used as the shrinkage anchor.
export const BASE_COURSE_PRIOR = [0.55, 0.145, 0.125, 0.09, 0.06, 0.03];
export const MIN_TRAIN_RACES = 120;
export const MIN_EVAL_RACES = 40;
export const DEFAULT_EVAL_DAYS = 7;
const PRIOR_STRENGTH = 40;

const finite = value => typeof value === 'number' && Number.isFinite(value);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const round = value => (finite(value) ? Math.round(value * 1000) / 1000 : null);
const DAY = 86400000;
const shiftDate = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * DAY).toISOString().slice(0, 10);

export const HEAD_COEFFICIENT_CANDIDATES = [
  {key: 'BALANCED_1', coefficients: {win: 0.18, local: 0.08, motor: 0.12, start: 0.12}, temperature: 1},
  {key: 'STRONG_1', coefficients: {win: 0.30, local: 0.12, motor: 0.20, start: 0.18}, temperature: 1},
  {key: 'START_HEAVY', coefficients: {win: 0.12, local: 0.06, motor: 0.10, start: 0.26}, temperature: 1},
  {key: 'WIN_HEAVY', coefficients: {win: 0.40, local: 0.14, motor: 0.16, start: 0.10}, temperature: 1},
  {key: 'FLAT_PRIOR', coefficients: {win: 0.24, local: 0.10, motor: 0.16, start: 0.16}, temperature: 0.85},
  {key: 'SHARP_PRIOR', coefficients: {win: 0.24, local: 0.10, motor: 0.16, start: 0.16}, temperature: 1.2},
];
export const BASELINE_MODEL = {key: 'COURSE_PRIOR_ONLY', coefficients: {}, temperature: 1};

function zscores(values) {
  const known = values.filter(finite);
  if (known.length < 3) return values.map(() => 0);
  const mean = known.reduce((sum, value) => sum + value, 0) / known.length;
  const variance = known.reduce((sum, value) => sum + (value - mean) ** 2, 0) / known.length;
  const sd = Math.sqrt(variance);
  return values.map(value => (finite(value) && sd > 1e-9 ? clamp((value - mean) / sd, -2, 2) : 0));
}

function headProbabilities(race, prior, model) {
  const boats = race.boats;
  const z = {
    win: zscores(boats.map(boat => boat.win)),
    local: zscores(boats.map(boat => boat.local)),
    motor: zscores(boats.map(boat => boat.motor)),
    start: zscores(boats.map(boat => boat.start)),
  };
  const weights = boats.map((boat, index) => {
    const base = prior[boat.course - 1] ?? BASE_COURSE_PRIOR[boat.course - 1];
    const coef = model.coefficients;
    const score = (coef.win || 0) * z.win[index] + (coef.local || 0) * z.local[index]
      + (coef.motor || 0) * z.motor[index] + (coef.start || 0) * z.start[index];
    return Math.pow(base, model.temperature) * Math.exp(score);
  });
  const total = weights.reduce((sum, value) => sum + value, 0);
  return total > 0 ? weights.map(value => value / total) : weights.map(() => 1 / boats.length);
}

function coursePrior(races) {
  const counts = Array(6).fill(0);
  for (const race of races) {
    const winner = race.boats.find(boat => boat.finish === 1);
    if (winner) counts[winner.course - 1] += 1;
  }
  const total = counts.reduce((sum, value) => sum + value, 0);
  if (!total) return BASE_COURSE_PRIOR.slice();
  return BASE_COURSE_PRIOR.map((base, index) => (counts[index] + PRIOR_STRENGTH * base) / (total + PRIOR_STRENGTH));
}

function evaluate(races, prior, model) {
  let logloss = 0, top1 = 0, top2 = 0, n = 0;
  let predictedCourseOne = 0, actualCourseOne = 0, outsideActual = 0, outsideMissed = 0;
  for (const race of races) {
    const index = race.boats.findIndex(boat => boat.finish === 1);
    if (index < 0) continue;
    const probabilities = headProbabilities(race, prior, model);
    n += 1;
    logloss -= Math.log(Math.max(probabilities[index], 1e-9));
    const order = probabilities.map((value, i) => [value, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    const winner = race.boats[index];
    const top = race.boats[order[0][1]];
    if (order[0][1] === index) top1 += 1;
    if (order.slice(0, 2).some(([, i]) => i === index)) top2 += 1;
    predictedCourseOne += probabilities.reduce((sum, value, i) => sum + (race.boats[i].course === 1 ? value : 0), 0);
    if (winner.course === 1) actualCourseOne += 1;
    if (winner.course >= 3) {
      outsideActual += 1;
      if (top.course === 1) outsideMissed += 1;
    }
  }
  if (!n) return null;
  return {
    races: n, logloss: logloss / n, top1: top1 / n, top2: top2 / n,
    predicted_course_one_share: predictedCourseOne / n, actual_course_one_share: actualCourseOne / n,
    outside_head_races: outsideActual, outside_head_missed_by_inside_pick: outsideMissed,
  };
}

const HIGH_BANDS = ['10000_29999', '30000_99999', 'GE100000'];

/** Fit and validate on a strict time split; returns the record to store. */
export function fitHeadModel({samples = [], asOf = null, evalDays = DEFAULT_EVAL_DAYS, stage = null} = {}) {
  const races = samples.map(sampleFeatures).filter(Boolean)
    .sort((a, b) => a.race_date.localeCompare(b.race_date));
  const computedAt = new Date().toISOString();
  const base = {
    engine: V9_LEARNING_ENGINE, model_id: V9_LEARNING_ENGINE, model_revision: V9_LEARNING_REVISION,
    revision: V9_LEARNING_REVISION, stage, calibration_key: `${V9_LEARNING_ENGINE}|${V9_LEARNING_REVISION}|${stage || 'MIXED'}`,
    computed_at: computedAt, available_at: computedAt,
    parameter: {activation: 'SHADOW_ONLY', production_use: false},
    requirements: {min_train_races: MIN_TRAIN_RACES, min_eval_races: MIN_EVAL_RACES, eval_days: evalDays},
    validation_policy: 'TRAIN_ONLY_SELECTION_SINGLE_EVAL',
    source_policy: 'V9_RACE_SAMPLE_SETTLED_ONLY',
  };
  if (races.length < MIN_TRAIN_RACES + MIN_EVAL_RACES) {
    return {...base, status: 'INSUFFICIENT_DATA',
      reasons: [`学習対象 ${races.length}R（必要 ${MIN_TRAIN_RACES + MIN_EVAL_RACES}R 以上）`],
      sample_count: races.length, sample_key: `V9_LEARN_INSUFFICIENT|${races.at(-1)?.race_date || 'NONE'}|${races.length}`,
      retry_conditions: {needed_races: MIN_TRAIN_RACES + MIN_EVAL_RACES, current_races: races.length}};
  }
  const lastDate = races.at(-1).race_date;
  const evalFrom = shiftDate(lastDate, -(evalDays - 1));
  const train = races.filter(race => race.race_date < evalFrom);
  const evalRows = races.filter(race => race.race_date >= evalFrom);
  if (train.length < MIN_TRAIN_RACES || evalRows.length < MIN_EVAL_RACES) {
    return {...base, status: 'INSUFFICIENT_SAMPLE',
      reasons: [`学習期間 ${train.length}R / 検証期間 ${evalRows.length}R（必要 ${MIN_TRAIN_RACES}R / ${MIN_EVAL_RACES}R）`],
      sample_count: races.length, sample_key: `V9_LEARN_INSUFFICIENT|${lastDate}|${train.length}|${evalRows.length}`,
      train_period: {start: train[0]?.race_date || null, end: train.at(-1)?.race_date || null, races: train.length},
      eval_period: {start: evalRows[0]?.race_date || null, end: lastDate, races: evalRows.length},
      retry_conditions: {needed_train: MIN_TRAIN_RACES, current_train: train.length,
        needed_eval: MIN_EVAL_RACES, current_eval: evalRows.length}};
  }

  const prior = coursePrior(train);
  // Selection uses the train period only; the eval period is scored once.
  let chosen = null;
  for (const candidate of HEAD_COEFFICIENT_CANDIDATES) {
    const metrics = evaluate(train, prior, candidate);
    if (metrics && (!chosen || metrics.logloss < chosen.metrics.logloss)) chosen = {candidate, metrics};
  }
  const baselineTrain = evaluate(train, prior, BASELINE_MODEL);
  const evalMetrics = evaluate(evalRows, prior, chosen.candidate);
  const baselineEval = evaluate(evalRows, prior, BASELINE_MODEL);

  const highEval = evalRows.filter(race => HIGH_BANDS.includes(race.payout_band));
  const highMetrics = highEval.length >= 10 ? evaluate(highEval, prior, chosen.candidate) : null;
  const improvement = baselineEval.logloss - evalMetrics.logloss;
  const validated = improvement >= 0.001 && evalMetrics.top1 >= baselineEval.top1;
  const status = validated ? 'VALIDATED' : 'REJECTED';
  const reasons = validated
    ? [`検証期間の対数損失が基準モデルより ${round(improvement)} 改善（本番判定には未使用）`]
    : [improvement <= 0
      ? `検証期間で基準モデルを上回らず（差 ${round(improvement)}）`
      : `対数損失は改善したが本命一致率が基準を下回る（差 ${round(evalMetrics.top1 - baselineEval.top1)}）`];

  return {
    ...base,
    status,
    reasons,
    sample_key: `V9_LEARN|${V9_LEARNING_REVISION}|${lastDate}|${train.length}|${evalRows.length}`,
    sample_count: train.length + evalRows.length,
    train_period: {start: train[0].race_date, end: train.at(-1).race_date, races: train.length},
    eval_period: {start: evalRows[0].race_date, end: lastDate, races: evalRows.length},
    span_days: Math.round((Date.parse(lastDate) - Date.parse(races[0].race_date)) / DAY),
    parameter: {
      ...base.parameter,
      model: chosen.candidate.key,
      coefficients: chosen.candidate.coefficients,
      temperature: chosen.candidate.temperature,
      course_prior: prior.map(round),
      prior_strength: PRIOR_STRENGTH,
      feature_keys: Object.keys(chosen.candidate.coefficients),
      selected_on: 'TRAIN_LOGLOSS',
    },
    metrics: {
      train_logloss: round(chosen.metrics.logloss),
      baseline_train_logloss: round(baselineTrain?.logloss ?? null),
      eval_logloss: round(evalMetrics.logloss),
      baseline_eval_logloss: round(baselineEval.logloss),
      logloss_improvement: round(improvement),
      eval_top1: round(evalMetrics.top1),
      baseline_eval_top1: round(baselineEval.top1),
      eval_top2: round(evalMetrics.top2),
      predicted_course_one_share: round(evalMetrics.predicted_course_one_share),
      actual_course_one_share: round(evalMetrics.actual_course_one_share),
      outside_head_missed_by_inside_pick: evalMetrics.outside_head_missed_by_inside_pick,
      outside_head_races: evalMetrics.outside_head_races,
    },
    bands: (() => {
      const counts = {};
      for (const race of evalRows) counts[race.payout_band || 'UNKNOWN'] = (counts[race.payout_band || 'UNKNOWN'] || 0) + 1;
      return Object.entries(counts).map(([band, value]) => ({band, races: value,
        share: Math.round(value / evalRows.length * 1000) / 10}));
    })(),
    diagnostics: {
      high_payout_eval_races: highEval.length,
      high_payout_eval: highMetrics ? {
        races: highMetrics.races, top1: round(highMetrics.top1), logloss: round(highMetrics.logloss),
        actual_course_one_share: round(highMetrics.actual_course_one_share),
        predicted_course_one_share: round(highMetrics.predicted_course_one_share),
      } : null,
      note: '検証期間の実績です。将来の的中率・回収率を保証しません。',
    },
    selection: {candidate: chosen.candidate.key, train_logloss: round(chosen.metrics.logloss),
      candidates: HEAD_COEFFICIENT_CANDIDATES.map(row => ({key: row.key,
        train_logloss: round(evaluate(train, prior, row)?.logloss ?? null)}))},
  };
}