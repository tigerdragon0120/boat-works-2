// Time-series calibration of the head distribution, built only from finished
// races whose research row already existed before the calibration time.
//
// The model fits a single head scale s (p' ∝ p^s) on the older part of the
// series and measures it on the newer part, so the reported metric is an
// out-of-sample number. Nothing is labelled VALIDATED without enough train and
// evaluation samples across enough days; the record then carries the concrete
// shortfall and the retry condition instead.
import {readV8Rows} from './v8Repository.js';
import {buildPlacementProfile,validatePlacementProfile,PLACEMENT_PROFILE_REVISION} from './v8ClassPlacement.js';

export const CALIBRATION_REVISION = 'V8_HEAD_CALIBRATION_1';
export const CALIBRATION_MODEL_ID = 'V8_TRIFECTA_HEAD';
export const PLACEMENT_PROFILE_ENGINE = 'V8_PLACEMENT_PROFILE';
export const MIN_TRAIN_SAMPLES = 60;
export const MIN_EVAL_SAMPLES = 30;
export const MIN_SPAN_DAYS = 5;
export const MAX_LOOKBACK_DAYS = 45;
export const HEAD_SCALE_GRID = [.5, .6, .7, .8, .9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.8, 2];

const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => finite(value) ? Math.round(value * 1000) / 1000 : null;
const time = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const ms = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : value + 'Z');
  return Number.isFinite(ms) ? ms : null;
};
const hash = value => {
  let out = 2166136261;
  for (const char of JSON.stringify(value)) { out ^= char.charCodeAt(0); out = Math.imul(out, 16777619); }
  return (out >>> 0).toString(16).padStart(8, '0');
};
const legalTicket = value => typeof value === 'string' && /^[1-6]-[1-6]-[1-6]$/.test(value)
  && new Set(value.split('-')).size === 3;

/** Research rows -> {head distribution, actual winner} pairs that were already settled. */
export function calibrationSamples(rows = []) {
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const head = row?.probability?.head;
    const trifecta = row?.result?.trifecta;
    if (!Array.isArray(head) || head.length < 3 || !legalTicket(trifecta)) continue;
    const available = row.snapshot?.available_at || row.snapshot?.result_finished_at;
    if (time(available) == null) continue;
    const probabilities = head.map(item => ({ boat_number: Number(item?.boat_number), probability: Number(item?.probability) }))
      .filter(item => Number.isInteger(item.boat_number) && finite(item.probability) && item.probability > 0);
    const winner = Number(trifecta.split('-')[0]);
    if (probabilities.length < 3 || !probabilities.some(item => item.boat_number === winner)) continue;
    out.push({ race_key: row.race_key, race_date: row.race_date, stage: row.stage,
      available_at: available, ms: time(available), head: probabilities, winner });
  }
  return out.sort((a, b) => a.ms - b.ms);
}

function loss(samples, scale) {
  let logloss = 0, brier = 0, hits = 0;
  for (const sample of samples) {
    const scaled = sample.head.map(item => ({ ...item, weight: Math.pow(item.probability, scale) }));
    const total = scaled.reduce((sum, item) => sum + item.weight, 0);
    if (!(total > 0)) return null;
    const probability = new Map(scaled.map(item => [item.boat_number, item.weight / total]));
    const actual = probability.get(sample.winner);
    if (!finite(actual) || actual <= 0) return null;
    logloss += -Math.log(actual);
    for (const [boat, value] of probability) brier += Math.pow(value - (boat === sample.winner ? 1 : 0), 2);
    const best = [...probability.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best && best[0] === sample.winner) hits += 1;
  }
  const n = samples.length;
  return n ? { logloss: round(logloss / n), brier: round(brier / n), top1_rate: round(hits / n * 100), count: n } : null;
}

/** Grid search of the head scale that minimises log loss on the given samples. */
export function fitHeadScale(samples = []) {
  const rows = samples.filter(sample => Array.isArray(sample?.head) && Number.isInteger(sample?.winner));
  if (rows.length < 2) return null;
  let best = null;
  for (const scale of HEAD_SCALE_GRID) {
    const metric = loss(rows, scale);
    if (!metric) continue;
    if (!best || metric.logloss < best.metric.logloss) best = { scale, metric };
  }
  return best;
}

/**
 * Build the calibration record for one stage. `now` is the calibration time:
 * every sample must have been available strictly before it.
 */
