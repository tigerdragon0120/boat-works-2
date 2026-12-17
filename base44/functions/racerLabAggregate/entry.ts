// 選手研究室の参照表(RacerLabStat)を日別寄与で更新する。
//  - 日付ごとに確定内容ハッシュと寄与対象選手を RacerLabDay に残す
//  - 選手行の days(日付→寄与)は「その日のキーを置換」するだけ。再実行・当日追加・後日訂正で二重加算しない
//  - 日次増分(incremental)と過去遡り(backfill)を分離し、小バッチ・カーソル・排他・再開可能で動く
//  - 429 は再試行せず停止して進捗を保存する(次回同じ日から再開)
//  - 予想・BUY判定・展示・環境学習・既存履歴には書き込まない(履歴は削除しない)
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {readV8Rows, jstDate} from '../../shared/v8Repository.js';
import {acquireLock, releaseLock} from '../../shared/concurrencyLock.js';
import {
  RACER_LAB_REVISION, dedupeHistory, mergeDays, compactCounters,
  dayContentHash, dayContributions,
} from '../../shared/racerLab.js';
import {shiftDate as shift, clampNumber as clamp, sanitizeDates, RATE_HINT} from '../../shared/labWindow.ts';

const HIST_FIELDS = ['registration_number', 'race_date', 'venue_code', 'race_number', 'boat_number', 'course',
  'finish_order', 'st', 'winning_method', 'is_absent', 'is_disqualified', 'finish_status', 'updated_date'];
const WX_FIELDS = ['race_key', 'kind', 'wind_icon_code', 'wind_speed', 'wave_height', 'water_temp', 'quality', 'observed_at'];
const STAT_FIELDS = ['registration_number', 'racer_name', 'days', 'counters', 'legacy_counters', 'source'];
const READ_CHUNK = 50;
const WRITE_CHUNK = 400;
const MAX_APPLIED = 400;
const raceKeyOf = (row: any) => `${row.race_date}_${String(row.venue_code).padStart(2, '0')}_${String(Number(row.race_number)).padStart(2, '0')}`;

/**
 * 確定台帳(履歴の補完監査 DAY)を読む。完了判定の基準はこの実件数で、
 * 「行が無い」「読めない」を完了と同じ扱いにしない。
 */
async function readDayLedger(sr: any, date: string, budget: number) {
  const rows = await readV8Rows(sr.RacerHistoryBackfillAudit, {audit_key: `${date}|DAY`},
    {budget: Math.min(budget, Date.now() + 8000), maxPages: 1,
      fields: ['audit_key', 'kind', 'race_date', 'status', 'history_unique', 'expected_slots', 'races_total', 'missing_rows', 'reason']})
    .catch(() => null);
  if (rows == null) return {available: false, confirmed: false, expected: null, races: null, status: null};
  const row: any = rows.find((item: any) => item.kind === 'DAY' && String(item.audit_key) === `${date}|DAY`) || null;
  const status = row?.status ? String(row.status) : null;
  return {
    available: true, row, status,
    confirmed: ['COMPLETE', 'APPLIED', 'APPLIED_PARTIAL'].includes(status || ''),
    expected: Number.isFinite(Number(row?.history_unique)) ? Number(row.history_unique) : null,
    races: Number.isFinite(Number(row?.races_total)) ? Number(row.races_total) : null,
  };
}

