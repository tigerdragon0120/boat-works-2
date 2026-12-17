// ② 展開データの攻守集計: 勝者と実進入・決まり手が1件に確定した時だけ数え、
// 欠損・重複・返還は分母に入れない(枠番での代用もしない)。
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkCounters, compactCounters, dayContributions, emptyCounters, normalizeCounters, raceContexts} from '../base44/shared/racerLab.js';

const KEY = '2026-12-16_08_03';
const row = (overrides = {}) => ({
  race_date: '2026-12-16', venue_code: '08', race_number: 3,
  registration_number: '1001', boat_number: 1, course: 1, finish_order: 1,
  winning_method: '逃げ', ...overrides,
});

test('2〜6コースの勝ちは自分の決まり手で数え、1コースは敗因を数える', () => {
  const out = dayContributions([
    row({registration_number: '2002', boat_number: 2, course: 2, finish_order: 1, winning_method: '差し'}),
    row({registration_number: '1001', boat_number: 1, course: 1, finish_order: 2}),
    row({registration_number: '3003', boat_number: 3, course: 2, finish_order: 4, winning_method: null}),
  ]);
  assert.deepEqual(out.get('2002').course_methods, {2: {SASHI: 1}});
  assert.equal(out.get('2002').wins, 1);
  const first = out.get('1001');
  assert.deepEqual(first.loss_cause, {SASHI: 1});
  assert.equal(first.loss_known, 1, '敗因の分母は勝者の決まり手が確認できた敗戦');
  const second = out.get('3003');
  assert.equal(second.escape_known, 1);
  assert.equal(second.escape_hits, 0, '勝者が実1コースの逃げでない限り逃がしに数えない');
});

test('2コース逃がしは勝者が実1コースの逃げの時だけ的中に数える', () => {
  const out = dayContributions([
    row({registration_number: '1001', boat_number: 1, course: 1, finish_order: 1, winning_method: '逃げ'}),
    row({registration_number: '2002', boat_number: 2, course: 2, finish_order: 3}),
  ]);
  assert.equal(out.get('2002').escape_known, 1);
  assert.equal(out.get('2002').escape_hits, 1);
});

test('勝者が確定しない・決まり手が不明・返還のレースは攻守を数えない', () => {
  const ambiguous = [
    row({registration_number: '1001', finish_order: 1, winning_method: '逃げ'}),
    row({registration_number: '2002', boat_number: 2, course: 2, finish_order: 1, winning_method: '差し'}),
  ];
  assert.equal(raceContexts(ambiguous).get(KEY), null);
  const two = dayContributions(ambiguous);
  assert.deepEqual(two.get('2002').course_methods, {}, '1着が2件のレースは勝ちを数えない');
  assert.equal(two.get('1001').loss_known, 0);

  const noMethod = [row({finish_order: 1, winning_method: null}),
    row({registration_number: '2002', boat_number: 2, course: 2, finish_order: 2})];
  assert.equal(raceContexts(noMethod).get(KEY), null);
  const unknown = dayContributions(noMethod);
  assert.deepEqual(unknown.get('1001').course_methods, {});
  assert.equal(unknown.get('2002').escape_known, 0, '決まり手不明は逃がしの分母に入れない');

  const refunded = [row({finish_order: 1, winning_method: '逃げ', finish_status: '返還'}),
    row({registration_number: '2002', boat_number: 2, course: 2, finish_order: 2})];
  assert.equal(raceContexts(refunded).get(KEY), null, '返還は勝者として扱わない');
  assert.equal(dayContributions(refunded).get('2002').escape_known, 0);
});

test('保存(0を落とす)と復元で攻守の内訳と母数が保たれる', () => {
  const counters = dayContributions([
    row({registration_number: '2002', boat_number: 2, course: 2, finish_order: 1, winning_method: '差し'}),
    row({registration_number: '1001', boat_number: 1, course: 1, finish_order: 2}),
  ]);
  const compact = compactCounters(counters.get('2002'));
  assert.deepEqual(compact.course_methods, {2: {SASHI: 1}});
  assert.equal(compact.loss_known, undefined, '0は保存しない');
  const restored = normalizeCounters(compact);
  assert.deepEqual(restored.course_methods, {2: {SASHI: 1}});
  assert.equal(restored.escape_known, 1, '実2コースを走ったので逃がしの母数に入る');
  assert.equal(restored.escape_hits, 0);
  assert.equal(restored.loss_known, 0, '復元で0に戻す');
  assert.equal(restored.runs, 1);
});

test('母数を超える内訳は不整合として検出する(率を作らない)', () => {
  const escape = checkCounters({...emptyCounters(), escape_known: 1, escape_hits: 2});
  assert.equal(escape.consistent, false);
  assert.ok(escape.reasons.some((text) => text.includes('逃がし')));
  const loss = checkCounters({...emptyCounters(), loss_known: 2});
  assert.equal(loss.consistent, false);
  assert.ok(loss.reasons.some((text) => text.includes('敗因')));
  const methods = checkCounters({...emptyCounters(), course_methods: {2: {SASHI: 2}}});
  assert.equal(methods.consistent, false, '勝ち数0のコースに決まり手2件は不整合');
  assert.equal(checkCounters(emptyCounters()).consistent, true);
});