export function buildHeadCalibration({ samples = [], now = null, stage = null, modelRevision = null,
  minTrain = MIN_TRAIN_SAMPLES, minEval = MIN_EVAL_SAMPLES, minSpanDays = MIN_SPAN_DAYS } = {}) {
  const asOf = time(now);
  const usable = (Array.isArray(samples) ? samples : []).filter(sample => {
    const at = time(sample?.available_at);
    return at != null && (asOf == null || at < asOf);
  });
  const spanDays = usable.length > 1 ? round((usable.at(-1).ms - usable[0].ms) / 86400000) : 0;
  const evalCount = Math.min(Math.floor(usable.length * .3), usable.length);
  const trainCount = usable.length - evalCount;
  const train = usable.slice(0, trainCount), evaluation = usable.slice(trainCount);
  const reasons = [];
  if (trainCount < minTrain) reasons.push(`TRAIN_SAMPLES_BELOW_MINIMUM:${trainCount}/${minTrain}`);
  if (evalCount < minEval) reasons.push(`EVAL_SAMPLES_BELOW_MINIMUM:${evalCount}/${minEval}`);
  if ((spanDays ?? 0) < minSpanDays) reasons.push(`SPAN_DAYS_BELOW_MINIMUM:${spanDays}/${minSpanDays}`);
  const fit = trainCount ? fitHeadScale(train) : null;
  if (trainCount && !fit) reasons.push('FIT_FAILED');
  const sampleKey = hash(usable.map(sample => [sample.race_key, sample.winner, sample.head]));
  const record = {
    revision: CALIBRATION_REVISION, calibration_key: `${CALIBRATION_MODEL_ID}|${modelRevision}|${stage}`,
    model_id: CALIBRATION_MODEL_ID, model_revision: modelRevision, stage,
    version: reasons.length ? null : `1.${sampleKey.slice(0, 6)}`,
    status: reasons.length ? 'INSUFFICIENT_DATA' : 'VALIDATED',
    reasons,
    parameter: fit ? { head_scale: fit.scale, scale_grid: HEAD_SCALE_GRID, temperature_rule: 'HEAD_TEMPERATURE / head_scale' } : null,
    train_period: { from: train[0]?.available_at || null, to: train.at(-1)?.available_at || null, count: trainCount },
    eval_period: { from: evaluation[0]?.available_at || null, to: evaluation.at(-1)?.available_at || null, count: evalCount },
    metrics: { train: fit ? loss(train, fit.scale) : null, eval: fit ? loss(evaluation, fit.scale) : null,
      unfitted_eval: loss(evaluation, 1) },
    span_days: spanDays, lookback_days: MAX_LOOKBACK_DAYS,
    sample_key: sampleKey, available_at: now, computed_at: now,
    retry_conditions: { required_train_samples: minTrain, have_train_samples: trainCount,
      required_eval_samples: minEval, have_eval_samples: evalCount,
      required_span_days: minSpanDays, have_span_days: spanDays,
      note: '締切前予想と確定結果の両方が揃ったレースが増えると再評価します。' },
  };
  return record;
}

/** A calibration record is usable only if it matches the model, stage and time. */
export function validateCalibration(record, { stage = null, modelRevision = null, asOf = null, minEval = MIN_EVAL_SAMPLES } = {}) {
  const reasons = [];
  if (!record || typeof record !== 'object') return { ok: false, reasons: ['CALIBRATION_MISSING'] };
  if (record.revision !== CALIBRATION_REVISION) reasons.push('CALIBRATION_REVISION_MISMATCH');
  if (record.model_id !== CALIBRATION_MODEL_ID) reasons.push('CALIBRATION_MODEL_ID_MISMATCH');
  if (modelRevision != null && record.model_revision !== modelRevision) reasons.push('CALIBRATION_MODEL_REVISION_MISMATCH');
  if (stage != null && record.stage !== stage) reasons.push('CALIBRATION_STAGE_MISMATCH');
  if (record.status !== 'VALIDATED') reasons.push('CALIBRATION_NOT_VALIDATED');
  if (!finite(record.parameter?.head_scale) || record.parameter.head_scale <= 0) reasons.push('CALIBRATION_PARAMETER_MISSING');
  if (!(Number(record.train_period?.count) >= MIN_TRAIN_SAMPLES)) reasons.push('CALIBRATION_TRAIN_PERIOD_SHORT');
  if (!(Number(record.eval_period?.count) >= minEval)) reasons.push('CALIBRATION_EVAL_PERIOD_SHORT');
  if (!finite(record.metrics?.eval?.logloss)) reasons.push('CALIBRATION_METRIC_MISSING');
  if (!(Number(record.span_days) >= MIN_SPAN_DAYS)) reasons.push('CALIBRATION_SPAN_SHORT');
  const available = time(record.available_at);
  const now = time(asOf);
  if (available == null) reasons.push('CALIBRATION_AVAILABLE_AT_UNKNOWN');
  else if (now != null && available > now) reasons.push('CALIBRATION_FROM_FUTURE');
  if (record.version == null) reasons.push('CALIBRATION_VERSION_MISSING');
  return { ok: reasons.length === 0, reasons, head_scale: reasons.length ? null : record.parameter.head_scale };
}

/** Load the newest saved calibration for a stage and validate it as-of `now`. */
export async function loadCalibration(sr, { stage = null, modelRevision = null, asOf = null } = {}) {
  const rows = await sr.EngineCalibration.filter({ engine: CALIBRATION_MODEL_ID },
    { sort: '-computed_at', limit: 10 });
  const list = Array.isArray(rows) ? rows : rows?.items || [];
  const candidates = list.filter(row => row.model_revision === modelRevision && row.stage === stage);
  const record = candidates[0] || null;
  const check = validateCalibration(record, { stage, modelRevision, asOf });
  return { record, check, considered: list.length, matched: candidates.length };
}