/** 1日分を適用する。内容が変わっていなければ書かない。 */
async function applyDate({sr, date, budget, force}: any) {
  const [histRows, wxRows, ledger] = await Promise.all([
    readV8Rows(sr.RacerRaceHistory, {race_date: date}, {budget, maxPages: 24, sort: '-race_number', fields: HIST_FIELDS}),
    readV8Rows(sr.V7WeatherObservation, {race_date: date, kind: 'RESULT_ACTUAL'}, {budget, maxPages: 10, sort: '-observed_at', fields: WX_FIELDS}).catch(() => []),
    readDayLedger(sr, date, budget),
  ]);
  // 気象は1レース1件。品質COMPLETEを優先し、次に新しい観測を採る。
  const weather = new Map<string, any>();
  for (const row of wxRows) {
    const key = String(row.race_key || '');
    if (!key) continue;
    const score = (r: any) => (r.quality === 'COMPLETE' ? 2 : r.quality === 'PARTIAL' ? 1 : 0) * 1e13 + (Date.parse(String(r.observed_at || '')) || 0);
    const current = weather.get(key);
    if (!current || score(row) > score(current)) weather.set(key, row);
  }

  const {rows: unique, removed} = dedupeHistory(histRows);
  // データが無い日は行を作らない(未取得と0件を混同しない)。
  // 確定非開催だけは、台帳が0件と確認できた時に限り完了として扱う。
  if (!unique.length) {
    const confirmedEmpty = ledger.confirmed && ledger.expected === 0 && !(Number(ledger.races) > 0);
    return {
      date, status: confirmedEmpty ? 'CONFIRMED_EMPTY' : 'NO_DATA', complete: confirmedEmpty,
      reason: confirmedEmpty ? 'CONFIRMED_NON_HELD' : ledger.confirmed ? 'LEDGER_EXPECTS_ROWS' : 'NO_HISTORY_ROWS',
      hash: null, unique_rows: 0, history_rows: histRows.length, dedup_removed: 0, racers: 0, updated: 0, created: 0,
      needs_apply: false, expected: ledger.expected, ledger_status: ledger.status,
    };
  }
  // 気象の後着でも寄与が変わるため、結合に使った気象行もハッシュに含める。
  const hash = dayContentHash(unique, (row: any) => weather.get(raceKeyOf(row)) || null);
  const priorRows = await readV8Rows(sr.RacerLabDay, {race_date: date}, {budget: Math.min(budget, Date.now() + 8000), maxPages: 1});
  const prior: any = priorRows[0] || null;
  // 台帳の実件数に届いていない日は、内容が同じでも完了にしない。
  const expected = ledger.expected;
  const satisfied = expected == null || unique.length >= expected;
  const ledgerReason = expected == null ? 'NO_LEDGER' : unique.length > expected ? 'LEDGER_LAG' : unique.length < expected ? 'BELOW_LEDGER' : null;
  if (!force && prior?.content_hash === hash && prior?.status === 'APPLIED') {
    return {
      date, status: satisfied ? 'UNCHANGED' : 'BELOW_LEDGER', complete: satisfied,
      reason: satisfied ? ledgerReason : 'BELOW_LEDGER',
      hash, unique_rows: unique.length, dedup_removed: removed, racers: 0, updated: 0, created: 0,
      needs_apply: false, expected, ledger_status: ledger.status,
    };
  }

  const contributions = dayContributions(unique, (row: any) => weather.get(raceKeyOf(row)) || null);
  // 訂正でその日から居なくなった選手も、寄与を取り消すために更新する。
  const affected = [...new Set<string>([...(Array.isArray(prior?.racers) ? prior.racers : []), ...contributions.keys()])];
  const builtAt = new Date().toISOString();
  const needsName: string[] = [];
  let updated = 0;
  let created = 0;

  const pendingUpdates: any[] = [];
  const pendingCreates: any[] = [];
  for (let i = 0; i < affected.length; i += READ_CHUNK) {
    if (Date.now() > budget - 6000) throw new Error('BUDGET');
    const chunk = affected.slice(i, i + READ_CHUNK);
    // 既存行の読取は握りつぶさない(読めないまま作成すると重複行になる)。
    const existing = await readV8Rows(sr.RacerLabStat, {registration_number: {$in: chunk}},
      {budget: Math.min(budget, Date.now() + 12000), maxPages: 3, fields: STAT_FIELDS});
    const byReg = new Map<string, any>(existing.map((row: any) => [String(row.registration_number), row]));
    const updates: any[] = [];
    const creates: any[] = [];
    for (const reg of chunk) {
      const priorRow: any = byReg.get(reg) || null;
      const days: any = {...(priorRow?.days || {})};
      const contribution = contributions.get(reg);
      // 日付キーの置換。同じ日を何度処理しても二重加算にならない。
      if (contribution) days[date] = compactCounters(contribution);
      else delete days[date];
      const totals: any = mergeDays(days);
      const dates = Object.keys(days).sort();
      const legacy = priorRow && !priorRow.days && priorRow.counters ? priorRow.counters : priorRow?.legacy_counters;
      const payload: any = {
        days,
        counters: compactCounters(totals),
        day_count: dates.length,
        revision: RACER_LAB_REVISION,
        built_at: builtAt,
        data_status: Number(totals.runs) > 0 ? 'READY' : 'NO_SAMPLE',
        period_from: dates[0] || null,
        period_to: dates[dates.length - 1] || null,
        source: {
          entity: 'RacerRaceHistory',
          days: dates.length,
          weather_joined: Number(totals.weather_joined) || 0,
          weather_missing: Number(totals.weather_missing) || 0,
          dedup_removed: Number(priorRow?.source?.dedup_removed) || 0,
          last_dedup_removed: removed,
        },
        ...(legacy ? {legacy_counters: legacy} : {}),
        ...(priorRow?.racer_name ? {racer_name: priorRow.racer_name} : {}),
      };
      if (!priorRow?.racer_name) needsName.push(reg);
      if (priorRow?.id) updates.push({id: priorRow.id, ...payload});
      else creates.push({registration_number: reg, ...payload});
    }
    pendingUpdates.push(...updates);
    pendingCreates.push(...creates);
  }
  // 書込はまとめる。1選手1回で呼ぶと書込上限(50回/60秒)に当たる。
  for (let i = 0; i < pendingUpdates.length; i += WRITE_CHUNK) {
    if (Date.now() > budget - 5000) throw new Error('BUDGET');
    const slice = pendingUpdates.slice(i, i + WRITE_CHUNK);
    await sr.RacerLabStat.bulkUpdate(slice);
    updated += slice.length;
  }
  for (let i = 0; i < pendingCreates.length; i += WRITE_CHUNK) {
    if (Date.now() > budget - 5000) throw new Error('BUDGET');
    const slice = pendingCreates.slice(i, i + WRITE_CHUNK);
    await sr.RacerLabStat.bulkCreate(slice);
    created += slice.length;
  }

  // 氏名は重複行の多いRacerProfileから、必要な選手だけ25名ずつ引く。
  if (needsName.length) {
    const nameOf = new Map<string, string>();
    for (let i = 0; i < needsName.length; i += 25) {
      if (Date.now() > budget - 4000) break;
      const chunk = needsName.slice(i, i + 25);
      const profiles = await readV8Rows(sr.RacerProfile, {registration_number: {$in: chunk}},
        {budget: Math.min(budget, Date.now() + 10000), maxPages: 6, fields: ['registration_number', 'racer_name', 'player_name']}).catch(() => []);
      for (const row of profiles) {
        const reg = String(row.registration_number);
        const name = row.racer_name || row.player_name;
        if (name && !nameOf.has(reg)) nameOf.set(reg, name);
      }
    }
    if (nameOf.size) {
      const targets = await readV8Rows(sr.RacerLabStat, {registration_number: {$in: [...nameOf.keys()]}},
        {budget: Math.min(budget, Date.now() + 12000), maxPages: 8, fields: ['registration_number', 'racer_name']}).catch(() => []);
      const nameUpdates = targets
        .filter((row: any) => !row.racer_name && nameOf.get(String(row.registration_number)))
        .map((row: any) => ({id: row.id, racer_name: nameOf.get(String(row.registration_number))}));
      if (nameUpdates.length) await sr.RacerLabStat.bulkUpdate(nameUpdates);
    }
  }

  const raceKeys = [...new Set(unique.map(raceKeyOf).filter(Boolean))].sort();
  const dayPayload: any = {
    race_date: date,
    revision: RACER_LAB_REVISION,
    content_hash: hash,
    previous_hash: prior?.content_hash || null,
    revision_count: (Number(prior?.revision_count) || 0) + (prior ? 1 : 0),
    status: 'APPLIED',
    race_keys: raceKeys,
    race_count: raceKeys.length,
    history_rows: histRows.length,
    unique_rows: unique.length,
    dedup_removed: removed,
    racers: [...contributions.keys()].sort(),
    racer_count: contributions.size,
    weather_joined: [...contributions.values()].reduce((sum: number, c: any) => sum + (Number(c.weather_joined) || 0), 0),
    weather_missing: [...contributions.values()].reduce((sum: number, c: any) => sum + (Number(c.weather_missing) || 0), 0),
    applied_at: builtAt,
  };
  // 書込は必ず照合する。確認できない日は完了にしない(次回同じ日から再開)。
  const saved: any = prior?.id ? await sr.RacerLabDay.update(prior.id, dayPayload) : await sr.RacerLabDay.create(dayPayload);
  if (!saved?.id || (saved.content_hash != null && saved.content_hash !== hash)) throw new Error('WRITE_NOT_CONFIRMED');

  return {
    date, status: prior ? 'CORRECTED' : 'APPLIED', complete: satisfied,
    reason: satisfied ? ledgerReason : 'BELOW_LEDGER',
    hash, unique_rows: unique.length,
    history_rows: histRows.length, dedup_removed: removed, racers: contributions.size,
    updated, created, needs_apply: true, expected, ledger_status: ledger.status,
    prior_unique: Number(prior?.unique_rows) || 0,
  };
}

