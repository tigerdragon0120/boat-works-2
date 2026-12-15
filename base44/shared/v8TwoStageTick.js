// CANDIDATE (credit reduction stage 2): one workflow step instead of two.
// 既存経路からは未接続。ワークフローはまだこのモジュールを参照しない。
//
// 現行の V8 Two Stage Forecasts は 1ティックにつき
//   prepare_references (v8GenerateLiveForecasts / mode=prepare_read_model)
//   check_references   (switch: 課金対象外)
//   capture            (v8GenerateLiveForecasts / mode=generate)
// を実行し、課金対象の呼出ステップが2つになる。本モジュールは同じ2段階を
// 1回の呼出の中で順に実行し、呼出ステップを1つに減らす。
//
// 変えないもの:
//  - 参照表の検証・修復は prepareForecastReferences をそのまま呼ぶ(版・日付・公開状態・
//    変更/欠損の判定、V8_FORECAST_CAPTURE ロック、429/503 の DEFERRED 変換は既存実装のまま)。
//  - 参照表が確認できなければ capture へ進まない(現行 switch と同じ fail closed)。
//  - capture は既存の runV8LiveCapture + persistLiveStatus をそのまま呼ぶ
//    (締切前PRE/FINALの保存窓・冪等・障害分離は既存実装のまま)。
//  - 実行間隔・タイムゾーン・対象時刻はワークフロー側の設定のままで、ここでは扱わない。
export async function runTwoStageTick({ prepare, capture } = {}) {
  const phases = [];
  const body = (extra) => Object.assign({ mode: 'two_stage_tick', phases }, extra);

  if (typeof prepare !== 'function' || typeof capture !== 'function') {
    return { body: body({ ok: false, error: 'INVALID_DEPS', capture_skipped: true }), http_status: 500 };
  }

  let prepared;
  try {
    prepared = await prepare();
  } catch (error) {
    const message = String(error?.message || error).slice(0, 200);
    phases.push({ phase: 'prepare', ok: false, error: 'PREPARE_THREW' });
    // 参照表の確認が例外で終わった場合も予想は保存しない(現行は switch で end)。
    return {
      body: body({
        ok: false, error: 'PREPARE_THREW', message, capture_skipped: true,
        next_retry_policy: 'NEXT_SCHEDULED_RUN', prepare: { ok: false, error: 'PREPARE_THREW', message },
      }),
      http_status: 200,
    };
  }

  const prepareOk = prepared?.ok === true;
  phases.push({ phase: 'prepare', ok: prepareOk, status: prepared?.status ?? null, error: prepared?.error ?? null });
  if (!prepareOk) {
    // 参照表が未確認(ロック中・429/503 の DEFERRED・不整合)。現行と同じく次回実行で再試行。
    return {
      body: body({ ok: false, capture_skipped: true, next_retry_policy: 'NEXT_SCHEDULED_RUN', prepare: prepared }),
      http_status: 200,
    };
  }

  let captured;
  try {
    captured = await capture();
  } catch (error) {
    const message = String(error?.message || error).slice(0, 200);
    phases.push({ phase: 'capture', ok: false, error: 'CAPTURE_THREW' });
    return {
      body: body({
        ok: false, error: 'CAPTURE_THREW', message, prepare: prepared,
        next_retry_policy: 'NEXT_SCHEDULED_RUN',
      }),
      http_status: 503,
    };
  }

  const summary = captured?.summary ?? captured;
  // 既存の liveResponseStatus の判定結果をそのまま使う(ここで再判定しない)。
  const status = Number.isInteger(captured?.status) ? captured.status : 503;
  phases.push({ phase: 'capture', ok: status < 400, status });
  return {
    body: body({
      ok: status < 400,
      result_status: summary?.result_status ?? null,
      status_persisted: summary?.status_persisted ?? null,
      worker_completed: summary?.worker_completed ?? null,
      next_retry_policy: summary?.next_retry_policy ?? null,
      prepare: prepared,
      capture: summary,
    }),
    http_status: status,
  };
}