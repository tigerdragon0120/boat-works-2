// CANDIDATE B (credit reduction stage 5): one tick instead of two.
// 既定経路(step='auto' / step='exhibition_watch')はこのモジュールを通らない。
// 管理実行の明示モード(step='auto_tick')からのみ呼ばれる。
//
// 現行は5分ごとに2つの関数呼出が走る。
//   Daily Auto Update    autoUpdate() 80秒: live_deadlines → exhibition(horizon20, deferForecasts:true, 45秒)
//                        → live_odds(18秒) → today_results → today_card → tomorrow_card
//   V8 Exhibition Watch  exhibition 25秒×2 + 20秒待機(horizon10, deferForecastsなし = 締切15分以内は即時FINAL)
//                        cron は 8-22時のみ(1日180回)
// 統合tickは「締切と中止確認」を最優先に、次の順で1回の関数呼出へまとめる。
//   1) deadlines   … 公式の締切・中止/順延の確認(8-22時のみ。autoUpdate側の同じ処理はskip)
//   2) exhibition  … watch1回目と同一条件(liveOnly, horizon10, 25秒, deferForecastsなし)
//   3) 20秒待機 + 2回目 … 取得窓内に取得し、入力とFINALまで確認できたレースだけを省略
//   4) final_retry … 1-2回目でFINALを保存できなかったレースだけ予想を作り直す
//   5) auto        … 通常収集。オッズ取得枠を先に確保してから展示へ配分する
//
// 変えないもの(すべて既存実装をそのまま呼ぶ):
//  - 8-22時以外(6-7時・23時)は展示レーンを実行しない(旧watchのcronと同じ)。autoだけを実行する
//  - 展示対象が1レースも無いときは20秒待機しない(無駄な待機をしない)
//  - 展示が不完全・未保存、または即時FINALがlock/予算/失敗で未保存のレースは2回目でも再取得する
//    (判定は exhibitionRefetchGate に置き、ここで再実装しない)
//  - 締切12分前〜1分前の最終更新窓では、取得済みでも公式を再取得する
//  - ロック解放・状態保存・JST日跨ぎ・中止/順延・V8_FORECASTの締切窓は既存実装のまま
//  - 同一実行の読取キャッシュ(cache)と取得済みキー(fetched)を全レーンで共有する
//
// 予算: 8 + 25 + 20 + 25 + 15 + 80 = 173秒。公式の関数上限300秒に対して余裕を残す。
export const DAILY_TICK_BUDGET = Object.freeze({
  totalMs: 175000,
  deadlinesMs: 8000, // refreshOfficialDeadlines の上限と同一
  immediateMs: 25000, // exhibition_watch 1回目と同一
  retryDelayMs: 20000, // 2回目の待機と同一
  retryMs: 25000, // exhibition_watch 2回目と同一
  finalRetryMs: 15000, // 未保存FINALの作り直しに使う上限
  autoMs: 80000, // runDailyAutoUpdate の TIME_BUDGET と同一
  oddsReserveMs: 18000, // autoUpdate の live_odds と同一(展示より先に確保する)
  minAutoMs: 25000, // これ未満では通常収集を次回へ回す(オッズ窓を割らない)
});

// 旧 V8 Exhibition Watch の cron(*/5 8-22 JST)と同じ時間帯だけ展示レーンを動かす。
export const EXHIBITION_WATCH_HOURS = Object.freeze({ from: 8, to: 22 });

export function exhibitionWatchEnabled(jstHour) {
  // 時刻が渡されない場合は従来どおり両レーンを動かす(既定経路は変わらない)。
  if (jstHour == null || jstHour === '' || !Number.isFinite(Number(jstHour))) return true;
  const hour = Number(jstHour);
  return hour >= EXHIBITION_WATCH_HOURS.from && hour <= EXHIBITION_WATCH_HOURS.to;
}

// 先に使った時間を引いた、通常収集(レーン5)の予算。
export function autoLaneBudget({ usedMs = 0, budget = DAILY_TICK_BUDGET } = {}) {
  const remaining = budget.totalMs - usedMs;
  return Math.max(0, Math.min(budget.autoMs, remaining));
}

