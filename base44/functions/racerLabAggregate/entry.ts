// 選手研究室の参照表(RacerLabStat)を日次で差分更新する。
// 追加のみの実測カウントを1日単位で積み、選手行の applied_dates で同じ日の二重加算を防ぐ。
// 予想・BUY判定・既存履歴・展示・環境学習には一切書き込まない。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {readV8Rows, jstDate} from '../../shared/v8Repository.js';
import {acquireLock, releaseLock} from '../../shared/concurrencyLock.js';
import {RACER_LAB_REVISION, emptyCounters, applyHistoryRow, dedupeHistory, mergeCounters} from '../../shared/racerLab.js';

const HIST_FIELDS = ['registration_number', 'race_date', 'venue_code', 'race_number', 'boat_number', 'course',
  'finish_order', 'st', 'winning_method', 'is_absent', 'is_disqualified', 'finish_status', 'updated_date'];
const WX_FIELDS = ['race_key', 'kind', 'wind_icon_code', 'wind_speed', 'wave_height', 'water_temp', 'quality', 'observed_at'];
const CHUNK = 100;
const MAX_APPLIED = 40;

const shift = (date: string, days: number) => {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const raceKeyOf = (row: any) => `${row.race_date}_${String(row.venue_code).padStart(2, '0')}_${String(Number(row.race_number)).padStart(2, '0')}`;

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
  const maxDays = Math.max(1, Math.min(3, Number(body?.max_days) || 1));
  let lock: any = null;

  try {
    // 同時実行は同じ選手の行を二重に作るため、リース付き排他で1本に絞る。
    lock = await acquireLock(client, 'RACER_LAB_AGGREGATE', 'racerLabAggregate', 300000);
    if (!lock) return Response.json({ok: true, skipped: 'locked', message: 'other run in progress'});
    const control = await readV8Rows(sr.RacerLabBuild, {name: 'default'}, {budget: Math.min(budget, Date.now() + 8000), maxPages: 1}).catch(() => []);
    const ctrl: any = control[0] || null;
    const processed: string[] = Array.isArray(ctrl?.processed_dates) ? ctrl.processed_dates : [];

    // 明示リスト(遡り実行)にも対応する。日付単位で冪等なので途中終了してよい。
    const explicit = Array.isArray(body?.dates)
      ? [...new Set(body.dates.filter((d: any) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= today))].sort()
      : null;
    let from: string = explicit?.[0] || body?.from_date || (ctrl?.last_date ? shift(ctrl.last_date, 1) : jstDate(-maxDays + 1));
    let to: string = explicit?.at(-1) || body?.to_date || shift(from, maxDays - 1);
    if (!explicit) {
      if (to > today) to = today;
      if (from > to) return Response.json({ok: true, skipped: 'NO_NEW_DATES', last_date: ctrl?.last_date || null});
    }
    const dates: string[] = explicit ? explicit : [];
    if (!explicit) for (let d = from; d <= to; d = shift(d, 1)) dates.push(d);

    const summary: any = {
      ok: true, revision: RACER_LAB_REVISION, from, to, dates: dates.length, per_date: [],
      history_rows: 0, unique_rows: 0, dedup_removed: 0, racers: 0, created: 0, updated: 0,
      weather_joined: 0, weather_missing: 0, skipped_dates: 0,
    };
    const touched = new Set<string>();
    const completedDates: string[] = [];

    for (const date of dates) {
      if (Date.now() > budget - 8000) { summary.ok = false; summary.stopped = 'TIME_BUDGET'; break; }
      const [histRows, wxRows] = await Promise.all([
        readV8Rows(sr.RacerRaceHistory, {race_date: date}, {budget, maxPages: 24, sort: '-race_number', fields: HIST_FIELDS}),
        readV8Rows(sr.V7WeatherObservation, {race_date: date, kind: 'RESULT_ACTUAL'}, {budget, maxPages: 10, sort: '-observed_at', fields: WX_FIELDS}),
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
      const counters = new Map<string, any>();
      const stats = new Map<string, any>();
      for (const row of unique) {
        const reg = String(row.registration_number || '').trim();
        if (!reg) continue;
        const wx = weather.get(raceKeyOf(row)) || null;
        const target = counters.get(reg) || emptyCounters();
        applyHistoryRow(target, row, wx);
        counters.set(reg, target);
        const stat = stats.get(reg) || {rows: 0, joined: 0, missing: 0, first: date, last: date};
        stat.rows += 1;
        if (wx) stat.joined += 1; else stat.missing += 1;
        if (String(row.race_date) < stat.first) stat.first = String(row.race_date);
        if (String(row.race_date) > stat.last) stat.last = String(row.race_date);
        stats.set(reg, stat);
      }

      const regs = [...counters.keys()];
      const builtAt = new Date().toISOString();
      const needsName: string[] = [];
      for (let i = 0; i < regs.length; i += CHUNK) {
        if (Date.now() > budget - 4000) { summary.ok = false; summary.stopped = 'TIME_BUDGET'; break; }
        const chunk = regs.slice(i, i + CHUNK);
        const chunkBudget = Math.min(budget, Date.now() + 12000);
        // 既存行の読取は握りつぶさない(読めないまま作成すると重複行になる)。
        const existing = await readV8Rows(sr.RacerLabStat, {registration_number: {$in: chunk}}, {budget: chunkBudget, maxPages: 3});
        const byReg = new Map<string, any>(existing.map((row: any) => [String(row.registration_number), row]));
        const updates: any[] = [];
        const creates: any[] = [];
        for (const reg of chunk) {
          const prior = byReg.get(reg);
          const applied: string[] = Array.isArray(prior?.applied_dates) ? prior.applied_dates : [];
          // 同じ日を二重に数えない(再実行・部分失敗後の再試行でも安全)。
          if (applied.includes(date)) { summary.skipped_dates += 1; continue; }
          const delta = counters.get(reg);
          const stat = stats.get(reg);
          const merged = mergeCounters(prior?.counters, delta);
          if (!prior?.racer_name) needsName.push(reg);
          const payload: any = {
            counters: merged,
            ...(prior?.racer_name ? {racer_name: prior.racer_name} : {}),
            revision: RACER_LAB_REVISION,
            built_at: builtAt,
            data_status: merged.runs > 0 ? 'READY' : 'NO_SAMPLE',
            period_from: [prior?.period_from, stat?.first].filter(Boolean).sort()[0],
            period_to: [prior?.period_to, stat?.last].filter(Boolean).sort().at(-1),
            applied_dates: [...applied, date].sort().slice(-MAX_APPLIED),
            source: {
              entity: 'RacerRaceHistory',
              history_rows: (Number(prior?.source?.history_rows) || 0) + (stat?.rows || 0),
              weather_joined: (Number(prior?.source?.weather_joined) || 0) + (stat?.joined || 0),
              weather_missing: (Number(prior?.source?.weather_missing) || 0) + (stat?.missing || 0),
              dedup_removed: Number(prior?.source?.dedup_removed) || 0,
              last_dedup_removed: removed,
            },
          };
          if (prior?.id) updates.push({id: prior.id, ...payload});
          else creates.push({registration_number: reg, ...payload});
          touched.add(reg);
        }
        if (updates.length) { await sr.RacerLabStat.bulkUpdate(updates); summary.updated += updates.length; }
        if (creates.length) { await sr.RacerLabStat.bulkCreate(creates); summary.created += creates.length; }
      }

      // 氏名は重複行の多いRacerProfileから、必要な選手だけ25名ずつ引く
      // (100名一括ではページ上限を超えて読取が完了しない)。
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
            {budget: Math.min(budget, Date.now() + 12000), maxPages: 8}).catch(() => []);
          const nameUpdates = targets
            .filter((row: any) => !row.racer_name && nameOf.get(String(row.registration_number)))
            .map((row: any) => ({id: row.id, racer_name: nameOf.get(String(row.registration_number))}));
          if (nameUpdates.length) await sr.RacerLabStat.bulkUpdate(nameUpdates);
          summary.names_filled = nameUpdates.length;
        }
      }

      summary.history_rows += histRows.length;
      summary.unique_rows += unique.length;
      summary.dedup_removed += removed;
      summary.racers += regs.length;
      summary.weather_joined += [...stats.values()].reduce((sum, s: any) => sum + s.joined, 0);
      summary.weather_missing += [...stats.values()].reduce((sum, s: any) => sum + s.missing, 0);
      summary.per_date.push({date, history_rows: histRows.length, unique_rows: unique.length, racers: regs.length, dedup_removed: removed});
      completedDates.push(date);
      if (!summary.ok) break;
    }

    summary.racers = touched.size;
    summary.completed_dates = completedDates;
    summary.pending_dates = dates.filter((date) => !completedDates.includes(date));
    summary.elapsed_ms = Date.now() - started;

    // 処理済みの日だけを記録する。未完の日は次回同じ日から再開する
    // (選手行の applied_dates が二重加算を防ぐ)。
    const completed = summary.ok !== false;
    const payload: any = {
      revision: RACER_LAB_REVISION,
      status: completed ? 'idle' : 'partial',
      built_at: new Date().toISOString(),
      last_summary: summary,
    };
    const lastCandidate = explicit ? [ctrl?.last_date, ...completedDates] : [ctrl?.last_date, completed ? to : null, ...completedDates];
    payload.last_date = lastCandidate.filter(Boolean).sort().at(-1) || null;
    payload.first_date = [ctrl?.first_date, from, ...completedDates].filter(Boolean).sort()[0] || null;
    payload.processed_dates = [...new Set([...processed, ...completedDates])].sort().slice(-60);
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