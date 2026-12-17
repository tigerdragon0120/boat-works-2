// 復旧前の安全確認: ①台帳の確定条件 ②書込の全件照合と拒否の扱い ③plan の読取専用 ④遡りキューの分離。
// 実関数(racerLabAggregate)をハンドラとして実行し、書込みの有無も含めて検証する。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import * as racerLab from '../base44/shared/racerLab.js';

const TODAY = '2026-12-17';
const REV = racerLab.RACER_LAB_REVISION;
const source = readFileSync(new URL('../base44/functions/racerLabAggregate/entry.ts', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?[ \t]*$/gm, '');
const executable = stripTypeScriptTypes(source).replace('export default async function', 'return async function');
const names = ['readV8Rows', 'jstDate', 'acquireLock', 'releaseLock', 'RACER_LAB_REVISION', 'dedupeHistory',
  'mergeDays', 'compactCounters', 'dayContentHash', 'dayContributions', 'shift', 'clamp', 'sanitizeDates', 'RATE_HINT'];
const factory = new Function('createClientFromRequest', ...names, executable);

const shiftDate = (date, days) => {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const matches = (row, query) => Object.entries(query || {}).every(([key, value]) => {
  if (value && typeof value === 'object' && '$in' in value) return value.$in.includes(row[key]);
  return row[key] === value;
});
function makeDb(seed = {}, options = {}) {
  // 同じDBを使い回す再実行で書込条件を切り替えられるよう、条件は state に持つ。
  const state = {failFilter: options.failFilter || [], silentPartial: options.silentPartial || []};
  let seq = 0;
  const tables = new Map(Object.entries(seed).map(([name, rows]) => [name, rows.map(row => ({...row}))]));
  const writes = [];
  const table = name => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const entity = name => ({
    async filter(query = {}, options = {}) {
      if (state.failFilter.includes(name)) throw new Error('INCOMPLETE_READ:page_read_failed_or_timed_out');
      const rows = table(name).filter(row => matches(row, query));
      const limit = options.limit || 200;
      const offset = options.cursor ? Number(options.cursor) : 0;
      const page = rows.slice(offset, offset + limit);
      const more = offset + limit < rows.length;
      return {items: structuredClone(page), has_more: more, next_cursor: more ? String(offset + limit) : null};
    },
    async get(id) { return structuredClone(table(name).find(row => row.id === id) || null); },
    async count(query = {}) { return table(name).filter(row => matches(row, query)).length; },
    async create(data) {
      writes.push({op: 'create', entity: name});
      const row = {id: `${name}-${++seq}`, ...data};
      table(name).push(row);
      return structuredClone(row);
    },
    async update(id, data) {
      writes.push({op: 'update', entity: name});
      const row = table(name).find(item => item.id === id);
      if (!row) return null;
      Object.assign(row, data);
      return structuredClone(row);
    },
    async bulkCreate(rows) {
      writes.push({op: 'bulkCreate', entity: name, count: rows.length});
      // silentPartial は「戻り値なし・最後の1件だけ書けない」部分書込を再現する。
      const silent = state.silentPartial.includes(name);
      const applied = silent ? rows.slice(0, Math.max(0, rows.length - 1)) : rows;
      const created = applied.map(data => ({id: `${name}-${++seq}`, ...data}));
      created.forEach(row => table(name).push(row));
      return silent ? undefined : structuredClone(created);
    },
    async bulkUpdate(rows) {
      writes.push({op: 'bulkUpdate', entity: name, count: rows.length});
      const silent = state.silentPartial.includes(name);
      const applied = silent ? rows.slice(0, Math.max(0, rows.length - 1)) : rows;
      for (const {id, ...data} of applied) {
        const row = table(name).find(item => item.id === id);
        if (row) Object.assign(row, data);
      }
      return silent ? undefined : structuredClone(applied);
    },
  });
  const sr = new Proxy({}, {get: (_target, name) => (typeof name === 'string' ? entity(name) : undefined)});
  return {sr, table, writes, state};
}
async function readRows(entity, query, options = {}) {
  if (!entity || typeof entity.filter !== 'function') throw new Error('INCOMPLETE_READ:page_read_failed_or_timed_out');
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 30; page += 1) {
    const result = await entity.filter(query, {limit: 200, ...(cursor ? {cursor} : {})});
    rows.push(...(result?.items || []));
    cursor = result?.next_cursor || null;
    if (!cursor) break;
  }
  return rows;
}
async function run(body, seed, options = {}) {
  const db = options.db || makeDb(seed, options);
  // 同じDBを再実行する時は、書込条件をこの実行の指定で置き換える。
  if (options.db) {
    options.db.state.silentPartial = options.silentPartial || [];
    options.db.state.failFilter = options.failFilter || [];
  }
  const lockCalls = [];
  const client = {auth: {me: async () => ({role: 'admin'})}, asServiceRole: {entities: db.sr}};
  const handler = factory(() => client, readRows, (offset = 0) => shiftDate(TODAY, Number(offset) || 0),
    async () => { lockCalls.push(1); return {id: 'lock-1'}; }, async () => {},
    racerLab.RACER_LAB_REVISION, racerLab.dedupeHistory, racerLab.mergeDays, racerLab.compactCounters,
    racerLab.dayContentHash, racerLab.dayContributions, shiftDate, (min, max, value) => Math.max(min, Math.min(max, value)),
    input => (Array.isArray(input) ? [...new Set(input.filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort() : []),
    /429|rate.?limit|too many/i);
  const response = await handler(new Request('https://test.invalid/racerLab', {method: 'POST',
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)}));
  return {body: await response.json(), status: response.status, db, lockCalls, writes: db.writes};
}

// 1レース6艇(実進入1〜6、勝者は実1コースの逃げ)。
const raceRows = (date, raceNumber) => [1, 2, 3, 4, 5, 6].map(course => ({
  id: `h-${date}-${raceNumber}-${course}`, registration_number: String(4000 + course),
  race_date: date, venue_code: '08', race_number: raceNumber, boat_number: course, course,
  finish_order: course, winning_method: course === 1 ? '逃げ' : null,
}));
const ledger = (date, overrides = {}) => ({
  id: `ledger-${date}`, audit_key: `${date}|DAY`, kind: 'DAY', race_date: date,
  status: 'COMPLETE', history_unique: 6, races_total: 1, missing_rows: 0, ...overrides,
});
const dayArgs = (date = '2026-12-16') => ({action: 'incremental', recheck_days: 0, from_date: date, to_date: date});
const dayRowOf = (db, date) => db.table('RacerLabDay').find(row => row.race_date === date) || null;

// ① 台帳の確定条件: 欠損・件数・日付のどれが欠けても完了にしない。
test('台帳は欠損0・実件数・レース数・対象日一致が揃った時だけ確定する', async () => {
  const cases = [
    [{}, true, null],
    [{missing_rows: null}, false, 'LEDGER_NO_MISSING'],
    [{missing_rows: 2}, false, 'LEDGER_MISSING_ROWS'],
    [{race_date: '2026-12-15'}, false, 'LEDGER_DATE_MISMATCH'],
    [{audit_key: '2026-12-16|RACE'}, false, 'NO_LEDGER'],
    [{history_unique: null}, false, 'LEDGER_NO_COUNT'],
    [{races_total: null}, false, 'LEDGER_NO_RACES'],
    [{status: 'PENDING'}, false, 'LEDGER_NOT_COMPLETE'],
  ];
  for (const [overrides, complete, reason] of cases) {
    const out = await run(dayArgs(), {
      RacerRaceHistory: raceRows('2026-12-16', 1),
      RacerHistoryBackfillAudit: [ledger('2026-12-16', overrides)],
      RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: null}],
    });
    const label = JSON.stringify(overrides);
    const day = out.body.per_date[0];
    assert.equal(day.complete, complete, `${label} の完了判定`);
    assert.equal(day.reason, reason, `${label} の理由`);
    assert.equal(dayRowOf(out.db, '2026-12-16').status, complete ? 'APPLIED' : 'PARTIAL', `${label} の日次状態`);
  }
});

