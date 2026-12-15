// CANDIDATE (credit reduction stage 3, B): one tick that keeps deadline-near work first.
// 既存経路からは未接続。runDailyAutoUpdate の step=auto / step=exhibition_watch を
// 置き換えるのではなく、置き換え可能かを判断するための計画器として分離してある。
//
// 現行: Daily Auto Update(*/5 6-23, 216回/日, step=auto) と
//       V8 Exhibition Watch(*/5 8-22, 180回/日, step=exhibition_watch) が
//       8-22時の180ティックで同じ関数を2回起動する。展示取得そのもののキー別ロックは無く、
//       同一レースの展示を同じティックで二重に取得し得る。
//
// この計画器が固定するもの:
//  - 作業キー = race_key|source|stage|window。同じ窓の再取得は1回に畳む(冪等)。
//  - 締切の近い展示・オッズ・FINAL保存を最優先し、通常収集(番組/結果/翌日/気象)は
//    別レーンで残予算だけを使う。締切前の作業が通常収集に巻き込まれない。
//  - 予算不足は TIME_BUDGET として次回へ送る。保存済みデータは消さず、未完を捨てない。
//  - 429/503 の取得先はブロックとして記録し、欠損として数えない。
//  - 開催中止は欠損ではなく除外として数える。
// 実行そのもの(取得・保存)は注入された処理が行い、この計画器は書込をしない。

export const NEAR_DEADLINE_MS = 10 * 60 * 1000; // 締切10分前の監視と同じ
export const EXHIBITION_LEAD_MS = 40 * 60 * 1000;
export const ODDS_STALE_MS = 5 * 60 * 1000; // 現行の5分周期と同じ鮮度
export const FINAL_CUTOFF_MS = 60 * 1000; // 現行の保存窓(締切60秒前)
export const NEXT_DAY_RESERVE_JST_HOUR = 21;

export const STAGE_COST_MS = Object.freeze({
  FINAL_CAPTURE: 8000, EXHIBITION: 4000, ODDS: 3000, RESULT: 3000,
  PROGRAM: 2500, NEXT_DAY: 2500, WEATHER: 1500,
});
export const STAGE_LANE = Object.freeze({
  FINAL_CAPTURE: 'CRITICAL', EXHIBITION: 'CRITICAL', ODDS: 'CRITICAL',
  RESULT: 'NEAR', PROGRAM: 'BACKGROUND', NEXT_DAY: 'BACKGROUND', WEATHER: 'BACKGROUND',
});

export function jstHour(nowMs) {
  return new Date(nowMs + 9 * 3600 * 1000).getUTCHours();
}

export function tickItemKey({ race_key, source, stage, window }) {
  if (!race_key || !source || !stage || !window) return null;
  return `${race_key}|${source}|${stage}|${window}`;
}

const minuteWindow = (ms) => new Date(ms).toISOString().slice(0, 16);
// 締切後(結果)は締切前の予算を食わない。締切前の作業だけが CRITICAL になる。
const laneOf = (stage, untilDeadline) => {
  if (stage === 'FINAL_CAPTURE') return 'CRITICAL';
  if (stage === 'RESULT') return 'NEAR';
  if (Number.isFinite(untilDeadline) && untilDeadline > 0 && untilDeadline <= NEAR_DEADLINE_MS) return 'CRITICAL';
  return STAGE_LANE[stage] || 'BACKGROUND';
};

