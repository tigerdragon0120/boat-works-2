// Pure calibration of the FULL six-boat trifecta distribution. No I/O or SDK.
// Inputs are frozen LIVE predictions with source/clock evidence. Historical
// head-only or retrospectively derived rows are deliberately not trainable.
// Validation measures held-out joint log loss and Brier score; it makes no
// claim about profitability.
export const JOINT_CALIBRATION_REVISION = 'V8_JOINT_CALIBRATION_1';
export const JOINT_MODEL_ID = 'V8_TRIFECTA_JOINT';

const SCOPE = 'TRIFECTA_JOINT';
const TRANSFORM = 'HEAD_AND_WITHIN_HEAD_POWER_1';
const VALIDATION_POLICY = 'HELDOUT_JOINT_LOGLOSS_AND_BRIER_NONREGRESSION_1';
const SOURCE_POLICY = 'STORED_PREDEADLINE_LIVE_1';
const DEDUP_RULE = 'EARLIEST_STORED_FORECAST_PER_RACE_1';
const SPLIT_RULE = 'WHOLE_RACE_DAYS_WITH_LABEL_AVAILABILITY_PURGE_1';
const SCALE_GRID = [.6, .8, 1, 1.25, 1.6];
const EPSILON_FOR_LOG_LOSS = 1e-15;
const DISTRIBUTION_TOLERANCE = 1e-6;
const METRIC_TOLERANCE = 1e-12;
const DAY = 86400000;
const STAGES = new Set(['DAY_BEFORE', 'PRE', 'FINAL']);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const text = value => typeof value === 'string' && value.trim().length ? value.trim() : null;
const legalTicket = value => typeof value === 'string'
  && /^[1-6]-[1-6]-[1-6]$/.test(value) && new Set(value.split('-')).size === 3;
const TICKETS = [];
for (let i = 1; i <= 6; i++) for (let j = 1; j <= 6; j++) for (let k = 1; k <= 6; k++) {
  if (i !== j && i !== k && j !== k) TICKETS.push([i, j, k].join('-'));
}
const TICKET_INDEX = new Map(TICKETS.map((ticket, index) => [ticket, index]));

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

// Clockless timestamps are not silently treated as UTC.
function time(value) {
  if (typeof value !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:0\d|1[0-4]):?[0-5]\d)$/.test(value)
    || !validDate(value.slice(0, 10))) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function hash(value) {
  let out = 14695981039346656037n;
  for (const char of JSON.stringify(value)) {
    out ^= BigInt(char.charCodeAt(0));
    out = BigInt.asUintN(64, out * 1099511628211n);
  }
  return out.toString(16).padStart(16, '0');
}

function headFromVector(vector) {
  const totals = Array(6).fill(0);
  vector.forEach((value, index) => { totals[Math.floor(index / 20)] += value; });
  return totals.map((probability, index) => ({
    boat_number: index + 1, probability, marginal: probability,
  }));
}

function distribution(combinations, head) {
  if (!Array.isArray(combinations) || combinations.length !== 120) return { reason: 'FULL_JOINT_120_MISSING' };
  if (!Array.isArray(head) || head.length !== 6) return { reason: 'HEAD_SIX_MISSING' };
  const vector = Array(120).fill(null), seen = new Set();
  for (const row of combinations) {
    if (!legalTicket(row?.ticket)) return { reason: 'ILLEGAL_JOINT_TICKET' };
    if (seen.has(row.ticket)) return { reason: 'DUPLICATE_JOINT_TICKET' };
    seen.add(row.ticket);
    if (!finite(row.probability) || row.probability < 0 || row.probability > 1) {
      return { reason: 'JOINT_PROBABILITY_INVALID' };
    }
    vector[TICKET_INDEX.get(row.ticket)] = row.probability;
  }
  const sum = vector.reduce((total, value) => total + value, 0);
  if (vector.some(value => value === null) || Math.abs(sum - 1) > DISTRIBUTION_TOLERANCE) {
    return { reason: 'JOINT_SUM_NOT_ONE' };
  }
  const actualHead = headFromVector(vector);
  const headSeen = new Set();
  for (const row of head) {
    if (!Number.isInteger(row?.boat_number) || row.boat_number < 1 || row.boat_number > 6
      || headSeen.has(row.boat_number)) return { reason: 'HEAD_BOATS_INVALID' };
    headSeen.add(row.boat_number);
  }
  for (const row of head) {
    if (!finite(row.probability) || row.probability < 0 || row.probability > 1) {
      return { reason: 'HEAD_PROBABILITY_INVALID' };
    }
    if (Math.abs(row.probability - actualHead[row.boat_number - 1].probability) > DISTRIBUTION_TOLERANCE) {
      return { reason: 'HEAD_JOINT_MARGINAL_MISMATCH' };
    }
  }
  return { vector, head: actualHead, sum };
}

function baseDistribution(model) {
  if (!model || model.status !== 'READY') return { reason: 'PROBABILITY_NOT_READY' };
  const hasBase = model.base_combinations != null || model.base_head != null;
  if (hasBase) return distribution(model.base_combinations, model.base_head);
  if (model.probability_calibrated !== false
    || (model.calibration != null && model.calibration !== 'UNCALIBRATED')
    || model.calibration_model != null) return { reason: 'UNCALIBRATED_BASE_NOT_PRESERVED' };
  return distribution(model.combinations, model.head);
}

