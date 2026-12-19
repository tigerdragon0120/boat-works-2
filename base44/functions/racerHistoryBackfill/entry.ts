// 選手履歴(RacerRaceHistory)の不足分だけを安全に追記する専用関数。
//  - 既存履歴は上書き・削除しない(矛盾は監査表に要確認として残す)
//  - 予想・BUY・展示・気象学習・保存済み予想には一切書き込まない
//  - dry_run が既定。apply は明示時のみ
//  - 実行上限・429・ロック競合では止めて残数を返す(次回再開)
//  - 追記後は同じ日付を再読取し、期待キーの実在と重複行を再確認する
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {acquireLock, releaseLock} from '../../shared/concurrencyLock.js';
import {
  BACKFILL_REVISION, MAX_ROWS_PER_RUN, planRace, takeWrites, summarizeDay, verifyPlans,
  naturalKeyOf, str, canSkipHistoryDay, missingResultTargets,
} from '../../shared/racerHistoryBackfill.js';

import {resolveRaceResult} from '../../shared/resultResolver.js';
import {syncFinishedRace} from '../../shared/resultRaceState.js';
import {isValidTrifecta} from '../../shared/resultEvidenceRules.js';
import {recordResultProvenance, RESULT_ENDPOINTS} from '../../shared/resultProvenance.js';
import {readV8Rows} from '../../shared/v8Repository.js';
import {fetchHtml, buildUrl, parseResult} from '../../shared/boatraceOfficialParser.js';
import {hasCompleteResultDetails} from '../../shared/v8ResultDetails.js';

const CHUNK = 100;
const MAX_DATES = 3;
const LOCK_KEY = 'racerHistoryBackfill';
const DAY_FIELDS = ['audit_key', 'kind', 'race_date', 'status', 'revision', 'races_total', 'races_complete',
  'races_pending', 'races_conflict', 'races_skip', 'races_partial', 'expected_slots', 'result_boats',
  'history_unique', 'missing_rows', 'absent_rows', 'conflicts', 'excluded_slots', 'applied_rows',
  'duplicates_merged', 'coverage_pct', 'missing_items', 'dry_run', 'run_id', 'last_run_at'];

const jstToday = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const isDate = (value: any) => /^\d{4}-\d{2}-\d{2}$/.test(str(value));
const statusOf = (error: any) => error?.status || error?.response?.status || null;

async function retry<T>(fn: () => Promise<T>): Promise<T> {
  // 429や結果不明の書込みは同一実行で繰返さない。翌回の照合から再開する。
  return await fn();
}

/** 対象日の素材を読む(1日分に限定)。 */
async function loadDate(sr: any, date: string, knownRaces: any[] | null = null) {
  const [races, entries, history, weather] = await Promise.all([
    knownRaces ?? retry(() => sr.Race.filter({ race_date: date }, 'venue_code', 400)),
    retry(() => sr.RaceEntry.filter({ race_date: date }, 'venue_code', 2000)),
    retry(() => sr.RacerRaceHistory.filter({ race_date: date }, 'venue_code', 2000)),
    retry(() => sr.V7WeatherObservation.filter({ race_date: date, kind: 'RESULT_ACTUAL' }, '-observed_at', 400)).catch(() => []),
  ]);
  const results: any[] = [];
  const ids = (races || []).map((race: any) => str(race.id)).filter(Boolean);
  for (let i = 0; i < ids.length; i += 40) {
    const page = await retry(() => sr.RaceResult.filter({ race_id: { $in: ids.slice(i, i + 40) } }, 'race_id', 200));
    if (Array.isArray(page)) results.push(...page);
  }
  return {
    races: races || [],
    entries: entries || [],
    history: history || [],
    results,
    weather: weather || [],
  };
}

