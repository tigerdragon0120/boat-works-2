// モーター研究室の完了台帳・実処理キュー・冪等性の限定テスト。
// 実関数(motorLabAggregate)をハンドラとして実行し、日別台帳(MotorLabDay)と制御行で判定する。
//  - 空の当日(レース0件)は「確定非開催」としてだけ完了にする
//  - 途中失敗・読取失敗・スキップ・NO_SAMPLE・重複拒否は完了にしない
//  - 未処理開催は次回の実行で再開し、日単位で完了する
//  - 未確認では削除しない / 重複行を作らない
//  - plan はロックも書込みもしない
//  - 予想用の校正・activation・保存済み予想に書き込まない
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import * as motorLab from '../base44/shared/motorLab.js';
import * as meetResearch from '../base44/shared/meetResearch.js';

const TODAY = '2026-12-17';
const YESTERDAY = '2026-12-16';
const DAY_BEFORE = '2026-12-15';

const source = readFileSync(new URL('../base44/functions/motorLabAggregate/entry.ts', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?[ \t]*$/gm, '');
const executable = stripTypeScriptTypes(source).replace('export default async function', 'return async function');
const factory = new Function(
  'createClientFromRequest', 'readV8Rows', 'jstDate', 'acquireLock', 'releaseLock',
  'MOTOR_LAB_REVISION', 'buildSlots', 'aggregateMotors', 'meetSummaryRow', 'meetIdentity',
  'motorDayHash', 'motorDayOutcome', 'stableHash32', 'shift', 'clamp', 'sanitizeDates',
  'readByRaceIds', 'RATE_HINT', 'MEET_RESEARCH_REVISION', 'buildResearchRows', 'researchCoverage',
  executable,
);

const shift = (date, days) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const sanitizeDates = (input) => (Array.isArray(input)
  ? [...new Set(input.filter((d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort() : []);
const clamp = (min, max, value) => Math.max(min, Math.min(max, value));

const matchValue = (rowValue, condition) => {
  if (condition && typeof condition === 'object' && !Array.isArray(condition)) {
    if ('$in' in condition) return condition.$in.map(String).includes(String(rowValue));
    if ('$gte' in condition && String(rowValue) < String(condition.$gte)) return false;
    if ('$lte' in condition && String(rowValue) > String(condition.$lte)) return false;
    if ('$ne' in condition) return String(rowValue) !== String(condition.$ne);
    return true;
  }
  return String(rowValue ?? '') === String(condition ?? '');
};
const matches = (row, query) => Object.entries(query || {}).every(([key, value]) => matchValue(row[key], value));

function makeDb(seed = {}, options = {}) {
  const state = {failWhen: options.failWhen || (() => false)};
  let seq = 0;
  const tables = new Map(Object.entries(seed).map(([name, rows]) => [name, rows.map((row) => ({...row}))]));
  const writes = [];
  const deletes = [];
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const entity = (name) => ({
    async filter(query = {}, opts = {}) {
      if (state.failWhen(name, query)) throw new Error('INCOMPLETE_READ:page_read_failed_or_timed_out');
      const rows = table(name).filter((row) => matches(row, query));
      const limit = opts.limit || 200;
      const offset = opts.cursor ? Number(opts.cursor) : 0;
      const page = rows.slice(offset, offset + limit);
      const more = offset + limit < rows.length;
      return {items: structuredClone(page), has_more: more, next_cursor: more ? String(offset + limit) : null};
    },
    async create(data) {
      const row = {id: `${name}-${++seq}`, ...data};
      table(name).push(row);
      writes.push({name, kind: 'create', id: row.id});
      return structuredClone(row);
    },
    async update(id, data) {
      const row = table(name).find((item) => item.id === id);
      if (!row) return null;
      Object.assign(row, data);
      writes.push({name, kind: 'update', id});
      return structuredClone(row);
    },
    async bulkCreate(rows) {
      const created = rows.map((data) => ({id: `${name}-${++seq}`, ...data}));
      created.forEach((row) => table(name).push(row));
      writes.push({name, kind: 'bulkCreate', rows: created.length});
      return structuredClone(created);
    },
    async bulkUpdate(rows) {
      for (const {id, ...data} of rows) {
        const row = table(name).find((item) => item.id === id);
        if (row) Object.assign(row, data);
      }
      writes.push({name, kind: 'bulkUpdate', rows: rows.length});
      return structuredClone(rows);
    },
    async deleteMany(query = {}) {
      const before = table(name).length;
      const keep = table(name).filter((row) => !matches(row, query));
      tables.set(name, keep);
      deletes.push({name, query, removed: before - keep.length});
      return {deleted: before - keep.length};
    },
  });
  const sr = new Proxy({}, {get: (_t, name) => (typeof name === 'string' ? entity(name) : undefined)});
  return {sr, table, writes, deletes, state};
}

async function readRows(entity, query, options = {}) {
  if (!entity || typeof entity.filter !== 'function') throw new Error('INCOMPLETE_READ:page_read_failed_or_timed_out');
  const rows = [];
  let cursor = null;
  const pages = Math.max(1, options.maxPages || 5);
  for (let page = 0; page < pages; page += 1) {
    const result = await entity.filter(query, {limit: 200, ...(cursor ? {cursor} : {})});
    rows.push(...(result?.items || []));
    cursor = result?.next_cursor || null;
    if (!cursor) break;
  }
  return rows;
}
async function readByRaceIds(entity, ids, fields, budget, maxPages) {
  const rows = [];
  for (let i = 0; i < ids.length; i += 100) {
    rows.push(...await readRows(entity, {race_id: {$in: ids.slice(i, i + 100)}}, {maxPages}));
  }
  return rows;
}

async function run(body, seed = {}, options = {}) {
  const db = options.db || makeDb(seed, options);
  if (options.failWhen) db.state.failWhen = options.failWhen;
  const client = {auth: {me: async () => ({role: 'admin'})}, asServiceRole: {entities: db.sr}};
  const handler = factory(
    () => client, readRows, () => TODAY, async () => { db.locks = (db.locks || 0) + 1; return {id: 'lock'}; }, async () => {},
    motorLab.MOTOR_LAB_REVISION, motorLab.buildSlots, motorLab.aggregateMotors, motorLab.meetSummaryRow,
    motorLab.meetIdentity, motorLab.motorDayHash, motorLab.motorDayOutcome, motorLab.stableHash32,
    shift, clamp, sanitizeDates, readByRaceIds, /429|rate.?limit|too many/i,
    meetResearch.MEET_RESEARCH_REVISION, meetResearch.buildResearchRows, meetResearch.researchCoverage,
  );
  const response = await handler(new Request('https://test.invalid/motorLab', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  }));
  return {body: await response.json(), status: response.status, db};
}

const race = (date, venue, number, series = 'テスト杯', start = date) => ({
  id: `r-${date}-${venue}-${number}`, race_key: `${date}_${venue}_${String(number).padStart(2, '0')}`,
  race_date: date, venue_code: venue, venue_name: `場${venue}`, race_number: number,
  series_name: series, series_start_date: start, series_end_date: null, status: 'finished', water_temp: 18,
});
const entry = (row, boat) => ({
  id: `e-${row.id}-${boat}`, race_id: row.id, boat_number: boat, registration_number: String(4000 + boat),
  racer_name: `選手${boat}`, player_class: 'A1', motor_number: boat, exhibition_time: 6.8,
});
const result = (row) => ({
  id: `res-${row.id}`, race_id: row.id, is_finished: true, result_status: 'RESULT_FINAL',
  finished_at: `${row.race_date}T06:00:00Z`, conditions: {wind_speed: 3, wave_height: 2},
  boats: [1, 2, 3, 4, 5, 6].map((boat) => ({
    boat_number: boat, registration_number: String(4000 + boat), racer_name: `選手${boat}`,
    finish_order: boat, course: boat, st: 0.15, race_time: `1'5${boat}"0`,
  })),
});
const meetKeyOf = (row) => motorLab.meetIdentity(row).meet_key;
const dayOf = (db, date) => db.table('MotorLabDay').find((row) => row.race_date === date) || null;

test('レース0件の日は「確定非開催」としてだけ完了にし、カーソルを進める', async () => {
  const out = await run({action: 'incremental'});
  assert.equal(out.status, 200);
  assert.deepEqual(out.body.completed_dates, [DAY_BEFORE, YESTERDAY]);
  assert.deepEqual(out.body.incomplete_dates, []);
  assert.equal(dayOf(out.db, YESTERDAY).status, 'APPLIED');
  assert.equal(dayOf(out.db, YESTERDAY).reason, 'CONFIRMED_NON_HELD');
  assert.equal(out.db.table('MotorLabBuild')[0].last_date, YESTERDAY);
  assert.deepEqual(out.db.table('MotorLabBuild')[0].processed_dates, [DAY_BEFORE, YESTERDAY]);
});

test('読取失敗の日は完了にせず、カーソルも進めない', async () => {
  const races = [race(YESTERDAY, '01', 1)];
  const out = await run({action: 'incremental'}, {
    Race: races,
    RaceEntry: [1, 2, 3, 4, 5, 6].map((boat) => entry(races[0], boat)),
    RaceResult: [result(races[0])],
  }, {failWhen: (name, query) => name === 'MotorLabStat' && query?.meet_key});
  assert.equal(out.body.ok, false);
  assert.equal(out.body.stopped, 'READ_INCOMPLETE');
  assert.deepEqual(out.body.completed_dates, [DAY_BEFORE]);
  assert.ok(out.body.incomplete_dates.some((row) => row.date === YESTERDAY && row.reason === 'READ_INCOMPLETE'));
  const build = out.db.table('MotorLabBuild')[0];
  assert.equal(build.last_date, DAY_BEFORE, '未完了の日を飛び越えない');
  assert.ok(build.unprocessed_dates.includes(YESTERDAY));
  assert.equal(dayOf(out.db, YESTERDAY).status, 'PARTIAL', '読めていない日を完了にしない');
  assert.equal(dayOf(out.db, YESTERDAY).reason, 'READ_INCOMPLETE');
});

test('未処理の開催は次回の実行で再開し、日単位で完了する', async () => {
  const races = [race(YESTERDAY, '01', 1), race(YESTERDAY, '02', 1)];
  const seed = {
    Race: races,
    RaceEntry: races.flatMap((row) => [1, 2, 3, 4, 5, 6].map((boat) => entry(row, boat))),
    RaceResult: races.map(result),
  };
  const first = await run({action: 'incremental', meet_limit: 1}, seed);
  const firstDay = first.body.per_date.find((row) => row.date === YESTERDAY);
  assert.equal(firstDay.complete, false);
  assert.equal(firstDay.reason, 'MEET_PENDING');
  assert.equal(firstDay.meets_processed, 1);
  assert.equal(firstDay.pending_meets, 1);
  assert.equal(dayOf(first.db, YESTERDAY).status, 'PARTIAL');
  const cursor = first.db.table('MotorLabBuild')[0].meet_cursor;
  assert.equal(cursor, 1, 'カーソルは実処理できた開催の次を指す');
  assert.equal(first.db.table('MotorLabBuild')[0].pending_meets.length, 1);

  const second = await run({action: 'rebuild', dates: [YESTERDAY], meet_limit: 1}, {}, {db: first.db});
  const secondDay = second.body.per_date[0];
  assert.equal(secondDay.meets_processed, 2, '前回確認済みの開催を未処理に数え直さない');
  assert.equal(secondDay.complete, true);
  assert.equal(dayOf(second.db, YESTERDAY).status, 'APPLIED');
  assert.equal(dayOf(second.db, YESTERDAY).pending_meets.length, 0);
});

test('重複したモーター行がある開催は書かずに拒否し、完了にしない', async () => {
  const row = race(YESTERDAY, '01', 1);
  const meetKey = meetKeyOf(row);
  const out = await run({action: 'incremental'}, {
    Race: [row],
    RaceEntry: [1, 2, 3, 4, 5, 6].map((boat) => entry(row, boat)),
    RaceResult: [result(row)],
    MotorLabStat: [
      {id: 's-1', meet_key: meetKey, motor_number: 1, stats: {runs: 1}, official: {}},
      {id: 's-2', meet_key: meetKey, motor_number: 1, stats: {runs: 1}, official: {}},
    ],
  });
  const day = out.body.per_date.find((item) => item.date === YESTERDAY);
  assert.equal(day.reason, 'MOTOR_WRITE_REJECTED');
  assert.equal(day.complete, false);
  assert.equal(out.db.table('MotorLabStat').filter((item) => item.meet_key === meetKey && Number(item.motor_number) === 1).length, 2,
    '重複行を増やさない');
  assert.deepEqual(out.db.deletes, [], '拒否がある日は削除しない');
});

test('結果が未確定の開催では削除せず、完了にしない', async () => {
  const row = race(YESTERDAY, '01', 1);
  const pendingRow = {...race(YESTERDAY, '01', 2), status: 'before'};
  const meetKey = meetKeyOf(row);
  const out = await run({action: 'incremental'}, {
    Race: [row, pendingRow],
    RaceEntry: [row, pendingRow].flatMap((race) => [1, 2, 3, 4, 5, 6].map((boat) => entry(race, boat))),
    RaceResult: [result(row)],
    MotorLabStat: [{id: 's-9', meet_key: meetKey, motor_number: 99, stats: {runs: 1}, official: {}}],
  });
  const day = out.body.per_date.find((item) => item.date === YESTERDAY);
  assert.equal(day.reason, 'RACES_PENDING');
  assert.equal(day.complete, false);
  assert.deepEqual(out.db.deletes, [], '未確認の削除はしない');
  assert.equal(out.db.table('MotorLabStat').some((item) => Number(item.motor_number) === 99), true);
});

test('確定した開催だけ、実測から消えたモーター行を片付ける', async () => {
  const row = race(YESTERDAY, '01', 1);
  const meetKey = meetKeyOf(row);
  const out = await run({action: 'incremental'}, {
    Race: [row],
    RaceEntry: [1, 2, 3, 4, 5, 6].map((boat) => entry(row, boat)),
    RaceResult: [result(row)],
    MotorLabStat: [{id: 's-9', meet_key: meetKey, motor_number: 99, stats: {runs: 1}, official: {}}],
  });
  const day = out.body.per_date.find((item) => item.date === YESTERDAY);
  assert.equal(day.complete, true);
  assert.equal(out.db.deletes.length, 1);
  assert.equal(out.db.table('MotorLabStat').some((item) => Number(item.motor_number) === 99), false);
  assert.equal(out.db.table('MotorLabStat').length, 6, '6艇ぶんのモーター行になる');
});

test('plan はロックも書込みもせず、日別の差分だけを返す', async () => {
  const row = race(YESTERDAY, '01', 1);
  const out = await run({action: 'plan', dates: [YESTERDAY]}, {
    Race: [row],
    RaceEntry: [1, 2, 3, 4, 5, 6].map((boat) => entry(row, boat)),
    RaceResult: [result(row)],
  });
  assert.equal(out.body.dry_run, true);
  assert.equal(out.body.dates[0].races, 1);
  assert.equal(out.body.dates[0].meets_found, 1);
  assert.equal(out.body.dates[0].next, 'REBUILD');
  assert.equal(out.db.locks, undefined, 'ロックを取らない');
  assert.deepEqual(out.db.writes, [], '何も書かない');
});

const row0 = race(YESTERDAY, '01', 1);

test('日付境界: 当日は完了にせず、日別暫定の開催は当日だけを範囲にする', () => {
  assert.deepEqual(motorLab.motorDayOutcome({date: TODAY, today: TODAY, races: 12}), {complete: false, reason: 'DAY_NOT_ENDED'});
  assert.deepEqual(motorLab.motorDayOutcome({date: YESTERDAY, today: TODAY, races: 12, slots: 0}), {complete: false, reason: 'NO_SAMPLE'});
  assert.deepEqual(motorLab.motorDayOutcome({date: YESTERDAY, today: TODAY, races: 12, meets: 2, meetsProcessed: 1}), {complete: false, reason: 'MEET_UNPROCESSED'});
  assert.deepEqual(motorLab.motorDayOutcome({date: YESTERDAY, today: TODAY, races: 12, meets: 2, meetsProcessed: 2, slots: 72, rejected: 1}), {complete: false, reason: 'MOTOR_WRITE_REJECTED'});
  assert.deepEqual(motorLab.motorDayOutcome({date: YESTERDAY, today: TODAY, races: 12, meets: 2, meetsProcessed: 2, slots: 72, researchUnconfirmed: true}), {complete: false, reason: 'RESEARCH_UNCONFIRMED'});
  assert.deepEqual(motorLab.motorDayOutcome({date: YESTERDAY, today: TODAY, races: 12, meets: 2, meetsProcessed: 2, slots: 72}), {complete: true, reason: null});
  // 開始日が無いレースは日別暫定キーになり、別の日のレースと同じ開催にまとめない。
  const noStart = {...row0, series_start_date: null};
  assert.equal(motorLab.meetIdentity(noStart).identity, 'DATE_ONLY');
  assert.notEqual(motorLab.meetIdentity(noStart).meet_key, motorLab.meetIdentity({...noStart, race_date: DAY_BEFORE}).meet_key);
});

test('予想用の校正・activation・保存済み予想には書き込まない', () => {
  for (const file of ['../base44/functions/motorLabAggregate/entry.ts', '../base44/functions/aiResearchLabBuild/entry.ts']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const forbidden of ['EngineCalibration', 'V9MeetCondition', 'saveActivation', 'PredictionV9', 'V9BuyCalibration']) {
      assert.equal(text.includes(forbidden), false, `${file} は ${forbidden} を参照しない`);
    }
  }
});