function modelConfiguration(model) {
  if (!text(model?.feature_revision)) return { reason: 'FEATURE_REVISION_MISSING' };
  if (!finite(model.head_temperature) || model.head_temperature <= 0
    || !finite(model.role_temperature) || model.role_temperature <= 0) {
    return { reason: 'BASE_MODEL_PARAMETERS_MISSING' };
  }
  const configuration = {
    feature_revision: model.feature_revision,
    head_temperature: model.head_temperature,
    role_temperature: model.role_temperature,
  };
  return { configuration, key: hash(configuration) };
}

function contextReasons({ now, stage, modelRevision }) {
  const reasons = [];
  if (time(now) === null) reasons.push('TRAINING_TIME_UNKNOWN');
  if (!STAGES.has(stage)) reasons.push('STAGE_REQUIRED');
  if (!text(modelRevision)) reasons.push('MODEL_REVISION_REQUIRED');
  return reasons;
}

function selectRow(row, { nowMs, stage, modelRevision }) {
  if (!row || row.stage !== stage) return { reason: 'STAGE_MISMATCH' };
  const model = row.probability;
  if (model?.revision !== modelRevision) return { reason: 'MODEL_REVISION_MISMATCH' };
  if (model.stage != null && model.stage !== stage) return { reason: 'PROBABILITY_STAGE_MISMATCH' };
  if (model.source !== 'STORED') return { reason: 'PROBABILITY_SOURCE_NOT_STORED' };
  if (row.record_mode != null && row.record_mode !== 'LIVE') return { reason: 'FORECAST_NOT_LIVE' };
  if (!text(row.race_key) || !validDate(row.race_date)
    || (/^\d{4}-\d{2}-\d{2}/.test(row.race_key) && row.race_key.slice(0, 10) !== row.race_date)) {
    return { reason: 'RACE_IDENTITY_INVALID' };
  }
  if (!text(row.forecast_id) || !text(row.forecast_key) || !text(row.forecast_revision)) {
    return { reason: 'STORED_FORECAST_IDENTITY_MISSING' };
  }
  if (row.coverage?.has_result !== true || !legalTicket(row.result?.trifecta)) {
    return { reason: 'OFFICIAL_TRIFECTA_UNAVAILABLE' };
  }
  if (row.result?.cancelled === true || row.result?.status === 'CANCELLED') {
    return { reason: 'RACE_CANCELLED' };
  }
  const snapshot = row.snapshot || {};
  const clocks = {
    generated: time(snapshot.generated_at),
    created: time(snapshot.forecast_created_at),
    input: time(snapshot.input_as_of),
    deadline: time(snapshot.deadline),
    resultAvailable: time(snapshot.available_at),
    resultFetched: time(snapshot.fetched_at),
    built: time(row.built_at),
  };
  const names = {
    generated: 'FORECAST_GENERATED_AT_UNKNOWN', created: 'FORECAST_CREATED_AT_UNKNOWN',
    input: 'INPUT_AS_OF_UNKNOWN', deadline: 'DEADLINE_UNKNOWN',
    resultAvailable: 'RESULT_AVAILABLE_AT_UNKNOWN', resultFetched: 'RESULT_FETCHED_AT_UNKNOWN',
    built: 'RESEARCH_BUILT_AT_UNKNOWN',
  };
  for (const [key, value] of Object.entries(clocks)) if (value === null) return { reason: names[key] };
  if (clocks.input > clocks.generated) return { reason: 'INPUT_FROM_AFTER_FORECAST' };
  if (clocks.generated >= clocks.deadline || clocks.created > clocks.deadline) {
    return { reason: 'FORECAST_NOT_STORED_PREDEADLINE' };
  }
  if (clocks.generated > nowMs || clocks.created > nowMs || clocks.deadline > nowMs) {
    return { reason: 'FORECAST_OR_RACE_FROM_FUTURE' };
  }
  const resultKnownAt = Math.max(clocks.resultAvailable, clocks.resultFetched);
  if (resultKnownAt > nowMs) return { reason: 'RESULT_NOT_YET_AVAILABLE' };
  if (resultKnownAt < clocks.deadline) return { reason: 'RESULT_AVAILABLE_BEFORE_DEADLINE' };
  if (clocks.built > nowMs) return { reason: 'RESEARCH_ROW_FROM_FUTURE' };
  const finished = snapshot.result_finished_at == null ? null : time(snapshot.result_finished_at);
  if (snapshot.result_finished_at != null && finished === null) return { reason: 'RESULT_FINISHED_AT_INVALID' };
  if (finished !== null && finished > resultKnownAt) return { reason: 'RESULT_CLOCK_ORDER_INVALID' };
  const raw = baseDistribution(model);
  if (raw.reason) return raw;
  const config = modelConfiguration(model);
  if (config.reason) return config;
  const signature = hash([modelRevision, config.configuration, raw.vector, row.forecast_revision,
    snapshot.generated_at, snapshot.forecast_created_at, snapshot.input_as_of, snapshot.deadline]);
  return { sample: {
    race_key: row.race_key, race_date: row.race_date, stage,
    forecast_id: row.forecast_id, forecast_key: row.forecast_key,
    forecast_revision: row.forecast_revision,
    legacy_live_inferred: row.record_mode == null,
    model_revision: modelRevision, feature_revision: model.feature_revision,
    configuration: config.configuration, configuration_key: config.key,
    generated_at: snapshot.generated_at, forecast_created_at: snapshot.forecast_created_at,
    input_as_of: snapshot.input_as_of, deadline: snapshot.deadline,
    result_available_at: new Date(resultKnownAt).toISOString(),
    built_at: row.built_at, ms: clocks.generated, created_ms: clocks.created,
    result_available_ms: resultKnownAt, built_ms: clocks.built,
    vector: raw.vector, head: raw.head, actual_ticket: row.result.trifecta,
    actual_index: TICKET_INDEX.get(row.result.trifecta), source_signature: signature,
    stable_row_key: String(row.research_version_key || row.research_key || row.id || ''),
  } };
}

