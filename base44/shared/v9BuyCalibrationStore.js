// V9 BUY判定の校正ストア。
// 日次処理で、保存済みの締切前FINAL予想と確定結果から1レース1行の圧縮サンプルを
// 追記し、そのサンプルだけで校正係数を学習期間→評価期間の順に求めて1件保存する。
// 予想生成時は校正レコードを1回読むだけで、直前生成のDB負荷を増やさない。
import {readV8Rows, jstDate, dateValid} from './v8Repository.js';
import {acquireLock, releaseLock} from './concurrencyLock.js';
import {V9_MODEL_REVISION} from './v9AdaptiveEngine.js';
import {V9_FORECAST_REVISION} from './v9LiveForecast.js';
import {buildV9BuySamples, fitV9BuyGate, validateV9BuyGate,
  V9_BUY_GATE_ENGINE, V9_BUY_STAGE} from './v9BuyGate.js';

export const V9_BUY_GATE_LOOKBACK_DAYS = 10;
export const V9_BUY_SAMPLE_REVISION = 'V9_BUY_SAMPLE_1';
const CURSOR_KEY = 'V9_BUY_GATE_SAMPLE_CURSOR';
// 校正に必要な項目だけを読む(全120通りの確率分布や本文は読まない)。
const FORECAST_FIELDS = ['id', 'race_id', 'race_key', 'race_date', 'stage', 'revision', 'record_mode',
  'generated_at', 'deadline', 'created_date', 'final_selection'];
const RESULT_FIELDS = ['id', 'race_id', 'result_trifecta', 'payout', 'is_finished', 'result_status'];
const SAMPLE_FIELDS = ['id', 'sample_key', 'race_key', 'race_date', 'generated_at', 'deadline',
  'ticket_count', 'set_probability', 'recovery', 'hit', 'payout', 'realized_recovery'];
const list = value => Array.isArray(value) ? value : value?.items || [];
const chunks = (rows, size) => {
  const out = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
};
const shift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
let cache = null;

export async function loadV9BuyGate(sr, {asOf = new Date().toISOString(), stage = V9_BUY_STAGE,
  modelRevision = V9_MODEL_REVISION} = {}) {
  const now = Date.now(), at = Date.parse(asOf);
  if (!cache || cache.sr !== sr || now - cache.loaded > 60000) {
    const rows = list(await sr.EngineCalibration.filter({engine: V9_BUY_GATE_ENGINE, stage: V9_BUY_STAGE},
      {sort: '-computed_at', limit: 8}));
    cache = {sr, loaded: now, rows};
  }
  const available = row => {
    const value = Date.parse(String(row?.available_at || ''));
    return Number.isFinite(value) && Number.isFinite(at) && value <= at;
  };
  const candidates = cache.rows.filter(available);
  const record = candidates.find(row => validateV9BuyGate(row, {asOf, stage, modelRevision}).ok)
    || candidates[0] || null;
  return {record, check: validateV9BuyGate(record, {asOf, stage, modelRevision}), status: record?.status || 'MISSING'};
}

async function saveGateRecord(sr, record) {
  const existing = list(await sr.EngineCalibration.filter({engine: V9_BUY_GATE_ENGINE,
    calibration_key: record.calibration_key}, {sort: '-computed_at', limit: 8}));
  const same = existing.find(row => row.sample_key === record.sample_key && row.status === record.status
    && row.version === record.version
    && JSON.stringify(row.parameter) === JSON.stringify(record.parameter)
    && JSON.stringify(row.metrics) === JSON.stringify(record.metrics));
  if (same) { cache = null; return {created: false, id: same.id, status: same.status}; }
  const created = await sr.EngineCalibration.create(record);
  if (!created?.id) throw new Error('V9_BUY_GATE_SAVE_NOT_CONFIRMED');
  cache = null;
  return {created: true, id: created.id, status: record.status};
}

async function readCursor(sr) {
  const rows = list(await sr.EngineCalibration.filter({calibration_key: CURSOR_KEY},
    {sort: '-computed_at', limit: 1}));
  const value = rows[0]?.parameter?.cursor_date;
  return typeof value === 'string' && dateValid(value) ? value : null;
}

async function saveCursor(sr, {cursorDate, asOf, processed}) {
  const rows = list(await sr.EngineCalibration.filter({calibration_key: CURSOR_KEY},
    {sort: '-computed_at', limit: 1}));
  const record = {engine: V9_BUY_GATE_ENGINE, model_id: V9_BUY_GATE_ENGINE + '_SAMPLE',
    calibration_key: CURSOR_KEY, revision: V9_BUY_SAMPLE_REVISION, stage: 'SAMPLE',
    version: V9_BUY_SAMPLE_REVISION, status: 'RUNNING', parameter: {cursor_date: cursorDate},
    metrics: {days: processed.length, samples: processed.reduce((total, row) => total + (row.created || 0), 0)},
    reasons: ['サンプル生成の続き位置'], selection: {processed}, sample_count: processed.length,
    computed_at: asOf, available_at: asOf};
  if (rows.length === 1) await sr.EngineCalibration.update(rows[0].id, record);
  else await sr.EngineCalibration.create(record);
}