test('監査(表示)も同じ確定条件を使い、欠損未記録の日を完了にしない', async () => {
  const out = await run({action: 'plan'}, {
    RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerLabDay: [{id: 'day-16', race_date: '2026-12-16', status: 'APPLIED', unique_rows: 6, content_hash: 'x', revision: REV, write_state: 'CONFIRMED'}],
    RacerHistoryBackfillAudit: [ledger('2026-12-16', {missing_rows: null})],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: ['2026-12-16'], last_date: '2026-12-16'}],
  });
  const day = out.body.recent_status.find(row => row.date === '2026-12-16');
  assert.equal(day.complete, false);
  assert.equal(day.reason, 'LEDGER_NO_MISSING');
  assert.deepEqual(out.body.false_completed_dates, ['2026-12-16']);
});

// ② 書込の照合: 戻り値が件数を返さない時は全選手の寄与を読み戻し、内容まで比べる。
test('戻り値なしの部分書込は、6人目だけ欠けても未確認として完了にしない(次回で回復する)', async () => {
  const seed = {
    RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerHistoryBackfillAudit: [ledger('2026-12-16')],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: '2026-12-15'}],
  };
  const first = await run(dayArgs(), seed, {silentPartial: ['RacerLabStat']});
  assert.equal(first.body.ok, false);
  assert.equal(first.body.stopped, 'WRITE_UNCONFIRMED');
  assert.deepEqual(first.body.completed_dates, []);
  assert.equal(dayRowOf(first.db, '2026-12-16'), null, '書込未確認の日は日次行を作らない');
  assert.equal(first.db.table('RacerLabStat').length, 5, '一部だけ書けた状態');
  // 次回は同じ日から再開し、欠けた1人だけを追加して全員一致で完了する。
  const second = await run(dayArgs(), null, {db: first.db, silentPartial: []});
  assert.ok(second.body.per_date?.length, JSON.stringify(second.body).slice(0, 400));
  assert.equal(second.body.per_date[0].complete, true);
  const stats = second.db.table('RacerLabStat');
  assert.equal(stats.length, 6);
  assert.equal(new Set(stats.map(row => row.registration_number)).size, 6, '重複行を作らない');
});