/** 履歴の実件数を再計測する(行の全件取得はしない)。 */
async function audit(sr: any, budget: number, processed: string[]) {
  const [total, confirmed, dated] = await Promise.all([
    sr.RacerRaceHistory.count({}).catch(() => null),
    sr.RacerRaceHistory.count({finish_order: {$gte: 1}}).catch(() => null),
    sr.RacerRaceHistory.count({race_date: {$gte: '2000-01-01'}}).catch(() => null),
  ]);
  // 日付の分布はサーバー集計で1回だけ取る(全行読取はしない)。
  let dateRows: any[] = [];
  try {
    const result = await sr.RacerRaceHistory.aggregate({groupBy: 'race_date'});
    dateRows = Array.isArray(result?.rows) ? result.rows : Array.isArray(result) ? result : [];
  } catch { dateRows = []; }
  const rowsOf = (row: any) => Number(row?.count) || 0;
  const datesWithData = dateRows.map((row: any) => String(row.race_date || '')).filter(Boolean).sort();
  const processedSet = new Set(processed);
  const done = datesWithData.filter((date) => processedSet.has(date));
  const pending = datesWithData.filter((date) => !processedSet.has(date));
  const rowByDate = new Map<string, number>(dateRows.map((row: any) => [String(row.race_date || ''), rowsOf(row)]));
  const pendingRows = pending.reduce((sum, date) => sum + (rowByDate.get(date) || 0), 0);
  const dayRows = await readV8Rows(sr.RacerLabDay, {}, {budget: Math.min(budget, Date.now() + 12000), maxPages: 6,
    fields: ['race_date', 'unique_rows', 'racer_count', 'status']}).catch(() => []);
  const measuredUnique = dayRows.reduce((sum: number, row: any) => sum + (Number(row.unique_rows) || 0), 0);
  // 直近7日は、確定台帳(DAY)の実件数と RacerLabDay の実件数を突き合わせる。
  // processed_dates に載っていても実件数が届いていない日は「誤完了」として示す。
  const recent = Array.from({length: 7}, (_, index) => jstDate(-index)).sort();
  const recentLedger = await readV8Rows(sr.RacerHistoryBackfillAudit, {kind: 'DAY', race_date: {$in: recent}},
    {budget: Math.min(budget, Date.now() + 10000), maxPages: 2,
      fields: ['audit_key', 'kind', 'race_date', 'status', 'history_unique', 'races_total']}).catch(() => []);
  const ledgerByDate = new Map<string, any>(recentLedger.map((row: any) => [String(row.race_date), row]));
  const dayByDate = new Map<string, any>(dayRows.map((row: any) => [String(row.race_date), row]));
  const processedSet2 = new Set(processed);
  const recentStatus = recent.map((date) => {
    const day: any = dayByDate.get(date) || null;
    const ledger: any = ledgerByDate.get(date) || null;
    const expected = Number.isFinite(Number(ledger?.history_unique)) ? Number(ledger.history_unique) : null;
    const applied = day?.status === 'APPLIED';
    const uniqueRows = Number(day?.unique_rows) || 0;
    const satisfied = expected == null || uniqueRows >= expected;
    return {
      date, applied, unique_rows: uniqueRows, expected,
      ledger_status: ledger?.status || null, complete: applied && satisfied,
      reason: !applied ? 'NO_APPLIED_DAY' : !satisfied ? 'BELOW_LEDGER' : null,
    };
  });
  const falseCompleted = recentStatus.filter((row) => processedSet2.has(row.date) && !row.complete).map((row) => row.date);
  return {
    audited_at: new Date().toISOString(),
    history_total_rows: total,
    history_confirmed_rows: confirmed,
    history_rows_without_finish: total != null && confirmed != null ? total - confirmed : null,
    history_dated_rows: dated,
    dates_with_data: datesWithData.length,
    dates_processed: done.length,
    dates_unprocessed: pending.length,
    dates_unprocessed_sample: pending.slice(0, 20),
    unprocessed_dates: [...new Set([...pending, ...falseCompleted])].sort().slice(0, 400),
    rows_unprocessed: pendingRows,
    unique_measured_rows: measuredUnique,
    day_rows: dayRows.length,
    progress_rate: datesWithData.length ? Math.round((done.length / datesWithData.length) * 1000) / 10 : null,
    date_distribution_measured: dateRows.length > 0,
    recent_status: recentStatus,
    false_completed_dates: falseCompleted,
  };
}

