// ② 展開データの攻守集計: 分母は「同じ実進入で勝者の実コース・決まり手を確認できた有効出走数」。
// 勝ち数・敗戦数を分母にしない(10走の具体例で検証する)。欠損・重複・返還は分母に入れない。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkCounters, compactCounters, dayContributions, emptyCounters, mergeDays, normalizeCounters, raceContexts,
} from '../base44/shared/racerLab.js';
import {LAB_METHOD_REVISION, buildLabCourseMethodStats} from '../base44/shared/v8ActualCourseMethod.js';
import {formatRate, methodRow} from '../src/lib/raceMethodStats.js';

const row = (overrides = {}) => ({
  race_date: '2026-12-16', venue_code: '08', race_number: 3,
  registration_number: '1001', boat_number: 1, course: 1, finish_order: 1,
  winning_method: '逃げ', ...overrides,
});
// 1レース = 勝者(実1コース逃げ) + 対象選手。対象選手が勝つレースは決まり手を指定する。
const race = (raceNumber, racer, {won = false, method = null, finish = 3} = {}) => (won
  ? [row({race_number: raceNumber, ...racer, finish_order: 1, winning_method: method})]
  : [row({race_number: raceNumber}), row({race_number: raceNumber, ...racer, finish_order: finish})]);
const ten = (racer, options = {}) => Array.from({length: 10}, (_, index) => race(index + 1, racer,
  typeof options === 'function' ? options(index) : options)).flat();

test('実3コース10走・決まり手全確認・差し1勝/まくり1勝は 10% / 10%(50%にしない)', () => {
  const counters = dayContributions(ten(
    {registration_number: '3003', boat_number: 3, course: 3},
    index => ({won: index < 2, method: index === 0 ? '差し' : 'まくり'}),
  )).get('3003');
  assert.equal(counters.runs, 10);
  assert.deepEqual(counters.course_methods, {3: {SASHI: 1, MAKURI: 1}});
  assert.deepEqual(counters.course_method_known_runs, {3: 10}, '分母は確認できた有効出走数');
  const model = methodRow({
    course: 3, sample: 10, first: 2, method_known: counters.course_method_known_runs['3'],
    wins: {'差し': 1, 'まくり': 1, 'まくり差し': 0}, status: 'READY',
  });
  assert.deepEqual(model.columns.map(column => column.rate), [10, 10, 0]);
  assert.equal(formatRate(model.columns[0].rate), '10.0%');
});

test('実1コース10走・7勝・差され2・まくられ1は 20% / 10%(66.7%/33.3%にしない)', () => {
  const rows = [
    ...Array.from({length: 7}, (_, index) => row({race_number: index + 1, registration_number: '1001', course: 1, finish_order: 1, winning_method: '逃げ'})),
    ...Array.from({length: 2}, (_, index) => [
      row({race_number: index + 8, registration_number: '2002', boat_number: 2, course: 2, finish_order: 1, winning_method: '差し'}),
      row({race_number: index + 8, registration_number: '1001', course: 1, finish_order: 2}),
    ]).flat(),
    row({race_number: 10, registration_number: '3003', boat_number: 3, course: 3, finish_order: 1, winning_method: 'まくり'}),
    row({race_number: 10, registration_number: '1001', course: 1, finish_order: 3}),
  ];
  const counters = dayContributions(rows).get('1001');
  assert.equal(counters.runs, 10);
  assert.equal(counters.wins, 7);
  assert.deepEqual(counters.loss_cause, {SASHI: 2, MAKURI: 1});
  assert.equal(counters.loss_known, 3);
  assert.deepEqual(counters.course_method_known_runs, {1: 10}, '敗戦数(3)ではなく出走数(10)が分母');
  const model = methodRow({
    course: 1, sample: 10, first: 7, method_known: 10,
    losses: {'差し': 2, 'まくり': 1, 'まくり差し': 0}, status: 'READY',
  });
  assert.deepEqual(model.columns.map(column => column.label), ['差され', 'まくられ', 'まくり差され']);
  assert.deepEqual(model.columns.map(column => column.rate), [20, 10, 0]);
});

