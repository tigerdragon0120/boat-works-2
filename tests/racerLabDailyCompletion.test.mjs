// ① 日次集計の完了判定: 未取得・不足・超過・台帳なし・書込未確認を完了にせず、後着・訂正を冪等に再開する。
// 実関数(racerLabAggregate)をハンドラとして実行し、確定台帳と RacerLabDay の実件数で判定する。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import * as repository from '../base44/shared/v8Repository.js';
import * as racerLab from '../base44/shared/racerLab.js';

const TODAY = '2026-12-17';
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
function makeDb(seed = {}, {failUpdate = [], shortWrite = []} = {}) {
  let seq = 0;
  const tables = new Map(Object.entries(seed).map(([name, rows]) => [name, rows.map(row => ({...row}))]));
  const calls = [];
  const table = name => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const entity = name => ({
    async filter(query = {}, options = {}) {
      calls.push({entity: name, query});
      const rows = table(name).filter(row => matches(row, query));
      const limit = options.limit || 200;
      const offset = options.cursor ? Number(options.cursor) : 0;
      const page = rows.slice(offset, offset + limit);
      const more = offset + limit < rows.length;
      return {items: structuredClone(page), has_more: more, next_cursor: more ? String(offset + limit) : null};
    },
    async get(id) { return structuredClone(table(name).find(row => row.id === id) || null); },
    async count(query = {}) { return table(name).filter(row => matches(row, query)).length; },
    async create(data) { const row = {id: `${name}-${++seq}`, ...data}; table(name).push(row); return structuredClone(row); },
    async update(id, data) {
      if (failUpdate.includes(name)) return null;
      const row = table(name).find(item => item.id === id);
      if (!row) return null;
      Object.assign(row, data);
      return structuredClone(row);
    },
    async bulkCreate(rows) {
      const applied = shortWrite.includes(name) ? rows.slice(0, 1) : rows;
      const created = applied.map(data => ({id: `${name}-${++seq}`, ...data}));
      created.forEach(row => table(name).push(row));
      return structuredClone(created);
    },
    async bulkUpdate(rows) {
      // shortWrite は「戻り値だけ件数が足りない」部分書込を再現する。
      const applied = shortWrite.includes(name) ? rows.slice(0, 1) : rows;
      for (const {id, ...data} of applied) {
        const row = table(name).find(item => item.id === id);
        if (row) Object.assign(row, data);
      }
      return structuredClone(applied);
    },
  });
  const sr = new Proxy({}, {get: (_target, name) => (typeof name === 'string' ? entity(name) : undefined)});
  return {sr, calls, table};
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
  const client = {auth: {me: async () => ({role: 'admin'})}, asServiceRole: {entities: db.sr}};
  const handler = factory(() => client, readRows, (offset = 0) => shiftDate(TODAY, Number(offset) || 0), async () => ({id: 'lock-1'}), async () => {},
    racerLab.RACER_LAB_REVISION, racerLab.dedupeHistory, racerLab.mergeDays, racerLab.compactCounters,
    racerLab.dayContentHash, racerLab.dayContributions, shiftDate, (min, max, value) => Math.max(min, Math.min(max, value)),
    input => (Array.isArray(input) ? [...new Set(input.filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort() : []),
    /429|rate.?limit|too many/i);
  const response = await handler(new Request('https://test.invalid/racerLab', {method: 'POST',
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)}));
  return {body: await response.json(), status: response.status, db, calls: db.calls};
}
// 1レース6艇ぶんの確定履歴(実進入1〜6、1着は実1コースの逃げ)。
const raceRows = (date, raceNumber, winnerMethod = '逃げ') => [1, 2, 3, 4, 5, 6].map((course) => ({
  id: `h-${date}-${raceNumber}-${course}`, registration_number: String(4000 + course),
  race_date: date, venue_code: '08', race_number: raceNumber, boat_number: course, course,
  finish_order: course, winning_method: course === 1 ? winnerMethod : null,
}));
const ledger = (date, historyUnique, overrides = {}) => ({
  id: `ledger-${date}`, audit_key: `${date}|DAY`, kind: 'DAY', race_date: date,
  status: 'COMPLETE', history_unique: historyUnique, races_total: Math.max(1, Math.ceil(historyUnique / 6)), missing_rows: 0, ...overrides,
});
const statOf = (db, registration) => db.table('RacerLabStat').find(row => row.registration_number === registration) || null;

test('当日(未確定)は完了にせず、日付カーソルも穴の手前で止める', async () => {
  const out = await run({action: 'incremental', recheck_days: 2}, {
    RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: ['2026-12-14'], last_date: '2026-12-14'}],
  });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body.completed_dates, [], '台帳が無い日は完了にしない');
  const reasons = out.body.incomplete_dates.map(row => [row.date, row.reason]);
  assert.deepEqual(reasons, [['2026-12-15', 'NO_HISTORY_ROWS'], ['2026-12-16', 'NO_LEDGER'], ['2026-12-17', 'NO_HISTORY_ROWS']]);
  assert.deepEqual(out.body.pending_dates, ['2026-12-15', '2026-12-16', '2026-12-17']);
  const build = out.db.table('RacerLabBuild')[0];
  assert.equal(build.last_date, '2026-12-14', '完了していない日へは進めない');
  assert.deepEqual(build.processed_dates, ['2026-12-14']);
  // 12/16 は暫定集計済み(台帳待ち)なので未集計キューではなく台帳待ちへ分ける。
  assert.deepEqual(build.unprocessed_dates, ['2026-12-15', '2026-12-17'], '未集計の日は次回の対象として残す');
  assert.deepEqual(build.awaiting_ledger_dates, ['2026-12-16'], '暫定集計済みは台帳待ちとして別に残す');
  assert.equal(build.status, 'partial');
  assert.equal(out.body.per_date.find(row => row.date === '2026-12-16').complete, false);
  assert.equal(out.body.per_date.find(row => row.date === '2026-12-17').complete, false);
  // 台帳が無い日は暫定集計(PARTIAL)。APPLIED として保存しない。
  assert.equal(out.db.table('RacerLabDay').find(row => row.race_date === '2026-12-16').status, 'PARTIAL');
});

