// V9 learning pipeline: settled races -> compact samples -> daily incremental
// condition counters -> one validated-on-a-later-period head-model record.
// Reuses the existing research table and race records; reads only a bounded
// window, writes only the two V9 stores plus an EngineCalibration candidate.
// It never touches a forecast, verification, result or the BUY policy.
import {readV8Rows, jstDate, dateValid} from './v8Repository.js';
import {buildRaceSample, V9_SAMPLE_REVISION} from './v9RaceSample.js';
import {mergeSample, statsFromRows, summarizeStats, V9_STAT_REVISION} from './v9ConditionStats.js';
import {fitHeadModel, V9_LEARNING_ENGINE} from './v9HeadLearning.js';
import {conditionOf, similarAnalysis} from './v9SimilarRaces.js';

const DAY = 86400000;
const shiftDate = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * DAY).toISOString().slice(0, 10);
const RESEARCH_FIELDS = ['id', 'research_key', 'race_key', 'race_id', 'race_date', 'venue_code', 'venue_name',
  'race_number', 'stage', 'record_mode', 'revision', 'revisions.research_table', 'environment', 'boats', 'result', 'coverage'];
const RACE_FIELDS = ['id', 'race_key', 'race_date', 'venue_code', 'venue_name', 'race_number', 'grade',
  'is_womens', 'series_day', 'program_role', 'race_type', 'status', 'deadline'];
const FIT_FIELDS = ['sample_key', 'race_date', 'venue_code', 'payout', 'payout_band', 'head_course',
  'winning_method', 'boats', 'learning', 'grade', 'is_womens', 'program_role', 'series_day'];
const STAGE_RANK = {FINAL: 3, PRE: 2, DAY_BEFORE: 1};
const clean = row => {
  const {id, created_date, updated_date, created_by_id, ...rest} = row;
  return rest;
};
const chunks = (rows, size) => {
  const out = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
};

function representativeResearch(rows = []) {
  const map = new Map();
  for (const row of rows) {
    if (!row?.race_key || row.record_mode === 'REPLAY') continue;
    const current = map.get(row.race_key);
    const rank = (STAGE_RANK[row.stage] || 0) * 10 + (row.result?.details_complete ? 1 : 0);
    const previous = current ? (STAGE_RANK[current.stage] || 0) * 10 + (current.result?.details_complete ? 1 : 0) : -1;
    if (!current || rank > previous) map.set(row.race_key, row);
  }
  return map;
}

// A fit window is read with a hard budget; if the full window does not fit, a
// shorter one is used and the window actually read is reported.
async function readFitSamples(sr, end, fitDays, deadline) {
  const windows = [...new Set([fitDays, 14, 7].filter(days => days <= fitDays && days >= 7))];
  for (const days of windows) {
    if (deadline - Date.now() < 6000) break;
    try {
      const rows = await readV8Rows(sr.V9RaceSample, {race_date: {$gte: shiftDate(end, -(days - 1))}},
        {budget: Math.min(deadline, Date.now() + 22000), maxPages: 12, fields: FIT_FIELDS, sort: '-race_date'});
      return {rows, days};
    } catch { /* try the next, shorter window */ }
  }
  return {rows: null, days: null};
}

async function readLatestModel(sr) {
  const page = await sr.EngineCalibration.filter({engine: V9_LEARNING_ENGINE}, {sort: '-computed_at', limit: 1});
  return (page?.items || (Array.isArray(page) ? page : []))[0] || null;
}

