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

// 台帳の件数は null を 0 に変換しない(未記録と0件を区別する)。
const toCount = (value: any) => (value == null || value === '' || typeof value === 'boolean' ? null
  : Number.isFinite(Number(value)) ? Number(value) : null);
// 0以上の整数だけを「記録された件数」として認める。
const isCount = (value: any) => Number.isInteger(value) && value >= 0;
const LEDGER_KEY = (date: string) => `${date}|DAY`;

/**
 * 台帳1行の確定判定。日付一致・COMPLETE・実件数/レース数/欠損0の明示が揃った時だけ確定する。
 * 集計の完了判定と監査の表示で同じ関数を使い、基準をずらさない。
 */
function ledgerState(row: any, date: string) {
  const status = row?.status ? String(row.status) : null;
  const expected = toCount(row?.history_unique);
  const races = toCount(row?.races_total);
  const missing = toCount(row?.missing_rows);
  const dateOk = !!row && String(row.kind || '') === 'DAY' && String(row.audit_key || '') === LEDGER_KEY(date)
    && String(row.race_date || '') === date;
  const confirmed = dateOk && status === 'COMPLETE' && isCount(expected) && isCount(races) && missing === 0;
  const reason = !row ? 'NO_LEDGER'
    : !dateOk ? 'LEDGER_DATE_MISMATCH'
    : status !== 'COMPLETE' ? 'LEDGER_NOT_COMPLETE'
    : !isCount(expected) ? 'LEDGER_NO_COUNT'
    : !isCount(races) ? 'LEDGER_NO_RACES'
    : missing == null ? 'LEDGER_NO_MISSING'
    : missing > 0 ? 'LEDGER_MISSING_ROWS' : null;
  return {row, status, expected, races, missing, dateOk, confirmed, reason};
}

/**
 * 確定台帳(履歴の補完監査 DAY)を読む。完了判定の基準はこの実件数で、
 * 「行が無い」「読めない」「重複」「件数未記録」を完了と同じ扱いにしない。
 */
async function readDayLedger(sr: any, date: string, budget: number) {
  const rows = await readV8Rows(sr.RacerHistoryBackfillAudit, {audit_key: LEDGER_KEY(date)},
    {budget: Math.min(budget, Date.now() + 8000), maxPages: 1,
      fields: ['audit_key', 'kind', 'race_date', 'status', 'history_unique', 'expected_slots', 'races_total', 'missing_rows', 'reason']})
    .catch(() => null);
  if (rows == null) return {available: false, duplicate: false, ...ledgerState(null, date), reason: 'LEDGER_UNREADABLE'};
  const matching = rows.filter((item: any) => item.kind === 'DAY' && String(item.audit_key) === LEDGER_KEY(date));
  // 同じ日の台帳が複数あると正が決められない。完了判定には使わない。
  if (matching.length > 1) return {available: true, duplicate: true, ...ledgerState(null, date), reason: 'LEDGER_DUPLICATE'};
  return {available: true, duplicate: false, ...ledgerState(matching[0] || null, date)};
}

// 日別寄与をキー順に依存せず比較する(書込内容の照合)。
const stableJson = (value: any): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
};
const dayEntry = (row: any, date: string) => (row?.days && Object.prototype.hasOwnProperty.call(row.days, date)
  ? row.days[date] : null);

/**
 * 書込の戻り値が件数を返さない場合の確認。対象日に書いた全選手の日別寄与を
 * 小バッチで読み戻し、内容が一致した時だけ書込済みとみなす(一部だけの確認では完了にしない)。
 */
async function confirmDayApplied(sr: any, date: string, expected: Map<string, any>, budget: number) {
  const regs = [...expected.keys()].filter((reg) => /^\d{4}$/.test(reg)).sort();
  for (let i = 0; i < regs.length; i += READ_CHUNK) {
    const chunk = regs.slice(i, i + READ_CHUNK);
    const rows = await readV8Rows(sr.RacerLabStat, {registration_number: {$in: chunk}},
      {budget: Math.min(budget, Date.now() + 12000), maxPages: 2, fields: ['registration_number', 'days']});
    const byReg = new Map(rows.map((row: any) => [String(row.registration_number), row]));
    for (const reg of chunk) {
      if (stableJson(dayEntry(byReg.get(reg), date)) !== stableJson(expected.get(reg) ?? null)) {
        throw new Error('WRITE_NOT_CONFIRMED');
      }
    }
  }
}

