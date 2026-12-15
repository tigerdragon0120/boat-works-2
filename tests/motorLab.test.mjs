// モーター研究室の照合・集計ロジックのテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRaceTime, meetIdentity, buildSlots, detectTimeAnomalies, aggregateMotors, meetSummaryRow, motorKeyOf,
} from '../base44/shared/motorLab.js';

const race = (over = {}) => ({
  id: 'r1', race_key: '2026-12-15_06_01', race_date: '2026-12-15', venue_code: '06', venue_name: '浜名湖',
  race_number: 1, series_name: 'テスト杯', series_start_date: '2026-12-12', status: 'finished', water_temp: 18, ...over,
});
const result = (boats, over = {}) => ({ race_id: 'r1', boats, conditions: { wind_speed: 3, wave_height: 2 }, ...over });
const entry = (boat, over = {}) => ({
  race_id: 'r1', boat_number: boat, registration_number: String(4000 + boat), racer_name: `選手${boat}`,
  player_class: 'B1', motor_number: 10 + boat, motor_2rate: 35.5, motor_3rate: 52.1, exhibition_time: 6.7, ...over,
});
const boatRow = (boat, over = {}) => ({
  boat_number: boat, finish_order: boat, race_time: '1\'49"0', st: 0.1, course: boat, result_status: 'NORMAL', ...over,
});

test('実走タイムを公式表記から秒へ正規化する', () => {
  assert.equal(parseRaceTime('1\'49"4').seconds, 109.4);
  assert.equal(parseRaceTime('1\'49"4').status, 'OK');
  assert.equal(parseRaceTime('1分49秒4').seconds, 109.4);
  assert.equal(parseRaceTime('2\'05"0').seconds, 125);
  assert.equal(parseRaceTime(109.4).seconds, 109.4);
  assert.equal(parseRaceTime('').status, 'MISSING');
  assert.equal(parseRaceTime(null).status, 'MISSING');
  assert.equal(parseRaceTime('転覆').status, 'NO_FINISH');
  assert.equal(parseRaceTime('失格').status, 'NO_FINISH');
  assert.equal(parseRaceTime('0\'39"0').status, 'INVALID');
  assert.equal(parseRaceTime('999').status, 'INVALID');
  assert.equal(parseRaceTime('abc').status, 'INVALID');
});

test('開催は場+開始日+シリーズ名で識別し、シリーズ名だけでは結合しない', () => {
  const a = meetIdentity(race({ venue_code: '06' }));
  const b = meetIdentity(race({ venue_code: '06', race_date: '2026-12-13' }));
  assert.equal(a.meet_key, b.meet_key);
  assert.equal(a.identity, 'VERIFIED');
  assert.notEqual(a.meet_key, meetIdentity(race({ series_name: '別の杯' })).meet_key);
  const noStart = meetIdentity(race({ series_start_date: null }));
  assert.equal(noStart.identity, 'DATE_ONLY');
  assert.notEqual(a.meet_key, noStart.meet_key);
  assert.equal(meetIdentity(race({ series_name: null, series_start_date: null })).identity, 'DATE_ONLY_NO_SERIES');
});

test('出走表と確定結果を艇番・登録番号の整合で結合する', () => {
  const races = [race()];
  const entries = [entry(1), entry(2)];
  const results = [result([boatRow(1), boatRow(2, { race_time: '1\'55"5' })])];
  const { slots, issues, pending } = buildSlots({ races, entries, results });
  assert.equal(slots.length, 2);
  assert.equal(issues.length, 0);
  assert.equal(pending.length, 0);
  assert.equal(slots[0].motor_number, 11);
  assert.equal(slots[0].official_m2, 35.5);
  assert.equal(slots[0].race_time, 109);
  assert.equal(slots[1].race_time, 115.5);
  assert.equal(slots[0].period_key, 'UNCONFIRMED');
});

test('登録番号が結果と食い違う艇は結合しない', () => {
  const races = [race()];
  const entries = [entry(1)];
  const ok = buildSlots({ races, entries, results: [result([boatRow(1, { registration_number: '4001' })])] });
  assert.equal(ok.slots.length, 1);
  assert.equal(ok.slots[0].verification, 'REGISTRATION_ONLY');
  const bad = buildSlots({ races, entries, results: [result([boatRow(1, { registration_number: '9999' })])] });
  assert.equal(bad.slots.length, 0);
  assert.equal(bad.issues.some((i) => i.reason === 'REGISTRATION_MISMATCH'), true);
});

