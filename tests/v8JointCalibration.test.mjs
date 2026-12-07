import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// The module is deliberately dependency-free and can be checked without a
// project package.json or changing a Base44 sandbox.
const source = await readFile(new URL('../base44/shared/v8JointCalibration.js', import.meta.url), 'utf8');
const {
  JOINT_CALIBRATION_REVISION, JOINT_MODEL_ID, selectJointCalibrationSamples,
  buildJointCalibration, validateJointCalibration, applyJointCalibration, compareJointIncumbent,
} = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

const REV = 'V8_TRIFECTA_PROB_4_JOINT';
const FEATURE = 'V8_CONTEXT_JOINT_2|STRICT_JOINT_TEST';
const NOW = '2026-11-01T00:00:00.000Z';
const OPT = { now: NOW, stage: 'FINAL', modelRevision: REV };
const VALIDATE = { asOf: NOW, stage: 'FINAL', modelRevision: REV };
const tickets = [];
for (let i = 1; i <= 6; i++) for (let j = 1; j <= 6; j++) for (let k = 1; k <= 6; k++) {
  if (i !== j && i !== k && j !== k) tickets.push([i, j, k].join('-'));
}
const clone = value => structuredClone(value);
const iso = value => new Date(value).toISOString();

function headOf(combinations) {
  return [1, 2, 3, 4, 5, 6].map(boat_number => {
    const probability = combinations.filter(row => Number(row.ticket[0]) === boat_number)
      .reduce((sum, row) => sum + row.probability, 0);
    return { boat_number, probability, marginal: probability };
  });
}

function model() {
  const combinations = tickets.map((ticket, index) => {
    const head = Math.floor(index / 20);
    const headProbability = head === 0 ? .65 : .07;
    const conditionalProbability = index % 20 === 0 ? .55 : .45 / 19;
    return { ticket, probability: headProbability * conditionalProbability };
  });
  return {
    revision: REV, stage: 'FINAL', status: 'READY', source: 'STORED',
    feature_revision: FEATURE,
    head_temperature: 7, role_temperature: 10,
    probability_calibrated: false, calibration: 'UNCALIBRATED',
    combinations, head: headOf(combinations),
  };
}

function fixture(count = 180) {
  return Array.from({ length: count }, (_, index) => {
    const day = Math.floor(index / 15), dayIndex = index % 15;
    const generated = Date.parse('2026-10-01T08:00:00Z') + day * 86400000 + dayIndex * 300000;
    const deadline = generated + 180000, finished = deadline + 180000;
    const raceDate = iso(generated).slice(0, 10);
    const venue = dayIndex < 12 ? '01' : '02', race = String(dayIndex % 12 + 1).padStart(2, '0');
    const raceKey = [raceDate, venue, race].join('_');
    const outcomeIndex = index % 6 * 20 + Math.floor(index / 6) % 20;
    return {
      race_key: raceKey, race_date: raceDate, venue_code: venue, stage: 'FINAL',
      forecast_id: 'forecast-' + index, forecast_key: raceKey + '|FINAL|1',
      forecast_revision: 'V8_FORECAST_13', record_mode: 'LIVE',
      built_at: iso(finished + 7000), research_version_key: 'research-' + index + '-1',
      coverage: { has_result: true },
      snapshot: {
        generated_at: iso(generated), input_as_of: iso(generated - 5000),
        forecast_created_at: iso(generated + 500), deadline: iso(deadline),
        result_finished_at: iso(finished), fetched_at: iso(finished + 5000),
        available_at: iso(finished + 5000),
      },
      result: { trifecta: tickets[outcomeIndex], payout: 1000 },
      probability: model(),
    };
  });
}

function reasonFor(row, options = OPT) {
  const result = selectJointCalibrationSamples([row], options);
  assert.equal(result.accepted_races, 0);
  return Object.keys(result.rejection_counts)[0];
}

function approximately(a, b, tolerance = 1e-12) {
  assert.ok(Math.abs(a - b) <= tolerance, 'expected ' + a + ' ≈ ' + b);
}

const trainingRows = fixture();
const calibrated = buildJointCalibration({ rows: trainingRows, ...OPT });

