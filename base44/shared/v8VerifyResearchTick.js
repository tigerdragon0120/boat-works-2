// CANDIDATE C (credit reduction stage 4): same-day verification first, research second.
// 既定経路(V8 Forecast Verification / V8 All Race Research)はこのモジュールを通らない。
// 管理実行の明示モード(plan_only / dry_run / execute)からのみ呼ばれる。
//
// 現行は10分ごとに2つの関数呼出が走る。
//   V8 Forecast Verification 01,11,21,...,51分(144回/日): 当日の結果補完とBUY精算
//   V8 All Race Research     09,19,29,...,59分(144回/日): 入力補完 → REPLAY予想 → 検証 → 研究行
// 研究は入力補完・REPLAY予想・研究行を含むため、当日の確定後照合と同じ実行に置くと
// 研究側の遅延が当日照合を巻き添えにしうる。そこで順序と分離を固定する。
//
// 守るもの:
//  - 当日照合(verify_same_day)を必ず先に、現行と同じサービス・同じ80秒予算で実行する
//  - 研究(research_past)は「過去日」を明示して呼ぶ。当日のLIVE検証・時点観測・学習には触れない
//  - 研究が失敗・予算切れ・例外でも、当日照合の結果はそのまま返す(巻き添えにしない)
//  - 当日照合が失敗しても研究は実行しない(優先順位は当日照合が先)
//  - plan_only はサービスを一切呼ばない / dry_run は読取だけで「実行したら何をするか」を返す
//  - 書込を伴うのは execute だけ
export const VERIFY_RESEARCH_BUDGET = Object.freeze({
  verifyMs: 80000, // runV8VerificationService の内部予算と同一
  researchMs: 90000, // runV8CompleteRaceResearch の内部予算と同一
  totalMs: 185000, // 80 + 90 + 余裕。公式の関数上限300秒内
  minResearchMs: 20000, // これ未満は研究を次回へ回す
});

export async function runVerifyResearchTick({
  mode = 'plan_only',
  verify,
  research,
  pickPastDate,
  raceDate = null,
  now = () => Date.now(),
  budget = {},
} = {}) {
  const cfg = { ...VERIFY_RESEARCH_BUDGET, ...budget };
  const plan = {
    mode: 'verify_research_tick',
    budget: cfg,
    lanes: [
      { lane: 'verify_same_day', budget_ms: cfg.verifyMs, race_date: raceDate },
      { lane: 'research_past', budget_ms: cfg.researchMs, race_date: null },
    ],
  };

  if (mode === 'plan_only') {
    // 読取もしない。ここで返すのは順序と予算だけ。
    return { ok: true, mode, plan_only: true, executed: [], plan };
  }

  if (mode === 'dry_run') {
    // 読取だけで対象日を確認する。サービス(書込)は呼ばない。
    let date = null, reason = null;
    try {
      date = typeof pickPastDate === 'function' ? await pickPastDate() : null;
    } catch (error) {
      reason = String(error?.message || 'DATE_READ_FAILED').slice(0, 120);
    }
    plan.lanes[1].race_date = date;
    return {
      ok: true, mode, dry_run: true, executed: [], plan,
      would_execute: [
        { lane: 'verify_same_day', budget_ms: cfg.verifyMs, race_date: raceDate },
        date
          ? { lane: 'research_past', budget_ms: cfg.researchMs, race_date: date }
          : { lane: 'research_past', skipped: 'NO_PENDING_PAST_DATE', reason },
      ],
    };
  }

  if (mode !== 'execute') return { ok: false, mode, error: 'INVALID_MODE', executed: [], plan };
  if (typeof verify !== 'function' || typeof research !== 'function') {
    return { ok: false, mode, error: 'INVALID_DEPS', executed: [], plan };
  }

  const started = now();
  const executed = [];

  // 1) 当日の確定後照合。ここが失敗したら研究は実行しない。
  let verification = null, verificationFailed = false;
  try {
    verification = await verify({ race_date: raceDate, budgetMs: cfg.verifyMs });
    verificationFailed = verification?.ok === false && verification?.skipped !== 'locked';
    executed.push({ lane: 'verify_same_day', ok: !verificationFailed, elapsed_ms: now() - started });
  } catch (error) {
    verificationFailed = true;
    executed.push({ lane: 'verify_same_day', ok: false, elapsed_ms: now() - started, error: 'VERIFY_THREW' });
    verification = { ok: false, error: 'VERIFY_THREW', reason: String(error?.message || error).slice(0, 120) };
  }

  // 2) 研究(過去日のみ)。当日照合の結果は絶対に書き換えない。
  let researchResult = null;
  const remaining = cfg.totalMs - (now() - started);
  if (verificationFailed) {
    executed.push({ lane: 'research_past', ok: true, skipped: 'VERIFY_FAILED' });
  } else if (remaining < cfg.minResearchMs) {
    executed.push({ lane: 'research_past', ok: true, skipped: 'TIME_BUDGET', budget_ms: remaining });
  } else {
    let date = null;
    try {
      date = typeof pickPastDate === 'function' ? await pickPastDate() : null;
    } catch (error) {
      executed.push({ lane: 'research_past', ok: true, skipped: 'DATE_READ_FAILED' });
    }
    if (date) {
      const before = now();
      try {
        researchResult = await research({ race_date: date, budgetMs: cfg.researchMs });
        executed.push({
          lane: 'research_past', ok: researchResult?.ok !== false, race_date: date,
          elapsed_ms: now() - before, status: researchResult?.status || null,
          skipped: researchResult?.skipped || null,
        });
      } catch (error) {
        // 研究の失敗は当日照合を巻き添えにしない(結果はそのまま返す)。
        executed.push({ lane: 'research_past', ok: false, race_date: date, elapsed_ms: now() - before, error: 'RESEARCH_THREW' });
        researchResult = { ok: false, error: 'RESEARCH_THREW', reason: String(error?.message || error).slice(0, 120) };
      }
    } else if (!executed.some((row) => row.lane === 'research_past')) {
      executed.push({ lane: 'research_past', ok: true, skipped: 'NO_PENDING_PAST_DATE' });
    }
  }

  return {
    ok: !verificationFailed,
    mode, plan, executed,
    verification,
    research: researchResult,
    // 当日照合の成否だけを ok に反映する(研究の失敗で当日照合を失敗扱いにしない)。
    verification_ok: !verificationFailed,
    research_ok: researchResult ? researchResult.ok !== false : null,
    duration_ms: now() - started,
  };
}