/** 欠けた結果だけを公式経路で取得。保存済み結果は触らず、履歴は従来の厳格な追記処理に任せる。 */
async function recoverMissingResults(sr: any, loaded: any, date: string, today: string, remaining: number, officialOnly = false) {
  const deadline = Date.now() + 18000;
  const receipts: any[] = [];
  // 状態同期だけが失敗した場合は保存済みの公式確定結果で修復する。外部再取得しない。
  const stateCandidates = loaded.races.filter((race: any) => race.status !== 'finished' && loaded.results.some((row: any) => row.race_id === race.id)
    && loaded.races.filter((other: any) => other.id === race.id || other.race_key === race.race_key).length === 1);
  const statusRepairs = missingResultTargets(stateCandidates, [], date, today, Date.now(), 4)
    .map((race: any) => ({race, rows: loaded.results.filter((row: any) => row.race_id === race.id)}))
    .filter(({race,rows}: any) => rows.length === 1 && hasCompleteResultDetails(rows[0],race));
  for (const {race,rows} of statusRepairs.slice(0,remaining)) {
    try {
      await syncFinishedRace(sr,race,rows[0]);
      receipts.push({race_key:race.race_key,status:'STATUS_REPAIRED'});
    } catch (error: any) {
      if (statusOf(error) === 429 || error?.http_status === 429) throw error;
      receipts.push({race_key:race.race_key,status:'STATUS_HELD',reason:String(error?.message || error).slice(0,100)});
    }
  }
  const targets = missingResultTargets(loaded.races, loaded.results, date, today, Date.now(),
    Math.max(0,remaining-receipts.length));
  for (const race of targets) {
    if (Date.now() > deadline - 4000) break;
    try {
      const existing = await readV8Rows(sr.RaceResult, {race_id: race.id}, {budget: deadline, maxPages: 1});
      if (existing.length) { receipts.push({race_key:race.race_key, status:'ALREADY_SAVED'}); continue; }
      const fresh = await sr.Race.get(race.id);
      if (!missingResultTargets([fresh], [], date, today, Date.now(), 1).length
        || fresh.race_key !== race.race_key || fresh.id !== race.id) {
        receipts.push({race_key:race.race_key, status:'IDENTITY_CHANGED'}); continue;
      }
      let found: any = officialOnly ? null : await resolveRaceResult(fresh, {deadlineMs: deadline - 6500, timeoutMs: 6000});
      const valid = (value: any) => ['BOATCAST','LOCAL'].includes(value?.source) && value?.complete === true
        && isValidTrifecta(value?.result?.result_trifecta) && Number(value?.result?.payout) > 0
        && hasCompleteResultDetails(value.result,fresh);
      if (!valid(found) && Date.now() < deadline - 4000) {
        // 公式HTMLは1回だけ。艇別結果が揃い、出走表の全艇登録番号も一致した場合だけ採用。
        const html = await fetchHtml(buildUrl('raceresult',date,String(fresh.venue_code),fresh.race_number),
          0,{deadlineMs:deadline-2500,timeoutMs:6000});
        if (html.ok) {
          const parsed = parseResult(html.html,date,String(fresh.venue_code),fresh.venue_name);
          const row = parsed?.ok ? parsed.data?.venues?.[0]?.results?.[0] : null;
          const entries = (loaded.entries || []).filter((entry: any) => entry.race_id === fresh.id);
          const matched = row?.entries?.length === 6 && entries.length === 6 && row.entries.every((boat: any) =>
            entries.filter((entry: any) => Number(entry.boat_number) === Number(boat.boat_number)
              && str(entry.registration_number || entry.register_number) === str(boat.registration_number)).length === 1);
          if (row?.details_complete === true && matched) found = {source:'LOCAL',complete:true,
            fetched_at:new Date().toISOString(),result:{...row,boats:row.entries,conditions:{
              weather:row.weather,wind_speed:row.wind_speed,wave_height:row.wave_height,water_temp:row.water_temp,air_temp:row.air_temp,
            }}};
          else receipts.push({race_key:race.race_key,status:'SOURCE_INCOMPLETE',reason:'OFFICIAL_DETAILS_OR_IDENTITY_UNCONFIRMED'});
        } else receipts.push({race_key:race.race_key,status:'SOURCE_INCOMPLETE',reason:html.error || 'OFFICIAL_HTTP_'+html.status});
        if (receipts.some(row=>row.race_key===race.race_key && row.status==='SOURCE_INCOMPLETE')) continue;
      }
      if (!valid(found)) {
        receipts.push({race_key:race.race_key,status:'SOURCE_INCOMPLETE',reason:found?.reason || 'DETAILS_INCOMPLETE'}); continue;
      }
      const result=found.result, boats=result.boats;
      // 外部取得中に他の処理が保存した場合は作らない。
      const afterFetch = await readV8Rows(sr.RaceResult, {race_id:race.id}, {budget:deadline, maxPages:1});
      if (afterFetch.length) { receipts.push({race_key:race.race_key,status:'ALREADY_SAVED'}); continue; }
      const saved = await sr.RaceResult.create({
        race_id:fresh.id, race_key:fresh.race_key, result_trifecta:result.result_trifecta,
        finish_order:result.finish_order || [], payout:Number(result.payout),
        popular_trifecta:result.popular_trifecta || null, is_finished:true,
        // 後着取得は過去時刻を捏造せず、取得した実時刻のまま保存する。
        finished_at:found.fetched_at || new Date().toISOString(), source:found.source, result_status:'RESULT_FINAL', details_complete:true, details_fetched_at:found.fetched_at || null, details_revision:'RECENT_RESULT_RECOVERY_1',
        boats, winning_method:result.winning_method || null, conditions:result.conditions || null, payouts:result.payouts || null,
      });
      const checked = await readV8Rows(sr.RaceResult, {race_id:race.id}, {budget:deadline,maxPages:1});
      if (checked.length !== 1 || !saved?.id || checked[0].id !== saved.id
        || checked[0].result_trifecta !== result.result_trifecta || Number(checked[0].payout) !== Number(result.payout)) {
        receipts.push({race_key:race.race_key,status:'WRITE_UNCONFIRMED'}); continue;
      }
      await recordResultProvenance(sr, {race:fresh,result:checked[0],endpoint:RESULT_ENDPOINTS[found.source],fetchedAt:found.fetched_at || null});
      await syncFinishedRace(sr,fresh,checked[0]);
      receipts.push({race_key:race.race_key,status:'RECOVERED'});
    } catch (error: any) {
      if (statusOf(error) === 429 || error?.http_status === 429) throw error;
      receipts.push({race_key:race.race_key,status:'DEFERRED',reason:String(error?.message || error).slice(0,100)});
    }
  }
  return receipts;
}

