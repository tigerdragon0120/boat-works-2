// 展開データ(第5タブ)の独自集計: 検証済み実進入からの件数と、表示用の率の定義。
import assert from 'node:assert/strict';
import test from 'node:test';
import {ACTUAL_COURSE_METHOD_REVISION, buildActualCourseMethodStats} from '../base44/shared/v8ActualCourseMethod.js';
import {findMethodBlock, formatRate, formatRuns, methodRow, SMALL_SAMPLE_RUNS} from '../src/lib/raceMethodStats.js';

const RACE = {id: 'race-1', race_key: '2026-12-16_08_01', race_date: '2026-12-16', generated_at: '2026-12-16T01:11:12.528Z'};
const AS_OF = '2026-12-16T01:11:09.776Z';
let seq = 0;
const rec = (registration, course, finish, method, winnerCourse, overrides = {}) => {
  seq += 1;
  return {
    evidence_id: `ev-${seq}`, race_id: `race-${seq}`, race_key: `2026-12-01_01_${String(seq % 12 + 1).padStart(2, '0')}`,
    race_date: '2026-12-01', registration_number: registration, boat_number: course,
    actual_course: course, course_verified: true, course_source: 'OFFICIAL_RESULT',
    finish, winner_boat: finish === 1 ? course : 1, winner_course: finish === 1 ? course : winnerCourse,
    winning_method: finish === 1 ? method : null, race_winning_method: method,
    result_finished_at: '2026-12-01T10:00:00.000Z', captured_at: '2026-12-02T00:00:00.000Z',
    available_at: '2026-12-02T00:00:00.000Z',
    ...overrides,
  };
};
const boat = (number, registration, course, records, overrides = {}) => ({
  boat_number: number, registration_number: registration,
  selected_course: course, selected_course_basis: overrides.basis || 'EXHIBITION_CONFIRMED',
  frame_tendencies: {
    registration_number: registration, revision: 'V8_FRAME_TENDENCIES_1', source: 'V8PatternEvidence', status: 'READY',
    as_of: AS_OF, window_start: '2026-11-17', window_end: '2026-12-16', latest_source_at: '2026-12-15T00:00:00.000Z',
    empirical_history: {revision: 'V8_EMPIRICAL_RACER_HISTORY_1', source: 'V8PatternEvidence', status: 'READY', records},
    ...overrides.frame,
  },
  ...overrides.boat,
});

const forecast = () => ({
  ...RACE, id: 'forecast-1', revision: 'V9_FORECAST_1_ADAPTIVE', stage: 'FINAL',
  racer_evidence: {boats: [
    // 1コース: 3走・1勝(逃げ)・差し/まくりで敗戦 → 差され・まくられ・まくり差され
    boat(1, '1111', 1, [
      rec('1111', 1, 1, '逃げ', 1),
      rec('1111', 1, 3, '差し', 2),
      rec('1111', 1, 5, 'まくり', 3),
      // 混ぜてはいけない記録: 別人・同一レース・予想時点より後
      rec('9999', 1, 1, '逃げ', 1),
      rec('1111', 1, 2, '差し', 2, {race_id: RACE.id, race_key: RACE.race_key}),
      rec('1111', 1, 4, 'まくり', 2, {available_at: '2026-12-16T05:00:00.000Z'}),
    ]),
    // 2コース: 4走・0勝。実1コースの逃げ2件、差し1件、決まり手不明1件
    boat(2, '2222', 2, [
      rec('2222', 2, 2, '逃げ', 1),
      rec('2222', 2, 4, '逃げ', 1),
      rec('2222', 2, 3, '差し', 3),
      rec('2222', 2, 6, null, 1),
    ]),
    // 3コース: 2走・1勝(まくり)
    boat(3, '3333', 3, [rec('3333', 3, 1, 'まくり', 3), rec('3333', 3, 2, '差し', 2)]),
    // 4番艇が実5コース(進入変更): 5コースの記録だけを使う
    boat(4, '4444', 5, [
      rec('4444', 5, 1, 'まくり差し', 5, {boat_number: 4}),
      rec('4444', 5, 4, '逃げ', 1, {boat_number: 4}),
      rec('4444', 4, 1, '逃げ', 4, {boat_number: 4}),
    ]),
    // 記録なし
    boat(5, '5555', 6, []),
    // 1走のみ(少数標本) + 検証できない記録は除外
    boat(6, '6666', 6, [rec('6666', 6, 3, '差し', 2), rec('6666', 6, 1, '逃げ', 6, {course_verified: false})]),
  ]},
});

const stats = buildActualCourseMethodStats(forecast());
const row = number => stats.boats.find(item => item.boat_number === number);

test('集計の版と予想時点を保持する', () => {
  assert.equal(stats.revision, ACTUAL_COURSE_METHOD_REVISION);
  assert.equal(stats.forecast_id, 'forecast-1');
  assert.equal(stats.stage, 'FINAL');
  assert.equal(stats.race_key, RACE.race_key);
  assert.equal(stats.generated_at, RACE.generated_at);
});

test('1コースは「その決まり手で敗れた率」を数える(分母は決まり手確認済み)', () => {
  const first = row(1);
  assert.equal(first.course, 1);
  assert.equal(first.sample, 3);
  assert.equal(first.first, 1);
  assert.equal(first.method_known, 3);
  assert.deepEqual(first.losses, {'差し': 1, 'まくり': 1, 'まくり差し': 0});
  assert.equal(first.escape, null, '1コースの逃がしは対象外');
  const model = methodRow(first);
  assert.equal(model.first, 33.3);
  assert.deepEqual(model.columns.map(column => column.label), ['差され', 'まくられ', 'まくり差され']);
  assert.deepEqual(model.columns.map(column => column.rate), [33.3, 33.3, 0], '母数ありの0件は0.0%で返す');
  assert.equal(formatRate(model.columns[2].rate), '0.0%');
});

