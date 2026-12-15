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
//   3) odds        … 締切前オッズ(18秒)。20秒待機とFINAL再試行より前に独立して取得し、
//                    旧2レーンと同じ取得期限を守る(1回目の即時FINALは遅らせない)
//   4) 20秒待機 + 2回目 … 取得窓内に取得し、入力とFINALまで確認できたレースだけを省略
//   5) final_retry … 1-2回目でFINALを保存できなかったレースだけ予想を作り直す
//   6) auto        … 通常収集。オッズを取得済みなら同じ取得を繰り返さず、その枠を展示へ回す
//
// 変えないもの(すべて既存実装をそのまま呼ぶ):
//  - 8-22時以外(6-7時・23時)は展示・オッズのレーンを実行しない(旧watch/autoの時間帯と同じ)。autoだけを実行する
//  - 展示対象が1レースも無いときは20秒待機しない(無駄な待機をしない)
//  - 展示が不完全・未保存、または即時FINALがlock/予算/失敗で未保存のレースは2回目でも再取得する
//    (判定は exhibitionRefetchGate に置き、ここで再実装しない)
//  - 締切12分前〜1分前の最終更新窓では、取得済みでも公式を再取得する
//  - ロック解放・状態保存・JST日跨ぎ・中止/順延・V8_FORECASTの締切窓は既存実装のまま
//  - 同一実行の読取キャッシュ(cache)と取得済みキー(fetched)を全レーンで共有する
//
// 予算: 8 + 25 + 18 + 20 + 25 + 15 + 80 = 191秒。公式の関数上限300秒に対して余裕を残す。
export const DAILY_TICK_BUDGET = Object.freeze({
  totalMs: 195000,
  deadlinesMs: 8000, // refreshOfficialDeadlines の上限と同一
  immediateMs: 25000, // exhibition_watch 1回目と同一
  oddsMs: 18000, // autoUpdate の live_odds と同一(待機の前に独立して確保する)
  retryDelayMs: 20000, // 2回目の待機と同一
  retryMs: 25000, // exhibition_watch 2回目と同一
  finalRetryMs: 15000, // 未保存FINALの作り直しに使う上限
  autoMs: 80000, // runDailyAutoUpdate の TIME_BUDGET と同一
  oddsReserveMs: 18000, // オッズを先に取得できなかった場合だけ auto 内で確保する
  minAutoMs: 25000, // これ未満では通常収集を次回へ回す(オッズ窓を割らない)
});

// オッズ取得が始まるまでの最大経過時間。締切窓(EARLY/T10/LATE)の検証はこの値で行う。
// 20秒待機・2回目・FINAL再試行はこの後ろにあり、オッズの取得期限を動かさない。
export const ODDS_LANE_START_WORST_MS = DAILY_TICK_BUDGET.deadlinesMs + DAILY_TICK_BUDGET.immediateMs;

// 旧 V8 Exhibition Watch の cron(*/5 8-22 JST)と同じ時間帯だけ展示・オッズのレーンを動かす。
export const EXHIBITION_WATCH_HOURS = Object.freeze({ from: 8, to: 22 });

export function exhibitionWatchEnabled(jstHour) {
  // 時刻が渡されない場合は従来どおり両レーンを動かす(既定経路は変わらない)。
  if (jstHour == null || jstHour === '' || !Number.isFinite(Number(jstHour))) return true;
  const hour = Number(jstHour);
  return hour >= EXHIBITION_WATCH_HOURS.from && hour <= EXHIBITION_WATCH_HOURS.to;
}

// 先に使った時間を引いた、通常収集(レーン6)の予算。
export function autoLaneBudget({ usedMs = 0, budget = DAILY_TICK_BUDGET } = {}) {
  const remaining = budget.totalMs - usedMs;
  return Math.max(0, Math.min(budget.autoMs, remaining));
}

function lanePlan(cfg, { watch, hasDeadlines, hasFinalRetry }) {
  const lanes = [];
  if (watch) {
    lanes.push({ lane: 'deadlines', budget_ms: cfg.deadlinesMs, enabled: hasDeadlines });
    lanes.push({ lane: 'exhibition_immediate', budget_ms: cfg.immediateMs, options: { liveOnly: true, horizonMinutes: 10 } });
    lanes.push({ lane: 'odds', budget_ms: cfg.oddsMs });
    lanes.push({ lane: 'exhibition_retry', wait_ms: cfg.retryDelayMs, budget_ms: cfg.retryMs, options: { liveOnly: true, horizonMinutes: 10 } });
  }
  lanes.push({ lane: 'final_retry', budget_ms: cfg.finalRetryMs, enabled: hasFinalRetry });
  lanes.push({
    lane: 'auto', budget_ms: cfg.autoMs, odds_reserve_ms: cfg.oddsReserveMs,
    options: { liveOnly: true, deferForecasts: true, horizonMinutes: 20 },
  });
  return lanes;
}