test('確定台帳の実件数に届かない日は BELOW_LEDGER として未完了に残す', async () => {
  const out = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'}, {
    RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerHistoryBackfillAudit: [ledger('2026-12-16', 12)],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: '2026-12-15'}],
  });
  const day = out.body.per_date.find(row => row.date === '2026-12-16');
  assert.equal(day.status, 'APPLIED', '取得できた分は冪等に反映する');
  assert.equal(day.reason, 'BELOW_LEDGER');
  assert.equal(day.complete, false);
  assert.equal(day.unique_rows, 6);
  assert.equal(day.expected, 12);
  assert.deepEqual(out.body.completed_dates, []);
  assert.equal(out.body.incomplete_dates[0].reason, 'BELOW_LEDGER');
  assert.equal(out.db.table('RacerLabBuild')[0].last_date, '2026-12-15');
  assert.equal(out.db.table('RacerLabDay')[0].status, 'PARTIAL');
});

test('確定台帳を超える日は OVER_LEDGER として完了にしない', async () => {
  const out = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'}, {
    RacerRaceHistory: [...raceRows('2026-12-16', 1), ...raceRows('2026-12-16', 2)],
    RacerHistoryBackfillAudit: [ledger('2026-12-16', 6)],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: '2026-12-15'}],
  });
  const day = out.body.per_date[0];
  assert.equal(day.unique_rows, 12);
  assert.equal(day.expected, 6);
  assert.equal(day.reason, 'OVER_LEDGER');
  assert.equal(day.complete, false);
  assert.deepEqual(out.body.completed_dates, []);
});