const forecastOrder = (a, b) => a.ms - b.ms || a.created_ms - b.created_ms
  || a.forecast_key.localeCompare(b.forecast_key) || a.forecast_id.localeCompare(b.forecast_id);
const chronological = (a, b) => a.race_date.localeCompare(b.race_date)
  || a.ms - b.ms || a.race_key.localeCompare(b.race_key);

/**
 * Exact V8RaceResearch fields are used, rather than guessing source metadata.
 * Null legacy record_mode is allowed only after the same immutable STORED
 * forecast identity and predeadline clocks required of explicit LIVE rows pass.
 * One deterministic original forecast is selected per race. Its latest known
 * result correction may be used; a conflicting frozen prediction is rejected.
 */
export function selectJointCalibrationSamples(rows = [], { now = null, stage = null, modelRevision = null } = {}) {
  const input = Array.isArray(rows) ? rows : [], rejectionCounts = {};
  const reject = (reason, count = 1) => { rejectionCounts[reason] = (rejectionCounts[reason] || 0) + count; };
  const reasons = contextReasons({ now, stage, modelRevision });
  if (reasons.length) return {
    samples: [], total_rows: input.length, accepted_races: 0, rejected_rows: input.length,
    rejection_counts: { INVALID_SELECTION_CONTEXT: input.length }, reasons,
    feature_revision: null, configuration: null, configuration_key: null,
    duplicate_rows: 0, legacy_live_inferred: 0,
  };
  const candidates = [];
  for (const row of input) {
    const result = selectRow(row, { nowMs: time(now), stage, modelRevision });
    if (result.reason) reject(result.reason); else candidates.push(result.sample);
  }
  // Configuration selection is based solely on the newest eligible forecast,
  // never its result or the measured performance of a candidate cohort.
  const latest = [...candidates].sort((a, b) => forecastOrder(b, a)
    || b.configuration_key.localeCompare(a.configuration_key))[0] || null;
  const byRace = new Map();
  for (const sample of candidates) {
    if (sample.configuration_key !== latest?.configuration_key) {
      reject('FEATURE_OR_PARAMETER_COHORT_MISMATCH'); continue;
    }
    const sameRace = byRace.get(sample.race_key) || [];
    sameRace.push(sample); byRace.set(sample.race_key, sameRace);
  }
  const samples = [];
  let duplicateRows = 0;
  for (const raceRows of byRace.values()) {
    raceRows.sort(forecastOrder);
    const chosen = raceRows[0];
    const frozenRows = raceRows.filter(row => row.forecast_id === chosen.forecast_id);
    if (new Set(frozenRows.map(row => row.source_signature)).size !== 1) {
      reject('IMMUTABLE_FORECAST_CONFLICT', raceRows.length); continue;
    }
    frozenRows.sort((a, b) => b.result_available_ms - a.result_available_ms
      || b.built_ms - a.built_ms || b.stable_row_key.localeCompare(a.stable_row_key)
      || a.actual_ticket.localeCompare(b.actual_ticket));
    const latestResultTime = frozenRows[0].result_available_ms;
    if (new Set(frozenRows.filter(row => row.result_available_ms === latestResultTime)
      .map(row => row.actual_ticket)).size > 1) {
      reject('RESULT_VERSION_CONFLICT', raceRows.length); continue;
    }
    samples.push(frozenRows[0]);
    duplicateRows += raceRows.length - 1;
    if (raceRows.length > 1) reject('DUPLICATE_RACE_OR_VERSION', raceRows.length - 1);
  }
  samples.sort(chronological);
  return {
    samples, total_rows: input.length, accepted_races: samples.length,
    rejected_rows: input.length - samples.length, rejection_counts: rejectionCounts, reasons: [],
    feature_revision: latest?.feature_revision || null,
    configuration: latest?.configuration || null,
    configuration_key: latest?.configuration_key || null,
    duplicate_rows: duplicateRows,
    legacy_live_inferred: samples.filter(sample => sample.legacy_live_inferred).length,
  };
}

// P'(head) ∝ P(head)^headScale.
// P'(ordered 2nd/3rd | head) ∝ P(ordered 2nd/3rd | head)^conditionalScale.
// Exact zeroes stay zero; epsilon is used ONLY inside log-loss evaluation.
const validBias=b=>Array.isArray(b)&&b.length===6&&b.every(x=>finite(x)&&Math.abs(x)<=.400000001);
function transform(vector, headScale, conditionalScale, headBias=null) {
  const total = vector.reduce((sum, value) => sum + value, 0);
  const original = vector.map(value => value / total);
  const masses = headFromVector(original).map(row => row.probability);
  const headWeights = masses.map((value,i) => Math.pow(value, headScale)*Math.exp(headBias?.[i]||0));
  const headTotal = headWeights.reduce((sum, value) => sum + value, 0);
  const output = Array(120).fill(0);
  for (let head = 0; head < 6; head++) {
    if (masses[head] === 0) continue;
    const offset = head * 20;
    const weights = original.slice(offset, offset + 20)
      .map(value => Math.pow(value / masses[head], conditionalScale));
    const conditionalTotal = weights.reduce((sum, value) => sum + value, 0);
    weights.forEach((weight, index) => {
      output[offset + index] = headWeights[head] / headTotal * weight / conditionalTotal;
    });
  }
  const outputTotal = output.reduce((sum, value) => sum + value, 0);
  return output.map(value => value / outputTotal);
}

