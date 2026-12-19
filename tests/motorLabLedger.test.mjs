// モーター研究室の完了台帳・実処理キュー・冪等性の限定テスト。
// 実関数(motorLabAggregate)をハンドラとして実行し、日×開催の受領書(per_meet_receipts)で判定する。
//  - 2バッチ(7場+7場=14場/168R)でも日別の件数・受領書が合算される
//  - 更新と作成は両方必ず実行され、戻り値不明なら内容照合する
//  - 前回合格した開催が再確認で不合格なら降格し、日を完了にしない
//  - 過去日の再実行で、より新しい累積行(MotorLabStat/MotorLabMeet)を巻き戻さない・削除しない
//  - 気象観測はrace_idごとの配列で渡し、評価時点より後は使わない
//  - 初日開催の前日サンプル0は「確定したサンプル不足」で、完了を止めない
//  - レース0件の日は非開催と確定できないため完了にしない
//  - plan はロックも書込みもしない / 予想用の校正・activation・保存済み予想に書き込まない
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
  'readByRaceIds', 'RATE_HINT', 'MEET_RESEARCH_REVISION', 'buildResearchRows', 'researchCoverage', 'researchCutoff',
  'querySummary', 'readFailure', 'trackRead', 'mergeDiag',
  executable,
);

// 読取診断の実装(entry と同型)。段階・失敗コード・HTTP状態・再試行可否を残す。
function querySummary(query) {
  const out = {};
  for (const [key, value] of Object.entries(query || {})) {
    if (Array.isArray(value)) { out[key] = `array(${value.length})`; continue; }
    if (value && typeof value === 'object') {
      const inner = {};
      for (const [op, raw] of Object.entries(value)) {
        if (Array.isArray(raw)) inner[op] = `array(${raw.length})`;
        else if (typeof raw === 'string' && raw.length > 32) inner[op] = `${raw.slice(0, 10)}…`;
        else inner[op] = raw;
      }
      out[key] = inner;
      continue;
    }
    out[key] = typeof value === 'string' && value.length > 32 ? `${value.slice(0, 10)}…` : value;
  }
  return out;
}
function readFailure(error) {
  const message = String(error?.message || error);
  const matched = message.match(/\b([45]\d{2})\b/);
  const status = matched ? Number(matched[1]) : null;
  const rate = /429|rate.?limit|too many/i.test(message) || status === 429;
  const code = rate ? 'RATE_LIMITED'
    : message === 'BUDGET' ? 'BUDGET'
      : status === 401 || status === 403 ? `HTTP_${status}`
        : message.includes('INCOMPLETE_READ') ? 'READ_TIMEOUT'
          : 'READ_FAILED';
  return {code, status, rate, retryable: rate ? false : status ? status >= 500 : true};
}
async function trackRead(diag, meta, run) {
  const startedAt = Date.now();
  const entry = {
    stage: meta.stage, entity: meta.entity, date: meta.date || null, venue: meta.venue || null,
    meet_key: meta.meet_key || null, query: meta.query ? querySummary(meta.query) : null,
    max_pages: meta.maxPages ?? null, rows: 0, ok: true, ms: 0,
    read_failure_code: null, http_status: null, retryable_read: null,
  };
  try {
    const value = await run();
    entry.rows = Array.isArray(value) ? value.length : 0;
    return value;
  } catch (error) {
    const failure = readFailure(error);
    entry.ok = false;
    entry.read_failure_code = failure.code;
    entry.http_status = failure.status;
    entry.retryable_read = failure.retryable;
    entry.error = String(error?.message || error).slice(0, 120);
    const wrapped = new Error(String(error?.message || error));
    wrapped.readFailure = failure;
    wrapped.readStage = meta.stage;
    throw wrapped;
  } finally {
    entry.ms = Date.now() - startedAt;
    if (diag) diag.push(entry);
  }
}
function mergeDiag(entries) {
  const stages = new Map();
  for (const entry of entries) {
    const key = `${entry.stage}|${entry.entity}`;
    const current = stages.get(key) || {stage: entry.stage, entity: entry.entity, ok: 0, fail: 0, rows: 0, ms: 0};
    current.ok += entry.ok ? 1 : 0;
    current.fail += entry.ok ? 0 : 1;
    current.rows += Number(entry.rows) || 0;
    current.ms += Number(entry.ms) || 0;
    stages.set(key, current);
  }
  const failed = entries.filter((entry) => !entry.ok);
  return {
    at: new Date().toISOString(), reads: entries.length, failures: failed.length,
    truncated: failed.length > 40,
    stages: [...stages.values()].sort((a, b) => String(a.stage).localeCompare(String(b.stage))),
    failure_details: failed.slice(0, 40),
  };
}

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
    if ('$gt' in condition && (!rowValue || String(rowValue) <= String(condition.$gt))) return false;
    if ('$gte' in condition && String(rowValue) < String(condition.$gte)) return false;
    if ('$lte' in condition && String(rowValue) > String(condition.$lte)) return false;
    if ('$ne' in condition) return String(rowValue) !== String(condition.$ne);
    return true;
  }
  return String(rowValue ?? '') === String(condition ?? '');
};
const matches = (row, query) => Object.entries(query || {}).every(([key, value]) => matchValue(row[key], value));