test('valid LIVE inputs keep 120 outcomes and null legacy LIVE requires original evidence', () => {
  const rows = fixture(2);
  rows[1].record_mode = null;
  const selected = selectJointCalibrationSamples(rows, OPT);
  assert.equal(selected.accepted_races, 2);
  assert.equal(selected.legacy_live_inferred, 1);
  assert.equal(selected.samples[0].vector.length, 120);
  const missingClock = clone(rows[1]);
  delete missingClock.snapshot.forecast_created_at;
  assert.equal(reasonFor(missingClock), 'FORECAST_CREATED_AT_UNKNOWN');
  const derived = clone(rows[0]);
  derived.probability.source = 'DERIVED_FROM_FROZEN_INPUTS';
  assert.equal(reasonFor(derived), 'PROBABILITY_SOURCE_NOT_STORED');
  const replay = clone(rows[0]);
  replay.record_mode = 'REPLAY';
  assert.equal(reasonFor(replay), 'FORECAST_NOT_LIVE');
});

test('source, stage and revision are never relabelled by calibration', () => {
  const row = fixture(1)[0];
  const old = clone(row); old.probability.revision = 'V8_TRIFECTA_PROB_1';
  assert.equal(reasonFor(old), 'MODEL_REVISION_MISMATCH');
  const pre = clone(row); pre.stage = 'PRE';
  assert.equal(reasonFor(pre), 'STAGE_MISMATCH');
  const mislabeled = clone(row); mislabeled.probability.stage = 'PRE';
  assert.equal(reasonFor(mislabeled), 'PROBABILITY_STAGE_MISMATCH');
  const noId = clone(row); noId.forecast_id = null;
  assert.equal(reasonFor(noId), 'STORED_FORECAST_IDENTITY_MISSING');
});

test('V3 forecasts cannot enter V4 calibration even when their stored joint distributions are valid', () => {
  const rows = fixture(4);
  const current = rows[0];
  for (const row of rows.slice(1)) {
    row.probability.revision = 'V8_TRIFECTA_PROB_3_JOINT';
    row.probability.feature_revision = 'V8_CONTEXT_JOINT_1|STRICT_JOINT_TEST';
  }
  const selected = selectJointCalibrationSamples(rows, OPT);
  assert.equal(selected.accepted_races, 1);
  assert.equal(selected.samples[0].forecast_id, current.forecast_id);
  assert.equal(selected.rejection_counts.MODEL_REVISION_MISMATCH, 3);
  assert.equal(selected.feature_revision, FEATURE);
  const oldOnly = buildJointCalibration({ rows: rows.slice(1), ...OPT });
  assert.equal(oldOnly.status, 'INSUFFICIENT_DATA');
  assert.equal(oldOnly.selection.accepted_races, 0);
  assert.equal(oldOnly.parameter, null);
});

test('all relevant clocks are required and must be usable before the cutoffs', () => {
  const row = fixture(1)[0];
  const inputLater = clone(row);
  inputLater.snapshot.input_as_of = iso(Date.parse(row.snapshot.generated_at) + 1);
  assert.equal(reasonFor(inputLater), 'INPUT_FROM_AFTER_FORECAST');
  const savedLate = clone(row);
  savedLate.snapshot.forecast_created_at = iso(Date.parse(row.snapshot.deadline) + 1);
  assert.equal(reasonFor(savedLate), 'FORECAST_NOT_STORED_PREDEADLINE');
  const futureResult = clone(row); futureResult.snapshot.fetched_at = '2026-12-01T00:00:00Z';
  assert.equal(reasonFor(futureResult), 'RESULT_NOT_YET_AVAILABLE');
  const futureBuilt = clone(row); futureBuilt.built_at = '2026-12-01T00:00:00Z';
  assert.equal(reasonFor(futureBuilt), 'RESEARCH_ROW_FROM_FUTURE');
  const clockless = clone(row); clockless.snapshot.generated_at = '2026-10-01T08:00:00';
  assert.equal(reasonFor(clockless), 'FORECAST_GENERATED_AT_UNKNOWN');
  const missingAvailable = clone(row); delete missingAvailable.snapshot.available_at;
  assert.equal(reasonFor(missingAvailable), 'RESULT_AVAILABLE_AT_UNKNOWN');
  const notYetFinished = selectJointCalibrationSamples([row], { ...OPT, now: row.snapshot.generated_at });
  assert.equal(notYetFinished.accepted_races, 0);
  assert.ok(selectJointCalibrationSamples([row], { ...OPT, now: null }).reasons.includes('TRAINING_TIME_UNKNOWN'));
});