test('結果に登録番号が無い艇は「艇番のみ」の照合として明示する', () => {
  const races = [race()];
  const entries = [entry(1)];
  const { slots } = buildSlots({ races, entries, results: [result([boatRow(1)])] });
  assert.equal(slots.length, 1);
  // 艇番だけで結合した行を登録番号照合済みとは書かない
  assert.equal(slots[0].verification, 'BOAT_ONLY');
  assert.equal(slots[0].verification_missing.includes('RESULT_REGISTRATION'), true);
  assert.equal(slots[0].registration_number, '4001'); // 出走表の値は保持する
  const agg = aggregateMotors({ slots });
  assert.equal(agg.motors[0].stats.verification.boat_only, 1);
  assert.equal(agg.motors[0].stats.verification.level, 'BOAT_ONLY');
});

test('氏名が食い違う艇は結合しない', () => {
  const races = [race()];
  const entries = [entry(1)];
  const { slots, issues } = buildSlots({
    races, entries, results: [result([boatRow(1, { racer_name: '別の選手', registration_number: '4001' })])],
  });
  assert.equal(slots.length, 0);
  assert.equal(issues.some((i) => i.reason === 'NAME_MISMATCH'), true);
});

test('同一レース・艇番の重複は曖昧として除外する', () => {
  const races = [race()];
  const entries = [entry(1)];
  const duplicatedResult = buildSlots({ races, entries, results: [result([boatRow(1), boatRow(1, { finish_order: 2 })])] });
  assert.equal(duplicatedResult.slots.length, 1);
  assert.equal(duplicatedResult.issues.some((i) => i.reason === 'DUPLICATE_AMBIGUOUS'), true);
  const duplicatedEntry = buildSlots({ races, entries: [entry(1), entry(1, { motor_number: 33 })], results: [result([boatRow(1)])] });
  assert.equal(duplicatedEntry.slots.length, 0);
  assert.equal(duplicatedEntry.issues.some((i) => i.reason === 'DUPLICATE_AMBIGUOUS'), true);
});

test('結果の無い艇・モーター番号なし・未確定レースを区別する', () => {
  const races = [race(), race({ id: 'r2', race_key: '2026-12-15_06_02', race_number: 2, status: 'scheduled' })];
  const entries = [entry(1), entry(2, { motor_number: null }), entry(3, { race_id: 'r2' })];
  const results = [result([boatRow(1), boatRow(2), boatRow(3)])];
  const { slots, issues, pending } = buildSlots({ races, entries, results });
  assert.equal(slots.length, 1);
  assert.equal(issues.some((i) => i.reason === 'MOTOR_MISSING'), true);
  assert.equal(issues.some((i) => i.reason === 'ENTRY_MISSING'), true);
  // 未確定レースは欠損として数えない
  assert.equal(pending.includes('2026-12-15_06_02'), true);
  assert.equal(issues.some((i) => i.race_key === '2026-12-15_06_02'), false);
});

test('非完走は着順の分母から外し、タイムも欠損扱いにする', () => {
  const races = [race()];
  const entries = [entry(1), entry(2)];
  const results = [result([boatRow(1, { result_status: 'DISQUALIFIED', race_time: null }), boatRow(2)])];
  const { slots } = buildSlots({ races, entries, results });
  assert.equal(slots[0].no_finish, true);
  assert.equal(slots[0].finish, null);
  assert.equal(slots[0].time_status, 'MISSING');
  assert.equal(slots[1].no_finish, false);
});

test('非完走の艇はタイムが残っていても平均から外す', () => {
  const races = [race()];
  const entries = [entry(1, { motor_number: 20 }), entry(2, { motor_number: 21 })];
  const results = [result([
    boatRow(1, { result_status: 'DISQUALIFIED', race_time: '1\'40"0' }),
    boatRow(2, { race_time: '1\'50"0' }),
  ])];
  const { slots } = buildSlots({ races, entries, results });
  const agg = aggregateMotors({ slots });
  const dq = agg.motors.find((m) => m.motor_number === 20);
  const normal = agg.motors.find((m) => m.motor_number === 21);
  assert.equal(dq.stats.avg_race_time, null);
  assert.equal(dq.stats.race_time_n, 0);
  assert.equal(dq.stats.time_excluded, 1);
  assert.equal(normal.stats.avg_race_time, 110);
});