function metric(samples, headScale, conditionalScale, headBias=null) {
  if (!samples.length) return null;
  let logloss = 0, brier = 0, zeroOutcomes = 0, headLoss=0, top1=0, top2=0, top12=0;
  for (const sample of samples) {
    const values = transform(sample.vector, headScale, conditionalScale, headBias);
    const actual = values[sample.actual_index];
    if (!finite(actual)) return null;
    if (actual === 0) zeroOutcomes += 1;
    const winner=Math.floor(sample.actual_index/20);
    const heads=headFromVector(values).sort((a,b)=>b.probability-a.probability||a.boat_number-b.boat_number);
    headLoss-=Math.log(Math.max(EPSILON_FOR_LOG_LOSS,heads.find(h=>h.boat_number===winner+1).probability));
    top1+=Number(heads[0].boat_number===winner+1);top2+=Number(heads.slice(0,2).some(h=>h.boat_number===winner+1));
    const rank=values.reduce((n,p,i)=>n+Number(p>actual||(p===actual&&i<sample.actual_index)),1);
    top12+=Number(rank<=12);
    logloss -= Math.log(Math.max(EPSILON_FOR_LOG_LOSS, actual));
    brier += Math.max(0, values.reduce((sum, value) => sum + value * value, 0) - 2 * actual + 1);
  }
  return {
    scope: SCOPE, count: samples.length, logloss: logloss / samples.length,
    brier: brier / samples.length, zero_probability_outcomes: zeroOutcomes, head_logloss:headLoss/samples.length, head_top1:top1, head_top2:top2, top12_hits:top12,
  };
}

// Learn bounded residual boat-number biases using training outcomes only.
function learnedHeadBias(samples,scale){
  const actual=Array(6).fill(0),expected=Array(6).fill(0);
  for(const row of samples){
    actual[Math.floor(row.actual_index/20)]++;
    const masses=headFromVector(row.vector).map(x=>Math.pow(x.probability,scale)),total=masses.reduce((s,x)=>s+x,0);
    masses.forEach((x,i)=>{expected[i]+=x/total;});
  }
  return actual.map((x,i)=>Math.max(-.4,Math.min(.4,Math.log((x+20)/(expected[i]+20)))));
}
function fit(samples) {
  if (!samples.length) return null;
  let best = null;
  for (const headScale of SCALE_GRID) for (const conditionalScale of SCALE_GRID) {
    const residual=learnedHeadBias(samples,headScale);
    for(const intensity of [0,.5,1]){
      const headBias=intensity===0?null:residual.map(x=>x*intensity);
      const result = metric(samples, headScale, conditionalScale,headBias);
      if (!result) continue;
      const distance = Math.abs(Math.log(headScale)) + Math.abs(Math.log(conditionalScale))+intensity*.1;
      if (!best || result.logloss < best.metric.logloss - 1e-12
        || (Math.abs(result.logloss - best.metric.logloss) <= 1e-12 && distance < best.distance)) {
        best = { head_scale: headScale, conditional_scale: conditionalScale,head_bias:headBias, metric: result, distance };
      }
    }
  }
  return best;
}

function period(samples) {
  if (!samples.length) return { from: null, to: null, first_race_date: null,
    last_race_date: null, count: 0, days: 0, results_available_at: null };
  const ordered = [...samples].sort(chronological);
  return {
    from: new Date(Math.min(...samples.map(row => row.ms))).toISOString(),
    to: new Date(Math.max(...samples.map(row => row.ms))).toISOString(),
    first_race_date: ordered[0].race_date, last_race_date: ordered.at(-1).race_date,
    count: samples.length, days: new Set(samples.map(row => row.race_date)).size,
    results_available_at: new Date(Math.max(...samples.map(row => row.result_available_ms))).toISOString(),
  };
}

function daySplit(samples, minTrain, minEval) {
  const days = [...new Set(samples.map(row => row.race_date))].sort();
  let best = null;
  for (let split = 1; split < days.length; split++) {
    const evaluation = samples.filter(row => row.race_date >= days[split]);
    const firstEvaluation = Math.min(...evaluation.map(row => row.ms));
    const before = samples.filter(row => row.race_date < days[split]);
    const train = before.filter(row => row.result_available_ms <= firstEvaluation);
    const missing = Math.max(0, minTrain - train.length) + Math.max(0, minEval - evaluation.length);
    const distance = Math.abs(evaluation.length - samples.length * .3);
    const candidate = { train, evaluation, purged_train_count: before.length - train.length, missing, distance };
    if (!best || missing < best.missing || (missing === best.missing && distance < best.distance)) best = candidate;
  }
  return best || { train: [], evaluation: [], purged_train_count: 0 };
}

function metricValid(value, count) {
  return value?.scope === SCOPE && value.count === count
    && finite(value.logloss) && value.logloss >= 0
    && finite(value.brier) && value.brier >= 0 && value.brier <= 2 + METRIC_TOLERANCE
    && Number.isInteger(value.zero_probability_outcomes)
    && value.zero_probability_outcomes >= 0 && value.zero_probability_outcomes <= count;
}