test('head-only historical records are insufficient and are never invented into 120 outcomes', () => {
  const rows = fixture();
  rows.forEach(row => { delete row.probability.combinations; });
  const result = buildJointCalibration({ rows, ...OPT });
  assert.equal(result.status, 'INSUFFICIENT_DATA');
  assert.equal(result.selection.accepted_races, 0);
  assert.equal(result.selection.rejection_counts.FULL_JOINT_120_MISSING, rows.length);
  assert.equal(result.parameter, null);
  assert.equal(result.retry_conditions.required_train_samples, 60);
  assert.equal(result.retry_conditions.required_eval_samples, 30);
  assert.equal(result.retry_conditions.required_days, 5);
});

test('malformed probability arrays are rejected independently of saved check fields', () => {
  const row = fixture(1)[0];
  const mutations = [
    [copy => { copy.probability.combinations[0].probability = NaN; }, 'JOINT_PROBABILITY_INVALID'],
    [copy => { copy.probability.combinations[0].probability = -.01; }, 'JOINT_PROBABILITY_INVALID'],
    [copy => { copy.probability.combinations[0].probability = 1.1; }, 'JOINT_PROBABILITY_INVALID'],
    [copy => { copy.probability.combinations[0].ticket = copy.probability.combinations[1].ticket; }, 'DUPLICATE_JOINT_TICKET'],
    [copy => { copy.probability.combinations[0].ticket = '1-1-2'; }, 'ILLEGAL_JOINT_TICKET'],
    [copy => { copy.probability.head[0].probability = .4; }, 'HEAD_JOINT_MARGINAL_MISMATCH'],
    [copy => { copy.probability.head[0].boat_number = 2; }, 'HEAD_BOATS_INVALID'],
  ];
  for (const [mutate, expected] of mutations) {
    const copy = clone(row);
    copy.probability.checks = { probability_sum: 1, head_marginal_max_error: 0 };
    mutate(copy);
    assert.equal(reasonFor(copy), expected);
  }
});

test('zero-probability actual outcomes remain in samples and metrics', () => {
  const rows = fixture();
  const row = rows[0];
  const winning = row.probability.combinations.find(item => item.ticket === row.result.trifecta);
  row.probability.combinations[1].probability += winning.probability;
  winning.probability = 0;
  row.probability.head = headOf(row.probability.combinations);
  const selected = selectJointCalibrationSamples(rows, OPT);
  assert.equal(selected.accepted_races, rows.length);
  assert.equal(selected.samples[0].vector[selected.samples[0].actual_index], 0);
  const result = buildJointCalibration({ rows, ...OPT });
  assert.equal(result.status, 'REJECTED');
  assert.ok(result.reasons.includes('OBSERVED_OUTCOME_HAS_ZERO_MODEL_SUPPORT'));
  assert.equal(result.metrics.train.zero_probability_outcomes, 1);
  assert.ok(Number.isFinite(result.metrics.train.logloss));
});

test('dedup chooses the earliest original forecast and the latest known result correction', () => {
  const first = fixture(1)[0], updatedResult = clone(first), laterForecast = clone(first);
  updatedResult.research_version_key = 'research-0-2';
  updatedResult.snapshot.available_at = iso(Date.parse(first.snapshot.available_at) + 60000);
  updatedResult.snapshot.fetched_at = updatedResult.snapshot.available_at;
  updatedResult.built_at = iso(Date.parse(updatedResult.snapshot.available_at) + 1000);
  updatedResult.result.trifecta = '2-3-4';
  laterForecast.forecast_id = 'later-forecast';
  laterForecast.forecast_key += '|2';
  laterForecast.snapshot.generated_at = iso(Date.parse(first.snapshot.generated_at) + 10000);
  laterForecast.snapshot.forecast_created_at = iso(Date.parse(first.snapshot.forecast_created_at) + 10000);
  const variants = [laterForecast, first, updatedResult];
  const a = selectJointCalibrationSamples(variants, OPT);
  const b = selectJointCalibrationSamples([...variants].reverse(), OPT);
  assert.equal(a.accepted_races, 1);
  assert.equal(a.duplicate_rows, 2);
  assert.equal(a.samples[0].forecast_id, first.forecast_id);
  assert.equal(a.samples[0].actual_ticket, '2-3-4');
  assert.deepEqual(a.samples, b.samples);
});

