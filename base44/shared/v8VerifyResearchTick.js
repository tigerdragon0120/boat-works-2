// Credit reduction: verification and research in one call.
// Explicit execute mode is used by the consolidated scheduler; plan/dry_run are read-free.
//
// 現行は10分ごとに2つの関数呼出が走る。
//   V8 Forecast Verification 01,11,21,...,51分(144回/日): 当日BUY優先で結果補完・照合
//   V8 All Race Research     09,19,29,...,59分(144回/日): 入力補完 → REPLAY予想 → 検証 → 研究行
// 統合tickは順序と分離だけを固定し、対象日の決定は既存サービスへ返す。
//
// 対象範囲(既存の既定をそのまま使う。ここで日付を固定しない):
//  - 照合: runV8VerificationService の既定 = [当日, 前日, 前々日] + BUY優先の結果補完
//  - 研究: runV8CompleteRaceResearch の既定 = V8ResearchDay の登録(bootstrap) → 選択(当日を含む)
//  過去日だけを選ぶ独自ロジックは持たない(当日や未登録日が永久に処理されない原因になる)。
//
// 予算:
//  - 固定値を渡すだけでなく、絶対時刻(deadline_ms)として両サービスへ渡す。
//    サービス側は「自分の上限」と「渡された deadline」の早い方で打ち切る。
//  - 残りが minResearchMs 未満なら、既存処理を壊さず研究だけを明示的に次回へ回す(deferred)。
//  - 研究の失敗・例外・予算切れは照合の結果を書き換えない(巻き添えにしない)。
export const VERIFY_RESEARCH_BUDGET = Object.freeze({
  verifyMs: 80000, // runV8VerificationService の内部上限と同一
  researchMs: 90000, // runV8CompleteRaceResearch の内部上限と同一
  totalMs: 180000, // 80 + 90 + 余裕。公式の関数上限300秒内
  minResearchMs: 20000, // これ未満は研究を次回へ回す
});

const VERIFY_SCOPE = 'DEFAULT_3_DAY'; // 当日・前日・前々日(既存サービスの既定)
const RESEARCH_SCOPE = 'DEFAULT_QUEUE'; // 登録(bootstrap)→選択(当日を含む)

const rateLimitText = value => /(?:\b429\b|rate[ _-]*limit|too many requests)/i.test(String(value || ''));
function rateLimitSignal(value) {
  if (typeof value === 'string') return rateLimitText(value);
  if (!value || typeof value !== 'object') return false;
  return Number(value.status || value.http_status || value.source_http_status || value.response?.status) === 429
    || value.rate_limited === true
    || [value.error, value.reason, value.message, value.source_error, value.code].some(rateLimitText);
}
function verificationRateLimited(result) {
  if (rateLimitSignal(result)) return true;
  if (Object.keys(result?.reasons || {}).some(rateLimitText)) return true;
  return (result?.identity_read_failures || []).some(rateLimitSignal)
    || (result?.recovery_errors || []).some(rateLimitSignal)
    || (result?.recovery || []).some(row => rateLimitSignal(row) || (row?.failures || []).some(rateLimitSignal));
}

// 実行1回の構造化サマリ。日付・真偽・件数・理由・所要時間だけを持ち、
// 個人情報・認証情報・巨大データは含めない(ログで原因を追えるようにするため)。
export function verifyResearchSummary(out = {}) {
  const research = out?.research || null;
  const dates = Array.isArray(out?.verification?.dates) ? out.verification.dates.slice(0, 3) : null;
  const pending = Array.isArray(research?.pending) ? research.pending.length : null;
  const reason = String(research?.error || research?.skipped || out?.verification?.error || '').replace(/Bearer\s+\S+/gi,'Bearer [redacted]').replace(/([?&][^=\s]+)=([^&\s)]+)/g,'$1=[redacted]').replace(/[a-f0-9]{64,}/gi,'[redacted]').slice(0, 120);
  return {
    tick: 'verify_research',
    dates,
    verification_ok: out?.verification_ok === true,
    research_ok: research?.ok === false ? false : out?.research_ok === true ? true : null,
    date: research?.date || null,
    pending,
    reason: reason || null,
    research_deferred: out?.research_deferred === true,
    defer_reason: out?.executed?.find(row=>row.lane==='research'&&row.deferred)?.skipped || null,
    verification_rate_limited: out?.verification_rate_limited === true,
    duration_ms: Number(out?.duration_ms || 0),
  };
}