test('短縮周回の疑いを検出してタイム集計から外す', () => {
  const races = [race(), race({ id: 'r2', race_key: '2026-12-15_06_02', race_number: 2 })];
  const entries = [entry(1, { race_id: 'r1' }), entry(1, { race_id: 'r2' })];
  const results = [
    result([boatRow(1, { race_time: '1\'49"0' })], { race_id: 'r1' }),
    result([boatRow(1, { race_time: '1\'15"0' })], { race_id: 'r2' }),
  ];
  const { slots } = buildSlots({ races, entries, results });
  const { flagged, median } = detectTimeAnomalies(slots);
  assert.equal(median, 109);
  assert.equal(flagged.get('2026-12-15_06_02'), 'SHORT_LAP_SUSPECT');
  assert.equal(flagged.has('2026-12-15_06_01'), false);
  const motor = aggregateMotors({ slots }).motors[0];
  assert.equal(motor.stats.race_time_n, 1);
  assert.equal(motor.stats.time_excluded, 1);
});

test('同一開催内の実測をまとめる（母数2件では残差を出さない）', () => {
  const races = [
    race({ id: 'r1', race_key: '2026-12-15_06_01', race_number: 1 }),
    race({ id: 'r2', race_key: '2026-12-15_06_02', race_number: 2 }),
  ];
  const entries = [
    entry(1, { race_id: 'r1', motor_number: 20 }), entry(2, { race_id: 'r1', motor_number: 21 }),
    entry(1, { race_id: 'r2', motor_number: 20 }), entry(2, { race_id: 'r2', motor_number: 21 }),
  ];
  const results = [
    result([boatRow(1, { finish_order: 1 }), boatRow(2, { finish_order: 2 })], { race_id: 'r1' }),
    result([boatRow(1, { finish_order: 1 }), boatRow(2, { finish_order: 2 })], { race_id: 'r2' }),
  ];
  const { slots } = buildSlots({ races, entries, results });
  const agg = aggregateMotors({ slots });
  const motor20 = agg.motors.find((m) => m.motor_number === 20);
  const motor21 = agg.motors.find((m) => m.motor_number === 21);
  assert.equal(motor20.stats.runs, 2);
  assert.equal(motor20.stats.avg_finish, 1);
  // MIN_REFERENCE=3 の仕様どおり、コース母数2件では期待値を作らない=残差は未算出(null)
  assert.equal(motor20.stats.residual, null);
  assert.equal(motor20.stats.residual_n, 0);
  assert.equal(motor21.stats.avg_finish, 2);
  assert.equal(motor20.identity_level, 'PROVISIONAL_MEET');
  assert.equal(motor20.parts.status, 'NOT_AVAILABLE');
  assert.equal(motor20.evidence.length, 2);
  assert.equal(motor20.official.m2, 35.5);
});

test('コース母数が3件そろえば残差を出す', () => {
  const build = (count) => {
    const races = [];
    const entries = [];
    const results = [];
    for (let index = 1; index <= count; index += 1) {
      const id = `r${index}`;
      races.push(race({ id, race_key: `2026-12-15_06_0${index}`, race_number: index }));
      for (const boat of [1, 2, 3]) entries.push(entry(boat, { race_id: id, motor_number: 20 + boat }));
      results.push(result([1, 2, 3].map((boat) => boatRow(boat, { finish_order: boat })), { race_id: id }));
    }
    return aggregateMotors({ slots: buildSlots({ races, entries, results }).slots });
  };
  const two = build(2);
  assert.equal(two.motors.find((m) => m.motor_number === 21).stats.residual, null);
  const three = build(3);
  const motor21 = three.motors.find((m) => m.motor_number === 21);
  // 1コースの期待着順は(1+1+1)/3=1、実測も1着なので残差0
  assert.equal(motor21.stats.residual_n, 3);
  assert.equal(motor21.stats.residual, 0);
});