test('conflicting immutable forecast bodies do not become independent samples', () => {
  const first = fixture(1)[0], altered = clone(first);
  altered.probability.combinations[0].probability -= .01;
  altered.probability.combinations[1].probability += .01;
  altered.probability.head = headOf(altered.probability.combinations);
  const selected = selectJointCalibrationSamples([first, altered], OPT);
  assert.equal(selected.accepted_races, 0);
  assert.equal(selected.rejection_counts.IMMUTABLE_FORECAST_CONFLICT, 2);
});

test('feature and temperature configurations are not mixed across samples', () => {
  const rows = fixture();
  rows.at(-1).probability.feature_revision = 'SCENARIO_PLACEMENT_4';
  const selected = selectJointCalibrationSamples(rows, OPT);
  assert.equal(selected.accepted_races, 1);
  assert.equal(selected.feature_revision, 'SCENARIO_PLACEMENT_4');
  assert.equal(selected.rejection_counts.FEATURE_OR_PARAMETER_COHORT_MISMATCH, rows.length - 1);
  assert.equal(buildJointCalibration({ rows, ...OPT }).status, 'INSUFFICIENT_DATA');
  const noParams = fixture(1)[0]; delete noParams.probability.head_temperature;
  assert.equal(reasonFor(noParams), 'BASE_MODEL_PARAMETERS_MISSING');
});

test('the held-out split uses whole days and both head and conditional parameters', () => {
  assert.equal(calibrated.revision, JOINT_CALIBRATION_REVISION);
  assert.equal(calibrated.model_id, JOINT_MODEL_ID);
  assert.equal(calibrated.scope, 'TRIFECTA_JOINT');
  assert.equal(calibrated.status, 'VALIDATED', JSON.stringify(calibrated.reasons));
  assert.equal(calibrated.train_period.count, 120);
  assert.equal(calibrated.eval_period.count, 60);
  assert.ok(calibrated.train_period.last_race_date < calibrated.eval_period.first_race_date);
  assert.equal(calibrated.observed_days, 12);
  assert.notEqual(calibrated.parameter.head_scale, 1);
  assert.notEqual(calibrated.parameter.conditional_scale, 1);
  assert.ok(calibrated.metrics.eval.logloss < calibrated.metrics.unfitted_eval.logloss);
  assert.ok(calibrated.metrics.eval.brier < calibrated.metrics.unfitted_eval.brier);
  assert.equal(validateJointCalibration(calibrated, VALIDATE).ok, true);
});

test('late training labels are purged before evaluating the next period', () => {
  const rows = fixture();
  rows[0].snapshot.available_at = '2026-10-20T00:00:00Z';
  rows[0].snapshot.fetched_at = rows[0].snapshot.available_at;
  rows[0].built_at = '2026-10-20T00:00:01Z';
  const result = buildJointCalibration({ rows, ...OPT });
  assert.equal(result.selection.purged_train_count, 1);
  assert.equal(result.train_period.count, 119);
  assert.ok(Date.parse(result.train_period.results_available_at) <= Date.parse(result.eval_period.from));
});

test('counts and span alone cannot validate a calibration that regresses on held-out joint metrics', () => {
  const rows = fixture();
  rows.slice(120).forEach(row => { row.result.trifecta = '1-2-3'; });
  const result = buildJointCalibration({ rows, ...OPT });
  assert.equal(result.train_period.count, 120);
  assert.equal(result.eval_period.count, 60);
  assert.equal(result.status, 'REJECTED');
  assert.ok(result.reasons.includes('HELDOUT_JOINT_LOGLOSS_REGRESSION'));
  assert.ok(result.reasons.includes('HELDOUT_JOINT_BRIER_REGRESSION'));
  assert.equal(validateJointCalibration(result, VALIDATE).ok, false);
});