// One independent administrative status row, never an append-only run log.
export const VERIFY_RESEARCH_STATUS_NAME = 'v8_verify_research';
export async function persistVerifyResearchStatus(entity, out, {startedAt, completedAt = new Date().toISOString()} = {}) {
  if (out?.mode !== 'execute') return {status_persisted:false, reason:'NOT_EXECUTED'};
  if (out?.verification_rate_limited) return {status_persisted:false, reason:'RATE_LIMITED'};
  try {
    const rows = await entity.filter({name:VERIFY_RESEARCH_STATUS_NAME}, '-last_updated', 2);
    if (!Array.isArray(rows) || rows.length > 1 || rows.some(row=>row.name!==VERIFY_RESEARCH_STATUS_NAME || !row.id))
      return {status_persisted:false, reason:'STATUS_READ_UNCONFIRMED'};
    const prior = rows[0];
    if (prior?.job_summary?.started_at && prior.job_summary.started_at > startedAt)
      return {status_persisted:false, reason:'NEWER_STATUS_EXISTS'};
    const summary = verifyResearchSummary(out);
    const lanes=(out.executed || []).map(row=>({lane:row.lane,ok:row.ok===true,skipped:row.skipped || null,elapsed_ms:row.elapsed_ms || null}));
    const doc={name:VERIFY_RESEARCH_STATUS_NAME,status:summary.verification_ok&&summary.research_ok===true?'success':'partial',
      last_updated:completedAt,current_step:'結果検証・全レース研究（統合）',
      error_count:Number(!summary.verification_ok)+Number(summary.research_ok===false),
      job_summary:{...summary,started_at:startedAt,completed_at:completedAt,lanes,
        verification_created:Number(out.remaining?.verification_created || 0),
        verification_remaining:Number.isFinite(out.verification?.remaining_sources)?out.verification.remaining_sources:null,
        verification_dates_skipped:(out.verification?.dates_skipped || []).slice(0,3),
        research_status:out.research?.status || null, research_skipped:out.research?.skipped || null}};
    const saved=prior?await entity.update(prior.id,doc):await entity.create(doc);
    return {status_persisted:!!saved?.id,reason:saved?.id?null:'STATUS_WRITE_UNCONFIRMED'};
  } catch { return {status_persisted:false,reason:'STATUS_UNAVAILABLE'}; }
}