test('書けない選手(不正な登録番号・重複行)がいる日は完了にしない', async () => {
  const invalid = [...raceRows('2026-12-16', 1),
    {id: 'h-bad', registration_number: 'A123', race_date: '2026-12-16', venue_code: '08', race_number: 2, boat_number: 1, course: 1, finish_order: 1}];
  const out = await run(dayArgs(), {
    RacerRaceHistory: invalid,
    RacerHistoryBackfillAudit: [ledger('2026-12-16', {history_unique: 7})],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: '2026-12-15'}],
  });
  const day = out.body.per_date[0];
  assert.equal(day.complete, false);
  assert.equal(day.reason, 'RACER_WRITE_REJECTED');
  assert.equal(dayRowOf(out.db, '2026-12-16').status, 'PARTIAL');
  assert.equal(dayRowOf(out.db, '2026-12-16').write_state, 'REJECTED');
});

test('同一ハッシュでも、前回の書込拒否が残る日は再書込なしに完了へ切り替えない', async () => {
  const seed = {
    RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: '2026-12-15'}],
  };
  // 1回目: 台帳なしで暫定集計。
  const first = await run(dayArgs(), seed);
  assert.equal(first.body.per_date[0].complete, false);
  assert.equal(first.body.per_date[0].reason, 'NO_LEDGER');
  const day = dayRowOf(first.db, '2026-12-16');
  assert.equal(day.status, 'PARTIAL');
  assert.equal(day.write_state, 'CONFIRMED');
  // 台帳が揃ったので2回目は状態だけ整える(内容は同じ)。
  first.db.table('RacerHistoryBackfillAudit').push(ledger('2026-12-16'));
  const promoted = await run(dayArgs(), null, {db: first.db});
  assert.equal(promoted.body.per_date[0].status, 'UNCHANGED');
  assert.equal(promoted.body.per_date[0].complete, true);
  // 前回の書込拒否が残っている日は、内容が同じでも書込からやり直す。
  const second = await run(dayArgs(), seed);
  const rejectedDay = dayRowOf(second.db, '2026-12-16');
  rejectedDay.write_state = 'REJECTED';
  rejectedDay.status = 'PARTIAL';
  rejectedDay.reason = 'RACER_WRITE_REJECTED';
  second.db.table('RacerHistoryBackfillAudit').push(ledger('2026-12-16'));
  const again = await run(dayArgs(), null, {db: second.db});
  assert.equal(again.body.per_date[0].status, 'CORRECTED', '暫定→完了は再書込して照合する');
  assert.equal(again.body.per_date[0].complete, true);
  assert.equal(dayRowOf(again.db, '2026-12-16').write_state, 'CONFIRMED');
});