function evaluationReasons(metrics, trainCount, evalCount, bias=null) {
  const reasons = [];
  if (!metricValid(metrics?.train, trainCount) || !metricValid(metrics?.unfitted_train, trainCount)
    || !metricValid(metrics?.eval, evalCount) || !metricValid(metrics?.unfitted_eval, evalCount)) {
    return ['JOINT_METRICS_MISSING_OR_INVALID'];
  }
  if (metrics.eval.logloss > metrics.unfitted_eval.logloss + METRIC_TOLERANCE) reasons.push('HELDOUT_JOINT_LOGLOSS_REGRESSION');
  if (metrics.eval.brier > metrics.unfitted_eval.brier + METRIC_TOLERANCE) reasons.push('HELDOUT_JOINT_BRIER_REGRESSION');
  if(bias!==null||metrics.eval?.head_logloss!==undefined){
    const m=metrics.eval,b=metrics.unfitted_eval;
    if(![m,b].every(x=>finite(x.head_logloss)&&x.head_logloss>=0&&['head_top1','head_top2','top12_hits'].every(k=>Number.isInteger(x[k])&&x[k]>=0&&x[k]<=evalCount)))reasons.push('HELDOUT_HEAD_METRICS_INVALID');
    else {
      if(m.head_logloss>b.head_logloss+METRIC_TOLERANCE)reasons.push('HELDOUT_HEAD_LOGLOSS_REGRESSION');
      if(m.head_top1<b.head_top1||m.head_top2<b.head_top2||m.top12_hits<b.top12_hits)reasons.push('HELDOUT_HEAD_OR_TOP12_REGRESSION');
    }
  }
  // A power transform cannot repair absent support. Keep these races in the
  // metrics, but do not certify their impossible-outcome distribution for EV.
  if (metrics.train.zero_probability_outcomes > 0 || metrics.eval.zero_probability_outcomes > 0) {
    reasons.push('OBSERVED_OUTCOME_HAS_ZERO_MODEL_SUPPORT');
  }
  return reasons;
}

function versionFor(record) {
  return '1.' + hash({
    revision: record.revision, model_id: record.model_id, model_revision: record.model_revision,
    stage: record.stage, feature_revision: record.feature_revision,
    configuration_key: record.configuration_key, sample_key: record.sample_key,
    parameter: record.parameter, requirements: record.requirements,
    train_period: record.train_period, eval_period: record.eval_period,
    metrics: record.metrics, validation_policy: record.validation_policy,
  });
}

export function buildJointCalibration({ rows = [], now = null, stage = null, modelRevision = null,
  minTrain = 60, minEval = 30, minDays = 5 } = {}) {
  const requirements = { min_train_samples: minTrain, min_eval_samples: minEval, min_days: minDays };
  const selection = selectJointCalibrationSamples(rows, { now, stage, modelRevision });
  const reasons = [...selection.reasons];
  if (![minTrain, minEval, minDays].every(value => Number.isInteger(value) && value >= 1)) reasons.push('REQUIREMENTS_INVALID');
  const split = daySplit(selection.samples, minTrain, minEval);
  const { train, evaluation } = split;
  const used = [...train, ...evaluation].sort(chronological);
  const observedDays = new Set(used.map(sample => sample.race_date)).size;
  const spanDays = used.length ? Math.round((Date.parse(used.at(-1).race_date) - Date.parse(used[0].race_date)) / DAY) + 1 : 0;
  if (train.length < minTrain) reasons.push('TRAIN_SAMPLES_BELOW_MINIMUM');
  if (evaluation.length < minEval) reasons.push('EVAL_SAMPLES_BELOW_MINIMUM');
  if (observedDays < minDays) reasons.push('OBSERVED_DAYS_BELOW_MINIMUM');
  if (selection.samples.length && !used.length) reasons.push('DAY_SEPARATED_SPLIT_UNAVAILABLE');
  const fitted = fit(train);
  if (train.length && !fitted) reasons.push('JOINT_FIT_FAILED');
  const metrics = {
    train: fitted?.metric || null,
    eval: fitted ? metric(evaluation, fitted.head_scale, fitted.conditional_scale,fitted.head_bias) : null,
    unfitted_train: metric(train, 1, 1), unfitted_eval: metric(evaluation, 1, 1),
  };
  const qualityReasons = fitted && evaluation.length ? evaluationReasons(metrics, train.length, evaluation.length,fitted.head_bias) : [];
  const insufficient = reasons.length > 0;
  reasons.push(...qualityReasons);
  const sampleKey = hash(used.map(sample => [
    sample.race_key, sample.forecast_id, sample.forecast_key, sample.forecast_revision,
    sample.generated_at, sample.actual_ticket, sample.source_signature,
  ]));
  const record = {
    revision: JOINT_CALIBRATION_REVISION, model_id: JOINT_MODEL_ID,
    scope: SCOPE, calibration_scope: SCOPE, model_revision: modelRevision, stage,
    feature_revision: selection.feature_revision,
    configuration: selection.configuration, configuration_key: selection.configuration_key,
    calibration_key: [JOINT_MODEL_ID, modelRevision, stage, selection.feature_revision, selection.configuration_key].join('|'),
    status: insufficient ? 'INSUFFICIENT_DATA' : qualityReasons.length ? 'REJECTED' : 'VALIDATED',
    reasons: [...new Set(reasons)], version: null, sample_key: sampleKey,
    parameter: fitted ? { head_scale: fitted.head_scale, conditional_scale: fitted.conditional_scale,
      transform: TRANSFORM, conditional_scope: 'ORDERED_SECOND_THIRD_GIVEN_HEAD', scale_grid: [...SCALE_GRID], ...(fitted.head_bias?{head_bias:fitted.head_bias}: {}) } : null,
    requirements, observed_days: observedDays, span_days: spanDays,
    train_period: period(train), eval_period: period(evaluation), metrics,
    available_at: now, computed_at: now,
    validation_policy: VALIDATION_POLICY, source_policy: SOURCE_POLICY, dedup_rule: DEDUP_RULE,
    split_rule: SPLIT_RULE, epsilon_for_logloss: EPSILON_FOR_LOG_LOSS,
    selection: {
      total_rows: selection.total_rows, accepted_races: selection.accepted_races,
      rejected_rows: selection.rejected_rows, rejection_counts: selection.rejection_counts,
      duplicate_rows: selection.duplicate_rows, legacy_live_inferred: selection.legacy_live_inferred,
      purged_train_count: split.purged_train_count,
      daily_counts: [...new Set(selection.samples.map(sample=>sample.race_date))].sort().map(date=>({
        race_date:date,accepted:selection.samples.filter(sample=>sample.race_date===date).length,
        train:train.filter(sample=>sample.race_date===date).length,
        evaluation:evaluation.filter(sample=>sample.race_date===date).length,
      })),
    },
    retry_conditions: {
      required_train_samples: minTrain, have_train_samples: train.length,
      required_eval_samples: minEval, have_eval_samples: evaluation.length,
      required_days: minDays, have_days: observedDays,
      required_source: 'LIVE_STORED_FULL_120_WITH_PREDEADLINE_CLOCKS',
    },
    note: '全120通りの時系列校正です。未使用期間の対数損失・Brierを比較し、利益を保証する指標にはしません。',
  };
  if (record.status === 'VALIDATED') record.version = versionFor(record);
  return record;
}