export async function runVerifyResearchTick({
  mode = 'plan_only',
  verify,
  research,
  now = () => Date.now(),
  budget = {},
} = {}) {
  const cfg = { ...VERIFY_RESEARCH_BUDGET, ...budget };
  const plan = {
    mode: 'verify_research_tick',
    budget: cfg,
    lanes: [
      { lane: 'verify', budget_ms: cfg.verifyMs, scope: VERIFY_SCOPE },
      { lane: 'research', budget_ms: cfg.researchMs, scope: RESEARCH_SCOPE },
    ],
  };

  if (mode === 'plan_only') {
    // 読取もしない。ここで返すのは順序・予算・対象範囲だけ。
    return { ok: true, mode, plan_only: true, executed: [], plan };
  }

  if (mode === 'dry_run') {
    // 対象日は既存サービスが決めるため、ここでは読取も日付の推測もしない。
    return {
      ok: true, mode, dry_run: true, executed: [], plan,
      would_execute: [
        { lane: 'verify', budget_ms: cfg.verifyMs, scope: VERIFY_SCOPE, race_date: null },
        { lane: 'research', budget_ms: cfg.researchMs, scope: RESEARCH_SCOPE, race_date: null },
      ],
      note: '対象日は既存サービスが決めます（照合=当日/前日/前々日、研究=登録済みの未完了日と当日）。',
    };
  }

  if (mode !== 'execute') return { ok: false, mode, error: 'INVALID_MODE', executed: [], plan };
  if (typeof verify !== 'function' || typeof research !== 'function') {
    return { ok: false, mode, error: 'INVALID_DEPS', executed: [], plan };
  }

  const started = now();
  const executed = [];
  const elapsed = () => now() - started;

  // 1) 照合(当日BUY優先・既定3日)。対象日は固定せず、絶対deadlineだけを渡す。
  let verification = null, verificationFailed = false, rateLimited = false;
  const verifyDeadline = Math.min(started + cfg.verifyMs, started + cfg.totalMs);
  try {
    verification = await verify({ deadline_ms: verifyDeadline });
    verificationFailed = verification?.ok !== true && verification?.skipped !== 'locked';
    rateLimited = verificationRateLimited(verification);
    executed.push({ lane: 'verify', ok: !verificationFailed, elapsed_ms: elapsed(), scope: VERIFY_SCOPE,
      dates: verification?.dates || null, created: Number(verification?.created || 0),
      skipped: verification?.skipped || null });
  } catch (error) {
    verificationFailed = true;
    executed.push({ lane: 'verify', ok: false, elapsed_ms: elapsed(), error: 'VERIFY_THREW', scope: VERIFY_SCOPE });
    rateLimited = rateLimitSignal(error);
    verification = { ok: false, error: 'VERIFY_THREW', reason: String(error?.message || error).slice(0, 120) };
  }

  // 2) 研究(既定の登録→選択。当日を含む)。照合の結果は絶対に書き換えない。
  const remaining = cfg.totalMs - elapsed();
  let researchResult = null, researchDeferred = false;
  // Previously independent research must not starve merely because verification
  // had a partial read/write. Stop this tick only for explicit rate limiting or
  // insufficient shared time; the verification outcome remains independent.
  if (rateLimited) {
    executed.push({ lane: 'research', ok: true, skipped: 'RATE_LIMITED', deferred: true });
    researchDeferred = true;
  } else if (remaining < cfg.minResearchMs) {
    executed.push({ lane: 'research', ok: true, skipped: 'TIME_BUDGET', deferred: true, budget_ms: remaining });
    researchDeferred = true;
  } else {
    const before = elapsed();
    const researchDeadline = Math.min(now() + cfg.researchMs, started + cfg.totalMs);
    try {
      researchResult = await research({ deadline_ms: researchDeadline });
      executed.push({
        lane: 'research', ok: researchResult?.ok !== false, scope: RESEARCH_SCOPE,
        elapsed_ms: elapsed() - before, status: researchResult?.status || null,
        race_date: researchResult?.date || null, skipped: researchResult?.skipped || null,
        registered_dates: researchResult?.registered_dates?.length ?? null,
        pending: Array.isArray(researchResult?.pending) ? researchResult.pending.length : null,
      });
    } catch (error) {
      // 研究の失敗は照合を巻き添えにしない(結果はそのまま返す)。
      executed.push({ lane: 'research', ok: false, elapsed_ms: elapsed() - before, error: 'RESEARCH_THREW', scope: RESEARCH_SCOPE });
      researchResult = { ok: false, error: 'RESEARCH_THREW', reason: String(error?.message || error).slice(0, 120) };
    }
  }

  return {
    ok: !verificationFailed,
    mode, plan, executed,
    verification,
    research: researchResult,
    verification_ok: !verificationFailed,
    verification_rate_limited: rateLimited,
    research_ok: researchResult ? researchResult.ok !== false : null,
    research_deferred: researchDeferred,
    // 残件: 照合は日付範囲と未処理、研究は対象日と未完了レース。
    remaining: {
      verification_dates: verification?.dates || null,
      verification_created: Number(verification?.created || 0),
      research_date: researchResult?.date || null,
      research_pending: Array.isArray(researchResult?.pending) ? researchResult.pending.length : null,
      research_registered_dates: researchResult?.registered_dates || null,
    },
    duration_ms: elapsed(),
  };
}