// 1日分のサンプルを追記する。既に作ったレースは作り直さない。
async function buildDay(sr, {raceDate, asOf, budget}) {
  const forecasts = await readV8Rows(sr.V8RaceForecast,
    {race_date: raceDate, stage: 'FINAL', revision: V9_FORECAST_REVISION},
    {budget: Math.min(budget, Date.now() + 14000), maxPages: 5, fields: FORECAST_FIELDS});
  if (!forecasts.length) return {race_date: raceDate, created: 0, forecasts: 0, results: 0, rejected: {}};
  const raceIds = [...new Set(forecasts.map(row => row.race_id).filter(Boolean))];
  const results = [];
  for (const ids of chunks(raceIds, 50)) {
    if (Date.now() > budget - 5000) break;
    try {
      results.push(...await readV8Rows(sr.RaceResult, {race_id: {$in: ids}},
        {budget: Math.min(budget, Date.now() + 6000), maxPages: 4, fields: RESULT_FIELDS}));
    } catch { break; }
  }
  const built = buildV9BuySamples({forecasts, results, forecastRevision: V9_FORECAST_REVISION});
  const existing = new Set(list(await readV8Rows(sr.V9BuySample, {race_date: raceDate},
    {budget: Math.min(budget, Date.now() + 4000), maxPages: 3, fields: ['id', 'sample_key']}))
    .map(row => row.sample_key));
  const records = built.samples
    .filter(row => !existing.has(`${row.race_key}|${V9_BUY_SAMPLE_REVISION}`))
    .map(row => ({...row, sample_key: `${row.race_key}|${V9_BUY_SAMPLE_REVISION}`,
      revision: V9_BUY_SAMPLE_REVISION, built_at: asOf}));
  for (const batch of chunks(records, 100)) await sr.V9BuySample.bulkCreate(batch);
  return {race_date: raceDate, created: records.length, forecasts: forecasts.length,
    results: results.length, rejected: built.rejected};
}

export async function refreshV9BuyGate(client, {date = null, days = V9_BUY_GATE_LOOKBACK_DAYS,
  budgetMs = 55000, asOf = new Date().toISOString()} = {}) {
  const sr = client.asServiceRole.entities, started = Date.now();
  const end = started + Math.max(15000, Math.min(90000, Number(budgetMs) || 55000));
  const day = dateValid(date) && date <= jstDate(-1) ? date : jstDate(-1);
  const window = Math.max(1, Math.min(21, Number(days) || V9_BUY_GATE_LOOKBACK_DAYS));
  const oldest = shift(day, -(window - 1));
  const lock = await acquireLock(client, 'V9_BUY_GATE', 'v9BuyCalibration', 120000);
  if (!lock) return {ok: false, skipped: 'locked'};
  try {
    // 1) 圧縮サンプルを少しずつ追記する(前回の続きの日付から古い方へ)。
    const cursor = await readCursor(sr);
    let next = cursor && cursor >= oldest && cursor <= day ? cursor : day;
    const processed = [];
    while (Date.now() < end - 18000 && processed.length < 4) {
      const target = next;
      try {
        processed.push(await buildDay(sr, {raceDate: target, asOf, budget: Math.min(end - 12000, Date.now() + 20000)}));
      } catch (error) {
        processed.push({race_date: target, created: 0, error: String(error?.message || 'SAMPLE_BUILD_FAILED').slice(0, 120)});
      }
      const following = shift(target, -1);
      next = following < oldest ? day : following;
      if (next === day) break;
    }
    await saveCursor(sr, {cursorDate: next, asOf, processed});
    // 2) 保存済みの圧縮サンプルだけで校正・検証する。
    const samples = await readV8Rows(sr.V9BuySample, {race_date: {$gte: oldest, $lte: day}},
      {budget: Math.min(end - 6000, Date.now() + 12000), maxPages: 8, fields: SAMPLE_FIELDS});
    const record = fitV9BuyGate({samples: samples.map(row => ({...row})), asOf,
      stage: V9_BUY_STAGE, modelRevision: V9_MODEL_REVISION});
    const saved = await saveGateRecord(sr, record);
    return {ok: true, status: record.status, created: saved.created, record_id: saved.id,
      window: {from: oldest, to: day}, cursor_next: next, days_processed: processed,
      stored_samples: samples.length, parameter: record.parameter, reasons: record.reasons,
      metrics: record.metrics, comparison: record.comparison, train_period: record.train_period,
      eval_period: record.eval_period, observed_days: record.observed_days, duration_ms: Date.now() - started};
  } finally {
    await releaseLock(client, lock).catch(() => {});
  }
}