/** 1日分を適用する。内容が変わっていなければ書かない。 */
async function applyDate({sr, date, budget, force, today}: any) {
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
    // 非開催の確定は「台帳が COMPLETE・実件数0・レース0・欠損0・対象日終了」の時だけ。
    const confirmedEmpty = ledger.confirmed && ledger.expected === 0 && ledger.races === 0 && date < today;
    const ledgerIssue = ledger.reason;
    const reason = confirmedEmpty ? 'CONFIRMED_NON_HELD'
      : !ledger.row && !ledger.duplicate ? 'NO_HISTORY_ROWS'
      : ledgerIssue || (date >= today ? 'DAY_NOT_ENDED' : 'LEDGER_EXPECTS_ROWS');
    return {
      date, status: confirmedEmpty ? 'CONFIRMED_EMPTY' : 'NO_DATA', complete: confirmedEmpty,
      reason,
      hash: null, unique_rows: 0, history_rows: histRows.length, dedup_removed: 0, racers: 0, updated: 0, created: 0,
      needs_apply: false, expected: ledger.expected, ledger_status: ledger.status,
    };
  }
  // 気象の後着でも寄与が変わるため、結合に使った気象行もハッシュに含める。
  const hash = dayContentHash(unique, (row: any) => weather.get(raceKeyOf(row)) || null);
  const priorRows = await readV8Rows(sr.RacerLabDay, {race_date: date}, {budget: Math.min(budget, Date.now() + 8000), maxPages: 1});
  const prior: any = priorRows[0] || null;
  // 同じ日の RacerLabDay が複数あると置換先が決められない。書かずに未完了として残す。
  if (priorRows.length > 1) {
    return {
      date, status: 'PARTIAL', complete: false, reason: 'DUPLICATE_DAY_ROW',
      hash, unique_rows: unique.length, history_rows: histRows.length, dedup_removed: removed,
      racers: 0, updated: 0, created: 0, needs_apply: false, expected: ledger.expected, ledger_status: ledger.status,
    };
  }
  const expected = ledger.expected;
  const counted = unique.length;
  // 完了は「対象日終了・確定台帳COMPLETE・実件数一致」の3条件が揃った時だけ。
  // 台帳が無い旧履歴は暫定集計(PARTIAL)とし、APPLIED・完了にはしない。
  const dayEnded = date < today;
  let complete = dayEnded && ledger.confirmed === true && expected != null && counted === expected;
  let ledgerReason = ledger.reason || (expected == null ? 'LEDGER_NO_COUNT'
    : !dayEnded ? 'DAY_NOT_ENDED' : counted < expected ? 'BELOW_LEDGER' : counted > expected ? 'OVER_LEDGER' : null);
  // 内容・版・実件数がすべて前回と同じなら、寄与は書き直さず状態だけ整える。
  const sameContent = !force && prior?.content_hash === hash
    && prior?.revision === RACER_LAB_REVISION && Number(prior?.unique_rows) === counted;
  // 暫定(PARTIAL)から完了(APPLIED)へは、前回の書込が確認済みの時だけ切り替える。
  // 書込失敗・拒否が残っている日は、内容が同じでも書込からやり直して照合する。
  const promoteOnly = complete === true && prior?.status !== 'APPLIED' && prior?.write_state !== 'CONFIRMED';
  if (sameContent && !promoteOnly) {
    const desired = complete ? 'APPLIED' : 'PARTIAL';
    if (prior.status !== desired || prior.reason !== ledgerReason) {
      const saved: any = await sr.RacerLabDay.update(prior.id,
        {status: desired, reason: ledgerReason, revision: RACER_LAB_REVISION, checked_at: new Date().toISOString()});
      if (!saved?.id || saved.status !== desired) throw new Error('WRITE_NOT_CONFIRMED');
    }
    return {
      date, status: 'UNCHANGED', complete, reason: ledgerReason,
      hash, unique_rows: counted, dedup_removed: removed, racers: 0, updated: 0, created: 0,
      needs_apply: false, expected, ledger_status: ledger.status,
    };
  }

  const contributions = dayContributions(unique, (row: any) => weather.get(raceKeyOf(row)) || null);
  // 制御行・不正な登録番号は集計しない(選手は4桁の登録番号のみ)。
  const rejected: any[] = [];
  for (const reg of [...contributions.keys()]) {
    if (!/^\d{4}$/.test(reg)) { contributions.delete(reg); rejected.push({registration_number: reg, reason: 'INVALID_REGISTRATION'}); }
  }
  // 訂正でその日から居なくなった選手も、寄与を取り消すために更新する。
  const affected = [...new Set<string>([...(Array.isArray(prior?.racers) ? prior.racers : []), ...contributions.keys()])]
    .filter((reg: string) => /^\d{4}$/.test(reg));
  const builtAt = new Date().toISOString();
  const needsName: string[] = [];
  let updated = 0;
  let created = 0;

  const pendingUpdates: any[] = [];
  const pendingCreates: any[] = [];
  // 書込後に読み戻して照合する「対象日の寄与」(選手ごと)。null は寄与なし(取消)。
  const expectedDay = new Map<string, any>();
  const createSeen = new Set<string>();
  for (let i = 0; i < affected.length; i += READ_CHUNK) {
    if (Date.now() > budget - 6000) throw new Error('BUDGET');
    const chunk = affected.slice(i, i + READ_CHUNK);
    // 既存行の読取は握りつぶさない(読めないまま作成すると重複行になる)。
    const existing = await readV8Rows(sr.RacerLabStat, {registration_number: {$in: chunk}},
      {budget: Math.min(budget, Date.now() + 12000), maxPages: 3, fields: STAT_FIELDS});
    const updates: any[] = [];
    const creates: any[] = [];
    for (const reg of chunk) {
      const matched = existing.filter((row: any) => String(row.registration_number) === reg);
      // 同じ登録番号の行が複数あると、どちらを更新するか決められない。書かずに保留する。
      if (matched.length > 1) { rejected.push({registration_number: reg, reason: 'DUPLICATE_STAT_ROW'}); continue; }
      const priorRow: any = matched[0] || null;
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
      if (priorRow?.id) {
        updates.push({id: priorRow.id, registration_number: reg, ...payload});
        expectedDay.set(reg, contribution ? compactCounters(contribution) : null);
      } else if (!createSeen.has(reg)) {
        createSeen.add(reg);
        creates.push({registration_number: reg, ...payload});
        expectedDay.set(reg, contribution ? compactCounters(contribution) : null);
      }
    }
    pendingUpdates.push(...updates);
    pendingCreates.push(...creates);
  }
  // 書込はまとめる。1選手1回で呼ぶと書込上限(50回/60秒)に当たる。
  // 戻り値の件数が合わない書込は未確認として扱い、日を完了にしない(次回同じ日から再開)。
  const countWritten = (value: any) => (Array.isArray(value) ? value.length
    : Array.isArray(value?.items) ? value.items.length : null);
  let unknownShape = false;
  for (let i = 0; i < pendingUpdates.length; i += WRITE_CHUNK) {
    if (Date.now() > budget - 5000) throw new Error('BUDGET');
    const slice = pendingUpdates.slice(i, i + WRITE_CHUNK);
    const count = countWritten(await sr.RacerLabStat.bulkUpdate(slice));
    if (count == null) unknownShape = true;
    else if (count !== slice.length) throw new Error('WRITE_NOT_CONFIRMED');
    updated += slice.length;
  }
  for (let i = 0; i < pendingCreates.length; i += WRITE_CHUNK) {
    if (Date.now() > budget - 5000) throw new Error('BUDGET');
    const slice = pendingCreates.slice(i, i + WRITE_CHUNK);
    const count = countWritten(await sr.RacerLabStat.bulkCreate(slice));
    if (count == null) unknownShape = true;
    else if (count !== slice.length) throw new Error('WRITE_NOT_CONFIRMED');
    created += slice.length;
  }
  // 戻り値が件数を返さない実装では、対象日に書いた全選手の寄与を読み戻して内容まで照合する。
  if (unknownShape) await confirmDayApplied(sr, date, expectedDay, budget);
  // 書けなかった選手(重複行・不正な登録番号)がいる日は、完了にしない。
  if (rejected.length) {
    complete = false;
    ledgerReason = 'RACER_WRITE_REJECTED';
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
  // 完了と確認できた日だけ APPLIED。台帳未一致・未確定・暫定は PARTIAL として残す。
  const dayStatus = complete ? 'APPLIED' : 'PARTIAL';
  const dayPayload: any = {
    race_date: date,
    revision: RACER_LAB_REVISION,
    content_hash: hash,
    previous_hash: prior?.content_hash || null,
    revision_count: (Number(prior?.revision_count) || 0) + (prior ? 1 : 0),
    status: dayStatus,
    reason: ledgerReason,
    // 書込の確認状態。拒否が残る日は REJECTED とし、暫定から完了へは切り替えない。
    write_state: rejected.length ? 'REJECTED' : 'CONFIRMED',
    ledger_expected: expected,
    ledger_status: ledger.status,
    checked_at: builtAt,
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
  if (!saved?.id || (saved.content_hash != null && saved.content_hash !== hash) || saved.status !== dayStatus) throw new Error('WRITE_NOT_CONFIRMED');

  return {
    date, status: prior ? 'CORRECTED' : 'APPLIED', complete,
    reason: ledgerReason,
    hash, unique_rows: counted,
    history_rows: histRows.length, dedup_removed: removed, racers: contributions.size,
    updated, created, needs_apply: true, expected, ledger_status: ledger.status,
    rejected: rejected.length, rejected_rows: rejected.slice(0, 5),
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
  const dayRows = await readV8Rows(sr.RacerLabDay, {}, {budget: Math.min(budget, Date.now() + 12000), maxPages: 6, sort: '-race_date',
    fields: ['race_date', 'unique_rows', 'racer_count', 'status', 'revision']}).catch(() => []);
  const measuredUnique = dayRows.reduce((sum: number, row: any) => sum + (Number(row.unique_rows) || 0), 0);
  // 直近7日は、確定台帳(DAY)の実件数と RacerLabDay の実件数を突き合わせる。
  // processed_dates に載っていても実件数が一致しない日は「誤完了」として示す。
  const recent = Array.from({length: 7}, (_, index) => jstDate(-index)).sort();
  const recentLedger = await readV8Rows(sr.RacerHistoryBackfillAudit, {kind: 'DAY', race_date: {$in: recent}},
    {budget: Math.min(budget, Date.now() + 10000), maxPages: 2,
      fields: ['audit_key', 'kind', 'race_date', 'status', 'history_unique', 'races_total', 'missing_rows']}).catch(() => []);
  // 同じ日の台帳が複数ある日は、どちらが正か決められないため完了にしない。
  const ledgerGroups = new Map<string, any[]>();
  for (const row of recentLedger) {
    const key = String(row.race_date || '');
    ledgerGroups.set(key, [...(ledgerGroups.get(key) || []), row]);
  }
  const ledgerByDate = new Map<string, any>([...ledgerGroups.entries()].map(([key, rows]) => [key, rows.length === 1 ? rows[0] : null]));
  const ledgerDuplicate = new Set([...ledgerGroups.entries()].filter(([, rows]) => rows.length > 1).map(([key]) => key));
  const dayByDate = new Map<string, any>(dayRows.map((row: any) => [String(row.race_date), row]));
  const processedSet2 = new Set(processed);
  const today = jstDate();
  const recentStatus = recent.map((date) => {
    const day: any = dayByDate.get(date) || null;
    // 集計側と同じ判定関数を使う(日付一致・COMPLETE・件数の明示・欠損0)。
    const ledger = ledgerState(ledgerByDate.get(date) || null, date);
    const expected = ledger.expected;
    // 版が違う日は、件数が合っていても今の集計として扱わない。
    const revisionOk = String(day?.revision || '') === RACER_LAB_REVISION;
    const applied = day?.status === 'APPLIED';
    const uniqueRows = Number(day?.unique_rows) || 0;
    const complete = applied && revisionOk && ledger.confirmed && date < today && uniqueRows === expected;
    return {
      date, applied, revision_ok: revisionOk, unique_rows: uniqueRows, expected,
      ledger_status: ledger.status, ledger_duplicate: ledgerDuplicate.has(date), complete,
      reason: !applied ? 'NO_APPLIED_DAY' : !revisionOk ? 'REVISION_MISMATCH'
        : ledgerDuplicate.has(date) ? 'LEDGER_DUPLICATE' : !ledger.confirmed ? (ledger.reason || 'NO_LEDGER')
        : !(date < today) ? 'DAY_NOT_ENDED' : uniqueRows < expected ? 'BELOW_LEDGER'
        : uniqueRows > expected ? 'OVER_LEDGER' : null,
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

/**
 * 対象日を限定した読取専用プラン。全履歴の監査はせず、その日の実件数と
 * 台帳・現行 RacerLabDay の差だけを返す(復旧の1日目を独立に確認するため)。
 */
async function planDates(sr: any, dates: string[], budget: number, today: string) {
  const out: any[] = [];
  for (const date of dates) {
    const [historyRows, confirmedRows, dayRows, ledger] = await Promise.all([
      sr.RacerRaceHistory.count({race_date: date}).catch(() => null),
      sr.RacerRaceHistory.count({race_date: date, finish_order: {$gte: 1}}).catch(() => null),
      readV8Rows(sr.RacerLabDay, {race_date: date}, {budget: Math.min(budget, Date.now() + 8000), maxPages: 1,
        fields: ['race_date', 'unique_rows', 'status', 'revision', 'content_hash', 'reason', 'write_state']}),
      readDayLedger(sr, date, budget),
    ]);
    const ledgerView = {status: ledger.status, expected: ledger.expected, races: ledger.races, missing: ledger.missing,
      confirmed: ledger.confirmed, reason: ledger.reason};
    if (dayRows.length > 1) {
      out.push({date, complete: false, reason: 'DUPLICATE_DAY_ROW', ledger: ledgerView,
        history_rows: historyRows, history_confirmed_rows: confirmedRows, day: null, unique_rows: null,
        expected: ledger.expected, diff: null, next: 'REBUILD_DAY_ROW'});
      continue;
    }
    const day: any = dayRows[0] || null;
    const revisionOk = String(day?.revision || '') === RACER_LAB_REVISION;
    const uniqueRows = Number(day?.unique_rows) || 0;
    const expected = ledger.expected;
    const complete = !!day && day.status === 'APPLIED' && revisionOk && ledger.confirmed
      && date < today && uniqueRows === expected;
    out.push({
      date, complete,
      reason: !day ? 'NO_DAY_ROW' : day.status !== 'APPLIED' ? 'NO_APPLIED_DAY' : !revisionOk ? 'REVISION_MISMATCH'
        : !ledger.confirmed ? (ledger.reason || 'NO_LEDGER') : !(date < today) ? 'DAY_NOT_ENDED'
        : uniqueRows < expected ? 'BELOW_LEDGER' : uniqueRows > expected ? 'OVER_LEDGER' : null,
      ledger: ledgerView,
      history_rows: historyRows, history_confirmed_rows: confirmedRows,
      day: day ? {status: day.status, revision: day.revision || null, unique_rows: uniqueRows,
        content_hash: day.content_hash || null, reason: day.reason || null, write_state: day.write_state || null} : null,
      unique_rows: day ? uniqueRows : null, expected,
      diff: day && expected != null ? expected - uniqueRows : null,
      next: complete ? 'NONE' : ledger.confirmed ? 'REBUILD' : 'WAIT_LEDGER',
    });
  }
  return out;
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
  // 読取専用の plan / dry_run はロック(ProcessLock)も取らず、一切書かない。
  // 対象日を明示した plan は全履歴を監査せず、その日の実件数と台帳・現行行の差だけを返す。
  if (action === 'plan' || body?.dry_run === true) {
    try {
      const targetDates = sanitizeDates(body?.dates).filter((date) => date <= today);
      if (targetDates.length) {
        return Response.json({ok: true, action: 'plan', dry_run: true, mode: 'dates',
          dates: await planDates(sr, targetDates, budget, today)});
      }
      let processed: string[] = [];
      try {
        const control = await readV8Rows(sr.RacerLabBuild, {name: 'default'}, {budget: Math.min(budget, Date.now() + 8000), maxPages: 1});
        processed = Array.isArray(control[0]?.processed_dates) ? control[0].processed_dates : [];
      } catch { processed = []; }
      const result = await audit(sr, budget, processed);
      return Response.json({ok: true, action: 'plan', dry_run: true, mode: 'audit', ...result});
    } catch (error: any) {
      return Response.json({ok: false, action: 'plan', dry_run: true, error: 'PLAN_FAILED',
        message: String(error?.message || error).slice(0, 200)}, {status: 503});
    }
  }
  let lock: any = null;

  try {
    lock = await acquireLock(client, 'RACER_LAB_AGGREGATE', 'racerLabAggregate', 300000);
    if (!lock) return Response.json({ok: true, skipped: 'locked', message: 'other run in progress'});

    // 制御行が読めない時に [] として扱うと、新規作成で二重の制御行ができる。読取失敗はそのまま止める。
    const control = await readV8Rows(sr.RacerLabBuild, {name: 'default'}, {budget: Math.min(budget, Date.now() + 8000), maxPages: 1});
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
    let backfillMode: string | null = null;
    if (action === 'incremental') {
      const maxDays = clamp(1, 4, Number(body?.max_days) || 2);
      // 後着・訂正・部分書込を拾うため、直近(recheck_days+1)日は必ず再照合する。
      // 内容ハッシュが同じ日は書き込まないので、毎回の再照合は読取だけで済む。
      const recheckDays = clamp(0, 3, Number(body?.recheck_days ?? 2));
      // 早朝の定期処理は開催前の当日を読まない。管理者の従来の当日再確認は残す。
      const latest = body?.closed_only === true ? shift(today, -1) : today;
      const recheck = Array.from({length: body?.closed_only === true ? Math.max(1,recheckDays) : recheckDays + 1}, (_, index) => shift(latest, -index));
      const from: string = body?.from_date || (ctrl?.last_date ? shift(ctrl.last_date, 1) : shift(latest, -(maxDays - 1)));
      const to: string = body?.to_date && body.to_date < latest ? body.to_date : latest;
      const gap: string[] = [];
      for (let d = from; d <= to && gap.length < maxDays; d = shift(d, 1)) gap.push(d);
      dates = [...new Set([...gap, ...recheck])].filter((d) => d <= latest).sort();
      if (!dates.length) return Response.json({ok: true, skipped: 'NO_NEW_DATES', last_date: ctrl?.last_date || null});
    } else if (action === 'backfill') {
      const explicit = sanitizeDates(body?.dates);
      const maxDates = clamp(1, 8, Number(body?.max_dates) || 4);
      if (explicit.length) {
        dates = explicit.filter((d) => d <= today).slice(0, maxDates);
      } else {
        // 未集計(確定待ち)を古い順に小バッチで消化する。暫定集計済みで台帳待ちの日は混ぜない。
        // 未集計が尽きた時だけ、台帳待ちの直近1日を様子見で再確認する(古い台帳なし日が後続を止めない)。
        const backlog: string[] = (Array.isArray(ctrl?.unprocessed_dates) ? ctrl.unprocessed_dates : [])
          .filter((d: string) => d <= today).sort();
        if (backlog.length) {
          dates = backlog.slice(0, maxDates);
          cursorNext = backlog[maxDates] || null;
        } else {
          const awaiting: string[] = (Array.isArray(ctrl?.awaiting_ledger_dates) ? ctrl.awaiting_ledger_dates : [])
            .filter((d: string) => d <= today).sort().reverse();
          dates = awaiting.slice(0, 1);
          if (!dates.length) {
            return Response.json({ok: true, skipped: 'BACKFILL_COMPLETE', message: '未処理の日はありません。先に audit を実行してください。'});
          }
          backfillMode = 'awaiting_ledger';
        }
      }
    } else if (action === 'rebuild') {
      // 対象日を限定しない rebuild は不可(全履歴の一括再集計を防ぐ)。
      const explicit = sanitizeDates(body?.dates);
      if (!explicit.length) return Response.json({ok: false, error: 'REBUILD_REQUIRES_DATES'}, {status: 400});
      dates = explicit.filter((d) => d <= today);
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
        const result = await applyDate({sr, date, budget, force: action === 'rebuild', today});
        if (result.status === 'UNCHANGED') summary.unchanged += 1;
        else if (result.status === 'NO_DATA') summary.empty = (summary.empty || 0) + 1;
        else if (result.status === 'CONFIRMED_EMPTY') summary.confirmed_empty = (summary.confirmed_empty || 0) + 1;
        else if (result.status === 'PARTIAL') summary.partial = (summary.partial || 0) + 1;
        if (result.rejected) summary.rejected_rows = (summary.rejected_rows || 0) + result.rejected;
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
          // 集計は書き終えたが台帳待ちの日(暫定)と、まだ集計していない日を分ける。
          awaiting: result.needs_apply === true && result.complete !== true,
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

    if (backfillMode) summary.mode = backfillMode;
    summary.racers = changed.reduce((sum, item) => sum + (item.racers || 0), 0);
    summary.changed = changed.slice(0, 20);
    summary.completed_dates = completed;
    summary.incomplete_dates = incomplete;
    summary.pending_dates = dates.filter((date) => !completed.includes(date));
    summary.elapsed_ms = Date.now() - started;

    // 暫定集計済み(台帳待ち)と、まだ集計していない確定待ちを分けて持つ。
    const awaitingNew = incomplete.filter((item: any) => item.awaiting === true).map((item: any) => item.date);
    const pendingNew = incomplete.filter((item: any) => item.awaiting !== true).map((item: any) => item.date);
    const payload: any = {
      revision: RACER_LAB_REVISION,
      // 未完了日が残る実行は partial として記録する(完了件数と理由は last_summary に残す)。
      status: !summary.ok ? (summary.stopped === 'RATE_LIMITED' ? 'error' : 'partial') : incomplete.length ? 'partial' : 'idle',
      built_at: new Date().toISOString(),
      last_summary: summary,
    };
    // 今回の実行で「完了していない」と分かった日は処理済みから外す(誤完了の訂正)。
    const demoted = dates.filter((date) => processed.includes(date) && !completed.includes(date));
    const processedDates = [...new Set([...processed.filter((date) => !demoted.includes(date)), ...completed])]
      .sort().slice(-MAX_APPLIED);
    if (action === 'incremental' || action === 'rebuild') {
      payload.processed_dates = processedDates;
      // カーソルは最新の確定日まで進める。古い穴は unprocessed_dates に残し、
      // 毎日の新しい確定日を永久に止めない(誤って飛んだカーソルは戻す)。
      const confirmedDates = [...processedDates];
      const latest = confirmedDates.slice().sort().at(-1) || null;
      let lastDate: string | null = ctrl?.last_date || null;
      // 確定日より先を指すカーソルは誤完了によるもの。確定日まで戻す。
      if (lastDate && latest && lastDate > latest) lastDate = latest;
      if (latest && (!lastDate || latest > lastDate)) lastDate = latest;
      payload.last_date = lastDate;
      payload.first_date = [ctrl?.first_date, ...completed].filter(Boolean).sort()[0] || null;
    } else if (action === 'backfill') {
      payload.first_date = [ctrl?.first_date, ...completed].filter(Boolean).sort()[0] || null;
      payload.last_date = ctrl?.last_date || null;
      // 未集計の日があれば、その日から再開する(読み飛ばさない)。
      payload.backfill_cursor = pendingNew[0] || cursorNext || ctrl?.backfill_cursor || null;
    } else {
      payload.first_date = [ctrl?.first_date, ...completed].filter(Boolean).sort()[0] || null;
      payload.last_date = ctrl?.last_date || null;
    }
    payload.processed_dates = processedDates;
    payload.unprocessed_dates = [...new Set([...(Array.isArray(ctrl?.unprocessed_dates) ? ctrl.unprocessed_dates : []), ...pendingNew])]
      .filter((d: string) => !completed.includes(d) && !awaitingNew.includes(d)).sort().slice(-400);
    payload.awaiting_ledger_dates = [...new Set([...(Array.isArray(ctrl?.awaiting_ledger_dates) ? ctrl.awaiting_ledger_dates : []), ...awaitingNew])]
      .filter((d: string) => !completed.includes(d) && !payload.unprocessed_dates.includes(d)).sort().slice(-400);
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