export async function runV9Learning(sr, {date, budgetMs = 70000, days = 2, fitDays = 21, force = false} = {}) {
  const started = Date.now();
  const deadline = started + Math.max(20000, Math.min(120000, Number(budgetMs) || 70000));
  const remaining = () => deadline - Date.now();
  const today = jstDate();
  const end = typeof date === 'string' && dateValid(date) && date <= today ? date : today;
  const dates = Array.from({length: Math.max(1, Math.min(7, Number(days) || 2))}, (_, i) => shiftDate(end, -i));
  const summary = {ok: true, end, dates, samples_created: 0, samples_merged: 0, skipped: [], stat_rows: 0,
    model: null, errors: []};

  // Research rows are large, so they are read one day at a time with its own
  // page cap. A day that cannot be read is reported and skipped, never merged
  // with another day's rows.
  let research = [], races = [];
  try {
    races = await readV8Rows(sr.Race, {race_date: {$in: dates}},
      {budget: Math.min(deadline - 40000, Date.now() + 20000), maxPages: 10, fields: RACE_FIELDS});
  } catch (error) {
    return {...summary, ok: false, error: 'RACE_READ_FAILED', detail: String(error?.message || '').slice(0, 120)};
  }
  for (const day of dates) {
    if (remaining() < 45000) break;
    try {
      const rows = await readV8Rows(sr.V8RaceResearch, {race_date: day},
        {budget: Math.min(deadline - 40000, Date.now() + 12000), maxPages: 10, fields: RESEARCH_FIELDS});
      research.push(...rows);
    } catch (error) {
      summary.errors.push({phase: 'RESEARCH_READ', date: day, reason: String(error?.message || '').slice(0, 80)});
    }
  }
  if (!research.length) {
    return summary.errors.length
      ? {...summary, ok: false, error: 'RESEARCH_READ_FAILED', detail: summary.errors[0].reason}
      : {...summary, ok: true, note: 'NO_RESEARCH_ROWS'};
  }

  const researchByRace = representativeResearch(research);
  const raceByKey = new Map(races.filter(row => row?.race_key).map(row => [row.race_key, row]));
  const built = [];
  for (const [raceKey, researchRow] of researchByRace) {
    const race = raceByKey.get(raceKey);
    if (!race) { summary.skipped.push({race_key: raceKey, reason: 'RACE_MISSING'}); continue; }
    const result = buildRaceSample({race, research: researchRow});
    if (!result.ok) { summary.skipped.push({race_key: raceKey, reason: result.reason}); continue; }
    built.push(result.sample);
  }

  // Existing samples in the window are re-read so a merge interrupted last run
  // is completed, and the same race can never be sampled twice.
  let windowSamples = [];
  try {
    windowSamples = await readV8Rows(sr.V9RaceSample, {race_date: {$in: dates}},
      {budget: Math.min(deadline - 15000, Date.now() + 15000), maxPages: 8});
  } catch (error) {
    summary.errors.push({phase: 'SAMPLE_READ', reason: String(error?.message || '').slice(0, 80)});
  }
  const existingKeys = new Set(windowSamples.map(row => row.sample_key));
  const newSamples = built.filter(sample => !existingKeys.has(sample.sample_key));
  for (const batch of chunks(newSamples, 50)) {
    if (remaining() < 25000) break;
    try {
      await sr.V9RaceSample.bulkCreate(batch.map(clean));
      summary.samples_created += batch.length;
    } catch (error) {
      summary.errors.push({phase: 'SAMPLE_CREATE', reason: String(error?.message || '').slice(0, 80)});
      break;
    }
  }

  // Incremental counters. applied_keys makes a repeated merge of the same sample
  // impossible, so a second run on the same day does not double count.
  try {
    const statRows = await readV8Rows(sr.V9ConditionStat, {},
      {budget: Math.min(deadline - 10000, Date.now() + 12000), maxPages: 2});
    const stats = statsFromRows(statRows);
    const globalBefore = stats.get('GLOBAL') || null;
    const applied = new Set(globalBefore?.applied_keys || []);
    // A sample created before the last successful counter write was already
    // counted, so a repeated run over the same days cannot add it again. Only a
    // sample created after that write (or on a fresh store) is merged.
    const countedAt = Date.parse(globalBefore?.updated_at || '') || 0;
    const createdMs = sample => Date.parse(sample?.created_date || sample?.built_at || '') || 0;
    const pending = [...windowSamples, ...newSamples].filter(sample => sample?.sample_key
      && !applied.has(sample.sample_key) && (!countedAt || createdMs(sample) >= countedAt));
    for (const sample of pending) mergeSample(stats, sample);
    const globalRow = stats.get('GLOBAL');
    if (globalRow) {
      // Kept long enough to cover any single run's window (at most 7 days), so a
      // repeated backfill of the same days cannot count a race twice.
      globalRow.applied_keys = [...pending.map(sample => sample.sample_key), ...(globalRow.applied_keys || [])].slice(0, 2000);
    }
    const now = new Date().toISOString();
    const rows = [...stats.values()].map(row => ({...row, revision: V9_STAT_REVISION, updated_at: now}));
    summary.samples_merged = pending.length;
    summary.stat_rows = rows.length;
    for (const batch of chunks(rows.filter(row => row.id), 100)) {
      await sr.V9ConditionStat.bulkUpdate(batch.map(row => ({...clean(row), id: row.id})));
    }
    for (const batch of chunks(rows.filter(row => !row.id), 100)) {
      await sr.V9ConditionStat.bulkCreate(batch.map(clean));
    }
  } catch (error) {
    summary.errors.push({phase: 'STATS', reason: String(error?.message || '').slice(0, 80)});
  }

  // Fit only when the sample window changed, so the same day is not learned twice.
  if (remaining() > 18000) {
    const fit = await readFitSamples(sr, end, Math.max(7, Number(fitDays) || 21), deadline - 9000);
    if (!fit.rows) {
      summary.learning_skipped = 'FIT_WINDOW_NOT_READ';
    } else {
      try {
        // The eval period is sized from the data actually present, so a short
        // history still leaves a train period instead of an empty one.
        const datesRead = fit.rows.map(row => row.race_date).filter(Boolean).sort();
        const spanDays = datesRead.length
          ? Math.max(1, Math.round((Date.parse(datesRead.at(-1)) - Date.parse(datesRead[0])) / DAY) + 1) : 7;
        const evalDays = Math.max(2, Math.min(7, Math.round(spanDays / 3)));
        const candidate = fitHeadModel({samples: fit.rows, evalDays});
        const latest = await readLatestModel(sr);
        summary.fit_window_days = fit.days;
        summary.fit_span_days = spanDays;
        summary.fit_samples = fit.rows.length;
        summary.model = {status: candidate.status, sample_key: candidate.sample_key,
          eval_logloss: candidate.metrics?.eval_logloss ?? null,
          baseline_eval_logloss: candidate.metrics?.baseline_eval_logloss ?? null,
          eval_top1: candidate.metrics?.eval_top1 ?? null, saved: false};
        if (force || !latest || latest.sample_key !== candidate.sample_key) {
          await sr.EngineCalibration.create(candidate);
          summary.model.saved = true;
        }
      } catch (error) {
        summary.errors.push({phase: 'LEARNING', reason: String(error?.message || '').slice(0, 80)});
      }
    }
  }
  return {...summary, ok: summary.errors.length === 0, duration_ms: Date.now() - started,
    completed_at: new Date().toISOString()};
}