function makeDb(seed = {}, options = {}) {
  const state = {failWhen: options.failWhen || (() => false), silent: options.silent || []};
  let seq = 0;
  const tables = new Map(Object.entries(seed).map(([name, rows]) => [name, rows.map((row) => ({...row}))]));
  const writes = [];
  const deletes = [];
  const calls = [];
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const entity = (name) => ({
    async filter(query = {}, opts = {}) {
      calls.push({name, query});
      const failure = state.failWhen(name, query);
      // 文字列を返した時はその内容(HTTP状態など)で失敗させる。
      if (failure) throw new Error(typeof failure === 'string' ? failure : 'INCOMPLETE_READ:page_read_failed_or_timed_out');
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
      return state.silent.includes('bulkCreate') ? undefined : structuredClone(created);
    },
    async bulkUpdate(rows) {
      for (const {id, ...data} of rows) {
        const row = table(name).find((item) => item.id === id);
        if (row) Object.assign(row, data);
      }
      writes.push({name, kind: 'bulkUpdate', rows: rows.length});
      return state.silent.includes('bulkUpdate') ? undefined : structuredClone(rows);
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
  return {sr, table, writes, deletes, calls, state};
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
  // 同じDBを再実行する時は、この実行の失敗条件で置き換える(前回の条件を引きずらない)。
  if (options.db) {
    db.state.failWhen = options.failWhen || (() => false);
    db.state.silent = options.silent || [];
  }
  const client = {auth: {me: async () => ({role: 'admin'})}, asServiceRole: {entities: db.sr}};
  const build = options.buildResearchRows || meetResearch.buildResearchRows;
  const handler = factory(
    () => client, readRows, () => TODAY, async () => { db.locks = (db.locks || 0) + 1; return {id: 'lock'}; }, async () => {},
    motorLab.MOTOR_LAB_REVISION, motorLab.buildSlots, motorLab.aggregateMotors, motorLab.meetSummaryRow,
    motorLab.meetIdentity, motorLab.motorDayHash, motorLab.motorDayOutcome, motorLab.stableHash32,
    shift, clamp, sanitizeDates, readByRaceIds, /429|rate.?limit|too many/i,
    meetResearch.MEET_RESEARCH_REVISION, build, meetResearch.researchCoverage, meetResearch.researchCutoff,
    querySummary, readFailure, trackRead, mergeDiag,
  );
  const response = await handler(new Request('https://test.invalid/motorLab', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
  }));
  return {body: await response.json(), status: response.status, db};
}

const race = (date, venue, number, start = date, series = 'テスト杯') => ({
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
/** 1場ぶん(12レース)のレース・出走表・結果。 */
function venueDay(venue, date, start = date, count = 12) {
  const races = Array.from({length: count}, (_, index) => race(date, venue, index + 1, start));
  return {
    races,
    entries: races.flatMap((row) => [1, 2, 3, 4, 5, 6].map((boat) => entry(row, boat))),
    results: races.map(result),
  };
}
const meetKeyOf = (row) => motorLab.meetIdentity(row).meet_key;
const dayOf = (db, date) => db.table('MotorLabDay').find((row) => row.race_date === date) || null;

test('2バッチ(7場+7場=14場/168R)でも受領書と件数が合算される', async () => {
  const venues = Array.from({length: 14}, (_, index) => String(index + 1).padStart(2, '0'));
  const parts = venues.map((venue) => venueDay(venue, YESTERDAY));
  const seed = {
    Race: parts.flatMap((part) => part.races),
    RaceEntry: parts.flatMap((part) => part.entries),
    RaceResult: parts.flatMap((part) => part.results),
  };
  const first = await run({action: 'rebuild', dates: [YESTERDAY], meet_limit: 7}, seed);
  const firstDay = first.body.per_date[0];
  assert.equal(firstDay.races, 168);
  assert.equal(firstDay.meets, 14);
  assert.equal(firstDay.meets_processed, 7, '1回目は7場だけ実処理する');
  assert.equal(firstDay.complete, false);
  assert.equal(firstDay.reason, 'MEET_UNPROCESSED');
  assert.equal(dayOf(first.db, YESTERDAY).status, 'PARTIAL');
  assert.equal(dayOf(first.db, YESTERDAY).slots, 7 * 72, '1回目の件数が残る');
  assert.equal(Object.keys(dayOf(first.db, YESTERDAY).per_meet_receipts).length, 7);

  const second = await run({action: 'rebuild', dates: [YESTERDAY], meet_limit: 7}, {}, {db: first.db});
  const secondDay = second.body.per_date[0];
  assert.equal(secondDay.meets_processed, 14);
  assert.equal(secondDay.complete, true, '14場すべての受領書が揃えば完了');
  const day = dayOf(second.db, YESTERDAY);
  assert.equal(day.status, 'APPLIED');
  assert.equal(day.slots, 168 * 6, '全14場の艇数が合算される');
  assert.equal(day.meets_processed, 14);
  assert.equal(Object.keys(day.per_meet_receipts).length, 14);
  assert.equal(day.research_rows, 0, '初日開催は前日サンプル0');
  assert.equal(day.reason, null);
});

test('更新と作成は両方実行し、戻り値不明なら内容照合する', async () => {
  const part = venueDay('01', YESTERDAY);
  const meetKey = meetKeyOf(part.races[0]);
  const out = await run({action: 'rebuild', dates: [YESTERDAY]}, {
    Race: part.races,
    RaceEntry: part.entries,
    RaceResult: part.results,
    MotorLabStat: [1, 2, 3].map((motor) => ({
      id: `s-${motor}`, meet_key: meetKey, motor_number: motor, stats: {runs: 1}, official: {m2: 1}, revision: 'OLD', built_at: '2026-12-15T00:00:00.000Z',
    })),
  }, {silent: ['bulkUpdate']});
  const kinds = out.db.writes.filter((row) => row.name === 'MotorLabStat');
  assert.ok(kinds.some((row) => row.kind === 'bulkUpdate'), '更新を実行する');
  assert.ok(kinds.some((row) => row.kind === 'bulkCreate'), '戻り値不明でも作成を実行する(短絡しない)');
  assert.equal(out.db.table('MotorLabStat').length, 6, '6艇ぶんの行になる');
  assert.equal(dayOf(out.db, YESTERDAY).status, 'APPLIED');
});

test('前回合格した開催が再確認で不合格なら降格し、日を完了にしない', async () => {
  const part = venueDay('01', YESTERDAY);
  const meetKey = meetKeyOf(part.races[0]);
  const first = await run({action: 'rebuild', dates: [YESTERDAY]}, {
    Race: part.races, RaceEntry: part.entries, RaceResult: part.results,
  });
  assert.equal(dayOf(first.db, YESTERDAY).status, 'APPLIED');
  assert.equal(dayOf(first.db, YESTERDAY).per_meet_receipts[meetKey].qualified, true);

  // 再確認で同じ登録番号のモーター行が重複していたら、その開催は合格にしない。
  first.db.table('MotorLabStat').push({id: 'dup', meet_key: meetKey, motor_number: 1, stats: {}, official: {}});
  const second = await run({action: 'rebuild', dates: [YESTERDAY]}, {}, {db: first.db});
  const day = dayOf(second.db, YESTERDAY);
  assert.equal(day.status, 'PARTIAL');
  assert.equal(day.reason, 'MOTOR_WRITE_REJECTED');
  assert.equal(day.per_meet_receipts[meetKey].qualified, false, '以前の合格受領書を残さない');
  assert.deepEqual(day.pending_meets, [meetKey]);
  assert.equal(second.body.per_date[0].complete, false);
});

test('過去日の再実行では、より新しい累積行を巻き戻さず削除もしない', async () => {
  const prev = venueDay('01', DAY_BEFORE, DAY_BEFORE);
  const latest = venueDay('01', YESTERDAY, DAY_BEFORE);
  const meetKey = meetKeyOf(prev.races[0]);
  const statRows = [1, 2, 3, 4, 5, 6].map((motor) => ({
    id: `s-${motor}`, meet_key: meetKey, motor_number: motor, revision: motorLab.MOTOR_LAB_REVISION,
    built_at: `${YESTERDAY}T05:00:00.000Z`, stats: {runs: 24, avg_finish: 3.5}, official: {m2: 5},
  }));
  const meetRow = {
    id: 'meet-1', meet_key: meetKey, meet_row_key: meetKey, venue_code: '01', revision: motorLab.MOTOR_LAB_REVISION,
    status: 'READY', measured_to: YESTERDAY, measured_from: DAY_BEFORE, motor_count: 6,
    content_hash: 'latest-hash', built_at: `${YESTERDAY}T05:00:00.000Z`,
  };
  const out = await run({action: 'rebuild', dates: [DAY_BEFORE]}, {
    Race: [...prev.races, ...latest.races],
    RaceEntry: [...prev.entries, ...latest.entries],
    RaceResult: [...prev.results, ...latest.results],
    MotorLabStat: statRows,
    MotorLabMeet: [meetRow],
  });
  const day = dayOf(out.db, DAY_BEFORE);
  assert.equal(day.per_meet_receipts[meetKey].reference_only, true, '古い日は日別参照だけ');
  assert.equal(day.reference_only_meets, 1);
  const after = out.db.table('MotorLabMeet').find((row) => row.meet_key === meetKey);
  assert.equal(after.content_hash, 'latest-hash', '累積の開催行を上書きしない');
  assert.equal(after.measured_to, YESTERDAY);
  assert.equal(after.built_at, `${YESTERDAY}T05:00:00.000Z`);
  assert.deepEqual(out.db.table('MotorLabStat').map((row) => row.stats.runs), [24, 24, 24, 24, 24, 24], '累積の実測を巻き戻さない');
  assert.deepEqual(out.db.deletes, [], '削除しない');
});

test('気象観測はrace_idごとの配列で渡し、評価時点より後は使わない', async () => {
  const prev = venueDay('01', DAY_BEFORE, DAY_BEFORE, 3);
  const today = venueDay('01', YESTERDAY, DAY_BEFORE, 3);
  let captured = null;
  const spy = (args) => { captured = args; return meetResearch.buildResearchRows(args); };
  await run({action: 'rebuild', dates: [YESTERDAY]}, {
    Race: [...prev.races, ...today.races],
    RaceEntry: [...prev.entries, ...today.entries],
    RaceResult: [...prev.results, ...today.results],
    V7WeatherObservation: [
      {id: 'wx-1', race_id: prev.races[0].id, race_date: DAY_BEFORE, kind: 'RESULT_ACTUAL', observed_at: `${DAY_BEFORE}T06:10:00Z`, wind_speed: 3, wave_height: 2, water_temp: 18, quality: 'COMPLETE'},
      {id: 'wx-2', race_id: prev.races[0].id, race_date: DAY_BEFORE, kind: 'RESULT_ACTUAL', observed_at: `${DAY_BEFORE}T06:20:00Z`, wind_speed: 4, wave_height: 2, water_temp: 18, quality: 'COMPLETE'},
      {id: 'wx-3', race_id: prev.races[0].id, race_date: DAY_BEFORE, kind: 'RESULT_ACTUAL', observed_at: `${YESTERDAY}T06:10:00Z`, wind_speed: 9, wave_height: 5, water_temp: 20, quality: 'COMPLETE'},
    ],
  }, {buildResearchRows: spy});
  assert.ok(captured, '研究評価を作る');
  const list = captured.observationsByRace.get(prev.races[0].id);
  assert.ok(Array.isArray(list), '観測は配列で渡す');
  assert.equal(list.length, 2, '評価時点より後の観測は渡さない');
  assert.deepEqual(list.map((row) => row.id), ['wx-2', 'wx-1'], '新しい観測を先に並べる(訂正を拾う)');
});

test('初日開催の前日サンプル0は「確定したサンプル不足」で、完了を止めない', async () => {
  const part = venueDay('05', YESTERDAY, YESTERDAY);
  const out = await run({action: 'rebuild', dates: [YESTERDAY]}, {
    Race: part.races, RaceEntry: part.entries, RaceResult: part.results,
  });
  const day = dayOf(out.db, YESTERDAY);
  const receipt = Object.values(day.per_meet_receipts)[0];
  assert.equal(receipt.research_rows, 0);
  assert.equal(receipt.research_status, 'CONFIRMED', '未取得ではなく確定したサンプル不足');
  assert.equal(day.status, 'APPLIED');
  assert.equal(day.research_rows, 0);
});

test('レース0件の日は非開催と確定できないため完了にせず、判定済みだけ進める', async () => {
  const out = await run({action: 'incremental'});
  assert.deepEqual(out.body.completed_dates, []);
  assert.equal(dayOf(out.db, YESTERDAY).status, 'PARTIAL');
  assert.equal(dayOf(out.db, YESTERDAY).reason, 'NO_RACES');
  const build = out.db.table('MotorLabBuild')[0];
  assert.equal(build.last_date, null, '完了していない日をlast_dateにしない');
  assert.equal(build.last_checked_date, YESTERDAY, '判定済みは別に進める');
  assert.deepEqual(build.skipped_dates, [DAY_BEFORE, YESTERDAY]);
});

test('読取失敗の日は完了にせず、カーソルも進めない', async () => {
  const part = venueDay('01', YESTERDAY);
  const out = await run({action: 'incremental'}, {
    Race: part.races, RaceEntry: part.entries, RaceResult: part.results,
  }, {failWhen: (name, query) => name === 'MotorLabStat' && query?.meet_key});
  assert.equal(out.body.ok, false);
  assert.equal(out.body.stopped, undefined, '読取失敗で全体を停止しない');
  assert.equal(out.body.per_date[0].read_failures, 1);
  assert.deepEqual(out.body.completed_dates, []);
  assert.ok(out.body.incomplete_dates.some((row) => row.date === YESTERDAY && row.reason === 'READ_INCOMPLETE'));
  assert.equal(dayOf(out.db, YESTERDAY).status, 'PARTIAL');
  assert.equal(dayOf(out.db, YESTERDAY).reason, 'READ_INCOMPLETE');
  assert.equal(out.db.table('MotorLabBuild')[0].last_date, null);
});

test('1開催の読取失敗で他の開催を止めず、失敗は診断に残して巡回する', async () => {
  const one = venueDay('01', YESTERDAY);
  const two = venueDay('02', YESTERDAY);
  const meetOne = meetKeyOf(one.races[0]);
  const seed = {
    Race: [...one.races, ...two.races],
    RaceEntry: [...one.entries, ...two.entries],
    RaceResult: [...one.results, ...two.results],
  };
  const first = await run({action: 'rebuild', dates: [YESTERDAY], meet_limit: 2}, seed,
    {failWhen: (name, query) => (name === 'MotorLabStat' && query?.meet_key === meetOne)});
  const day = dayOf(first.db, YESTERDAY);
  assert.equal(first.body.ok, false);
  assert.equal(first.body.stopped, undefined, '読取失敗で全体を停止しない');
  assert.equal(first.body.per_date[0].read_failures, 1);
  assert.equal(day.status, 'PARTIAL');
  assert.equal(day.reason, 'READ_INCOMPLETE');
  // 失敗しなかった開催は受領書が残る(進捗0にしない)。
  assert.equal(day.per_meet_receipts[meetKeyOf(two.races[0])].qualified, true);
  assert.equal(day.meets_processed, 1);
  // 診断は last_summary・受領書の外に残る。
  const build = first.db.table('MotorLabBuild')[0];
  assert.equal(build.last_summary.read_diagnostics, undefined);
  assert.equal(day.per_meet_receipts[meetOne], undefined);
  const failure = build.read_diagnostics.failure_details[0];
  assert.deepEqual([failure.stage, failure.entity, failure.venue, failure.meet_key],
    ['stat_rows', 'MotorLabStat', '01', meetOne]);
  assert.equal(failure.read_failure_code, 'READ_TIMEOUT');
  assert.equal(failure.http_status, null);
  assert.equal(failure.retryable_read, true);
  assert.deepEqual(failure.query, {meet_key: meetOne});
  // 失敗が解消すれば、巡回して同じ日を完了できる。
  const second = await run({action: 'rebuild', dates: [YESTERDAY], meet_limit: 2}, {}, {db: first.db});
  assert.equal(second.body.per_date[0].complete, true);
  assert.equal(dayOf(second.db, YESTERDAY).status, 'APPLIED');
});

test('429は再試行せず即停止し、診断にRATE_LIMITEDを残す', async () => {
  const one = venueDay('01', YESTERDAY);
  const two = venueDay('02', YESTERDAY);
  let statReads = 0;
  const out = await run({action: 'rebuild', dates: [YESTERDAY], meet_limit: 2}, {
    Race: [...one.races, ...two.races],
    RaceEntry: [...one.entries, ...two.entries],
    RaceResult: [...one.results, ...two.results],
  }, {failWhen: (name) => {
    if (name !== 'MotorLabStat') return false;
    statReads += 1;
    return '429 Too Many Requests';
  }});
  assert.equal(statReads, 1, '追加リトライをしない');
  assert.equal(out.body.stopped, 'RATE_LIMITED');
  assert.equal(out.body.ok, false);
  assert.equal(out.body.per_date[0].meets_processed, 0);
  const failure = out.db.table('MotorLabBuild')[0].read_diagnostics.failure_details[0];
  assert.equal(failure.read_failure_code, 'RATE_LIMITED');
  assert.equal(failure.http_status, 429);
  assert.equal(failure.retryable_read, false);
});

test('plan は venue_codes の場だけを段階別に検証し、ロックも書込みもしない', async () => {
  const one = venueDay('01', YESTERDAY);
  const two = venueDay('02', YESTERDAY);
  const target = venueDay('17', YESTERDAY);
  const meetKey = meetKeyOf(target.races[0]);
  const out = await run({action: 'plan', dates: [YESTERDAY], venue_codes: ['17']}, {
    Race: [...one.races, ...two.races, ...target.races],
    RaceEntry: [...one.entries, ...two.entries, ...target.entries],
    RaceResult: [...one.results, ...two.results, ...target.results],
    MotorLabMeet: [{id: 'meet-17', meet_key: meetKey, meet_row_key: meetKey, venue_code: '17',
      revision: motorLab.MOTOR_LAB_REVISION, status: 'NO_SAMPLE', measured_from: null, measured_to: null, motor_count: 0}],
    MotorLabDay: [{id: 'day-1', race_date: YESTERDAY, revision: motorLab.MOTOR_LAB_REVISION, status: 'PARTIAL',
      meets_expected: 14, meets_processed: 10, slots: 720, research_rows: 318, pending_meets: ['a', 'b'],
      per_meet_receipts: {a: {qualified: true}, b: {qualified: true}}}],
  });
  assert.equal(out.body.mode, 'venues');
  assert.equal(out.body.venue_codes[0], '17');
  const plan = out.body.dates[0];
  assert.equal(plan.venues.length, 1, '指定した場だけを見る');
  const venue = plan.venues[0];
  assert.equal(venue.venue_code, '17');
  assert.deepEqual([venue.day_races, venue.results, venue.entries, venue.stat_rows, venue.meet_rows],
    [12, 12, 72, 0, 1]);
  assert.deepEqual([venue.result_duplicates, venue.entry_duplicates, venue.stat_duplicate_motors], [0, 0, 0]);
  assert.equal(venue.verdict, 'READY');
  assert.deepEqual(venue.stages.map((stage) => stage.stage),
    ['race_window', 'results', 'entries', 'stat_rows', 'meet_row', 'research_prior']);
  assert.ok(venue.stages.every((stage) => stage.ok === true));
  assert.equal(venue.meet.status, 'NO_SAMPLE');
  assert.equal(plan.day.meets_processed, 10, '既存の受領書は保持されている');
  assert.equal(plan.day.receipts_kept, 2);
  assert.equal(out.db.locks, undefined, 'ロックを取らない');
  assert.deepEqual(out.db.writes, [], '何も書かない');
});

test('最新の確定日を先に処理し、古い日の読取失敗が最新日を止めない', async () => {
  const part = venueDay('01', YESTERDAY);
  const out = await run({action: 'incremental'}, {
    Race: part.races, RaceEntry: part.entries, RaceResult: part.results,
    MotorLabBuild: [{id: 'build-1', name: 'default', last_checked_date: YESTERDAY,
      unprocessed_dates: ['2026-12-10'], revision: motorLab.MOTOR_LAB_REVISION}],
  }, {failWhen: (name, query) => (name === 'Race' && query?.race_date === '2026-12-10')});
  assert.equal(out.body.per_date[0].date, YESTERDAY, '最新日を先に処理する');
  assert.deepEqual(out.body.completed_dates, [YESTERDAY]);
  assert.ok(out.body.incomplete_dates.some((row) => row.date === '2026-12-10' && row.reason === 'READ_INCOMPLETE'));
  assert.equal(out.body.stopped, undefined, '古い日の失敗で全体を止めない');
});

test('気象は必要なレースIDだけを読み、初日開催では読まない', async () => {
  const prev = venueDay('01', DAY_BEFORE, DAY_BEFORE, 3);
  const today = venueDay('01', YESTERDAY, DAY_BEFORE, 3);
  const firstDay = venueDay('05', YESTERDAY, YESTERDAY, 3);
  const out = await run({action: 'rebuild', dates: [YESTERDAY]}, {
    Race: [...prev.races, ...today.races, ...firstDay.races],
    RaceEntry: [...prev.entries, ...today.entries, ...firstDay.entries],
    RaceResult: [...prev.results, ...today.results, ...firstDay.results],
  });
  const weatherReads = out.db.calls.filter((row) => row.name === 'V7WeatherObservation');
  assert.equal(weatherReads.length, 1, '初日開催では気象を読まない');
  const ids = weatherReads[0].query.race_id.$in;
  assert.equal(ids.length, prev.races.length, '前日以前のレースIDだけに絞る');
  assert.deepEqual([...ids].sort(), prev.races.map((race) => race.id).sort());
});

test('未処理の開催は次回の実行で再開し、日単位で完了する', async () => {
  const one = venueDay('01', YESTERDAY);
  const two = venueDay('02', YESTERDAY);
  const seed = {
    Race: [...one.races, ...two.races],
    RaceEntry: [...one.entries, ...two.entries],
    RaceResult: [...one.results, ...two.results],
  };
  const first = await run({action: 'rebuild', dates: [YESTERDAY], meet_limit: 1}, seed);
  const firstDay = first.body.per_date[0];
  assert.equal(firstDay.complete, false);
  assert.equal(firstDay.reason, 'MEET_UNPROCESSED');
  assert.equal(firstDay.meets_processed, 1);
  assert.equal(firstDay.pending_meets, 1);
  assert.equal(first.db.table('MotorLabBuild')[0].meet_cursor, 1, 'カーソルは実処理できた開催の次を指す');

  const second = await run({action: 'rebuild', dates: [YESTERDAY], meet_limit: 1}, {}, {db: first.db});
  assert.equal(second.body.per_date[0].meets_processed, 2);
  assert.equal(second.body.per_date[0].complete, true);
  assert.equal(dayOf(second.db, YESTERDAY).status, 'APPLIED');
});

test('重複したモーター行がある開催は書かずに拒否し、完了にしない', async () => {
  const part = venueDay('01', YESTERDAY);
  const meetKey = meetKeyOf(part.races[0]);
  const out = await run({action: 'rebuild', dates: [YESTERDAY]}, {
    Race: part.races, RaceEntry: part.entries, RaceResult: part.results,
    MotorLabStat: [
      {id: 's-1', meet_key: meetKey, motor_number: 1, stats: {runs: 1}, official: {}},
      {id: 's-2', meet_key: meetKey, motor_number: 1, stats: {runs: 1}, official: {}},
    ],
  });
  const day = dayOf(out.db, YESTERDAY);
  assert.equal(day.reason, 'MOTOR_WRITE_REJECTED');
  assert.equal(day.status, 'PARTIAL');
  assert.equal(out.db.table('MotorLabStat').filter((item) => Number(item.motor_number) === 1).length, 2, '重複行を増やさない');
  assert.deepEqual(out.db.deletes, []);
});

test('結果が未確定の開催は完了にせず、削除もしない', async () => {
  const part = venueDay('01', YESTERDAY, YESTERDAY, 2);
  const meetKey = meetKeyOf(part.races[0]);
  // 2R目はまだ発走前(結果未確定)。欠損ではなく「未確定」として扱う。
  const races = [part.races[0], {...part.races[1], status: 'before'}];
  const out = await run({action: 'rebuild', dates: [YESTERDAY]}, {
    Race: races,
    RaceEntry: part.entries,
    RaceResult: [result(part.races[0])],
    MotorLabStat: [{id: 's-9', meet_key: meetKey, motor_number: 99, stats: {runs: 1}, official: {}}],
  });
  const day = dayOf(out.db, YESTERDAY);
  assert.equal(day.reason, 'RACES_PENDING');
  assert.equal(day.status, 'PARTIAL');
  assert.deepEqual(out.db.deletes, []);
  assert.equal(out.db.table('MotorLabStat').some((item) => Number(item.motor_number) === 99), true);
});

test('plan はロックも書込みもせず、受領書の差分を返す', async () => {
  const part = venueDay('01', YESTERDAY);
  const out = await run({action: 'plan', dates: [YESTERDAY]}, {
    Race: part.races, RaceEntry: part.entries, RaceResult: part.results,
  });
  assert.equal(out.body.dry_run, true);
  assert.equal(out.body.dates[0].races, 12);
  assert.equal(out.body.dates[0].meets_found, 1);
  assert.equal(out.body.dates[0].next, 'REBUILD');
  assert.equal(out.db.locks, undefined, 'ロックを取らない');
  assert.deepEqual(out.db.writes, [], '何も書かない');
});

test('日付境界と受領書の完了条件', () => {
  const key = '01|2026-12-16|x';
  assert.deepEqual(motorLab.motorDayOutcome({date: TODAY, today: TODAY, races: 12}), {complete: false, reason: 'DAY_NOT_ENDED'});
  assert.deepEqual(motorLab.motorDayOutcome({date: YESTERDAY, today: TODAY, races: 0}), {complete: false, reason: 'NO_RACES'});
  assert.deepEqual(motorLab.motorDayOutcome({date: YESTERDAY, today: TODAY, races: 12, meetKeys: [key]}), {complete: false, reason: 'MEET_UNPROCESSED'});
  const partial = {[key]: {qualified: false, reason: 'NO_SAMPLE'}};
  assert.deepEqual(motorLab.motorDayOutcome({date: YESTERDAY, today: TODAY, races: 12, meetKeys: [key], receipts: partial}), {complete: false, reason: 'NO_SAMPLE'});
  const ok = {[key]: {qualified: true}};
  assert.deepEqual(motorLab.motorDayOutcome({date: YESTERDAY, today: TODAY, races: 12, meetKeys: [key], receipts: ok}), {complete: true, reason: null});
  // 開始日が無いレースは日別暫定キーになり、別の日のレースと同じ開催にまとめない。
  const noStart = {...race(YESTERDAY, '01', 1), series_start_date: null};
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
test('定期処理は確定済の開催の詳細や気象を再読取せず、差分だけ確認する', async () => {
  const part = venueDay('01', YESTERDAY);
  const first = await run({action: 'rebuild', dates: [YESTERDAY]}, {Race: part.races, RaceEntry: part.entries, RaceResult: part.results});
  const before = first.db.calls.length;
  const second = await run({action: 'incremental'}, {}, {db: first.db});
  assert.equal(second.body.per_date[0].status, 'UNCHANGED');
  const reads = first.db.calls.slice(before);
  assert.ok(reads.some(r => r.name === 'RaceResult' && r.query.updated_date?.$gt));
  assert.ok(!reads.some(r => r.name === 'MotorLabStat' || r.name === 'V7WeatherObservation'));
});
test('確定日でも結果の後着訂正があった開催だけ再検証する', async () => {
  const one = venueDay('01', YESTERDAY), two = venueDay('02', YESTERDAY);
  const first = await run({action:'rebuild',dates:[YESTERDAY]}, {Race:[...one.races,...two.races], RaceEntry:[...one.entries,...two.entries], RaceResult:[...one.results,...two.results]});
  first.db.table('RaceResult')[0].updated_date = '2099-01-01T00:00:00Z';
  const before = first.db.calls.length;
  const next = await run({action:'incremental'}, {}, {db:first.db});
  assert.equal(next.body.per_date[0].complete,true);
  const stats = first.db.calls.slice(before).filter(r=>r.name==='MotorLabStat');
  assert.equal(stats.length,1);
  assert.equal(stats[0].query.meet_key,meetKeyOf(one.races[0]));
});
test('気象の読取失敗を観測ゼロとみなさず、開催を合格にしない', async () => {
  const prev=venueDay('01',DAY_BEFORE,DAY_BEFORE,2), current=venueDay('01',YESTERDAY,DAY_BEFORE,2);
  const out=await run({action:'rebuild',dates:[YESTERDAY]}, {Race:[...prev.races,...current.races],RaceEntry:[...prev.entries,...current.entries],RaceResult:[...prev.results,...current.results]}, {failWhen:name=>name==='V7WeatherObservation'});
  assert.equal(dayOf(out.db,YESTERDAY).status,'PARTIAL');
  assert.equal(out.body.per_date[0].meets_processed,0);
});

test('定期の全開催上限24で14場168Rを1回の実行で完了できる', async () => {
  const parts=Array.from({length:14},(_,i)=>venueDay(String(i+1).padStart(2,'0'),YESTERDAY));
  const out=await run({action:'incremental',meet_limit:24,budget_ms:55000}, {
    Race:parts.flatMap(p=>p.races),RaceEntry:parts.flatMap(p=>p.entries),RaceResult:parts.flatMap(p=>p.results)
  });
  const day=dayOf(out.db,YESTERDAY);
  assert.equal(day.status,'APPLIED');
  assert.equal(day.meets_processed,14);
  assert.equal(day.slots,1008);
});
