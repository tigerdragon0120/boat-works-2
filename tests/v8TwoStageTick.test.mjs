import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {runTwoStageTick} from '../base44/shared/v8TwoStageTick.js';

// 現行 V8 Two Stage Forecasts の1ティックあたり課金対象ステップ数(呼出2 + switch無料)。
const CURRENT_CHARGED_STEPS_PER_TICK = 2;
const CANDIDATE_CHARGED_STEPS_PER_TICK = 1;

const okPrepare = () => ({ok: true, mode: 'prepare_read_model', dates: ['2026-12-15', '2026-12-16'], reference_rows: 3, forecasts_modified: 0});
const okCapture = () => ({summary: {ok: true, result_status: 'COMPLETE', status_persisted: true, worker_completed: true, next_retry_policy: null}, status: 200});

test('one tick runs both phases in a single invocation (2 charged steps -> 1)', async () => {
  const calls = {prepare: 0, capture: 0};
  const order = [];
  const out = await runTwoStageTick({
    prepare: async () => { calls.prepare++; order.push('prepare'); return okPrepare(); },
    capture: async () => { calls.capture++; order.push('capture'); return okCapture(); },
  });

  assert.deepEqual(order, ['prepare', 'capture']);
  assert.equal(calls.prepare, 1);
  assert.equal(calls.capture, 1);
  assert.equal(out.http_status, 200);
  assert.equal(out.body.ok, true);
  assert.deepEqual(out.body.phases.map((phase) => phase.phase), ['prepare', 'capture']);
  assert.equal(out.body.result_status, 'COMPLETE');
  assert.equal(out.body.status_persisted, true);
  // 1回の呼出で2段階を終えるため、課金対象ステップは 2 -> 1。
  assert.equal(CANDIDATE_CHARGED_STEPS_PER_TICK, 1);
  assert.ok(CANDIDATE_CHARGED_STEPS_PER_TICK < CURRENT_CHARGED_STEPS_PER_TICK);
});

test('unconfirmed references stay fail closed: capture never runs', async () => {
  const cases = [
    // 参照読取の 429/503 は既存実装が DEFERRED に変換する
    {ok: false, mode: 'prepare_read_model', status: 'DEFERRED', reason: 'REFERENCE_READ_RETRY_REQUIRED', forecasts_modified: 0},
    // 先行実行のロック中(競合)
    {ok: false, error: 'CAPTURE_LOCKED'},
    // 参照表の不整合
    {ok: false, error: 'FORECAST_SOURCE_COUNT_MISMATCH'},
  ];
  for (const prepared of cases) {
    let captureCalls = 0;
    const out = await runTwoStageTick({
      prepare: async () => prepared,
      capture: async () => { captureCalls++; return okCapture(); },
    });
    assert.equal(captureCalls, 0, `capture must not run for ${JSON.stringify(prepared)}`);
    assert.equal(out.http_status, 200);
    assert.equal(out.body.ok, false);
    assert.equal(out.body.capture_skipped, true);
    assert.equal(out.body.next_retry_policy, 'NEXT_SCHEDULED_RUN');
    assert.equal(out.body.prepare, prepared);
  }
});

test('a throwing prepare cannot escape or reach the save step', async () => {
  let captureCalls = 0;
  const error = new Error('upstream 503');
  const out = await runTwoStageTick({
    prepare: async () => { throw error; },
    capture: async () => { captureCalls++; return okCapture(); },
  });
  assert.equal(captureCalls, 0);
  assert.equal(out.http_status, 200);
  assert.equal(out.body.ok, false);
  assert.equal(out.body.error, 'PREPARE_THREW');
  assert.equal(out.body.next_retry_policy, 'NEXT_SCHEDULED_RUN');
  assert.match(out.body.message, /upstream 503/);
});

test('capture status is passed through unchanged (deadline save path untouched)', async () => {
  // 締切前の保存が成立した通常応答
  const done = await runTwoStageTick({prepare: async () => okPrepare(), capture: async () => okCapture()});
  assert.equal(done.http_status, 200);

  // ロック中の冪等スキップは現行どおり 200
  const locked = await runTwoStageTick({
    prepare: async () => okPrepare(),
    capture: async () => ({summary: {ok: false, result_status: 'SKIPPED', skipped: 'locked'}, status: 200}),
  });
  assert.equal(locked.http_status, 200);
  assert.equal(locked.body.capture.skipped, 'locked');

  // 保存できなかった場合は現行どおり 503 をそのまま返す
  const failed = await runTwoStageTick({
    prepare: async () => okPrepare(),
    capture: async () => ({summary: {ok: false, result_status: 'PARTIAL', error: 'RATE_LIMITED'}, status: 503}),
  });
  assert.equal(failed.http_status, 503);
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.capture.error, 'RATE_LIMITED');
});

test('a throwing capture fails closed with 503 and next-run retry', async () => {
  const out = await runTwoStageTick({
    prepare: async () => okPrepare(),
    capture: async () => { throw new Error('write failed'); },
  });
  assert.equal(out.http_status, 503);
  assert.equal(out.body.ok, false);
  assert.equal(out.body.error, 'CAPTURE_THREW');
  assert.equal(out.body.next_retry_policy, 'NEXT_SCHEDULED_RUN');
  assert.deepEqual(out.body.phases.map((phase) => phase.phase), ['prepare', 'capture']);
});

test('invalid dependencies are rejected without side effects', async () => {
  const out = await runTwoStageTick({prepare: async () => okPrepare()});
  assert.equal(out.http_status, 500);
  assert.equal(out.body.error, 'INVALID_DEPS');
  assert.equal(out.body.capture_skipped, true);
});

test('candidate stays isolated: no workflow references it, no date/window logic is reimplemented', () => {
  // 既存経路から分離されていること(どのワークフローからも未接続 = 稼働中の処理は変わらない)。
  const workflows = readdirSync('base44/workflows').filter((file) => file.endsWith('.jsonc'));
  for (const file of workflows) {
    const source = readFileSync(`base44/workflows/${file}`, 'utf8');
    assert.equal(source.includes('v8TwoStageTick'), false, `${file} must not reference the candidate yet`);
  }

  // 参照表の検証と締切前保存は既存実装をそのまま呼び、日付・保存窓を再実装しない。
  const entry = readFileSync('base44/functions/v8TwoStageTick/entry.ts', 'utf8');
  assert.ok(entry.includes('prepareForecastReferences(client)'));
  // 現行の scheduled 経路と同じ origin / 保存経路であること（CAPTURE_HTTP は別経路なので不可）。
  assert.ok(entry.includes("runV8LiveGeneration(client,{generation_origin:'SCHEDULED_HTTP'})"));
  assert.equal(entry.includes('runV8LiveCapture'), false);
  assert.ok(entry.includes('liveResponseStatus'));
  assert.ok(entry.includes("user?.role!=='admin'"));
  for (const forbidden of ['deadline', 'captureOpen', 'jstDate', 'exhibition_ready']) {
    assert.equal(entry.includes(forbidden), false, `entry must not reimplement ${forbidden}`);
  }

  const tick = readFileSync('base44/shared/v8TwoStageTick.js', 'utf8');
  for (const forbidden of ['new Date', 'Date.now', 'jstDate', 'deadline']) {
    assert.equal(tick.includes(forbidden), false, `tick must not own ${forbidden}`);
  }
});