test('実2コースの逃がしは実1コースの逃げ勝利件数 / 確認済み実2コース出走数', () => {
  const rows = Array.from({length: 10}, (_, index) => [
    ...(index < 6
      ? [row({race_number: index + 1, registration_number: '1001', course: 1, finish_order: 1, winning_method: '逃げ'})]
      : [row({race_number: index + 1, registration_number: '3003', boat_number: 3, course: 3, finish_order: 1, winning_method: 'まくり'})]),
    row({race_number: index + 1, registration_number: '2002', boat_number: 2, course: 2, finish_order: index < 6 ? 3 : 2}),
  ]).flat();
  const counters = dayContributions(rows).get('2002');
  assert.deepEqual(counters.course_method_known_runs, {2: 10});
  assert.equal(counters.escape_known, 10);
  assert.equal(counters.escape_hits, 6);
  const model = methodRow({course: 2, sample: 10, first: 0, method_known: 10, wins: {'差し': 0, 'まくり': 0, 'まくり差し': 0}, escape: {hits: 6, denom: 10}, status: 'READY'});
  assert.equal(model.escape.rate, 60);
});

test('勝者が確定しない・決まり手が不明・返還のレースは分母に入れない', () => {
  const ambiguous = [
    row({registration_number: '1001', finish_order: 1, winning_method: '逃げ'}),
    row({registration_number: '2002', boat_number: 2, course: 2, finish_order: 1, winning_method: '差し'}),
  ];
  assert.equal(raceContexts(ambiguous).get('2026-12-16_08_03'), null);
  const two = dayContributions(ambiguous);
  assert.deepEqual(two.get('2002').course_methods, {}, '1着が2件のレースは勝ちを数えない');
  assert.deepEqual(two.get('2002').course_method_known_runs, {}, '分母にも入れない');
  assert.equal(two.get('1001').loss_known, 0);

  const noMethod = [row({finish_order: 1, winning_method: null}),
    row({registration_number: '2002', boat_number: 2, course: 2, finish_order: 2})];
  assert.equal(raceContexts(noMethod).get('2026-12-16_08_03'), null);
  const unknown = dayContributions(noMethod);
  assert.deepEqual(unknown.get('1001').course_methods, {});
  assert.deepEqual(unknown.get('2002').course_method_known_runs, {});

  const refunded = [row({finish_order: 1, winning_method: '逃げ', finish_status: '返還'}),
    row({registration_number: '2002', boat_number: 2, course: 2, finish_order: 2})];
  assert.equal(raceContexts(refunded).get('2026-12-16_08_03'), null, '返還は勝者として扱わない');
  assert.deepEqual(dayContributions(refunded).get('2002').course_method_known_runs, {});

  const absent = [row({registration_number: '2002', boat_number: 2, course: 2, finish_order: 2, is_absent: true}),
    row({finish_order: 1, winning_method: '逃げ'})];
  assert.deepEqual(dayContributions(absent).get('2002').course_method_known_runs, {}, '欠場は分母に入れない');
});

test('保存(0を落とす)と復元で分母と内訳が保たれる', () => {
  const counters = dayContributions([
    row({registration_number: '2002', boat_number: 2, course: 2, finish_order: 1, winning_method: '差し'}),
    row({registration_number: '1001', boat_number: 1, course: 1, finish_order: 2}),
  ]);
  const compact = compactCounters(counters.get('2002'));
  assert.deepEqual(compact.course_methods, {2: {SASHI: 1}});
  assert.deepEqual(compact.course_method_known_runs, {2: 1});
  assert.equal(compact.loss_known, undefined, '0は保存しない');
  const restored = normalizeCounters(compact);
  assert.deepEqual(restored.course_methods, {2: {SASHI: 1}});
  assert.deepEqual(restored.course_method_known_runs, {2: 1});
  assert.equal(restored.escape_known, 1, '実2コースを走ったので逃がしの母数に入る');
  assert.equal(restored.escape_hits, 0);
  assert.equal(restored.loss_known, 0, '復元で0に戻す');
  assert.equal(restored.runs, 1);
});

test('旧分母(分母キーなし)の日は合算に混ぜない', () => {
  const legacyDay = {runs: 10, wins: 5, course_methods: {3: {SASHI: 1}}, loss_cause: {MAKURI: 2}, loss_known: 2, escape_known: 4, escape_hits: 1};
  const newDay = {runs: 10, wins: 2, course_methods: {3: {SASHI: 1, MAKURI: 1}}, course_method_known_runs: {3: 10}};
  const total = mergeDays({'2026-12-10': legacyDay, '2026-12-11': newDay});
  assert.equal(total.runs, 20);
  assert.deepEqual(total.course_methods, {3: {SASHI: 1, MAKURI: 1}}, '新分母の日だけを合算する');
  assert.deepEqual(total.course_method_known_runs, {3: 10});
  assert.equal(total.loss_known, 0, '旧分母の敗因は未取得として落とす');
  assert.equal(total.escape_known, 0);
});