function buildPlans(loaded: any, nowMs: number) {
  const groupBy = (rows: any[]) => {
    const map = new Map<string, any[]>();
    for (const row of rows) {
      const key = str(row.race_id);
      if (!key) continue;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(row);
    }
    return map;
  };
  const entriesByRace = groupBy(loaded.entries);
  const resultsByRace = groupBy(loaded.results);
  return loaded.races
    .map((race: any) => planRace({
      race,
      entries: entriesByRace.get(str(race.id)) || [],
      results: resultsByRace.get(str(race.id)) || [],
      history: loaded.history,
      nowMs,
    }))
    .sort((a: any, b: any) => String(a.venue_code).localeCompare(String(b.venue_code)) || (Number(a.race_number) || 0) - (Number(b.race_number) || 0));
}

function toAuditRow(plan: any, { verification, written, dryRun, runId, nowIso }: any) {
  const pending = Math.max(0, (plan.counts?.missing || 0) - written);
  const status = written > 0 ? (pending > 0 ? 'APPLIED_PARTIAL' : 'APPLIED') : plan.status;
  return {
    audit_key: plan.audit_key,
    kind: 'RACE',
    race_date: plan.race_date,
    venue_code: plan.venue_code,
    race_number: plan.race_number,
    race_key: plan.race_key,
    race_id: plan.race_id || null,
    revision: BACKFILL_REVISION,
    status,
    plan_status: plan.status,
    reason: plan.reason || null,
    counts: plan.counts,
    exclusions: (plan.exclusions || []).slice(0, 12),
    mismatch: (plan.mismatch || []).slice(0, 6),
    source: plan.source || null,
    verification: verification || null,
    written_rows: written,
    remaining_rows: pending,
    duplicates_merged: plan.duplicates_merged || 0,
    dry_run: dryRun,
    run_id: runId,
    last_run_at: nowIso,
    built_at: nowIso,
  };
}

async function saveAudit(sr: any, date: string, rows: any[]) {
  const existing = await retry(() => sr.RacerHistoryBackfillAudit.filter({ race_date: date }, 'audit_key', 500));
  const byKey = new Map((existing || []).map((row: any) => [str(row.audit_key), row]));
  const creates: any[] = [];
  const updates: any[] = [];
  for (const row of rows) {
    const old = byKey.get(str(row.audit_key));
    if (old) updates.push({ id: old.id, ...row });
    else creates.push(row);
  }
  for (let i = 0; i < creates.length; i += CHUNK) await retry(() => sr.RacerHistoryBackfillAudit.bulkCreate(creates.slice(i, i + CHUNK)));
  for (let i = 0; i < updates.length; i += CHUNK) await retry(() => sr.RacerHistoryBackfillAudit.bulkUpdate(updates.slice(i, i + CHUNK)));
  return { created: creates.length, updated: updates.length };
}