test('2コースの逃がしは実1コースが逃げで勝った率(勝ったレースだけを分母にしない)', () => {
  const second = row(2);
  assert.equal(second.sample, 4);
  assert.equal(second.first, 0);
  assert.equal(second.method_known, 3);
  assert.deepEqual(second.escape, {hits: 2, denom: 3});
  const model = methodRow(second);
  assert.equal(model.first, 0, '母数がある0件は0');
  assert.equal(model.escape.rate, 66.7);
  assert.deepEqual(model.columns.map(column => column.label), ['差し', 'まくり', 'まくり差し']);
  assert.deepEqual(model.columns.map(column => column.rate), [0, 0, 0]);
});

test('3〜6コースは自分の決まり手の勝率、逃がしは非対象', () => {
  const third = row(3);
  assert.equal(third.sample, 2);
  assert.deepEqual(third.wins, {'差し': 0, 'まくり': 1, 'まくり差し': 0});
  assert.equal(methodRow(third).columns[1].rate, 50);
  for (const number of [1, 3, 4, 5, 6]) assert.equal(row(number).escape, null);
  const nonTarget = methodRow({boat_number: 3, course: 3, sample: 2, method_known: 2, status: 'READY'});
  assert.equal(nonTarget.escape, null);
});

test('進入変更は艇番ではなく参照コースの実績を使う', () => {
  const changed = row(4);
  assert.equal(changed.course, 5, '参照コースは予想が使った進入');
  assert.equal(changed.sample, 2);
  assert.equal(changed.first, 1);
  assert.deepEqual(changed.wins, {'差し': 0, 'まくり': 0, 'まくり差し': 1});
  assert.equal(changed.outward, 2, '艇番より外の進入で走った記録');
  const model = methodRow(changed);
  assert.equal(model.changed, true);
  assert.equal(model.columns[2].rate, 50);
});

test('記録がない・少ない・検証できない記録を区別する', () => {
  assert.equal(row(5).status, 'NO_RECORDS');
  assert.equal(row(5).sample, 0);
  assert.equal(methodRow(row(5)).first, null, '母数0はnull(—)で0%と区別する');
  assert.equal(formatRate(methodRow(row(5)).first), '—');
  assert.equal(formatRuns(0), '—');
  const few = row(6);
  assert.equal(few.sample, 1, '検証できない記録は分母に入れない');
  assert.equal(few.excluded, 1);
  assert.equal(few.status, 'READY');
  const model = methodRow(few);
  assert.equal(model.first, 0, '1走で0勝は0.0%(母数あり)');
  assert.equal(formatRate(model.first), '0.0%');
  assert.equal(model.firstSmall, true, `${SMALL_SAMPLE_RUNS}走未満は参考値`);
  assert.equal(model.columns[0].small, true);
});

test('別人・同一レース・予想時点より後の記録は分母に入れない', () => {
  const first = row(1);
  assert.equal(first.sample, 3);
  assert.equal(first.excluded, 3);
  assert.equal(first.records, 3);
});

test('集計が予想保存時点より後なら使わない', () => {
  const stale = buildActualCourseMethodStats({
    ...forecast(), id: 'forecast-2',
    racer_evidence: {boats: [boat(1, '1111', 1, [rec('1111', 1, 1, '逃げ', 1)], {frame: {as_of: '2026-12-16T02:00:00.000Z'}})]},
  });
  assert.equal(stale.boats[0].status, 'STALE');
  assert.equal(stale.boats[0].reason, 'STALE');
  assert.equal(stale.boats[0].sample, 0);
  assert.equal(methodRow(stale.boats[0]).available, false);
  assert.equal(formatRate(methodRow(stale.boats[0]).first), '—');
});

test('登録番号が一致しない集計は表示しない', () => {
  const mismatch = buildActualCourseMethodStats({
    ...forecast(), id: 'forecast-3',
    racer_evidence: {boats: [boat(1, '1111', 1, [rec('1111', 1, 1, '逃げ', 1)], {frame: {registration_number: '7777'}})]},
  });
  assert.equal(mismatch.boats[0].reason, 'IDENTITY_MISMATCH');
  assert.equal(methodRow(mismatch.boats[0]).available, false);
});

test('参照コースが無い・予想が無い場合は数字を作らない', () => {
  const noCourse = buildActualCourseMethodStats({
    ...forecast(), id: 'forecast-4',
    racer_evidence: {boats: [boat(1, '1111', null, [rec('1111', 1, 1, '逃げ', 1)])]},
  });
  assert.equal(noCourse.boats[0].reason, 'NO_COURSE');
  assert.equal(buildActualCourseMethodStats(null), null);
  assert.equal(buildActualCourseMethodStats({...forecast(), racer_evidence: null}), null);
});

test('表示中の予想IDに属する集計だけを選ぶ(時点の混在を防ぐ)', () => {
  const other = {...stats, forecast_id: 'forecast-other', stage: 'PRE'};
  assert.equal(findMethodBlock([other, stats], 'forecast-1'), stats);
  assert.equal(findMethodBlock([other], 'forecast-1'), null);
  assert.equal(findMethodBlock(null, 'forecast-1'), null);
});