function lanePlan(cfg, { watch, hasDeadlines, hasFinalRetry }) {
  const lanes = [];
  if (watch) {
    lanes.push({ lane: 'deadlines', budget_ms: cfg.deadlinesMs, enabled: hasDeadlines });
    lanes.push({ lane: 'exhibition_immediate', budget_ms: cfg.immediateMs, options: { liveOnly: true, horizonMinutes: 10 } });
    lanes.push({ lane: 'exhibition_retry', wait_ms: cfg.retryDelayMs, budget_ms: cfg.retryMs, options: { liveOnly: true, horizonMinutes: 10 } });
  }
  lanes.push({ lane: 'final_retry', budget_ms: cfg.finalRetryMs, enabled: hasFinalRetry });
  lanes.push({
    lane: 'auto', budget_ms: cfg.autoMs, odds_reserve_ms: cfg.oddsReserveMs,
    options: { liveOnly: true, deferForecasts: true, horizonMinutes: 20 },
  });
  return lanes;
}

export async function runDailyAutoTick({
  exhibition,
  autoUpdate,
  deadlines,
  retryFinals,
  sleep,
  createCache,
  now = () => Date.now(),
  jstHour = null,
  budget = {},
  planOnly = false,
} = {}) {
  const cfg = { ...DAILY_TICK_BUDGET, ...budget };
  const watch = exhibitionWatchEnabled(jstHour);
  const plan = { mode: 'auto_tick', jst_hour: jstHour, watch_enabled: watch, budget: cfg,
    lanes: lanePlan(cfg, { watch, hasDeadlines: typeof deadlines === 'function', hasFinalRetry: typeof retryFinals === 'function' }) };

  // plan_only は既存サービスを一切呼ばない(読取も書込もしない)。
  if (planOnly) {
    return { ok: true, plan_only: true, watch_enabled: watch, executed: [], lanes: [], plan,
      result: { ok: true, plan_only: true, lanes: [] } };
  }
  if (typeof autoUpdate !== 'function' || (watch && (typeof exhibition !== 'function' || typeof sleep !== 'function'))) {
    return { ok: false, error: 'INVALID_DEPS', executed: [], lanes: [], plan, result: { ok: false, error: 'INVALID_DEPS', lanes: [] } };
  }

  const started = now();
  const cache = typeof createCache === 'function' ? createCache() : null;
  // この実行で「入力keyの保存と、必要なFINALの保存まで確認できた」レース。
  // 呼出側(fetchAndSaveExhibition)が exhibitionRefetchGate の判定で追加し、2回目とautoの重複要求だけを省略する。
  const fetched = new Set();
  // FINALを要求したが保存できなかったレース。2回目で再取得し、最後に予想を作り直す。
  const pendingFinal = new Set();
  const finalSaved = new Set();
  const executed = [];
  let ok = true;

  const runLane = async (lane, work, extra = {}) => {
    const before = now();
    try {
      const value = await work();
      executed.push({
        lane, ok: true, elapsed_ms: now() - before,
        fetched: Number(value?.fetched || 0),
        urgent_finals: Number(value?.urgent_finals || 0),
        already_fetched: Number(value?.already_fetched || 0),
        total: Number(value?.total || 0),
        deferred: value?.deferred === true,
        ...extra,
      });
      return value;
    } catch (error) {
      // 1レーンの失敗で残りを止めない(締切前の取得を失わない)。
      ok = false;
      executed.push({ lane, ok: false, elapsed_ms: now() - before, error: 'LANE_THREW', ...extra });
      return { failed: true, lane_threw: true, reason: String(error?.message || error).slice(0, 160) };
    }
  };

  // 1) 締切・中止/順延の確認を最優先で行う。変更があれば呼出側が読取キャッシュを捨てる。
  let deadlinesSettled = false;
  if (watch && typeof deadlines === 'function') {
    const deadlinesResult = await runLane('deadlines', () => deadlines({ budgetMs: cfg.deadlinesMs, cache }));
    deadlinesSettled = deadlinesResult?.ok !== false && deadlinesResult?.failed !== true;
  }

  // 2) 展示1回目。3) 対象が無ければ待機せず、2回目も実行しない。
  let immediate = null, retry = null;
  if (watch) {
    immediate = await runLane('exhibition_immediate', () =>
      exhibition({ budgetMs: cfg.immediateMs, options: { liveOnly: true, horizonMinutes: 10, cache, fetched, pendingFinal, finalSaved } }));
    const hasTarget = immediate?.failed === true || Number(immediate?.total || 0) > 0;
    if (hasTarget) {
      await sleep(cfg.retryDelayMs);
      retry = await runLane('exhibition_retry', () =>
        exhibition({ budgetMs: cfg.retryMs, options: { liveOnly: true, horizonMinutes: 10, cache, fetched, pendingFinal, finalSaved } }));
    } else {
      executed.push({ lane: 'exhibition_retry', ok: true, skipped: 'NO_TARGET_RACES' });
    }
  }

  // 4) 未保存FINALの作り直し。入力は保存済みなので取得は繰り返さず、予想だけを再試行する。
  let finalRetry = null;
  const finalRetryKeys = [...pendingFinal].filter((key) => !finalSaved.has(key));
  const remainingBeforeAuto = cfg.totalMs - (now() - started);
  if (finalRetryKeys.length && typeof retryFinals === 'function' && remainingBeforeAuto > cfg.finalRetryMs) {
    finalRetry = await runLane('final_retry', () => retryFinals({
      race_keys: finalRetryKeys,
      budgetMs: Math.min(cfg.finalRetryMs, cfg.totalMs - (now() - started)),
    }), { race_keys: finalRetryKeys.length });
    // 保存できたレースだけを解決済みにする(残りは未解決として報告し、次回の予想経路が拾う)。
    const resolved = Array.isArray(finalRetry?.race_keys) ? finalRetry.race_keys : [];
    for (const key of resolved) finalSaved.add(key);
  } else if (finalRetryKeys.length) {
    executed.push({ lane: 'final_retry', ok: true, skipped: typeof retryFinals === 'function' ? 'TIME_BUDGET' : 'NO_DEP',
      pending_finals: finalRetryKeys.length });
  } else {
    executed.push({ lane: 'final_retry', ok: true, skipped: 'NO_PENDING_FINALS' });
  }

  // 5) 通常収集。締切確認済みなら auto 側の同じ処理はskipし、オッズ枠を先に確保する。
  const usedMs = now() - started;
  const autoMs = autoLaneBudget({ usedMs, budget: cfg });
  let auto;
  if (autoMs >= cfg.minAutoMs) {
    auto = await runLane('auto', () => autoUpdate({
      timeBudgetMs: autoMs,
      options: { liveOnly: true, deferForecasts: true, horizonMinutes: 20, cache, fetched, finalSaved, pendingFinal,
        skipDeadlines: deadlinesSettled, oddsReserveMs: cfg.oddsReserveMs },
    }));
  } else {
    executed.push({ lane: 'auto', ok: true, skipped: 'TIME_BUDGET', budget_ms: autoMs });
    auto = { skipped: 'time_budget', deferred: true };
  }

  const sharedFetchSkipped = executed.reduce((sum, row) => sum + Number(row.already_fetched || 0), 0);
  const urgentFinals = Number(immediate?.urgent_finals || 0) + Number(retry?.urgent_finals || 0);
  const unresolvedFinals = [...pendingFinal].filter((key) => !finalSaved.has(key));
  const result = {
    ok: ok && auto?.failed !== true,
    watch_enabled: watch,
    urgent_finals: urgentFinals,
    lanes: executed,
    shared_fetch_skipped: sharedFetchSkipped,
    fetched_keys: fetched.size,
    pending_finals: pendingFinal.size,
    final_retry_saved: Number(finalRetry?.saved || 0),
    unresolved_finals: unresolvedFinals.length,
    deadlines_settled: deadlinesSettled,
    steps: auto?.steps || null,
    phases: auto?.phases || null,
    auto_deferred: auto?.skipped === 'time_budget' || auto?.deferred === true,
  };
  return {
    ok: result.ok, watch_enabled: watch, executed, urgent_finals: urgentFinals,
    shared_fetch_skipped: sharedFetchSkipped, fetched_keys: fetched.size,
    pending_finals: pendingFinal.size, unresolved_finals: unresolvedFinals.length,
    result,
    budget: { ...cfg, used_ms: now() - started, auto_ms: autoMs },
  };
}