export default async function (req: Request): Promise<Response> {
  try {
    const base44 = createClientFromRequest(req);
    const body = await req.json().catch(() => ({}));
    const action = str(body?.action) || 'dry_run';
    if (!['dry_run', 'apply', 'verify', 'quality'].includes(action)) {
      return Response.json({ error: 'action must be dry_run, apply, verify or quality' }, { status: 400 });
    }
    const sr = base44.asServiceRole.entities;

    // 収集品質パネル用: 日次の集計値のみを返す(艇別の生値・氏名は返さない)
    if (action === 'quality') {
      const rows = await retry(() => sr.RacerHistoryBackfillAudit.filter({ kind: 'DAY' }, '-race_date', 14));
      const days = (rows || []).map((row: any) => {
        const picked: any = {};
        for (const field of DAY_FIELDS) picked[field] = row[field] ?? null;
        return picked;
      });
      return Response.json({ revision: BACKFILL_REVISION, days, latest: days[0] || null });
    }

    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user || user.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });

    const requested = Array.isArray(body?.dates) ? body.dates.filter(isDate) : [];
    const dates = [...new Set(requested)].slice(0, MAX_DATES);
    if (!dates.length) {
      // 既定は「前日＋最近の未完日」。日付を跨いだ取りこぼしを翌晩に回収する
      const span = Math.min(Math.max(Number(body?.days) || 2, 1), MAX_DATES);
      for (let offset = 1; offset <= span; offset += 1) dates.push(shiftDate(jstToday(), -offset));
    }
    const dryRun = action !== 'apply';
    const maxRows = Math.min(Math.max(Number(body?.max_rows) || MAX_ROWS_PER_RUN, 1), 2000);
    const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

    const lockId = await acquireLock(base44, LOCK_KEY, 'racerHistoryBackfill', 8 * 60 * 1000).catch(() => null);
    if (!lockId) {
      return Response.json({ locked: true, message: '他の補完処理が実行中です(次回に再開します)', dates }, { status: 409 });
    }

    try {
      const results: any[] = [];
      let budget = maxRows;
      let rateLimited = false;
      let remainingTotal = 0;
      let recoveryRemaining = 4;

      for (const date of dates) {
        const nowIso = new Date().toISOString();
        let knownRaces: any[] | null = null;
        if (!dryRun && !requested.length) {
          const ledger = await readV8Rows(sr.RacerHistoryBackfillAudit, {kind:'DAY',race_date:date},
            {budget:Date.now()+7000,maxPages:1,fields:DAY_FIELDS});
          if (ledger.length === 1 && ledger[0].status === 'COMPLETE') {
            knownRaces = await retry(() => sr.Race.filter({race_date:date},'venue_code',400));
            if (canSkipHistoryDay(ledger,knownRaces,date,jstToday())) {
              results.push({date, skipped:'ALREADY_COMPLETE', races:ledger[0].races_total,
                history_unique:ledger[0].history_unique, written:0, remaining:0});
              continue;
            }
          }
        }
        let loaded = await loadDate(sr, date, knownRaces);
        let recovery: any[] = [];
        // 通常の前日・一昨日だけ。外部取得は実行全体で最大4R、未取得時だけ。
        if (!dryRun && body?.recover_results === true && recoveryRemaining > 0
          && date >= shiftDate(jstToday(),-2) && date < jstToday()) {
          recovery = await recoverMissingResults(sr,loaded,date,jstToday(),recoveryRemaining,requested.length > 0 && body?.recover_results_source === 'official');
          recoveryRemaining -= recovery.length;
          // 結果保存・状態同期の成否を実データから再確認する。
          if (recovery.length) loaded = await loadDate(sr,date);
        }
        const plans = buildPlans(loaded, Date.now());
        const { writes, remaining } = takeWrites(plans, budget);
        remainingTotal += remaining;

        let written = 0;
        if (!dryRun && writes.length) {
          for (let i = 0; i < writes.length; i += CHUNK) {
            const payload = writes.slice(i, i + CHUNK).map((item: any) => item.row);
            try {
              await retry(() => sr.RacerRaceHistory.bulkCreate(payload));
              written += payload.length;
            } catch (error: any) {
              if (statusOf(error) === 429) { rateLimited = true; break; }
              throw error;
            }
          }
        }
        budget = Math.max(0, budget - written);

        // 追記した場合は同じ日付を読み直して再確認する(書込み成功≠保存成功)
        const historyAfter = (!dryRun && written > 0)
          ? await retry(() => sr.RacerRaceHistory.filter({ race_date: date }, 'venue_code', 2000))
          : loaded.history;
        const verification = new Map(verifyPlans(plans, historyAfter || []).map((item: any) => [item.audit_key, item]));
        const writtenByRace = new Map<string, number>();
        for (const item of writes.slice(0, written)) {
          writtenByRace.set(item.audit_key, (writtenByRace.get(item.audit_key) || 0) + 1);
        }

        const weatherKeys = new Set((loaded.weather || []).map((row: any) => str(row.race_key)).filter(Boolean));
        const dayRow = summarizeDay({
          date,
          plans,
          historyRows: historyAfter || [],
          entryRows: loaded.entries,
          weatherRaceKeys: [...weatherKeys],
          runId,
          dryRun,
          appliedRows: written,
        });
        const dayConfirmed = dayRow.missing_rows === 0 && dayRow.races_total > 0
          && dayRow.races_pending === 0 && dayRow.races_conflict === 0 && dayRow.races_partial === 0;
        dayRow.status = dayConfirmed ? 'COMPLETE' : (written > 0 ? 'APPLIED_PARTIAL' : 'READY');
        dayRow.remaining_rows = Math.max(0, dayRow.missing_rows);

        const auditRows = plans.map((plan: any) => toAuditRow(plan, {
          verification: verification.get(plan.audit_key),
          written: writtenByRace.get(plan.audit_key) || 0,
          dryRun,
          runId,
          nowIso,
        }));
        for (const receipt of recovery) {
          const audit = auditRows.find((row: any) => row.race_key === receipt.race_key);
          if (audit) audit.source = {...audit.source, result_recovery: receipt};
        }
        const saved = await saveAudit(sr, date, [...auditRows, dayRow]);

        const totals = plans.reduce((acc: any, plan: any) => {
          acc.entries += plan.counts.entries;
          acc.result_boats += plan.counts.result_boats;
          acc.joinable += plan.counts.joinable;
          acc.already += plan.counts.already;
          acc.missing += plan.counts.missing;
          acc.absent += plan.counts.absent;
          acc.excluded += plan.counts.excluded;
          acc.conflicts += (plan.exclusions || []).filter((item: any) => /CONFLICT|MISMATCH/.test(String(item.reason))).length;
          return acc;
        }, { entries: 0, result_boats: 0, joinable: 0, already: 0, missing: 0, absent: 0, excluded: 0, conflicts: 0 });

        results.push({
          date,
          races: plans.length,
          races_pending: dayRow.races_pending,
          races_conflict: dayRow.races_conflict,
          expected_slots: totals.entries,
          result_boats: totals.result_boats,
          joinable: totals.joinable,
          already: totals.already,
          missing: totals.missing,
          absent: totals.absent,
          excluded: totals.excluded,
          conflicts: totals.conflicts,
          written,
          remaining: Math.max(0, totals.missing - written),
          history_unique: dayRow.history_unique,
          coverage_pct: dayRow.coverage_pct,
          duplicate_rows: (verification.get(plans[0]?.audit_key) || {}).duplicate_rows ?? 0,
          audit_saved: saved, result_recovery: recovery,
        });
      }

      return Response.json({
        action,
        dry_run: dryRun,
        revision: BACKFILL_REVISION,
        run_id: runId,
        max_rows: maxRows,
        rate_limited: rateLimited,
        remaining_rows: remainingTotal + results.reduce((sum, row) => sum + row.remaining, 0),
        results,
      });
    } finally {
      await releaseLock(base44, lockId);
    }
  } catch (error: any) {
    return Response.json({ error: error?.message || 'BACKFILL_FAILED', rate_limited: statusOf(error) === 429 }, { status: statusOf(error) === 429 ? 429 : 500 });
  }
}