// CANDIDATE (credit reduction stage 2/3): one workflow step instead of two.
// 既存経路からは未接続。どのワークフローもこのモジュールを参照しない。
//
// 現行 V8 Two Stage Forecasts は 1ティックにつき
//   prepare_references (v8GenerateLiveForecasts / mode=prepare_read_model)
//   check_references   (switch: 課金対象外)
//   capture            (v8GenerateLiveForecasts / mode=generate)
// を実行し、課金対象の呼出ステップが2つになる。本モジュールは同じ2段階を
// 1回の呼出の中で、明示した総予算の範囲で順に実行する。
//
// 変えないもの:
//  - 参照表の検証・修復は prepareForecastReferences をそのまま呼ぶ(版・日付・公開状態・
//    変更/欠損の判定、V8_FORECAST_CAPTURE ロック、429/503 の DEFERRED 変換は既存実装のまま)。
//  - 参照表が確認できなければ capture へ進まない(現行 switch と同じ fail closed)。
//  - capture は runV8LiveGeneration(generation_origin:'SCHEDULED_HTTP') をそのまま呼ぶ
//    (締切前PRE/FINALの保存窓・冪等・状態保存・障害分離は既存実装のまま)。
//    v8CaptureForecasts の CAPTURE_HTTP 経路は origin が変わるため使わない。
//  - 分類と HTTP status は現行と同一: prepare の例外は 500(現行は未捕捉の500)、
//    prepare の ok:false は 200、capture は liveResponseStatus の戻り値をそのまま使う。
//  - 応答本文の ok は capture の summary.ok(現行のトップレベル ok と同じ)。
//    HTTP 200 でも ok:false(SKIPPED/locked 等)になる現行の監視挙動を保つ。
//  - 実行間隔・タイムゾーン・対象時刻はワークフロー側の設定のままで、ここでは扱わない。

// 公式の関数実行上限は 300秒(超過は 504 Timeout)。
// 最悪 45(prepare) + 100(capture) + 25(保存・解放の余裕) = 170秒で 130秒の余裕を残す。
export const TWO_STAGE_BUDGET = Object.freeze({
  totalMs: 175000,
  prepareMs: 45000, // 現行 prepare の読取予算と同一
  captureMaxMs: 100000, // 現行 runV8LiveGeneration の MAX_BUDGET_MS と同一
  saveReserveMs: 25000, // 状態保存(最大5秒+再試行待ち)とロック解放のための余裕
  minCaptureMs: 15000, // これ未満は capture が実質空回りする(degraded として報告)
});

// capture に渡す予算。総deadlineから保存余裕を引き、現行の上限で頭打ちにする。
export function captureBudget({ deadlineMs, now, budget = TWO_STAGE_BUDGET }) {
  const remaining = deadlineMs - now - budget.saveReserveMs;
  return Math.max(0, Math.min(budget.captureMaxMs, remaining));
}

export async function runTwoStageTick({ prepare, capture, now = () => Date.now(), budget = {} } = {}) {
  const cfg = { ...TWO_STAGE_BUDGET, ...budget };
  const clock = typeof now === 'function' ? now : () => Date.now();
  const phases = [];
  const body = (extra) => Object.assign({ mode: 'two_stage_tick', phases }, extra);

  if (typeof prepare !== 'function' || typeof capture !== 'function') {
    return { body: body({ ok: false, error: 'INVALID_DEPS', capture_skipped: true }), http_status: 500 };
  }

  const started = clock();
  const deadlineMs = started + cfg.totalMs;
  const prepareDeadlineMs = Math.min(deadlineMs, started + cfg.prepareMs);

  let prepared;
  try {
    prepared = await prepare({ deadlineMs: prepareDeadlineMs, budgetMs: Math.max(0, prepareDeadlineMs - clock()) });
  } catch (error) {
    const message = String(error?.message || error).slice(0, 200);
    phases.push({ phase: 'prepare', ok: false, error: 'PREPARE_THREW' });
    // 現行は prepare の例外が未捕捉のまま 500 になり、ワークフロー実行が失敗として残る。
    // ここで 200 に丸めると失敗が監視・実行履歴から消えるため、500 のまま返す。
    return {
      body: body({
        ok: false, error: 'PREPARE_THREW', message, capture_skipped: true,
        next_retry_policy: 'NEXT_SCHEDULED_RUN', prepare: { ok: false, error: 'PREPARE_THREW', message },
      }),
      http_status: 500,
    };
  }

  const prepareOk = prepared?.ok === true;
  const prepareElapsedMs = clock() - started;
  phases.push({ phase: 'prepare', ok: prepareOk, status: prepared?.status ?? null, error: prepared?.error ?? null, elapsed_ms: prepareElapsedMs });
  if (!prepareOk) {
    // 参照表が未確認(ロック中・429/503 の DEFERRED・不整合)。現行と同じく次回実行で再試行。
    return {
      body: body({
        ok: false, capture_skipped: true, next_retry_policy: 'NEXT_SCHEDULED_RUN', prepare: prepared,
        budget: { total_ms: cfg.totalMs, prepare_ms: cfg.prepareMs, prepare_elapsed_ms: prepareElapsedMs, capture_ms: 0 },
      }),
      http_status: 200,
    };
  }

  // 予算が残っていなくても capture は呼ぶ。PARTIAL/time_budget の判定と状態保存は
  // runV8LiveGeneration 側の一箇所に任せ、ここで新しい分類を作らない。
  const captureStart = clock();
  const captureMs = captureBudget({ deadlineMs, now: captureStart, budget: cfg });
  const captureDeadlineMs = Math.max(captureStart, captureStart + captureMs);

  let captured;
  try {
    captured = await capture({ deadlineMs: captureDeadlineMs, timeBudgetMs: captureMs });
  } catch (error) {
    const message = String(error?.message || error).slice(0, 200);
    phases.push({ phase: 'capture', ok: false, error: 'CAPTURE_THREW' });
    return {
      body: body({
        ok: false, error: 'CAPTURE_THREW', message, prepare: prepared,
        next_retry_policy: 'NEXT_SCHEDULED_RUN',
      }),
      // 現行 v8GenerateLiveForecasts は capture の例外を未捕捉のまま 500 で返す。
      // 切替で失敗の可視性(実行履歴の失敗・監視)が変わらないよう 500 に揃える。
      http_status: 500,
    };
  }

  const summary = captured?.summary ?? captured;
  // 既存の liveResponseStatus の判定結果をそのまま使う(ここで再判定しない)。
  const status = Number.isInteger(captured?.status) ? captured.status : 503;
  phases.push({ phase: 'capture', ok: status < 400, status, elapsed_ms: clock() - captureStart });

  // 現行 v8GenerateLiveForecasts と同じ並び・同じ ok(=summary.ok)で返す。
  const { ok, result_status, error, work_result_status, worker_completed, status_persisted, status_failure, next_retry_policy, fatal, ...details } = summary || {};
  return {
    body: body({
      ok, result_status, error, work_result_status, worker_completed, status_persisted, status_failure,
      next_retry_policy, fatal, ...details, prepare: prepared,
      budget: {
        total_ms: cfg.totalMs, prepare_ms: cfg.prepareMs, prepare_elapsed_ms: prepareElapsedMs,
        capture_ms: captureMs, save_reserve_ms: cfg.saveReserveMs,
        capture_degraded: captureMs < cfg.minCaptureMs,
      },
    }),
    http_status: status,
  };
}