async function saveRecord(sr, payload) {
  const existing = await sr.EngineCalibration.filter({ engine: payload.engine, calibration_key: payload.calibration_key },
    { sort: '-computed_at', limit: 5 });
  const list = Array.isArray(existing) ? existing : existing?.items || [];
  const latest = list[0] || null;
  // Idempotent: the same samples and status are not written twice.
  if (latest && latest.sample_key === payload.sample_key && latest.status === payload.status
    && latest.revision === payload.revision) return { created: false, id: latest.id, status: payload.status };
  const created = await sr.EngineCalibration.create(payload);
  return { created: !!created?.id, id: created?.id || null, status: payload.status };
}

/**
 * Refresh the learned placement profile and the head calibration from the saved
 * research rows. Called by the existing daily research pipeline, not only by an
 * HTTP endpoint, so both are updated without extra data collection.
 */
const LEARNING_CACHE = new Map();

/**
 * Load the learned placement profile and the head calibration that were already
 * available at the forecast time. A profile or model finalised after `asOf` is
 * never used, so a prediction cannot see its own future.
 */
export async function loadLearningInputs(sr, { asOf = null, stage = null, modelRevision = null } = {}) {
  const at = asOf || new Date().toISOString();
  const bucket = `${String(at).slice(0, 13)}|${stage}|${modelRevision}`;
  if (LEARNING_CACHE.has(bucket)) return LEARNING_CACHE.get(bucket);
  const [profileRows, calibrationRows] = await Promise.all([
    sr.EngineCalibration.filter({ engine: PLACEMENT_PROFILE_ENGINE }, { sort: '-computed_at', limit: 3 }),
    sr.EngineCalibration.filter({ engine: CALIBRATION_MODEL_ID }, { sort: '-computed_at', limit: 10 }),
  ]);
  const profiles = (Array.isArray(profileRows) ? profileRows : profileRows?.items || [])
    .map(row => row.profile).filter(Boolean);
  const placementProfile = profiles.find(profile => validatePlacementProfile(profile, { asOf: at }).ok) || null;
  const list = Array.isArray(calibrationRows) ? calibrationRows : calibrationRows?.items || [];
  const calibration = list.find(row => row.model_revision === modelRevision && row.stage === stage) || null;
  const calibrationCheck = validateCalibration(calibration, { stage, modelRevision, asOf: at });
  const value = { placementProfile, calibration, calibrationCheck };
  LEARNING_CACHE.set(bucket, value);
  return value;
}

export async function refreshV8Learning(client, { date = null, days = MAX_LOOKBACK_DAYS, budgetMs = 20000 } = {}) {
  const sr = client.asServiceRole.entities;
  const started = Date.now();
  const budget = started + Math.max(4000, Math.min(30000, Number(budgetMs) || 20000));
  const now = new Date().toISOString();
  const from = new Date(Date.parse(`${date}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
  const rows = await readV8Rows(sr.V8RaceResearch, { race_date: { $gte: from, $lte: date } },
    { budget, maxPages: 30, fields: ['research_key', 'research_version_key', 'race_key', 'race_date', 'venue_code', 'stage',
      'boats', 'coverage', 'snapshot', 'result', 'probability', 'decision'] });
  const profile = buildPlacementProfile({ rows, asOf: now });
  const profileSaved = await saveRecord(sr, {
    engine: PLACEMENT_PROFILE_ENGINE, calibration_key: `${PLACEMENT_PROFILE_ENGINE}|${profile.revision}`,
    revision: profile.revision, status: profile.status, sample_key: hash(profile),
    sample_count: profile.sample_size || 0, computed_at: now, available_at: now,
    lookback_days: days, profile, reasons: profile.reasons || [],
  });
  const calibration = buildHeadCalibration({ samples: calibrationSamples(rows), now, stage: 'FINAL',
    modelRevision: 'V8_TRIFECTA_PROB_2' });
  const calibrationSaved = await saveRecord(sr, { engine: CALIBRATION_MODEL_ID, ...calibration,
    calibration_key: calibration.calibration_key, sample_count: Number(calibration.train_period?.count || 0) + Number(calibration.eval_period?.count || 0) });
  return {
    ok: true, date, rows: rows.length, duration_ms: Date.now() - started,
    profile: { status: profile.status, sample_size: profile.sample_size || 0, saved: profileSaved.created,
      reasons: profile.reasons || [] },
    calibration: { status: calibration.status, version: calibration.version, reasons: calibration.reasons,
      train: calibration.train_period, eval: calibration.eval_period, metrics: calibration.metrics,
      retry_conditions: calibration.retry_conditions, saved: calibrationSaved.created },
  };
}