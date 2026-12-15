import test from 'node:test';
import assert from 'node:assert/strict';
import {buildV9BuySamples, fitV9BuyGate, validateV9BuyGate, evaluateV9BuyGate, scaleSetProbability,
  V9_BUY_GATE_ENGINE, V9_BUY_GATE_REVISION, V9_BUY_SOURCE_POLICY, V9_BUY_SPLIT_RULE, V9_BUY_DEDUP_RULE,
  V9_BUY_VALIDATION_POLICY, V9_BUY_TRANSFORM, V9_BUY_REQUIREMENTS} from '../base44/shared/v9BuyGate.js';

const MODEL = 'V9_ADAPTIVE_RESEARCH_1';
const TICKETS = ['1-2-3', '1-2-4', '1-3-2', '2-1-3', '2-3-1', '3-1-2', '1-4-2', '2-1-4'];

function validGate(overrides = {}) {
  return {
    engine: V9_BUY_GATE_ENGINE, model_id: V9_BUY_GATE_ENGINE, revision: V9_BUY_GATE_REVISION,
    calibration_key: `${V9_BUY_GATE_ENGINE}|${V9_BUY_GATE_REVISION}|FINAL|${MODEL}`,
    model_revision: MODEL, stage: 'FINAL', scope: 'SET_PROBABILITY', calibration_scope: 'SET_PROBABILITY',
    version: 'V9_BUY_GATE_1:1.6:40:20', status: 'VALIDATED',
    parameter: { transform: V9_BUY_TRANSFORM, set_probability_scale: 1.6, recovery_scale: 1, min_recovery: 100,
      min_set_probability: 0.25, deadline_margin_ms: 120000, max_odds_age_ms: 300000 },
    requirements: V9_BUY_REQUIREMENTS, reasons: ['test'],
    metrics: { eval: { logloss: 0.6, brier: 0.2, mean_predicted: 0.28, hit_rate: 0.3 } },
    train_period: { count: 40, days: 4, first_race_date: '2026-12-01', last_race_date: '2026-12-04' },
    eval_period: { count: 20, days: 2, first_race_date: '2026-12-05', last_race_date: '2026-12-06' },
    observed_days: 6, source_policy: V9_BUY_SOURCE_POLICY, split_rule: V9_BUY_SPLIT_RULE,
    dedup_rule: V9_BUY_DEDUP_RULE, validation_policy: V9_BUY_VALIDATION_POLICY,
    sample_key: 'fixture', sample_count: 60,
    computed_at: '2026-12-07T00:00:00.000Z', available_at: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
}

function gateDecision(overrides = {}) {
  return evaluateV9BuyGate({ now: '2026-12-08T03:00:00.000Z', deadline: '2026-12-08T03:10:00.000Z',
    raceStatus: 'scheduled', stage: 'FINAL', exhibitionComplete: true, replay: false, tickets: TICKETS,
    setProbability: 0.45, recovery: 200, quotes: { ok: true, reason: 'COMPLETE' },
    oddsCapturedAt: '2026-12-08T02:58:00.000Z', gate: validGate(), modelRevision: MODEL, ...overrides });
}

test('BUY成立: 校正検証済み・展示確定・オッズ完全・締切余裕あり', () => {
  const result = gateDecision();
  assert.equal(result.status, 'BUY');
  assert.equal(result.probability_calibrated, true);
  assert.equal(result.candidate, null);
  assert.ok(result.calibrated.expected_recovery >= 100);
  assert.ok(result.calibrated.set_probability >= 0.25);
  // 有効期限は「締切60秒前」と「オッズ取得+5分」の早い方。
  assert.equal(result.valid_until, '2026-12-08T03:03:00.000Z');
  assert.equal(result.checks.every(row => row.passed), true);
});

test('BUY不成立: 校正が未検証なら研究用BUY候補としてWATCH', () => {
  const result = gateDecision({gate: null});
  assert.equal(result.status, 'WATCH');
  assert.equal(result.probability_calibrated, false);
  assert.equal(result.candidate, 'BUY_CANDIDATE');
  assert.equal(result.valid_until, null);
  assert.ok(result.reasons.some(row => row.includes('校正が未検証')));
});

test('BUY不成立: 校正後でも期待回収率が基準未満ならWATCH（候補にもしない）', () => {
  const result = gateDecision({recovery: 150});
  assert.equal(result.status, 'WATCH');
  assert.equal(result.candidate, null);
  assert.ok(result.calibrated.expected_recovery < 100);
});

test('BUY不成立: 校正後のセット的中確率が基準未満ならWATCH', () => {
  const result = gateDecision({setProbability: 0.2});
  assert.equal(result.status, 'WATCH');
  assert.equal(result.candidate, null);
  assert.equal(result.checks.find(row => row.key === 'SET_PROBABILITY').passed, false);
});

test('BUY不成立: オッズ欠損は情報待ち（WAIT）', () => {
  const result = gateDecision({quotes: {ok: false, reason: 'INCOMPLETE_ODDS'}});
  assert.equal(result.status, 'WAIT');
  assert.equal(result.candidate, null);
});

test('BUY不成立: 合成オッズ・古いオッズはBUYにしない', () => {
  for (const reason of ['INVALID_ODDS_IDENTITY', 'ODDS_TIME_INVALID']) {
    const result = gateDecision({quotes: {ok: false, reason}});
    assert.notEqual(result.status, 'BUY');
    assert.equal(result.checks.find(row => row.key === 'ODDS').passed, false);
  }
});

test('BUY不成立: 展示が不完全ならWAIT', () => {
  const result = gateDecision({exhibitionComplete: false});
  assert.equal(result.status, 'WAIT');
  assert.notEqual(result.status, 'BUY');
});

test('BUY不成立: 締切2分前を切ったらBUYにしない', () => {
  const result = gateDecision({now: '2026-12-08T03:08:30.000Z'});
  assert.equal(result.status, 'WATCH');
  assert.equal(result.checks.find(row => row.key === 'CUTOFF').passed, false);
});

test('BUY不成立: 締切後・終了レースはBUYにしない', () => {
  assert.notEqual(gateDecision({now: '2026-12-08T03:11:00.000Z'}).status, 'BUY');
  assert.notEqual(gateDecision({raceStatus: 'finished'}).status, 'BUY');
});

test('BUY不成立: 事後再構成(REPLAY)はBUYにしない', () => {
  const result = gateDecision({replay: true});
  assert.equal(result.status, 'WAIT');
});

test('校正レコードの検証: 判定時刻より後に利用可能になった校正は使わない', () => {
  const check = validateV9BuyGate(validGate({available_at: '2026-12-09T00:00:00.000Z'}),
    {asOf: '2026-12-08T03:00:00.000Z', stage: 'FINAL', modelRevision: MODEL});
  assert.equal(check.ok, false);
  assert.ok(check.reasons.includes('BUY_GATE_NOT_AVAILABLE_AT_DECISION'));
});

test('校正レコードの検証: 校正係数1（無校正）は検証済みとして扱わない', () => {
  const check = validateV9BuyGate(validGate({parameter: {...validGate().parameter, set_probability_scale: 1}}),
    {asOf: '2026-12-08T03:00:00.000Z', stage: 'FINAL', modelRevision: MODEL});
  assert.equal(check.ok, false);
  assert.ok(check.reasons.includes('BUY_GATE_PARAMETERS_INVALID'));
});

test('校正レコードの検証: 学習期間と評価期間が重なっていたら不合格', () => {
  const check = validateV9BuyGate(validGate({eval_period: {count: 20, days: 2,
    first_race_date: '2026-12-04', last_race_date: '2026-12-05'}}),
    {asOf: '2026-12-08T03:00:00.000Z', stage: 'FINAL', modelRevision: MODEL});
  assert.equal(check.ok, false);
  assert.ok(check.reasons.includes('BUY_GATE_TRAIN_EVAL_DAYS_OVERLAP_OR_INVALID'));
});

function sample(raceDate, index, {setProbability = 0.45, recovery = 200, hit = 0, tickets = 8} = {}) {
  return { race_key: `${raceDate}_${index}`, race_date: raceDate, generated_at: `${raceDate}T02:00:00.000Z`,
    deadline: `${raceDate}T03:00:00.000Z`, ticket_count: tickets, set_probability: setProbability,
    recovery, hit, payout: hit ? 8000 : 0, realized_recovery: hit ? 8000 / tickets : 0 };
}

test('校正の学習: データ不足はINSUFFICIENT_SAMPLE（BUYを有効化しない）', () => {
  const record = fitV9BuyGate({samples: [sample('2026-12-05', 1), sample('2026-12-06', 1)],
    asOf: '2026-12-07T00:00:00.000Z', modelRevision: MODEL});
  assert.equal(record.status, 'INSUFFICIENT_SAMPLE');
  assert.equal(validateV9BuyGate(record, {asOf: '2026-12-07T01:00:00.000Z', stage: 'FINAL',
    modelRevision: MODEL}).ok, false);
});

test('校正の学習: 学習期間→評価期間の順で分割し、改善を確認できたらVALIDATED', () => {
  const samples = [];
  for (const date of ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']) {
    for (let index = 0; index < 10; index += 1) {
      // 実績的中率30%に対して予想セット的中率45%: 校正で下げる必要がある。
      samples.push(sample(date, index, {hit: index < 3 ? 1 : 0}));
    }
  }
  const record = fitV9BuyGate({samples, asOf: '2026-12-07T00:00:00.000Z', modelRevision: MODEL});
  assert.equal(record.status, 'VALIDATED');
  assert.ok(record.parameter.set_probability_scale > 1);
  assert.equal(record.train_period.days, 4);
  assert.equal(record.eval_period.days, 2);
  assert.ok(record.metrics.improvement >= V9_BUY_REQUIREMENTS.min_logloss_improvement);
  assert.ok(record.comparison.buy.races >= V9_BUY_REQUIREMENTS.min_eval_buy_races);
  assert.ok(record.comparison.candidate.races >= 0);
  assert.equal(validateV9BuyGate(record, {asOf: '2026-12-07T01:00:00.000Z', stage: 'FINAL',
    modelRevision: MODEL}).ok, true);
});

test('校正の学習: 予想と実績が既に一致していれば校正は採用しない（REJECTED）', () => {
  const samples = [];
  for (const date of ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']) {
    for (let index = 0; index < 10; index += 1) {
      samples.push(sample(date, index, {setProbability: 0.3, hit: index < 3 ? 1 : 0}));
    }
  }
  const record = fitV9BuyGate({samples, asOf: '2026-12-07T00:00:00.000Z', modelRevision: MODEL});
  assert.notEqual(record.status, 'VALIDATED');
});

function forecast({ raceId = 'r1', raceDate = '2026-12-01', generatedAt = '2026-12-01T02:00:00.000Z',
  deadline = '2026-12-01T03:00:00.000Z', recordMode = 'LIVE', revision = 'V9_FORECAST_1_ADAPTIVE',
  priceChecked = true, oddsAt = '2026-12-01T01:58:00.000Z' } = {}) {
  return { id: `f_${raceId}_${generatedAt}`, race_id: raceId, race_key: `${raceDate}_${raceId}`,
    race_date: raceDate, stage: 'FINAL', revision, record_mode: recordMode,
    generated_at: generatedAt, deadline, created_date: generatedAt,
    final_selection: { tickets: TICKETS, ticket_count: TICKETS.length, price_checked: priceChecked,
      odds_captured_at: oddsAt, odds: Object.fromEntries(TICKETS.map(ticket => [ticket, 30])),
      ranked_tickets: TICKETS.map((ticket, index) => ({ticket, rank: index + 1, probability: 0.05})) } };
}
const RESULTS = [{ race_id: 'r1', is_finished: true, result_trifecta: '1-2-3', payout: 5000 }];

test('校正サンプル: 締切前LIVE・価格確認済み・確定結果ありだけを使い、レースごとに最初の保存を採る', () => {
  const built = buildV9BuySamples({ forecasts: [
    forecast(),
    forecast({ generatedAt: '2026-12-01T02:30:00.000Z' }),
    forecast({ raceId: 'r2', recordMode: 'REPLAY' }),
    forecast({ raceId: 'r3', generatedAt: '2026-12-01T02:59:30.000Z' }),
    forecast({ raceId: 'r4', priceChecked: false }),
    forecast({ raceId: 'r5' }),
    forecast({ raceId: 'r6', revision: 'V8_FORECAST_1' }),
  ], results: [...RESULTS,
    { race_id: 'r2', is_finished: true, result_trifecta: '1-2-3', payout: 5000 },
    { race_id: 'r3', is_finished: true, result_trifecta: '1-2-3', payout: 5000 },
    { race_id: 'r4', is_finished: true, result_trifecta: '1-2-3', payout: 5000 },
    { race_id: 'r6', is_finished: true, result_trifecta: '1-2-3', payout: 5000 }],
  forecastRevision: 'V9_FORECAST_1_ADAPTIVE' });
  assert.equal(built.samples.length, 1);
  assert.equal(built.samples[0].generated_at, '2026-12-01T02:00:00.000Z');
  assert.equal(built.samples[0].hit, 1);
  assert.equal(built.samples[0].ticket_count, TICKETS.length);
  assert.ok(built.samples[0].set_probability > 0);
  assert.ok(built.rejected.RESULT_MISSING >= 1);
  assert.equal(built.rejected.NOT_LIVE_RECORD, 1);
  assert.equal(built.rejected.PRICE_NOT_CHECKED, 1);
  assert.equal(built.rejected.SAVED_AFTER_CUTOFF, 1);
  assert.equal(built.rejected.REVISION_MISMATCH, 1);
});

test('校正係数: 確率の累乗変換と、期待回収率への同じ比率の適用', () => {
  assert.equal(scaleSetProbability(0.5, 1), 0.5);
  assert.ok(scaleSetProbability(0.5, 1.6) < 0.5);
  assert.ok(scaleSetProbability(0.5, 0.8) > 0.5);
  assert.equal(scaleSetProbability(0, 1.6), null);
  assert.equal(scaleSetProbability(1, 1.6), null);
});