test('missing and mismatched calibration context or head-only scope is rejected', () => {
  assert.equal(validateJointCalibration(calibrated, { ...VALIDATE, asOf: null }).ok, false);
  assert.equal(validateJointCalibration(calibrated, { ...VALIDATE, stage: 'PRE' }).ok, false);
  assert.equal(validateJointCalibration(calibrated, { ...VALIDATE, modelRevision: 'OLDER' }).ok, false);
  const headOnly = clone(calibrated);
  headOnly.scope = 'HEAD'; headOnly.calibration_scope = 'HEAD';
  assert.ok(validateJointCalibration(headOnly, VALIDATE).reasons.includes('CALIBRATION_SCOPE_NOT_TRIFECTA_JOINT'));
  const future = clone(calibrated);
  future.available_at = '2026-12-01T00:00:00Z';
  assert.ok(validateJointCalibration(future, VALIDATE).reasons.includes('CALIBRATION_FROM_FUTURE'));
  const overlapping = clone(calibrated);
  overlapping.train_period.last_race_date = overlapping.eval_period.first_race_date;
  assert.ok(validateJointCalibration(overlapping, VALIDATE).reasons.includes('TRAIN_EVAL_DAYS_OVERLAP_OR_INVALID'));
  const futureLabel = clone(calibrated);
  futureLabel.train_period.results_available_at = futureLabel.eval_period.to;
  assert.ok(validateJointCalibration(futureLabel, VALIDATE).reasons.includes('TRAIN_LABELS_FROM_AFTER_EVALUATION_START'));
});

test('applying joint calibration preserves all 120 outcomes and recomputes head marginals', () => {
  const raw = model(), result = applyJointCalibration(raw, calibrated, VALIDATE), output = result.model;
  assert.equal(result.ok, true);
  assert.deepEqual(result.reasons, []);
  assert.equal(output.probability_calibrated, true);
  assert.equal(output.calibration_scope, 'TRIFECTA_JOINT');
  assert.equal(output.calibration_check.ok, true);
  assert.equal(output.combinations.length, 120);
  assert.equal(new Set(output.combinations.map(row => row.ticket)).size, 120);
  approximately(output.combinations.reduce((sum, row) => sum + row.probability, 0), 1);
  for (const head of output.head) {
    const marginal = output.combinations.filter(row => Number(row.ticket[0]) === head.boat_number)
      .reduce((sum, row) => sum + row.probability, 0);
    approximately(head.probability, marginal);
    approximately(head.marginal, marginal);
  }
  assert.equal(output.base_combinations.length, 120);
  assert.deepEqual(output.base_head, headOf(raw.combinations));
  assert.equal(raw.probability_calibrated, false);
  assert.equal(raw.base_combinations, undefined);
});

test('reapplication and future refresh use raw base probabilities without compounding', () => {
  const first = applyJointCalibration(model(), calibrated, VALIDATE).model;
  const second = applyJointCalibration(first, calibrated, VALIDATE).model;
  assert.deepEqual(second.combinations, first.combinations);
  const rows = fixture();
  rows.forEach(row => { row.probability = applyJointCalibration(row.probability, calibrated, VALIDATE).model; });
  const next = buildJointCalibration({ rows, ...OPT });
  assert.equal(next.status, 'VALIDATED');
  assert.deepEqual(next.parameter, calibrated.parameter);
  assert.equal(next.sample_key, calibrated.sample_key);
  const lostBase = clone(first); delete lostBase.base_combinations; delete lostBase.base_head;
  const selected = selectJointCalibrationSamples([{ ...fixture(1)[0], probability: lostBase }], OPT);
  assert.equal(selected.accepted_races, 0);
  assert.equal(selected.rejection_counts.UNCALIBRATED_BASE_NOT_PRESERVED, 1);
});

test('rejected or mismatched calibration returns raw uncalibrated probabilities', () => {
  const first = applyJointCalibration(model(), calibrated, VALIDATE).model;
  const failed = applyJointCalibration(first, calibrated, { ...VALIDATE, asOf: '2026-10-31T00:00:00Z' });
  assert.equal(failed.ok, false);
  assert.ok(failed.reasons.includes('CALIBRATION_FROM_FUTURE'));
  const fallback = failed.model;
  assert.equal(fallback.probability_calibrated, false);
  assert.equal(fallback.calibration_model, null);
  assert.equal(fallback.calibration_check.ok, false);
  const rawMap = new Map(model().combinations.map(row => [row.ticket, row.probability]));
  for (const item of fallback.combinations) approximately(item.probability, rawMap.get(item.ticket));
  const changed = model(); changed.role_temperature = 12;
  const mismatch = applyJointCalibration(changed, calibrated, VALIDATE).model;
  assert.equal(mismatch.probability_calibrated, false);
  assert.ok(mismatch.calibration_check.reasons.includes('MODEL_FEATURE_OR_PARAMETERS_MISMATCH'));
});

