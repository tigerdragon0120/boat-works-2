// CANDIDATE (credit reduction stage 3, C): post-result follow-up queue.
// 既存経路からは未接続。当日結果が確定した後の「差分だけの追いかけ」と
// 夜間の残件回収を同じ計画器で扱う。書込はしない(呼び出し側が保存する)。
//
// 触らないもの:
//  - 締切前の入力・時点観測(展示・オッズ・気象)とFINAL保存。結果が出たレースだけを対象にする。
//  - 当日検証の表示目標(10分)は広げない。within_target で達成状況を報告するだけ。
//  - 研究用REPLAYは当日の検証・成績に混ぜない(別レーンに分離し、当日レーンへ入れない)。
//  - V8 Pattern Capture / Research Observations / V7 Weather Observations は停止しない。

export const SAME_DAY_TARGET_MS = 10 * 60 * 1000; // 現行の当日検証表示の目安を維持
export const FOLLOW_UP_REVISION = 'V8_RESULT_FOLLOWUP_1';
export const FOLLOW_UP_COST_MS = Object.freeze({ VERIFICATION: 4000, BUY_DETAIL: 2000, RESEARCH_ROW: 5000, REPLAY_VERIFICATION: 6000 });

export function followUpKey({ race_key, kind }) {
  if (!race_key || !kind) return null;
  return `${race_key}|${kind}|${FOLLOW_UP_REVISION}`;
}

const confirmedResult = (row) => row?.is_finished === true
  && !['pending', 'provisional', 'cancelled', 'canceled'].includes(String(row?.result_status || ''));

export function planResultFollowUp({
  now = Date.now(), races = [], results = [], forecasts = [], verifications = [], researchRows = [],
  budgetMs = 30000, sameDayTargetMs = SAME_DAY_TARGET_MS,
} = {}) {
  const resultByRace = new Map();
  for (const row of results) if (row?.race_id && confirmedResult(row)) resultByRace.set(row.race_id, row);

  const live = forecasts.filter((row) => row?.record_mode !== 'REPLAY');
  const replay = forecasts.filter((row) => row?.record_mode === 'REPLAY');
  const verifiedForecast = new Set(verifications.filter((row) => row?.source_kind === 'FORECAST').map((row) => row.race_id));
  const verifiedReplay = new Set(verifications.filter((row) => row?.source_kind === 'REPLAY').map((row) => row.race_id));
  const researched = new Set(researchRows.map((row) => row.race_id));

  const excluded = { cancelled: 0, pre_deadline: 0, not_finished: 0, unknown_race: 0 };
  const sameDay = [];
  const nightly = [];
  const nightlyReplay = [];

  const add = (bucket, race, kind, priority, reason, extra = {}) => {
    const key = followUpKey({ race_key: race.race_key, kind });
    if (!key) return;
    bucket.push({
      key, race_key: race.race_key, race_id: race.id ?? null, kind, priority, reason,
      cost_ms: FOLLOW_UP_COST_MS[kind] ?? 3000, ...extra,
    });
  };

  for (const race of races) {
    const status = String(race.status || '');
    if (status === 'cancelled' || status === 'canceled') { excluded.cancelled += 1; continue; }
    const deadline = Date.parse(race.deadline || '');
    // 締切前のレースは対象外(時点入力・FINAL保存に触れない)。
    if (!Number.isFinite(deadline) || deadline >= now) { excluded.pre_deadline += 1; continue; }
    const result = resultByRace.get(race.id);
    if (!result) { excluded.not_finished += 1; continue; }

    const confirmedAt = Date.parse(result.confirmed_at || result.updated_date || result.created_date || '');
    const withinTarget = Number.isFinite(confirmedAt) ? now - confirmedAt <= sameDayTargetMs : null;
    const liveFinal = live.find((row) => row.race_id === race.id && row.stage === 'FINAL');
    const liveReplay = replay.find((row) => row.race_id === race.id && row.stage === 'FINAL');

    if (liveFinal && !verifiedForecast.has(race.id))
      add(sameDay, race, 'VERIFICATION', 0, 'LIVE_FINAL_UNVERIFIED', { within_target: withinTarget });
    if (liveFinal && String(liveFinal?.decision?.judgment || '') === 'BUY' && liveFinal?.settlement?.buy_settled !== true)
      add(sameDay, race, 'BUY_DETAIL', 1, 'BUY_NOT_SETTLED', { within_target: withinTarget });
    if (!researched.has(race.id))
      add(nightly, race, 'RESEARCH_ROW', 2, 'RESEARCH_ROW_MISSING', { within_target: withinTarget });
    // 研究用REPLAYは当日レーンに入れず、夜間にだけ回す。
    if (liveReplay && !verifiedReplay.has(race.id))
      add(nightlyReplay, race, 'REPLAY_VERIFICATION', 3, 'REPLAY_UNVERIFIED', { within_target: withinTarget });
  }

  const sortFn = (a, b) => a.priority - b.priority || String(a.race_key).localeCompare(String(b.race_key));
  sameDay.sort(sortFn); nightly.sort(sortFn); nightlyReplay.sort(sortFn);

  const run = [];
  const deferred = [];
  let used = 0;
  for (const item of [...sameDay, ...nightly, ...nightlyReplay]) {
    if (used + item.cost_ms > budgetMs) { deferred.push({ ...item, deferred_reason: 'TIME_BUDGET' }); continue; }
    used += item.cost_ms;
    run.push(item);
  }

  const sameDayPending = sameDay.filter((row) => !run.some((done) => done.key === row.key)).length;
  return {
    ok: true,
    now: new Date(now).toISOString(),
    revision: FOLLOW_UP_REVISION,
    budget: { budget_ms: budgetMs, estimated_used_ms: used, same_day_target_ms: sameDayTargetMs },
    counts: {
      same_day: sameDay.length, nightly: nightly.length, replay_nightly: nightlyReplay.length,
      runnable: run.length, deferred: deferred.length, same_day_deferred: sameDayPending,
    },
    same_day_target: {
      target_ms: sameDayTargetMs,
      within_target: sameDay.filter((row) => row.within_target === true).length,
      outside_target: sameDay.filter((row) => row.within_target === false).length,
      unknown: sameDay.filter((row) => row.within_target == null).length,
    },
    run, deferred, excluded,
    replay_separated: true,
  };
}