export function validateJointCalibration(record, { asOf = null, stage = null, modelRevision = null } = {}) {
  const reasons = [], nowMs = time(asOf);
  if (nowMs === null) reasons.push('DECISION_TIME_UNKNOWN');
  if (!STAGES.has(stage)) reasons.push('STAGE_REQUIRED');
  if (!text(modelRevision)) reasons.push('MODEL_REVISION_REQUIRED');
  if (!record || typeof record !== 'object') return { ok: false, reasons: [...reasons, 'JOINT_CALIBRATION_MISSING'], parameter: null };
  if (record.revision !== JOINT_CALIBRATION_REVISION) reasons.push('JOINT_CALIBRATION_REVISION_MISMATCH');
  if (record.model_id !== JOINT_MODEL_ID) reasons.push('JOINT_CALIBRATION_MODEL_ID_MISMATCH');
  if (record.scope !== SCOPE || record.calibration_scope !== SCOPE) reasons.push('CALIBRATION_SCOPE_NOT_TRIFECTA_JOINT');
  if (record.model_revision !== modelRevision) reasons.push('PROBABILITY_MODEL_REVISION_MISMATCH');
  if (record.stage !== stage) reasons.push('CALIBRATION_STAGE_MISMATCH');
  if (record.status !== 'VALIDATED') reasons.push('JOINT_CALIBRATION_NOT_VALIDATED');
  if (!text(record.feature_revision)) reasons.push('FEATURE_REVISION_MISSING');
  const config = modelConfiguration({ ...record.configuration, feature_revision: record.feature_revision });
  if (config.reason || record.configuration_key !== config.key) reasons.push('MODEL_CONFIGURATION_INVALID');
  if (record.calibration_key !== [JOINT_MODEL_ID, modelRevision, stage, record.feature_revision, record.configuration_key].join('|')) {
    reasons.push('CALIBRATION_IDENTITY_MISMATCH');
  }
  const parameter = record.parameter;
  if (!parameter || parameter.transform !== TRANSFORM
    || parameter.conditional_scope !== 'ORDERED_SECOND_THIRD_GIVEN_HEAD'
    || !SCALE_GRID.includes(parameter.head_scale) || !SCALE_GRID.includes(parameter.conditional_scale) || (parameter.head_bias!=null&&!validBias(parameter.head_bias))) {
    reasons.push('JOINT_CALIBRATION_PARAMETERS_INVALID');
  }
  if (record.validation_policy !== VALIDATION_POLICY || record.source_policy !== SOURCE_POLICY
    || record.dedup_rule !== DEDUP_RULE || record.split_rule !== SPLIT_RULE) reasons.push('CALIBRATION_POLICY_MISMATCH');
  const req = record.requirements || {};
  if (![req.min_train_samples, req.min_eval_samples, req.min_days].every(value => Number.isInteger(value) && value >= 1)) {
    reasons.push('REQUIREMENTS_INVALID');
  }
  const train = record.train_period || {}, evaluation = record.eval_period || {};
  if (!Number.isInteger(train.count) || train.count < req.min_train_samples) reasons.push('TRAIN_SAMPLES_BELOW_MINIMUM');
  if (!Number.isInteger(evaluation.count) || evaluation.count < req.min_eval_samples) reasons.push('EVAL_SAMPLES_BELOW_MINIMUM');
  if (!Number.isInteger(train.days) || train.days < 1 || train.days > train.count
    || !Number.isInteger(evaluation.days) || evaluation.days < 1 || evaluation.days > evaluation.count
    || record.observed_days !== train.days + evaluation.days || record.observed_days < req.min_days) {
    reasons.push('OBSERVED_DAYS_INVALID');
  }
  const dates = [train.first_race_date, train.last_race_date, evaluation.first_race_date, evaluation.last_race_date];
  if (!dates.every(validDate) || !(dates[0] <= dates[1] && dates[1] < dates[2] && dates[2] <= dates[3])) {
    reasons.push('TRAIN_EVAL_DAYS_OVERLAP_OR_INVALID');
  } else {
    const expectedSpan = Math.round((Date.parse(dates[3]) - Date.parse(dates[0])) / DAY) + 1;
    if (record.span_days !== expectedSpan || expectedSpan < record.observed_days) reasons.push('CALIBRATION_SPAN_INVALID');
  }
  const clock = {
    trainFrom: time(train.from), trainTo: time(train.to), evalFrom: time(evaluation.from), evalTo: time(evaluation.to),
    trainResults: time(train.results_available_at), evalResults: time(evaluation.results_available_at),
    computed: time(record.computed_at), available: time(record.available_at),
  };
  if (Object.values(clock).some(value => value === null)) reasons.push('CALIBRATION_PERIOD_OR_AVAILABILITY_UNKNOWN');
  else {
    if (!(clock.trainFrom <= clock.trainTo && clock.trainTo < clock.evalFrom
      && clock.evalFrom <= clock.evalTo && clock.evalTo <= clock.computed)) reasons.push('CALIBRATION_PERIOD_ORDER_INVALID');
    if (clock.trainResults < clock.trainTo || clock.evalResults < clock.evalTo) reasons.push('RESULT_AVAILABILITY_BEFORE_FORECAST');
    if (clock.trainResults > clock.evalFrom) reasons.push('TRAIN_LABELS_FROM_AFTER_EVALUATION_START');
    if (clock.evalResults > clock.computed || clock.computed > clock.available) reasons.push('CALIBRATION_AVAILABILITY_ORDER_INVALID');
    if (nowMs !== null && clock.available > nowMs) reasons.push('CALIBRATION_FROM_FUTURE');
  }
  reasons.push(...evaluationReasons(record.metrics, train.count, evaluation.count,record.parameter?.head_bias??null));
  if (!text(record.sample_key) || record.version !== versionFor(record)) reasons.push('CALIBRATION_VERSION_MISMATCH');
  return { ok: reasons.length === 0, reasons: [...new Set(reasons)],
    scope: SCOPE, parameter: reasons.length ? null : { ...record.parameter } };
}

