// CANDIDATE B (credit reduction stage 4): one tick instead of two.
// 既定経路(step='auto' / step='exhibition_watch')はこのモジュールを通らない。
// 管理実行の明示モード(step='auto_tick')からのみ呼ばれる。
//
// 現行は5分ごとに2つの関数呼出が走る。
//   Daily Auto Update   autoUpdate() 80秒: live_deadlines → exhibition(horizon20, deferForecasts:true, 45秒)
//                       → live_odds(18秒) → today_results → today_card → tomorrow_card
//   V8 Exhibition Watch exhibition 25秒×2 + 20秒待機(horizon10, deferForecastsなし = 締切15分以内は即時FINAL)
// どちらかを削ると「即時FINAL」か「20秒後の再取得」が消える。そこで両レーンを
// 順序・引数・予算をそのままに1回の関数呼出の中で実行する。
//
// 変えないもの(すべて既存実装をそのまま呼ぶ):
//  - レーン1: exhibition_watch と同じ条件(liveOnly, horizonMinutes:10, 25秒, deferForecastsなし)
//  - 20秒待機後: 同じ条件でもう一度。ただし「取得窓内に取得し、保存を確認できたレース」は
//    呼出側が共有 set に入れるので、未取得・更新・欠損・429/503 だけが再取得される
//  - レーン2: autoUpdate をそのまま呼ぶ(締切20分の通常収集・オッズ窓・結果・番組・翌日予約は既存実装)
//  - ロック解放・状態保存・JST日跨ぎ・中止/順延・V8_FORECASTの締切窓は既存実装のまま(ここで再実装しない)
//  - 同一実行の読取キャッシュ(cache)と取得済みキー(fetched)を全レーンで共有する
//
// 予算: 25 + 20 + 25 + 80 = 150秒。公式の関数上限300秒に対して十分な余裕を残す。
export const DAILY_TICK_BUDGET = Object.freeze({
  totalMs: 170000,
  immediateMs: 25000, // exhibition_watch 1回目と同一
  retryDelayMs: 20000, // 2回目の待機と同一
  retryMs: 25000, // exhibition_watch 2回目と同一
  autoMs: 80000, // runDailyAutoUpdate の TIME_BUDGET と同一
  minAutoMs: 15000, // これ未満では通常収集を次回へ回す
});

// 先に使った時間を引いた、通常収集(レーン2)の予算。
export function autoLaneBudget({ usedMs = 0, budget = DAILY_TICK_BUDGET } = {}) {
  const remaining = budget.totalMs - usedMs;
  return Math.max(0, Math.min(budget.autoMs, remaining));
}

export async function runDailyAutoTick({
  exhibition,
  autoUpdate,
  sleep,
  createCache,
  now = () => Date.now(),
  budget = {},
  planOnly = false,
} = {}) {
  const cfg = { ...DAILY_TICK_BUDGET, ...budget };
  const lanes = [
    { lane: 'exhibition_immediate', budget_ms: cfg.immediateMs, options: { liveOnly: true, horizonMinutes: 10 } },
    { lane: 'exhibition_retry', wait_ms: cfg.retryDelayMs, budget_ms: cfg.retryMs, options: { liveOnly: true, horizonMinutes: 10 } },
    { lane: 'auto', budget_ms: cfg.autoMs, options: { liveOnly: true, deferForecasts: true, horizonMinutes: 20 } },
  ];

  // plan_only は既存サービスを一切呼ばない(読取も書込もしない)。
  if (planOnly) {
    return { ok: true, plan_only: true, executed: [], lanes: [], plan: { mode: 'auto_tick', budget: cfg, lanes }, result: { ok: true, plan_only: true, lanes: [] } };
  }
  if (typeof exhibition !== 'function' || typeof autoUpdate !== 'function' || typeof sleep !== 'function') {
    return { ok: false, error: 'INVALID_DEPS', executed: [], lanes: [], result: { ok: false, error: 'INVALID_DEPS', lanes: [] } };
  }

  const started = now();
  const cache = typeof createCache === 'function' ? createCache() : null;
  // この実行で取得し保存を確認したレース。呼出側(fetchAndSaveExhibition)が追加し、
  // 取得窓内の重複要求だけを省略する。失敗・未公開・429/503は追加されないので再試行される。
  const fetched = new Set();
  const executed = [];
  let ok = true;

  const runLane = async (lane, work) => {
    const before = now();
    try {
      const value = await work();
      executed.push({
        lane, ok: true, elapsed_ms: now() - before,
        fetched: Number(value?.fetched || 0),
        urgent_finals: Number(value?.urgent_finals || 0),
        already_fetched: Number(value?.already_fetched || 0),
        deferred: value?.deferred === true,
      });
      return value;
    } catch (error) {
      // 1レーンの失敗で残りを止めない(締切前の取得を失わない)。
      ok = false;
      executed.push({ lane, ok: false, elapsed_ms: now() - before, error: 'LANE_THREW' });
      return { failed: true, lane_threw: true, reason: String(error?.message || error).slice(0, 160) };
    }
  };

  const immediate = await runLane('exhibition_immediate', () =>
    exhibition({ budgetMs: cfg.immediateMs, options: { ...lanes[0].options, cache, fetched } }));
  await sleep(cfg.retryDelayMs);
  const retry = await runLane('exhibition_retry', () =>
    exhibition({ budgetMs: cfg.retryMs, options: { ...lanes[1].options, cache, fetched } }));

  const usedMs = now() - started;
  const autoMs = autoLaneBudget({ usedMs, budget: cfg });
  let auto;
  if (autoMs >= cfg.minAutoMs) {
    auto = await runLane('auto', () => autoUpdate({ timeBudgetMs: autoMs, options: { ...lanes[2].options, cache, fetched } }));
  } else {
    executed.push({ lane: 'auto', ok: true, skipped: 'TIME_BUDGET', budget_ms: autoMs });
    auto = { skipped: 'time_budget', deferred: true };
  }

  const sharedFetchSkipped = executed.reduce((sum, row) => sum + Number(row.already_fetched || 0), 0);
  const urgentFinals = Number(immediate?.urgent_finals || 0) + Number(retry?.urgent_finals || 0);
  const result = {
    ok: ok && auto?.failed !== true,
    urgent_finals: urgentFinals,
    lanes: executed,
    shared_fetch_skipped: sharedFetchSkipped,
    fetched_keys: fetched.size,
    steps: auto?.steps || null,
    phases: auto?.phases || null,
    auto_deferred: auto?.skipped === 'time_budget' || auto?.deferred === true,
  };
  return {
    ok: result.ok, executed, urgent_finals: urgentFinals, shared_fetch_skipped: sharedFetchSkipped,
    fetched_keys: fetched.size, result,
    budget: { ...cfg, used_ms: now() - started, auto_ms: autoMs },
  };
}