const pageItems = page => (Array.isArray(page) ? page : (page?.items || []));

// A few recent rows for a display: an explicit limit, not the all-pages contract.
async function recentSamples(sr, query = {}, limit = 120) {
  return pageItems(await sr.V9RaceSample.filter(query, {sort: '-race_date', limit}));
}

/** Admin read: counters, the latest candidate model and one similar-race example. */
export async function readV9LearningStatus(sr, {race_key: raceKey = null} = {}) {
  const budget = Date.now() + 25000;
  const [statRows, model, recent] = await Promise.all([
    readV8Rows(sr.V9ConditionStat, {}, {budget, maxPages: 2}),
    readLatestModel(sr),
    recentSamples(sr, {}, 120),
  ]);
  const total = await sr.V9RaceSample.count({}).catch(() => null);
  const summary = summarizeStats(statRows);
  let target = null;
  if (raceKey) target = recent.find(row => row.race_key === raceKey) || null;
  if (!target) target = recent.find(row => ['10000_29999', '30000_99999', 'GE100000'].includes(row.payout_band)) || recent[0] || null;
  let similar = null;
  if (target?.venue_code) {
    const samples = await recentSamples(sr, {venue_code: target.venue_code}, 400);
    similar = similarAnalysis({target: conditionOf(target), samples, excludeKey: target.sample_key});
    similar.target = {race_key: target.race_key, race_date: target.race_date, venue_code: target.venue_code,
      payout: target.payout ?? null, payout_band: target.payout_band || null,
      head_course: target.head_course ?? null, winning_method: target.winning_method || null,
      wind_key: target.environment?.wind_key || null};
  }
  return {ok: true, samples: total, summary, model, similar,
    note: '集計は確定済みレースのみ。学習モデルは本番の購入判定・予想表示には未使用です。'};
}

export async function findV9SimilarRaces(sr, {race_key: raceKey} = {}) {
  if (typeof raceKey !== 'string' || !raceKey) return {ok: false, error: 'RACE_KEY_REQUIRED'};
  const target = (await recentSamples(sr, {race_key: raceKey}, 1))[0] || null;
  if (!target) return {ok: false, error: 'SAMPLE_NOT_FOUND'};
  const samples = await recentSamples(sr, {venue_code: target.venue_code}, 400);
  return {ok: true, ...similarAnalysis({target: conditionOf(target), samples, excludeKey: target.sample_key}),
    target: {race_key: target.race_key, race_date: target.race_date, venue_code: target.venue_code,
      payout: target.payout ?? null, head_course: target.head_course ?? null}};
}