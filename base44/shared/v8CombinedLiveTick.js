// Opt-in candidate: preserve all collector lanes, then run the existing two-stage
// forecast on saved inputs. No detached work or parallel writes between the two.
import { DAILY_TICK_BUDGET } from './dailyAutoTick.js';
import { TWO_STAGE_BUDGET } from './v8TwoStageTick.js';

export const COMBINED_LIVE_BUDGET = Object.freeze({
  totalMs: 270000, // 300s platform limit: leave 30s for runtime/response overhead
  collectionMs: DAILY_TICK_BUDGET.totalMs,
  collectionStatusMs: 12000,
  forecastMs: TWO_STAGE_BUDGET.totalMs,
  minPrepareMs: 20000,
  minCaptureMs: TWO_STAGE_BUDGET.minCaptureMs,
  saveReserveMs: TWO_STAGE_BUDGET.saveReserveMs,
});

export function combinedLivePlan() {
  return { mode: 'combined_tick', plan_only: true, execution_requires: 'execute:true',
    order: ['collection', 'collection_status', 'forecast_prepare', 'forecast_capture'],
    budget: { ...COMBINED_LIVE_BUDGET }, changes_schedule: false,
    forecast_skipped_if: 'INSUFFICIENT_BUDGET', fallback: 'NEXT_SCHEDULED_RUN' };
}

export function combinedForecastBudget(remainingMs) {
  const totalMs = Math.max(0, Math.min(COMBINED_LIVE_BUDGET.forecastMs, remainingMs));
  const prepareMs = Math.min(TWO_STAGE_BUDGET.prepareMs,
    totalMs - COMBINED_LIVE_BUDGET.minCaptureMs - COMBINED_LIVE_BUDGET.saveReserveMs);
  if (prepareMs < COMBINED_LIVE_BUDGET.minPrepareMs) return null;
  return { totalMs, prepareMs, captureMaxMs: TWO_STAGE_BUDGET.captureMaxMs,
    minCaptureMs: COMBINED_LIVE_BUDGET.minCaptureMs,
    saveReserveMs: COMBINED_LIVE_BUDGET.saveReserveMs };
}

const failed = (error) => ({ body: { ok: false, failed: true, error }, http_status: 500 });
const laneOk = (value) => value?.body?.ok === true && value?.http_status < 400;

export async function runCombinedLiveTick({ collect, forecast, now = () => Date.now(),
  started = now(), execute = false } = {}) {
  if (execute !== true) return { body: { ok: true, ...combinedLivePlan() }, http_status: 200 };
  if (typeof collect !== 'function' || typeof forecast !== 'function') return failed('INVALID_DEPS');

  const deadlineMs = started + COMBINED_LIVE_BUDGET.totalMs;
  let collection;
  try {
    collection = await collect({ budgetMs: COMBINED_LIVE_BUDGET.collectionMs,
      statusBudgetMs: COMBINED_LIVE_BUDGET.collectionStatusMs, deadlineMs });
  } catch {
    collection = failed('COLLECTION_THREW');
  }
  const collectionElapsedMs = Math.max(0, now() - started);

  // Do not cancel an in-flight write with a timeout race. Await the collector,
  // then use the absolute remaining budget. Keep a real capture + save allowance.
  const budget = combinedForecastBudget(deadlineMs - now());
  let prediction;
  if (!budget) {
    prediction = { http_status: 200, body: { ok: false, deferred: true,
      capture_skipped: true, reason: 'INSUFFICIENT_BUDGET', next_retry_policy: 'NEXT_SCHEDULED_RUN' } };
  } else {
    try { prediction = await forecast({ budget, deadlineMs }); }
    catch { prediction = failed('FORECAST_THREW'); }
  }
  const ok = laneOk(collection) && laneOk(prediction);
  const http_status = Math.max(200, collection?.http_status || 500, prediction?.http_status || 500);
  return { http_status, body: { mode: 'combined_tick', step: 'combined_tick', ok, partial: !ok,
    failed: http_status >= 400, collection: collection?.body, forecast: prediction?.body,
    collection_http_status: collection?.http_status, forecast_http_status: prediction?.http_status,
    collection_elapsed_ms: collectionElapsedMs, elapsed_ms: Math.max(0, now() - started),
    forecast_budget: budget, remaining_ms: Math.max(0, deadlineMs - now()),
    next_retry_policy: ok ? null : 'NEXT_SCHEDULED_RUN' } };
}