test('気象が揃う比較だけ補正前後を出し、欠損は件数で残す', () => {
  const races = [
    race({ id: 'r1', race_key: '2026-12-15_06_01', race_number: 1 }),
    race({ id: 'r2', race_key: '2026-12-15_06_02', race_number: 2 }),
  ];
  const entries = [entry(1, { race_id: 'r1', motor_number: 30 }), entry(1, { race_id: 'r2', motor_number: 30 })];
  const results = [
    result([boatRow(1, { finish_order: 1 })], { race_id: 'r1', conditions: { wind_speed: 2, wave_height: 1 } }),
    result([boatRow(1, { finish_order: 2 })], { race_id: 'r2', conditions: {} }),
  ];
  const { slots } = buildSlots({ races, entries, results });
  const motor = aggregateMotors({ slots }).motors[0];
  assert.equal(motor.stats.runs, 2);
  assert.equal(motor.conditions.measured_runs, 1);
  assert.equal(motor.conditions.missing_runs, 1);
  assert.equal(motor.conditions.raw_avg_finish, 1);
});

test('気象補正は未実施であることを保持する', () => {
  const races = [race()];
  const entries = [entry(1)];
  const results = [result([boatRow(1)], { conditions: { wind_speed: 2, wave_height: 1 } })];
  const motor = aggregateMotors({ slots: buildSlots({ races, entries, results }).slots }).motors[0];
  assert.equal(motor.conditions.weather_correction, 'NOT_APPLIED');
  assert.equal(motor.conditions.lap_count, 'UNCONFIRMED');
  assert.equal(motor.conditions.stabilizer, 'UNCONFIRMED');
  assert.equal('course_corrected_residual' in motor.conditions, true);
  assert.equal('adjusted_residual' in motor.conditions, false);
});

test('欠損の空文字・nullは0にせず未取得として扱う', () => {
  const races = [race()];
  const entries = [entry(1, { exhibition_time: '' }), entry(2, { exhibition_time: 0 })];
  const results = [result([
    boatRow(1, { st: '' }),
    boatRow(2, { st: 0 }),
  ], { conditions: { wind_speed: '', wave_height: null } })];
  const { slots } = buildSlots({ races, entries, results });
  const missing = slots.find((slot) => slot.boat_number === 1);
  const measuredZero = slots.find((slot) => slot.boat_number === 2);
  assert.equal(missing.st, null);
  assert.equal(missing.exhibition_time, null);
  assert.equal(missing.wind_speed, null);
  assert.equal(missing.wave_height, null);
  // 実測の0は0のまま残す
  assert.equal(measuredZero.st, 0);
  assert.equal(measuredZero.exhibition_time, 0);
});

test('水温0は実測ではなく未取得として扱う', () => {
  const races = [race({ water_temp: 0 })];
  const entries = [entry(1)];
  const results = [result([boatRow(1)], { conditions: { wind_speed: 1, wave_height: 1 } })];
  const { slots } = buildSlots({ races, entries, results });
  assert.equal(slots[0].water_temp, null);
});

test('公式2連率の0は未取得として扱う', () => {
  const races = [race()];
  const entries = [entry(1, { motor_2rate: 0, motor_3rate: 0 })];
  const results = [result([boatRow(1)])];
  const { slots } = buildSlots({ races, entries, results });
  assert.equal(slots[0].official_m2, null);
  assert.equal(slots[0].official_m3, null);
});

test('開催行は識別状態・未確定数・結合不可数を保持する', () => {
  const races = [race()];
  const entries = [entry(1)];
  const results = [result([boatRow(1)])];
  const { slots, issues, pending } = buildSlots({ races, entries, results });
  const agg = aggregateMotors({ slots });
  const row = meetSummaryRow({
    venueCode: '06', venueName: '浜名湖', meetKey: '06|2026-12-12|x', meetStart: '2026-12-12',
    identity: 'VERIFIED', seriesName: 'テスト杯', slots, motors: agg.motors, raceDates: ['2026-12-15'],
    issues, pendingCount: pending.length, builtAt: '2026-12-15T00:00:00Z',
  });
  assert.equal(row.meet_row_key, '06|2026-12-12|x');
  assert.equal(row.meet_identity, 'VERIFIED');
  assert.equal(row.identity_level, 'PROVISIONAL_MEET');
  assert.equal(row.pending_races, 0);
  assert.equal(row.issue_count, 0);
  assert.equal(row.motor_count, 1);
});

test('モーターキーは交換期未確認を明示する', () => {
  assert.equal(motorKeyOf('6', null, 12), '06|UNCONFIRMED|12');
  assert.equal(motorKeyOf('06', 'P3', 12), '06|P3|12');
});