function modelOutput(model, vector, base, extras) {
  const combinations = TICKETS.map((ticket, index) => ({ ticket, probability: vector[index] }))
    .sort((a, b) => b.probability - a.probability || a.ticket.localeCompare(b.ticket));
  const head = headFromVector(vector).map(row=>({...model.head?.find(h=>h.boat_number===row.boat_number),...row})).sort((a, b) => b.probability - a.probability || a.boat_number - b.boat_number);
  const top6 = combinations.slice(0, 6).map(row => row.ticket), top12 = combinations.slice(0, 12).map(row => row.ticket);
  const recorded = Array.isArray(model.agreement?.recorded_top6) ? model.agreement.recorded_top6 : [];
  return {
    ...model, status: 'READY', combinations, head, top: combinations[0], top6, top12,
    base_combinations: TICKETS.map((ticket, index) => ({ ticket, probability: base.vector[index] })),
    base_head: base.head.map(row => ({ ...row })),
    checks: { combination_count: 120, expected_combinations: 120,
      probability_sum: vector.reduce((sum, value) => sum + value, 0), head_marginal_max_error: 0 },
    ...(model.agreement ? { agreement: { ...model.agreement, distribution_top6: top6,
      overlap6: recorded.filter(ticket => top6.includes(ticket)).length } } : {}),
    ...extras,
  };
}

/**
 * Always transform the preserved RAW joint distribution, never a previously
 * calibrated one. An unusable record returns the raw distribution with an
 * explicit failed check; it cannot leave a previous "calibrated" flag behind.
 */
function applyModel(model, record, { asOf = null, stage = null, modelRevision = null } = {}) {
  const check = validateJointCalibration(record, { asOf, stage, modelRevision });
  const reasons = [...check.reasons], base = baseDistribution(model);
  if (model?.revision !== modelRevision) reasons.push('MODEL_REVISION_MISMATCH');
  if (model?.stage !== stage) reasons.push('MODEL_STAGE_MISMATCH');
  const config = modelConfiguration(model);
  if (config.reason) reasons.push(config.reason);
  else if (record?.configuration_key !== config.key || record?.feature_revision !== model.feature_revision) {
    reasons.push('MODEL_FEATURE_OR_PARAMETERS_MISMATCH');
  }
  if (base.reason) reasons.push(base.reason);
  const calibrationCheck = { ...check, ok: reasons.length === 0, reasons: [...new Set(reasons)],
    parameter: reasons.length ? null : check.parameter };
  if (base.reason) return { ...(model || {}), status: 'UNAVAILABLE', probability_calibrated: false,
    calibration: 'UNCALIBRATED_BASE_UNAVAILABLE', calibration_scope: null, calibration_model: null,
    calibration_check: calibrationCheck };
  if (reasons.length) return modelOutput(model, base.vector, base, {
    probability_calibrated: false, calibration: 'UNCALIBRATED', calibration_scope: null,
    calibration_model: null, calibration_check: calibrationCheck,
  });
  const vector = transform(base.vector, record.parameter.head_scale, record.parameter.conditional_scale,record.parameter.head_bias??null);
  return modelOutput(model, vector, base, {
    probability_calibrated: true, calibration: 'CALIBRATED_MODEL_APPLIED', calibration_scope: SCOPE,
    score_type: 'CALIBRATED_TRIFECTA_JOINT_PROBABILITY',
    calibration_model: {
      model_id: record.model_id, revision: record.revision, model_revision: record.model_revision,
      stage: record.stage, scope: SCOPE, feature_revision: record.feature_revision,
      version: record.version, calibration_key: record.calibration_key, available_at: record.available_at,
      parameter: { head_scale: record.parameter.head_scale, conditional_scale: record.parameter.conditional_scale, ...(record.parameter.head_bias?{head_bias:[...record.parameter.head_bias]}:{}) },
    },
    calibration_check: calibrationCheck,
  });
}