export default async function (req: Request): Promise<Response> {
  const client = createClientFromRequest(req);
  let user: any = null;
  try { user = await client.auth.me(); } catch {}
  if (user?.role !== 'admin') return Response.json({ok: false, error: 'Forbidden: admin only'}, {status: 403});

  let body: any = {};
  try { body = await req.json(); } catch {}
  const sr = client.asServiceRole.entities;
  const started = Date.now();
  const budget = Date.now() + Math.min(55000, Math.max(15000, Number(body?.budget_ms) || 48000));
  const today = jstDate();
  const action = String(body?.action || (Array.isArray(body?.dates) ? 'backfill' : 'incremental'));
  let lock: any = null;

  try {
    lock = await acquireLock(client, 'RACER_LAB_AGGREGATE', 'racerLabAggregate', 300000);
    if (!lock) return Response.json({ok: true, skipped: 'locked', message: 'other run in progress'});

    const control = await readV8Rows(sr.RacerLabBuild, {name: 'default'}, {budget: Math.min(budget, Date.now() + 8000), maxPages: 1}).catch(() => []);
    const ctrl: any = control[0] || null;
    const processed: string[] = Array.isArray(ctrl?.processed_dates) ? ctrl.processed_dates : [];

    if (action === 'audit') {
      const result = await audit(sr, budget, processed);
      const payload: any = {
        revision: RACER_LAB_REVISION, last_audit: result, built_at: new Date().toISOString(),
        unprocessed_dates: result.unprocessed_dates || [],
        backfill_cursor: (result.unprocessed_dates || [])[0] || null,
        measured_unique_rows: result.unique_measured_rows || 0,
      };
      if (ctrl?.id) await sr.RacerLabBuild.update(ctrl.id, payload);
      else await sr.RacerLabBuild.create({name: 'default', ...payload});
      return Response.json({ok: true, action, ...result});
    }

    // 対象日を決める。incremental(日次増分)と backfill/rebuild(過去遡り)を混ぜない。
    let dates: string[] = [];
    let cursorNext: string | null = null;
    if (action === 'incremental') {
      const maxDays = clamp(1, 4, Number(body?.max_days) || 2);
      // 後着・訂正・部分書込を拾うため、直近(recheck_days+1)日は必ず再照合する。
      // 内容ハッシュが同じ日は書き込まないので、毎回の再照合は読取だけで済む。
      const recheckDays = clamp(0, 3, Number(body?.recheck_days ?? 2));
      const recheck = Array.from({length: recheckDays + 1}, (_, index) => shift(today, -index));
      const from: string = body?.from_date || (ctrl?.last_date ? shift(ctrl.last_date, 1) : shift(today, -(maxDays - 1)));
      const to: string = body?.to_date && body.to_date < today ? body.to_date : today;
      const gap: string[] = [];
      for (let d = from; d <= to && gap.length < maxDays; d = shift(d, 1)) gap.push(d);
      dates = [...new Set([...gap, ...recheck])].filter((d) => d <= today).sort();
      if (!dates.length) return Response.json({ok: true, skipped: 'NO_NEW_DATES', last_date: ctrl?.last_date || null});
    } else if (action === 'backfill') {
      const explicit = sanitizeDates(body?.dates);
      const maxDates = clamp(1, 8, Number(body?.max_dates) || 4);
      if (explicit.length) {
        dates = explicit.filter((d) => d <= today).slice(0, maxDates);
      } else {
        // 未処理の日(実測で確認できた日だけ)を古い順に消化する。無ければ遡り完了。
        const backlog: string[] = Array.isArray(ctrl?.unprocessed_dates) ? ctrl.unprocessed_dates : [];
        dates = backlog.filter((d) => d <= today).slice(0, maxDates);
        if (!dates.length) {
          return Response.json({ok: true, skipped: 'BACKFILL_COMPLETE', message: '未処理の日はありません。先に audit を実行してください。'});
        }
        cursorNext = backlog[maxDates] || null;
      }
    } else if (action === 'rebuild') {
      const explicit = sanitizeDates(body?.dates);
      dates = (explicit.length ? explicit : processed.slice()).filter((d) => d <= today);
      if (body?.limit) dates = dates.slice(0, clamp(1, 30, Number(body.limit)));
    } else {
      return Response.json({ok: false, error: 'INVALID_ACTION'}, {status: 400});
    }

    const summary: any = {
      ok: true, action, revision: RACER_LAB_REVISION, dates: dates.length, per_date: [],
      applied: 0, corrected: 0, unchanged: 0, racers: 0, updated: 0, created: 0,
      unique_rows: 0, history_rows: 0, dedup_removed: 0,
    };
    const completed: string[] = [];
    const incomplete: any[] = [];
    const changed: any[] = [];
    let uniqueDelta = 0;

    for (const date of dates) {
      if (Date.now() > budget - 9000) {
        summary.ok = false;
        summary.stopped = 'TIME_BUDGET';
        incomplete.push({date, reason: 'TIME_BUDGET', unique_rows: 0, expected: null, ledger_status: null});
        break;
      }
      try {
        const result = await applyDate({sr, date, budget, force: action === 'rebuild'});
        if (result.status === 'UNCHANGED') summary.unchanged += 1;
        else if (result.status === 'NO_DATA') summary.empty = (summary.empty || 0) + 1;
        else if (result.status === 'CONFIRMED_EMPTY') summary.confirmed_empty = (summary.confirmed_empty || 0) + 1;
        else if (result.status === 'BELOW_LEDGER') summary.below_ledger = (summary.below_ledger || 0) + 1;
        if (result.needs_apply) {
          summary.applied += 1;
          if (result.status === 'CORRECTED') summary.corrected += 1;
          summary.updated += result.updated || 0;
          summary.created += result.created || 0;
          summary.unique_rows += result.unique_rows || 0;
          summary.history_rows += result.history_rows || 0;
          summary.dedup_removed += result.dedup_removed || 0;
          uniqueDelta += (result.unique_rows || 0) - (result.prior_unique || 0);
          changed.push({date, status: result.status, racers: result.racers, hash: result.hash});
        }
        summary.per_date.push({
          date, status: result.status, complete: result.complete === true, reason: result.reason || null,
          unique_rows: result.unique_rows || 0, expected: result.expected ?? null,
          history_rows: result.history_rows || 0, racers: result.racers || 0,
          dedup_removed: result.dedup_removed || 0,
        });
        // 完了は「台帳の実件数に届き、書込も照合できた日」だけ。未取得・不足・読取未完は含めない。
        if (result.complete === true) completed.push(date);
        else incomplete.push({
          date, reason: result.reason || result.status, unique_rows: result.unique_rows || 0,
          expected: result.expected ?? null, ledger_status: result.ledger_status || null,
        });
      } catch (error: any) {
        const message = String(error?.message || error);
        if (message === 'BUDGET') {
          summary.ok = false;
          summary.stopped = 'TIME_BUDGET';
          incomplete.push({date, reason: 'TIME_BUDGET', unique_rows: 0, expected: null, ledger_status: null});
          break;
        }
        if (RATE_HINT.test(message) || message.includes('INCOMPLETE_READ') || message === 'WRITE_NOT_CONFIRMED') {
          // 429・読取未完・書込未確認は再試行しない。進捗を保存して次回同じ日から再開する。
          summary.ok = false;
          summary.stopped = RATE_HINT.test(message) ? 'RATE_LIMITED'
            : message === 'WRITE_NOT_CONFIRMED' ? 'WRITE_UNCONFIRMED' : 'READ_INCOMPLETE';
          summary.error = message.slice(0, 160);
          incomplete.push({date, reason: summary.stopped, unique_rows: 0, expected: null, ledger_status: null});
          break;
        }
        throw error;
      }
    }
    // 予算切れ等で触れなかった日も未完了として残す(完了扱いにしない)。
    for (const date of dates) {
      if (!completed.includes(date) && !incomplete.some((item) => item.date === date)) {
        incomplete.push({date, reason: summary.stopped || 'NOT_PROCESSED', unique_rows: 0, expected: null, ledger_status: null});
      }
    }

    summary.racers = changed.reduce((sum, item) => sum + (item.racers || 0), 0);
    summary.changed = changed.slice(0, 20);
    summary.completed_dates = completed;
    summary.incomplete_dates = incomplete;
    summary.pending_dates = dates.filter((date) => !completed.includes(date));
    summary.elapsed_ms = Date.now() - started;

    const payload: any = {
      revision: RACER_LAB_REVISION,
      // 未完了日が残る実行は partial として記録する(完了件数と理由は last_summary に残す)。
      status: !summary.ok ? (summary.stopped === 'RATE_LIMITED' ? 'error' : 'partial') : incomplete.length ? 'partial' : 'idle',
      built_at: new Date().toISOString(),
      last_summary: summary,
    };
    if (action === 'incremental' || action === 'rebuild') {
      // 日付カーソルは「連続して完了した日」までしか進めない(穴を飛ばさない)。
      const done = new Set(completed);
      let lastDate: string | null = ctrl?.last_date || null;
      let probe: string | null = lastDate ? shift(lastDate, 1) : completed[0] || null;
      while (probe && done.has(probe)) { lastDate = probe; probe = shift(probe, 1); }
      payload.last_date = lastDate;
      payload.first_date = [ctrl?.first_date, ...completed].filter(Boolean).sort()[0] || null;
    } else if (action === 'backfill') {
      payload.first_date = [ctrl?.first_date, ...completed].filter(Boolean).sort()[0] || null;
      payload.last_date = ctrl?.last_date || null;
      // 未完了の日があれば、その日から再開する(読み飛ばさない)。
      payload.backfill_cursor = incomplete[0]?.date || cursorNext || ctrl?.backfill_cursor || null;
    } else {
      payload.first_date = [ctrl?.first_date, ...completed].filter(Boolean).sort()[0] || null;
      payload.last_date = ctrl?.last_date || null;
    }
    payload.processed_dates = [...new Set([...processed, ...completed])].sort().slice(-MAX_APPLIED);
    payload.unprocessed_dates = [...new Set([...(Array.isArray(ctrl?.unprocessed_dates) ? ctrl.unprocessed_dates : []),
      ...incomplete.map((item: any) => item.date)])]
      .filter((d: string) => !completed.includes(d)).sort().slice(-400);
    payload.measured_unique_rows = Math.max(0, (Number(ctrl?.measured_unique_rows) || 0) + uniqueDelta);
    if (ctrl?.id) await sr.RacerLabBuild.update(ctrl.id, payload);
    else await sr.RacerLabBuild.create({name: 'default', ...payload});

    return Response.json(summary);
  } catch (error: any) {
    const message = String(error?.message || error).slice(0, 200);
    console.error('[RACER_LAB_AGGREGATE]', message);
    return Response.json({ok: false, error: 'AGGREGATE_FAILED', message}, {status: 503});
  } finally {
    if (lock) await releaseLock(client, lock).catch(() => {});
  }
}