test('台帳が未確定・件数未記録・重複の日は完了にしない', async () => {
  const base = {RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: '2026-12-15'}]};
  const pending = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'},
    {...base, RacerHistoryBackfillAudit: [ledger('2026-12-16', 6, {status: 'PENDING'})]});
  assert.equal(pending.body.per_date[0].reason, 'LEDGER_NOT_COMPLETE');
  assert.equal(pending.body.per_date[0].complete, false);
  const uncounted = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'},
    {...base, RacerHistoryBackfillAudit: [ledger('2026-12-16', null)]});
  assert.equal(uncounted.body.per_date[0].reason, 'LEDGER_NO_COUNT', '件数未記録は0件と区別する');
  const duplicated = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'},
    {...base, RacerHistoryBackfillAudit: [ledger('2026-12-16', 6), {...ledger('2026-12-16', 12), id: 'ledger-dup'}]});
  assert.equal(duplicated.body.per_date[0].reason, 'LEDGER_DUPLICATE', '同じ日の台帳が複数ある時は完了にしない');
  assert.equal(duplicated.body.per_date[0].complete, false);
});

test('確定非開催は台帳が0件と確認できた時だけ完了にする', async () => {
  const out = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'}, {
    RacerRaceHistory: [],
    RacerHistoryBackfillAudit: [ledger('2026-12-16', 0, {races_total: 0})],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: null}],
  });
  const day = out.body.per_date[0];
  assert.equal(day.status, 'CONFIRMED_EMPTY');
  assert.equal(day.complete, true);
  assert.deepEqual(out.body.completed_dates, ['2026-12-16']);
  assert.deepEqual(out.body.incomplete_dates.filter(row => row.date === '2026-12-16'), [], '台帳0件と確認できた日は完了にする');
  const expectRows = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'}, {
    RacerRaceHistory: [],
    RacerHistoryBackfillAudit: [ledger('2026-12-16', 6)],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: null}],
  });
  assert.equal(expectRows.body.per_date[0].complete, false, '台帳が実件数を示す日の空集計は完了にしない');
  assert.equal(expectRows.body.per_date[0].reason, 'LEDGER_EXPECTS_ROWS');
});

test('後着レースは日付の寄与を置換し、二重加算しない', async () => {
  const seed = {RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerHistoryBackfillAudit: [ledger('2026-12-16', 6)],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: null}]};
  const first = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'}, seed);
  assert.equal(first.body.per_date[0].status, 'APPLIED');
  assert.equal(first.body.per_date[0].complete, true);
  assert.equal(statOf(first.db, '4001').counters.runs, 1);
  // 後着レースと、それを反映した台帳の再計測。
  first.db.table('RacerRaceHistory').push(...raceRows('2026-12-16', 2));
  first.db.table('RacerHistoryBackfillAudit')[0].history_unique = 12;
  const second = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'}, null, {db: first.db});
  const day = second.body.per_date[0];
  assert.equal(day.status, 'CORRECTED');
  assert.equal(day.complete, true);
  assert.equal(day.unique_rows, 12);
  const stat = statOf(second.db, '4001');
  assert.equal(stat.days['2026-12-16'].runs, 2, '同じ日の寄与は置換する');
  assert.equal(stat.counters.runs, 2, '置換後に二重加算しない');
  assert.equal(stat.day_count, 1);
  assert.equal(second.db.table('RacerLabDay')[0].unique_rows, 12);
  assert.equal(second.db.table('RacerLabDay')[0].revision_count, 1);
});

test('気象の後着でも内容ハッシュが変わり、再集計して欠損を解消する', async () => {
  const base = {RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerHistoryBackfillAudit: [ledger('2026-12-16', 6)],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: null}]};
  const before = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'}, base);
  assert.equal(statOf(before.db, '4001').counters.weather_missing, 1);
  assert.equal(statOf(before.db, '4001').counters.weather_joined, undefined);
  before.db.table('V7WeatherObservation').push({id: 'wx-1', race_key: '2026-12-16_08_01', race_date: '2026-12-16', kind: 'RESULT_ACTUAL', wind_speed: 3, wave_height: 2, water_temp: 18, quality: 'COMPLETE', observed_at: '2026-12-16T05:00:00Z'});
  const after = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'}, null, {db: before.db,
});
  assert.equal(after.body.per_date[0].status, 'CORRECTED', '気象の後着は内容の変化として扱う');
  const stat = statOf(after.db, '4001');
  assert.equal(stat.counters.weather_joined, 1);
  assert.equal(stat.counters.weather_missing, undefined);
  assert.equal(stat.counters.runs, 1, '気象の再集計でも走数は増えない');
});