/** Both branches expose their reasons; the rejected model is an uncalibrated base. */
export function applyJointCalibration(model, record, options = {}) {
  const output = applyModel(model, record, options);
  return {
    ok: output.calibration_check?.ok === true,
    model: output,
    reasons: output.calibration_check?.reasons || ['CALIBRATION_CHECK_UNAVAILABLE'],
  };
}

// Compare a new candidate with the incumbent only on days neither model used
// for fitting or incumbent selection. Keep the incumbent on an inconclusive test.
export function compareJointIncumbent(candidate,incumbent,rows,now){
  if(candidate?.status!=='VALIDATED'||!incumbent)return candidate;
  const reject=reason=>({...candidate,status:'REJECTED',version:null,reasons:[...(candidate.reasons||[]),reason]});
  if(JSON.stringify(candidate.parameter)===JSON.stringify(incumbent.parameter))return reject('INCUMBENT_PARAMETERS_UNCHANGED');
  const selected=selectJointCalibrationSamples(rows,{now,stage:candidate.stage,modelRevision:candidate.model_revision});
  const start=candidate.eval_period?.first_race_date,end=candidate.eval_period?.last_race_date,priorEnd=incumbent.eval_period?.last_race_date;
  const unseen=selected.samples.filter(r=>r.race_date>=start&&r.race_date<=end&&r.race_date>priorEnd);
  if(unseen.length<Math.max(30,candidate.requirements.min_eval_samples))return reject('INCUMBENT_UNSEEN_EVAL_INSUFFICIENT');
  const score=p=>metric(unseen,p.head_scale,p.conditional_scale,p.head_bias??null);
  const a=score(candidate.parameter),b=score(incumbent.parameter);
  if(!a||!b||a.logloss>b.logloss+METRIC_TOLERANCE||a.brier>b.brier+METRIC_TOLERANCE||a.head_logloss>b.head_logloss+METRIC_TOLERANCE||a.head_top1<b.head_top1||a.head_top2<b.head_top2||a.top12_hits<b.top12_hits)return reject('INCUMBENT_UNSEEN_EVAL_REGRESSION');
  if(!(a.logloss<b.logloss-METRIC_TOLERANCE||a.head_logloss<b.head_logloss-METRIC_TOLERANCE||a.top12_hits>b.top12_hits||a.head_top1>b.head_top1))return reject('INCUMBENT_UNSEEN_EVAL_NO_IMPROVEMENT');
  return candidate;
}


// Shadow only: calculate a qualified but day-insufficient candidate on new
// LIVE inputs. Never mark it calibrated, return a production distribution,
// or relax validateJointCalibration / expected-value gates.
export function buildJointShadow(model,record,{asOf,stage,modelRevision}={}){
  if(record?.status!=='INSUFFICIENT_DATA'||record.version!=null||
    JSON.stringify(record.reasons)!=='["OBSERVED_DAYS_BELOW_MINIMUM"]'||
    !record.id||!record.sample_key||record.requirements?.min_days!==5||
    record.requirements?.min_train_samples<60||record.requirements?.min_eval_samples<30||
    !Number.isInteger(record.observed_days)||record.observed_days<3||record.observed_days>=5)return null;
  const allowed=new Set(['JOINT_CALIBRATION_NOT_VALIDATED','OBSERVED_DAYS_INVALID','CALIBRATION_VERSION_MISMATCH']);
  const check=validateJointCalibration(record,{asOf,stage,modelRevision});
  if(check.ok||check.reasons.some(reason=>!allowed.has(reason)))return null;
  const stored=time(typeof record.created_date==='string'&&!/(?:Z|[+-]\d{2}:?\d{2})$/.test(record.created_date)?record.created_date+'Z':record.created_date),available=time(record.available_at),now=time(asOf);
  if(stored===null||available===null||now===null||stored>now||available>now)return null;
  if(!['PRE','FINAL'].includes(stage)||model?.stage!==stage||model.revision!==modelRevision||
    model.probability_calibrated!==false||model.feature_revision!==record.feature_revision||
    modelConfiguration(model).key!==record.configuration_key)return null;
  const base=baseDistribution(model);if(base.reason)return null;
  const vector=transform(base.vector,record.parameter.head_scale,record.parameter.conditional_scale,record.parameter.head_bias??null);
  if(!vector||vector.some(v=>!finite(v)||v<0)||Math.abs(vector.reduce((a,b)=>a+b,0)-1)>DISTRIBUTION_TOLERANCE)return null;
  const order=v=>TICKETS.map((ticket,i)=>({ticket,p:v[i]})).sort((a,b)=>b.p-a.p||a.ticket.localeCompare(b.ticket)).slice(0,12).map(r=>r.ticket);
  const heads=v=>headFromVector(v).sort((a,b)=>b.probability-a.probability||a.boat_number-b.boat_number).map(r=>({boat_number:r.boat_number,probability:r.probability}));
  return {revision:'V8_JOINT_SHADOW_1',status:'SHADOW_ONLY',candidate_id:record.id,sample_key:record.sample_key,
    candidate_available_at:record.available_at,candidate_created_at:record.created_date,generated_at:asOf,stage,
    evaluation_last_date:record.eval_period.last_race_date,observed_days:record.observed_days,
    current_head:heads(base.vector),candidate_head:heads(vector),current_top12:order(base.vector),candidate_top12:order(vector)};
}