// ③ plan / dry_run: ロックも書込みもしない。対象日を明示したら全履歴監査をしない。
test('対象日を明示した plan はロックを取らず、その日の差だけを返す', async () => {
  const out = await run({action: 'plan', dates: ['2026-12-15', '2026-12-16']}, {
    RacerRaceHistory: [...raceRows('2026-12-15', 1), ...raceRows('2026-12-16', 1)],
    RacerLabDay: [{id: 'day-16', race_date: '2026-12-16', status: 'APPLIED', unique_rows: 6, content_hash: 'x', revision: REV, write_state: 'CONFIRMED'}],
    RacerHistoryBackfillAudit: [ledger('2026-12-15'), ledger('2026-12-16')],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: ['2026-12-16'], last_date: '2026-12-16'}],
  });
  assert.equal(out.status, 200);
  assert.equal(out.body.mode, 'dates');
  assert.equal(out.body.dry_run, true);
  assert.equal(out.body.recent_status, undefined, '全履歴の監査はしない');
  assert.equal(out.lockCalls.length, 0, 'ロックを取らない');
  assert.equal(out.writes.length, 0, 'ProcessLock を含めて書込みゼロ');
  const [first, second] = out.body.dates;
  assert.deepEqual([first.date, first.complete, first.next, first.unique_rows, first.expected, first.diff],
    ['2026-12-15', false, 'REBUILD', null, 6, null]);
  assert.deepEqual([second.date, second.complete, second.next, second.unique_rows, second.expected, second.diff],
    ['2026-12-16', true, 'NONE', 6, 6, 0]);
  assert.equal(first.history_rows, 6);
});

test('plan(対象日なし)と dry_run もロック・書込みをしない', async () => {
  for (const body of [{action: 'plan'}, {action: 'audit', dry_run: true}]) {
    const out = await run(body, {
      RacerRaceHistory: raceRows('2026-12-16', 1),
      RacerHistoryBackfillAudit: [ledger('2026-12-16')],
      RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: null}],
    });
    assert.equal(out.body.dry_run, true);
    assert.ok(Array.isArray(out.body.recent_status));
    assert.equal(out.lockCalls.length, 0);
    assert.equal(out.writes.length, 0);
  }
});

// ④ 遡りキュー: 台帳なしの暫定日が未集計の日を止めない。
test('台帳待ちの暫定日は未集計キューから外れ、後続の未集計日を止めない', async () => {
  const seed = {
    RacerRaceHistory: [...raceRows('2026-12-01', 1), ...raceRows('2026-12-02', 1)],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: null,
      unprocessed_dates: ['2026-12-01', '2026-12-02']}],
  };
  const first = await run({action: 'backfill', max_dates: 2}, seed);
  assert.deepEqual(first.body.dates, 2);
  const build = first.db.table('RacerLabBuild')[0];
  assert.deepEqual(build.unprocessed_dates, [], '暫定集計済みは未集計キューに残さない');
  assert.deepEqual(build.awaiting_ledger_dates, ['2026-12-01', '2026-12-02'], '台帳待ちとして別に保持');
  assert.equal(build.backfill_cursor, null);
  // 未集計が無い時は、台帳待ちの直近1日だけを様子見で再確認する。
  const second = await run({action: 'backfill'}, null, {db: first.db});
  assert.equal(second.body.mode, 'awaiting_ledger');
  assert.deepEqual(second.body.dates, 1);
  assert.equal(second.body.per_date[0].date, '2026-12-02', '直近を優先');
  // 新しい未集計日があれば、そちらを先に消化する。
  second.db.table('RacerRaceHistory').push(...raceRows('2026-12-05', 1));
  second.db.table('RacerLabBuild')[0].unprocessed_dates = ['2026-12-05'];
  const third = await run({action: 'backfill'}, null, {db: second.db});
  assert.equal(third.body.mode, undefined);
  assert.deepEqual(third.body.per_date.map(row => row.date), ['2026-12-05']);
});

test('対象日を限定しない rebuild は実行しない', async () => {
  const out = await run({action: 'rebuild'}, {
    RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: ['2026-12-15', '2026-12-16'], last_date: '2026-12-16'}],
  });
  assert.equal(out.status, 400);
  assert.equal(out.body.error, 'REBUILD_REQUIRES_DATES');
  assert.equal(out.writes.length, 0);
});

test('制御行が読めない時は [] として新規作成せず、そのまま止める', async () => {
  const out = await run(dayArgs(), {RacerRaceHistory: raceRows('2026-12-16', 1)}, {failFilter: ['RacerLabBuild']});
  assert.equal(out.body.ok, false);
  assert.equal(out.db.table('RacerLabBuild').length, 0, '二重の制御行を作らない');
  assert.equal(out.writes.length, 0);
});