export function planSingleTick({
  now = Date.now(), races = [], saved = {}, providers = {}, queue = [],
  budgetMs = 60000, nextDayReserveMs = 12000,
} = {}) {
  const finalSaved = new Set(saved.final || []);
  const resultSaved = new Set(saved.result || []);
  const oddsAt = saved.odds || {};
  const items = [];
  const skipped = [];
  const blocked = [];
  const seen = new Set();

  const blockedUntil = (source) => {
    const at = Date.parse(providers?.[source]?.blocked_until || '');
    return Number.isFinite(at) && at > now ? at : null;
  };

  const push = (race, stage, source, window, priority, reason) => {
    const key = tickItemKey({ race_key: race.race_key, source, stage, window });
    if (!key || seen.has(key)) return;
    seen.add(key);
    const until = blockedUntil(source);
    if (until) {
      blocked.push({ key, race_key: race.race_key, stage, source, retry_after: new Date(until).toISOString(), reason: 'PROVIDER_BLOCKED' });
      return;
    }
    items.push({
      key, race_key: race.race_key, venue_code: race.venue_code ?? null, race_number: race.race_number ?? null,
      deadline: race.deadline ?? null, stage, source, window,
      lane: laneOf(stage, Number.isFinite(Number(race.until_deadline)) ? Number(race.until_deadline) : Number.MAX_SAFE_INTEGER),
      priority, reason,
    });
  };

  for (const race of races) {
    const status = String(race.status || '');
    if (status === 'cancelled' || status === 'canceled') {
      skipped.push({ race_key: race.race_key, reason: 'CANCELLED' });
      continue;
    }
    const deadline = Date.parse(race.deadline || '');
    const valid = Number.isFinite(deadline);
    const untilDeadline = valid ? deadline - now : null;
    const closed = valid ? untilDeadline <= 0 : false;
    race.until_deadline = valid ? untilDeadline : null;
    const window = valid ? minuteWindow(deadline) : null;

    // 1) FINAL保存: 保存窓が開いていて展示が確定し、未保存
    if (!closed && valid && untilDeadline > FINAL_CUTOFF_MS && race.exhibition_ready === true && !finalSaved.has(race.race_key))
      push(race, 'FINAL_CAPTURE', 'STORED_INPUTS', 'final', 0, 'EXHIBITION_READY_BEFORE_CUTOFF');
    // 2) 展示: 締切が近いほど先。取得済みは再取得しない。
    if (!closed && valid && race.exhibition_ready !== true) {
      if (untilDeadline <= NEAR_DEADLINE_MS) push(race, 'EXHIBITION', 'BOATCAST', window, 1, 'DEADLINE_WITHIN_10M');
      else if (untilDeadline <= EXHIBITION_LEAD_MS) push(race, 'EXHIBITION', 'BOATCAST', window, 3, 'DEADLINE_WITHIN_40M');
    }
    // 3) オッズ: 締切前の鮮度を優先(窓内で再取得しない)。
    if (!closed && valid) {
      const at = Date.parse(oddsAt[race.race_key] || '');
      const stale = !Number.isFinite(at) || now - at >= ODDS_STALE_MS;
      if (stale && untilDeadline <= NEAR_DEADLINE_MS) push(race, 'ODDS', 'BOATCAST', window, 2, 'ODDS_STALE_WITHIN_10M');
      else if (stale && untilDeadline <= EXHIBITION_LEAD_MS) push(race, 'ODDS', 'BOATCAST', window, 4, 'ODDS_STALE_WITHIN_40M');
    }
    // 4) 結果: 締切後のみ。保存済みは再取得しない。
    if (closed && race.result_finished === true && !resultSaved.has(race.race_key))
      push(race, 'RESULT', 'BOATRACE', 'result', 5, 'RESULT_FINISHED_NOT_SAVED');
    // 5) 当日の番組(締切前のみ)
    if (!closed && race.program_ready === false) push(race, 'PROGRAM', 'BOATRACE', 'program', 6, 'PROGRAM_MISSING');
    // 6) 翌日番組
    if (race.next_day_program_ready === false) push(race, 'NEXT_DAY', 'BOATRACE', 'program', 7, 'NEXT_DAY_PROGRAM_MISSING');
    // 7) 気象
    if (!closed && race.weather_ready === false) push(race, 'WEATHER', 'OFFICIAL', 'weather', 8, 'WEATHER_MISSING');
  }

  const sorted = items.sort((a, b) => a.priority - b.priority || String(a.deadline || '').localeCompare(String(b.deadline || '')));
  const reserve = jstHour(now) >= NEXT_DAY_RESERVE_JST_HOUR ? Math.max(0, nextDayReserveMs) : 0;

  const executed = [];
  const deferred = [];
  const critical = sorted.filter((row) => row.stage !== 'NEXT_DAY' && row.lane !== 'BACKGROUND');
  const background = sorted.filter((row) => row.stage !== 'NEXT_DAY' && row.lane === 'BACKGROUND');
  const nextDay = sorted.filter((row) => row.stage === 'NEXT_DAY');

  // 1) 締切前の作業(CRITICAL/NEAR)を総予算で先に確保する。
  let usedCritical = 0, usedBackground = 0;
  for (const item of critical) {
    const cost = STAGE_COST_MS[item.stage] ?? 3000;
    if (usedCritical + cost > budgetMs) { deferred.push({ ...item, cost_ms: cost, deferred_reason: 'TIME_BUDGET' }); continue; }
    usedCritical += cost;
    executed.push({ ...item, cost_ms: cost });
  }
  // 2) 通常収集は、締切前の作業と翌日分の予約を引いた残りだけを使う。
  const backgroundCap = Math.max(0, budgetMs - usedCritical - reserve);
  for (const item of background) {
    const cost = STAGE_COST_MS[item.stage] ?? 3000;
    if (usedBackground + cost > backgroundCap) { deferred.push({ ...item, cost_ms: cost, deferred_reason: 'TIME_BUDGET' }); continue; }
    usedBackground += cost;
    executed.push({ ...item, cost_ms: cost });
  }
  // 3) 翌日番組は通常収集に食われないよう、残り予算から先に確保する(夜間は予約分が残る)。
  let usedTotal = usedCritical + usedBackground;
  for (const item of nextDay) {
    const cost = STAGE_COST_MS[item.stage] ?? 3000;
    if (usedTotal + cost > budgetMs) { deferred.push({ ...item, cost_ms: cost, deferred_reason: 'TIME_BUDGET' }); continue; }
    usedTotal += cost;
    executed.push({ ...item, cost_ms: cost });
  }
  executed.sort((a, b) => a.priority - b.priority || String(a.deadline || '').localeCompare(String(b.deadline || '')));
  const used = usedTotal;

  const executedKeys = new Set(executed.map((row) => row.key));
  const carryOver = (queue || []).filter((row) => row?.key && !executedKeys.has(row.key));

  const laneCount = (lane) => executed.filter((row) => row.lane === lane).length;
  return {
    ok: true,
    now: new Date(now).toISOString(),
    budget: { budget_ms: budgetMs, next_day_reserve_ms: reserve, background_budget_ms: backgroundCap, estimated_used_ms: used },
    lanes: { CRITICAL: laneCount('CRITICAL'), NEAR: laneCount('NEAR'), BACKGROUND: laneCount('BACKGROUND') },
    executed, deferred, blocked, skipped_cancelled: skipped, carry_over: carryOver,
    rules: {
      near_deadline_ms: NEAR_DEADLINE_MS, exhibition_lead_ms: EXHIBITION_LEAD_MS,
      odds_stale_ms: ODDS_STALE_MS, final_cutoff_ms: FINAL_CUTOFF_MS,
    },
  };
}