test('書込を確認できない日は完了にせず、次回同じ日から再開する', async () => {
  const out = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'}, {
    RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerHistoryBackfillAudit: [ledger('2026-12-16', 6)],
    RacerLabDay: [{id: 'day-1', race_date: '2026-12-16', content_hash: 'old', status: 'APPLIED', unique_rows: 6}],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: '2026-12-15'}],
  }, {failUpdate: ['RacerLabDay']});
  assert.equal(out.body.ok, false);
  assert.equal(out.body.stopped, 'WRITE_UNCONFIRMED');
  assert.deepEqual(out.body.completed_dates, []);
  assert.equal(out.body.incomplete_dates[0].reason, 'WRITE_UNCONFIRMED');
  const build = out.db.table('RacerLabBuild')[0];
  assert.equal(build.last_date, '2026-12-15', '未完了の日を飛び越えて進めない');
  assert.equal(build.unprocessed_dates[0], '2026-12-16', '同じ日から再開する');
});

test('選手行の部分書込(戻り値の件数不足)は未確認として完了にしない', async () => {
  const out = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'}, {
    RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerHistoryBackfillAudit: [ledger('2026-12-16', 6)],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: '2026-12-15'}],
  }, {shortWrite: ['RacerLabStat']});
  assert.equal(out.body.ok, false);
  assert.equal(out.body.stopped, 'WRITE_UNCONFIRMED');
  assert.deepEqual(out.body.completed_dates, []);
  assert.equal(out.db.table('RacerLabBuild')[0].unprocessed_dates[0], '2026-12-16');
});

test('同じ登録番号の選手行が重複している日は書き込まず完了にしない', async () => {
  const out = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'}, {
    RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerHistoryBackfillAudit: [ledger('2026-12-16', 6)],
    RacerLabStat: [{id: 's-1', registration_number: '4001', days: {}}, {id: 's-2', registration_number: '4001', days: {}}],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: [], last_date: '2026-12-15'}],
  });
  const day = out.body.per_date[0];
  assert.equal(day.reason, 'RACER_WRITE_REJECTED');
  assert.equal(day.complete, false);
  assert.deepEqual(out.body.completed_dates, []);
  assert.equal(out.db.table('RacerLabStat').filter(row => row.registration_number === '4001').length, 2, '重複行は増やさない');
});

test('誤完了日は処理済みから外し、カーソルも確定日まで戻す', async () => {
  const out = await run({action: 'rebuild', dates: ['2026-12-16']}, {
    RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerHistoryBackfillAudit: [ledger('2026-12-16', 12)],
    RacerLabDay: [{id: 'day-16', race_date: '2026-12-16', status: 'APPLIED', unique_rows: 6, content_hash: 'stale', revision: racerLab.RACER_LAB_REVISION}],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: ['2026-12-15', '2026-12-16'], last_date: '2026-12-17'}],
  });
  assert.equal(out.body.per_date[0].complete, false);
  const build = out.db.table('RacerLabBuild')[0];
  assert.deepEqual(build.processed_dates, ['2026-12-15'], '台帳に届かない日は処理済みから外す');
  assert.equal(build.last_date, '2026-12-15', '飛んでいたカーソルは確定日まで戻す');
  assert.ok(build.awaiting_ledger_dates.includes('2026-12-16'), '暫定集計済みとして台帳待ちキューに戻す');
});