// collectLiveOddsObservations は failed/deferred/incomplete を真偽値ではなく「件数」で返す。
// true/false だけで判定すると、1件でも失敗・保留・不完全があった取得を成功とみなし、
// auto 側の残件再取得まで落としてしまう。件数(>0)も失敗・保留として数える。
const gapCount = (value) => {
  if (value === true) return 1;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

// 戻り値が失敗・保留・一部未完了なら成功として記録しない(例外の有無だけで判定しない)。
function laneStatus(value) {
  if (value?.lane_threw === true || value?.failed === true) return 'FAILED';
  if (gapCount(value?.deferred) > 0) return 'DEFERRED';
  if (value?.partial === true || value?.ok === false || gapCount(value?.failed) > 0 || gapCount(value?.incomplete) > 0) return 'PARTIAL';
  return 'SUCCESS';
}

const LANE_COUNTERS = ['saved', 'reused', 'incomplete', 'http_requests', 'request_attempts', 'snapshot_writes', 'confirmed', 'unresolved'];
const laneCounters = (value) => {
  const out = {};
  for (const key of LANE_COUNTERS) {
    const number = Number(value?.[key]);
    if (Number.isFinite(number)) out[key] = number;
  }
  return out;
};

export async function runDailyAutoTick({
  exhibition,
  autoUpdate,
  deadlines,
  odds,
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
      const status = laneStatus(value);
      executed.push({
        lane, ok: status === 'SUCCESS', status, elapsed_ms: now() - before,
        fetched: Number(value?.fetched || 0),
        urgent_finals: Number(value?.urgent_finals || 0),
        already_fetched: Number(value?.already_fetched || 0),
        total: Number(value?.total || 0),
        deferred: value?.deferred === true,
        ...laneCounters(value),
        ...extra,
      });
      return value;
    } catch (error) {
      // 1レーンの失敗で残りを止めない(締切前の取得を失わない)。
      ok = false;
      executed.push({ lane, ok: false, status: 'FAILED', elapsed_ms: now() - before, error: 'LANE_THREW', ...extra });
      return { failed: true, lane_threw: true, reason: String(error?.message || error).slice(0, 160) };
    }
  };

  // 1) 締切・中止/順延の確認を最優先で行う。変更があれば呼出側が読取キャッシュを捨てる。
  let deadlinesSettled = false, deadlinesDetail = null;
  if (watch && typeof deadlines === 'function') {
    const deadlinesResult = await runLane('deadlines', () => deadlines({ budgetMs: cfg.deadlinesMs, cache }));
    deadlinesSettled = deadlinesResult?.ok !== false && deadlinesResult?.failed !== true;
    if (deadlinesResult && deadlinesResult.lane_threw !== true) {
      deadlinesDetail = {
        ok: deadlinesResult.ok !== false,
        checked: Number(deadlinesResult.checked || 0),
        deadline_updated: Number(deadlinesResult.deadline_updated || 0),
        disruption_updated: Number(deadlinesResult.disruption_updated || 0),
        reason: deadlinesResult.reason || null,
      };
    }
  }

  // 2) 展示1回目(即時FINAL)。オッズはこの直後に置き、即時FINALを遅らせない。
  let immediate = null, retry = null;
  if (watch) {
    immediate = await runLane('exhibition_immediate', () =>
      exhibition({ budgetMs: cfg.immediateMs, options: { liveOnly: true, horizonMinutes: 10, cache, fetched, pendingFinal, finalSaved } }));
  }

  // 3) 締切前オッズ。20秒待機とFINAL再試行の後ろに置くと、締切直前のレースが
  //    取得期限を過ぎるため、1回目の直後に独立した小さい期限で取得する。
  let oddsResult = null, oddsSettled = false;
  if (watch && typeof odds === 'function') {
    if (cfg.totalMs - (now() - started) >= cfg.oddsMs) {
      oddsResult = await runLane('odds', () => odds({ budgetMs: cfg.oddsMs }));
      // 失敗・保留・不完全が1件でもあれば auto 側の残件再取得へ戻す(既存動作)。
      // 保存済みの窓は既存collectorが冪等に再利用するため、重複したHTTP取得は増えない。
      // 逆に、完全に取得できたときだけ auto 側の同じ取得を省略する。
      oddsSettled = oddsResult?.lane_threw !== true && laneStatus(oddsResult) === 'SUCCESS';
    } else {
      executed.push({ lane: 'odds', ok: true, status: 'SKIPPED', skipped: 'TIME_BUDGET' });
    }
  }
  // レーンが実際に返した数値は、完全に取得できなかった場合も残件の内訳として保持する
  // (成功時だけにすると、auto側で再取得した分と合算できない)。
  const oddsSummary = oddsResult && oddsResult.lane_threw !== true ? {
    saved: Number(oddsResult?.saved || 0),
    reused: Number(oddsResult?.reused || 0),
    incomplete: Number(oddsResult?.incomplete || 0),
    failed: Number(oddsResult?.failed || 0),
    deferred: Number(oddsResult?.deferred || 0),
    http_requests: Number(oddsResult?.http_requests || 0),
    request_attempts: Number(oddsResult?.request_attempts || 0),
    snapshot_writes: Number(oddsResult?.snapshot_writes || 0),
    ready_keys: Array.isArray(oddsResult?.ready_keys) ? oddsResult.ready_keys : [],
    collection_quality: oddsResult?.collection_quality || null,
  } : null;

  // 4) 20秒待機 + 2回目。対象が無ければ待機せず、2回目も実行しない。
  if (watch) {
    const hasTarget = immediate?.failed === true || Number(immediate?.total || 0) > 0;
    if (hasTarget) {
      await sleep(cfg.retryDelayMs);
      retry = await runLane('exhibition_retry', () =>
        exhibition({ budgetMs: cfg.retryMs, options: { liveOnly: true, horizonMinutes: 10, cache, fetched, pendingFinal, finalSaved } }));
    } else {
      executed.push({ lane: 'exhibition_retry', ok: true, status: 'SKIPPED', skipped: 'NO_TARGET_RACES' });
    }
  }

  // 5) 未保存FINALの作り直し。入力は保存済みなので取得は繰り返さず、予想だけを再試行する。
  let finalRetry = null;
  const finalRetryKeys = [...pendingFinal].filter((key) => !finalSaved.has(key));
  const remainingBeforeAuto = cfg.totalMs - (now() - started);
  if (finalRetryKeys.length && typeof retryFinals === 'function' && remainingBeforeAuto > cfg.finalRetryMs) {
    finalRetry = await runLane('final_retry', () => retryFinals({
      race_keys: finalRetryKeys,
      budgetMs: Math.min(cfg.finalRetryMs, cfg.totalMs - (now() - started)),
    }), { race_keys: finalRetryKeys.length });
    // 保存できたレースだけを解決済みにする(残りは未解決として報告し、次回の予想経路が拾う)。
    // 呼出側は個別レースのFINAL行で確認したキーだけを返す。要求していないキーは採用しない。
    const resolved = Array.isArray(finalRetry?.race_keys) ? finalRetry.race_keys : [];
    for (const key of resolved) if (finalRetryKeys.includes(key)) finalSaved.add(key);
  } else if (finalRetryKeys.length) {
    executed.push({ lane: 'final_retry', ok: true, status: 'SKIPPED', skipped: typeof retryFinals === 'function' ? 'TIME_BUDGET' : 'NO_DEP',
      pending_finals: finalRetryKeys.length });
  } else {
    executed.push({ lane: 'final_retry', ok: true, status: 'SKIPPED', skipped: 'NO_PENDING_FINALS' });
  }

  // 6) 通常収集。締切確認済みなら auto 側の同じ処理はskipし、オッズ取得済みならその枠を展示へ回す。
  const usedMs = now() - started;
  const autoMs = autoLaneBudget({ usedMs, budget: cfg });
  let auto;
  if (autoMs >= cfg.minAutoMs) {
    auto = await runLane('auto', () => autoUpdate({
      timeBudgetMs: autoMs,
      options: { liveOnly: true, deferForecasts: true, horizonMinutes: 20, cache, fetched, finalSaved, pendingFinal,
        skipDeadlines: deadlinesSettled, skipOdds: oddsSettled, oddsSummary,
        oddsReserveMs: oddsSettled ? 0 : cfg.oddsReserveMs },
    }));
  } else {
    executed.push({ lane: 'auto', ok: true, status: 'SKIPPED', skipped: 'TIME_BUDGET', budget_ms: autoMs });
    auto = { skipped: 'time_budget', deferred: true };
  }

  const sharedFetchSkipped = executed.reduce((sum, row) => sum + Number(row.already_fetched || 0), 0);
  const urgentFinals = Number(immediate?.urgent_finals || 0) + Number(retry?.urgent_finals || 0);
  const unresolvedFinals = [...pendingFinal].filter((key) => !finalSaved.has(key));
  const lanesPartial = executed.filter((row) => row.status === 'PARTIAL').length;
  const lanesFailed = executed.filter((row) => row.status === 'FAILED').length;
  const lanesDeferred = executed.filter((row) => row.status === 'DEFERRED').length;
  // オッズの数値は、両レーンが実際に取得した分を合算する(未取得は0ではなくnull)。
  // 保存済みの窓は冪等に再利用されるため、合算しても二重取得にはならない。
  // 品質(スロット状態)は最後に実行したレーンの値を採用する。
  const autoOdds = auto?.odds_summary || null;
  const bothOddsLanes = !!oddsSummary && !!autoOdds && !oddsSettled;
  const numberOrNull = (value) => (value == null || value === '' || typeof value === 'boolean'
    ? null : Number.isFinite(Number(value)) ? Number(value) : null);
  const sumOdds = (key) => {
    const first = numberOrNull(oddsSummary?.[key]);
    const second = bothOddsLanes ? numberOrNull(autoOdds?.[key]) : null;
    if (first == null && second == null) return null;
    return (first || 0) + (second || 0);
  };
  // 残件は同じレースを再試行するため合算せず、最後に残った件数(多い方)を採る。
  const maxOdds = (key) => {
    const values = [numberOrNull(oddsSummary?.[key]), bothOddsLanes ? numberOrNull(autoOdds?.[key]) : null]
      .filter((value) => value != null);
    return values.length ? Math.max(...values) : null;
  };
  const oddsCounts = (oddsSummary || autoOdds) ? {
    saved: sumOdds('saved'),
    reused: sumOdds('reused'),
    incomplete: maxOdds('incomplete'),
    failed: maxOdds('failed'),
    deferred: maxOdds('deferred'),
    http_requests: sumOdds('http_requests'),
    request_attempts: sumOdds('request_attempts'),
    snapshot_writes: sumOdds('snapshot_writes'),
    ready_keys: [...new Set([...(oddsSummary?.ready_keys || []), ...(autoOdds?.ready_keys || [])])],
    lanes: bothOddsLanes ? 2 : 1,
    collection_quality: (bothOddsLanes ? autoOdds?.collection_quality : oddsSummary?.collection_quality)
      || autoOdds?.collection_quality || oddsSummary?.collection_quality || null,
  } : null;
  const laneGaps = lanesPartial + lanesFailed + lanesDeferred;
  const result = {
    // レーンの実成否・未解決FINAL・通常収集の時間切れを、そのまま成功/失敗へ反映する。
    ok: ok && laneGaps === 0 && unresolvedFinals.length === 0 && auto?.skipped !== 'time_budget',
    watch_enabled: watch,
    urgent_finals: urgentFinals,
    lanes: executed,
    // 既存statusで「どのレーンがどう終わったか」を判別できるようにする。
    lane_status: Object.fromEntries(executed.map((row) => [row.lane, row.status])),
    lanes_partial: lanesPartial,
    lanes_failed: lanesFailed,
    lanes_deferred: lanesDeferred,
    shared_fetch_skipped: sharedFetchSkipped,
    fetched_keys: fetched.size,
    pending_finals: pendingFinal.size,
    final_retry_saved: Number(finalRetry?.saved || 0),
    final_retry_confirmed: Number(finalRetry?.confirmed || 0),
    final_retry_unresolved: unresolvedFinals.length,
    unresolved_finals: unresolvedFinals.length,
    deadlines: deadlinesDetail,
    deadlines_settled: deadlinesSettled,
    odds: oddsCounts,
    collection_quality: oddsCounts?.collection_quality || auto?.collection_quality || null,
    http_requests: oddsCounts?.http_requests ?? null,
    request_attempts: oddsCounts?.request_attempts ?? null,
    snapshot_writes: oddsCounts?.snapshot_writes ?? null,
    steps: auto?.steps || null,
    phases: auto?.phases || null,
    partial: auto?.partial === true || laneGaps > 0,
    failed: auto?.failed === true,
    deferred: auto?.skipped === 'time_budget' || auto?.deferred === true || lanesDeferred > 0,
    auto_deferred: auto?.skipped === 'time_budget' || auto?.deferred === true,
    elapsed_ms: now() - started,
  };
  return {
    ok: result.ok, watch_enabled: watch, executed, urgent_finals: urgentFinals,
    shared_fetch_skipped: sharedFetchSkipped, fetched_keys: fetched.size,
    pending_finals: pendingFinal.size, unresolved_finals: unresolvedFinals.length,
    result,
    budget: { ...cfg, used_ms: now() - started, auto_ms: autoMs },
  };
}