test('V4 calibration never relabels a V3 model or a feature1 distribution as feature2', () => {
  const old = model();
  old.revision = 'V8_TRIFECTA_PROB_3_JOINT';
  old.feature_revision = 'V8_CONTEXT_JOINT_1|STRICT_JOINT_TEST';
  const rejected = applyJointCalibration(old, calibrated, VALIDATE);
  assert.equal(rejected.ok, false);
  assert.ok(rejected.reasons.includes('MODEL_REVISION_MISMATCH'));
  assert.equal(rejected.model.revision, old.revision);
  assert.equal(rejected.model.feature_revision, old.feature_revision);
  assert.equal(rejected.model.probability_calibrated, false);
  const oldFeatures = model();
  oldFeatures.feature_revision = old.feature_revision;
  const featureRejected = applyJointCalibration(oldFeatures, calibrated, VALIDATE);
  assert.equal(featureRejected.ok, false);
  assert.ok(featureRejected.reasons.includes('MODEL_FEATURE_OR_PARAMETERS_MISMATCH'));
  assert.equal(featureRejected.model.feature_revision, oldFeatures.feature_revision);
  assert.equal(featureRejected.model.probability_calibrated, false);
});

test('identical data at a later refresh has the same stable sample and artifact version', () => {
  const later = buildJointCalibration({ rows: [...trainingRows].reverse(), ...OPT, now: '2026-11-01T01:00:00Z' });
  assert.equal(later.status, 'VALIDATED');
  assert.equal(later.sample_key, calibrated.sample_key);
  assert.equal(later.version, calibrated.version);
  assert.notEqual(later.computed_at, calibrated.computed_at);
});

test('learned head correction is bounded, authenticated and can change the winner ranking',()=>{
  const rows=fixture();
  // The source model ranks boat 1 first; consistent observed outcomes favor boat 2.
  for(let i=0;i<rows.length;i++) {
    const h=[.35,.33,.08,.08,.08,.08];
    const combos=tickets.map((ticket,j)=>({ticket,probability:h[Math.floor(j/20)]/20}));
    rows[i].probability={...rows[i].probability,combinations:combos,head:headOf(combos)};
    rows[i].result.trifecta=tickets[(i%5===0?0:20)+(i%20)];
  }
  const learned=buildJointCalibration({rows,...OPT});
  assert.equal(learned.status,'VALIDATED',JSON.stringify(learned.reasons));
  assert.ok(learned.parameter.head_bias?.every(x=>Math.abs(x)<=.4));
  const applied=applyJointCalibration(rows[0].probability,learned,VALIDATE);
  assert.equal(applied.ok,true);
  assert.equal(applied.model.head[0].boat_number,2);
  assert.equal(validateJointCalibration({...learned,parameter:{...learned.parameter,head_bias:[9,0,0,0,0,0]}},VALIDATE).ok,false);
  assert.equal(compareJointIncumbent(learned,learned,rows,NOW).status,'REJECTED');
  const previous={...learned,parameter:{...learned.parameter,head_bias:[0,0,0,0,0,0]}};
  const held=compareJointIncumbent(learned,previous,rows,NOW);
  assert.ok(held.reasons.includes('INCUMBENT_UNSEEN_EVAL_INSUFFICIENT'));
});

test('daily learning ledger accounts for every accepted and used race without merging dates',()=>{
 const record=buildJointCalibration({rows:fixture(),...OPT});
 const days=record.selection.daily_counts;
 assert.equal(days.length,record.observed_days);
 assert.equal(days.reduce((s,d)=>s+d.accepted,0),record.selection.accepted_races);
 assert.equal(days.reduce((s,d)=>s+d.train,0),record.train_period.count);
 assert.equal(days.reduce((s,d)=>s+d.evaluation,0),record.eval_period.count);
 assert.ok(days.every(d=>d.train+d.evaluation<=d.accepted&&!(d.train&&d.evaluation)));
});