test('分母を超える内訳は不整合として検出する(率を作らない)', () => {
  const escape = checkCounters({...emptyCounters(), course_method_known_runs: {2: 1}, escape_hits: 2});
  assert.equal(escape.consistent, false);
  assert.ok(escape.reasons.some((text) => text.includes('逃がし')));
  const loss = checkCounters({...emptyCounters(), course_method_known_runs: {1: 1}, loss_known: 2});
  assert.equal(loss.consistent, false);
  assert.ok(loss.reasons.some((text) => text.includes('敗因')));
  const methods = checkCounters({...emptyCounters(), course_method_known_runs: {2: 1}, course_methods: {2: {SASHI: 2}}});
  assert.equal(methods.consistent, false, '分母1に決まり手2件は不整合');
  assert.equal(checkCounters({...emptyCounters(), course_method_known_runs: {2: 3}, course_methods: {2: {SASHI: 1}}, escape_hits: 1}).consistent, true);
  assert.equal(checkCounters(emptyCounters()).consistent, true);
});

const labForecast = (course, overrides = {}) => ({
  id: 'forecast-1', race_key: '2026-12-16_08_03', race_date: '2026-12-16', stage: 'FINAL', generated_at: '2026-12-16T01:00:00.000Z',
  racer_evidence: {boats: [{boat_number: course, registration_number: '3003', selected_course: course, selected_course_basis: 'EXHIBITION_CONFIRMED'}]},
  ...overrides,
});

test('研究室実測は新しい分母(確認済み出走数)で率を作り、旧分母だけの保存値は未取得にする', () => {
  const stat = {
    registration_number: '3003', period_from: '2026-03-10', period_to: '2026-12-14', built_at: '2026-12-15T00:00:00.000Z', revision: 'RACER_LAB_3',
    counters: {course: {'3': {runs: 10, wins: 2}}, course_methods: {3: {SASHI: 1, MAKURI: 1}}, course_method_known_runs: {3: 10}},
  };
  const lab = buildLabCourseMethodStats({forecast: labForecast(3), stats: [stat]});
  assert.equal(lab.revision, LAB_METHOD_REVISION);
  const boat = lab.boats[0];
  assert.equal(boat.method_known, 10, '分母は確認済み出走数');
  assert.equal(boat.known_runs, 10);
  assert.deepEqual(methodRow(boat).columns.map(column => column.rate), [10, 10, 0]);
  assert.equal(boat.includes_target_race, false, '予想日より前の実測は最新参考の印を付けない');
  // 旧分母しか持たない保存値では内訳を作らない(0%と区別して未取得)。
  const legacy = buildLabCourseMethodStats({forecast: labForecast(3),
    stats: [{...stat, revision: 'RACER_LAB_2', counters: {course: {'3': {runs: 10, wins: 2}}, course_methods: {3: {SASHI: 1}}}}]});
  assert.equal(legacy.boats[0].method_known, null);
  assert.deepEqual(methodRow(legacy.boats[0]).columns.map(column => column.rate), [null, null, null]);
  assert.equal(methodRow(legacy.boats[0]).columns[0].reason, '未取得');
});

test('研究室実測が対象レース当日以降を含む場合は最新参考として明示する', () => {
  const stat = {
    registration_number: '3003', period_from: '2026-03-10', period_to: '2026-12-16', built_at: '2026-12-17T00:00:00.000Z',
    counters: {course: {'3': {runs: 10, wins: 2}}, course_methods: {3: {SASHI: 1, MAKURI: 1}}, course_method_known_runs: {3: 10}},
  };
  const boat = buildLabCourseMethodStats({forecast: labForecast(3), stats: [stat]}).boats[0];
  assert.equal(boat.includes_target_race, true);
  assert.equal(methodRow(boat).includesTargetRace, true);
});

test('研究室実測の逃がしも確認済み実2コース出走数を分母にし、母数超過は作らない', () => {
  const stat = {
    registration_number: '2002', period_from: '2026-03-10', period_to: '2026-12-14', built_at: '2026-12-15T00:00:00.000Z',
    counters: {course: {'2': {runs: 10, wins: 1}}, escape_hits: 6, course_method_known_runs: {2: 10}},
  };
  const forecast = {...labForecast(2), racer_evidence: {boats: [{boat_number: 2, registration_number: '2002', selected_course: 2}]}};
  const boat = buildLabCourseMethodStats({forecast, stats: [stat]}).boats[0];
  assert.deepEqual(boat.escape, {hits: 6, denom: 10});
  assert.equal(methodRow(boat).escape.rate, 60);
  const broken = buildLabCourseMethodStats({forecast,
    stats: [{...stat, counters: {...stat.counters, escape_hits: 12}}]}).boats[0];
  assert.equal(broken.escape, null, '母数を超える保存値からは率を作らない');
  assert.equal(methodRow(broken).escape.rate, null);
});