test('古い穴があっても新しい確定日までカーソルを進める', async () => {
  const out = await run({action: 'incremental', recheck_days: 0, from_date: '2026-12-16', to_date: '2026-12-16'}, {
    RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerHistoryBackfillAudit: [ledger('2026-12-16', 6)],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: ['2026-12-10'], last_date: '2026-12-10'}],
  });
  assert.deepEqual(out.body.completed_dates, ['2026-12-16']);
  const build = out.db.table('RacerLabBuild')[0];
  assert.equal(build.last_date, '2026-12-16', '古い穴(12/11〜12/15)で新しい確定日を止めない');
  assert.deepEqual(build.processed_dates, ['2026-12-10', '2026-12-16']);
});

test('直近の誤完了は台帳との突合で検出し、明示した日の再構築で復旧できる', async () => {
  const seed = {
    RacerRaceHistory: [...raceRows('2026-12-15', 1), ...raceRows('2026-12-16', 1), ...raceRows('2026-12-16', 2)],
    RacerLabDay: [
      {id: 'day-15', race_date: '2026-12-15', status: 'APPLIED', unique_rows: 6, content_hash: 'ok', revision: racerLab.RACER_LAB_REVISION},
      {id: 'day-16', race_date: '2026-12-16', status: 'APPLIED', unique_rows: 6, content_hash: 'stale', revision: racerLab.RACER_LAB_REVISION},
    ],
    RacerHistoryBackfillAudit: [
      ledger('2026-12-15', 6, {races_total: 1}),
      ledger('2026-12-16', 12, {races_total: 2}),
    ],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: ['2026-12-15', '2026-12-16', '2026-12-17'], last_date: '2026-12-17'}],
  };
  const audit = await run({action: 'audit'}, seed);
  assert.deepEqual(audit.body.recent_status.filter(row => row.date >= '2026-12-15').map(row => [row.date, row.complete]), [
    ['2026-12-15', true], ['2026-12-16', false], ['2026-12-17', false],
  ]);
  assert.deepEqual(audit.body.false_completed_dates, ['2026-12-16', '2026-12-17']);
  const rebuild = await run({action: 'rebuild', dates: ['2026-12-16']}, seed);
  assert.equal(rebuild.body.per_date[0].status, 'CORRECTED');
  assert.equal(rebuild.body.per_date[0].complete, true);
  assert.deepEqual(rebuild.body.completed_dates, ['2026-12-16']);
});

test('台帳の版が違う日は完了扱いにしない', async () => {
  const out = await run({action: 'audit'}, {
    RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerLabDay: [{id: 'day-16', race_date: '2026-12-16', status: 'APPLIED', unique_rows: 6, content_hash: 'x', revision: 'RACER_LAB_2'}],
    RacerHistoryBackfillAudit: [ledger('2026-12-16', 6)],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: ['2026-12-16'], last_date: '2026-12-16'}],
  });
  const day = out.body.recent_status.find(row => row.date === '2026-12-16');
  assert.equal(day.complete, false);
  assert.equal(day.reason, 'REVISION_MISMATCH');
  assert.deepEqual(out.body.false_completed_dates, ['2026-12-16']);
});

test('audit の plan / dry_run は読取だけで何も書かない', async () => {
  const seed = {
    RacerRaceHistory: raceRows('2026-12-16', 1),
    RacerLabDay: [{id: 'day-16', race_date: '2026-12-16', status: 'APPLIED', unique_rows: 6, content_hash: 'x', revision: racerLab.RACER_LAB_REVISION}],
    RacerHistoryBackfillAudit: [ledger('2026-12-16', 6)],
    RacerLabBuild: [{id: 'build-1', name: 'default', processed_dates: ['2026-12-16'], last_date: '2026-12-16'}],
  };
  for (const body of [{action: 'plan'}, {action: 'audit', dry_run: true}]) {
    const out = await run(body, seed);
    assert.equal(out.body.dry_run, true);
    assert.ok(Array.isArray(out.body.recent_status));
    assert.equal(out.db.table('RacerLabBuild')[0].last_audit, undefined, '監査結果を書き込まない');
  }
});