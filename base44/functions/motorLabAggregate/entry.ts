// モーター研究室の参照表(MotorLabMeet / MotorLabStat)を開催単位で更新する。
//  - 出走表(RaceEntry)と確定結果(RaceResult)を race_id+艇番+登録番号の整合で結合する
//  - 開催は 場+開始日+シリーズ名 で検証し、シリーズ名だけで結合しない
//  - モーターは交換期の公式情報が無いため開催内の暫定識別(長期統合しない)
//  - 日次増分と過去遡りを分離し、小バッチ・カーソル・排他・再開可能・429で停止
//  - 予想・BUY判定・展示収集・環境学習・既存履歴・公式ガイドには書き込まない
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {readV8Rows, jstDate} from '../../shared/v8Repository.js';
import {acquireLock, releaseLock} from '../../shared/concurrencyLock.js';
import {MOTOR_LAB_REVISION, buildSlots, aggregateMotors, meetSummaryRow, meetIdentity} from '../../shared/motorLab.js';
import {shiftDate as shift, clampNumber as clamp, sanitizeDates, readByRaceIds, RATE_HINT} from '../../shared/labWindow.ts';

const RACE_FIELDS = ['id', 'race_key', 'race_date', 'venue_code', 'venue_name', 'race_number', 'series_name',
  'series_start_date', 'series_end_date', 'water_temp', 'wind_dir', 'status'];
const RESULT_FIELDS = ['race_id', 'boats', 'conditions', 'is_finished', 'details_complete', 'result_status'];
const ENTRY_FIELDS = ['race_id', 'boat_number', 'registration_number', 'register_number', 'racer_name', 'player_name',
  'player_class', 'grade_class', 'motor_number', 'motor_2rate', 'motor_3rate', 'motor_f2_rate', 'motor_f3_rate',
  'exhibition_time', 'exhibition_st'];
const STAT_FIELDS = ['id', 'motor_number', 'stats', 'official', 'data_status'];

/** 1開催を再計算する(開催内の全日付をまとめて作り直す)。 */
async function processMeet({sr, meet, budget, force}: any) {
  const end = meet.series_end_date || shift(meet.meet_start, 6);
  const windowRaces = await readV8Rows(sr.Race, {venue_code: meet.venue_code, race_date: {$gte: meet.meet_start, $lte: end}},
    {budget, maxPages: 6, sort: 'race_date', fields: RACE_FIELDS});
  const races = windowRaces.filter((race: any) => meetIdentity(race).meet_key === meet.meet_key);
  if (!races.length) return {meet_key: meet.meet_key, status: 'NO_RACES', motors: 0};

  const ids = races.map((race: any) => String(race.id));
  const [results, entries] = await Promise.all([
    readByRaceIds(sr.RaceResult, ids, RESULT_FIELDS, budget, 4),
    readByRaceIds(sr.RaceEntry, ids, ENTRY_FIELDS, budget, 8),
  ]);
  const {slots, issues, pending} = buildSlots({races, entries, results});
  const meetSlots = slots.filter((slot: any) => slot.meet_key === meet.meet_key);
  const meetIssues = issues.filter((issue: any) => !issue.race_key || races.some((race: any) => race.race_key === issue.race_key));
  const agg: any = aggregateMotors({slots: meetSlots, issues: meetIssues, meetMeta: {}});
  const builtAt = new Date().toISOString();

  const existing = await readV8Rows(sr.MotorLabStat, {meet_key: meet.meet_key},
    {budget: Math.min(budget, Date.now() + 12000), maxPages: 4, fields: STAT_FIELDS}).catch(() => []);
  const byMotor = new Map<number, any>(existing.map((row: any) => [Number(row.motor_number), row]));
  const updates: any[] = [];
  const creates: any[] = [];
  for (const motor of agg.motors) {
    const payload: any = {
      ...motor,
      data_status: motor.stats.runs > 0 ? 'READY' : 'NO_SAMPLE',
      revision: MOTOR_LAB_REVISION,
      built_at: builtAt,
    };
    const prior: any = byMotor.get(Number(motor.motor_number));
    if (prior?.id) {
      // 実測と公式値が前回と同じなら書かない(読取・書込の負荷を抑える)。
      const same = !force
        && JSON.stringify(prior.stats) === JSON.stringify(motor.stats)
        && JSON.stringify(prior.official) === JSON.stringify(motor.official);
      if (!same) updates.push({id: prior.id, ...payload});
    } else {
      creates.push(payload);
    }
  }
  if (updates.length) await sr.MotorLabStat.bulkUpdate(updates);
  if (creates.length) {
    for (let i = 0; i < creates.length; i += 200) await sr.MotorLabStat.bulkCreate(creates.slice(i, i + 200));
  }
  // 訂正でその開催から居なくなったモーター行だけを片付ける(履歴は削除しない)。
  const keep = new Set(agg.motors.map((motor: any) => Number(motor.motor_number)));
  const removeIds = existing.filter((row: any) => !keep.has(Number(row.motor_number))).map((row: any) => row.id);
  // 実測が空のときは消さない(読取失敗で開催の行を全消しにしない)。
  const removable = removeIds.length && agg.motors.length && meetSlots.length ? removeIds : [];
  if (removable.length) await sr.MotorLabStat.deleteMany({id: {$in: removable}});

  const meetRow: any = meetSummaryRow({
    venueCode: meet.venue_code, venueName: meet.venue_name, meetKey: meet.meet_key, meetStart: meet.meet_start,
    identity: meet.meet_identity, seriesName: meet.series_name,
    slots: meetSlots, motors: agg.motors, raceDates: races.map((race: any) => race.race_date),
    issues: meetIssues, pendingCount: pending.length, builtAt,
  });
  meetRow.status = agg.motors.length ? (meetIssues.length ? 'PARTIAL' : 'READY') : 'NO_SAMPLE';
  meetRow.revision = MOTOR_LAB_REVISION;
  meetRow.time_median = agg.meet.time_median ?? null;
  meetRow.short_lap_suspects = agg.meet.short_lap_suspects || [];
  meetRow.abnormal_time_races = agg.meet.abnormal_time_races || [];
  meetRow.meet_avg_finish = agg.meet.meet_avg_finish ?? null;
  const priorMeet = await readV8Rows(sr.MotorLabMeet, {meet_row_key: meetRow.meet_row_key},
    {budget: Math.min(budget, Date.now() + 8000), maxPages: 1, fields: ['id']}).catch(() => []);
  if (priorMeet[0]?.id) await sr.MotorLabMeet.update(priorMeet[0].id, meetRow);
  else await sr.MotorLabMeet.create(meetRow);

  return {
    meet_key: meet.meet_key, venue_code: meet.venue_code, series_name: meet.series_name,
    status: meetRow.status, races: meetRow.race_count, slots: meetSlots.length, motors: agg.motors.length,
    updated: updates.length, created: creates.length, removed: removable.length,
    no_finish: meetRow.no_finish, issues: meetIssues.length,
    short_lap: (agg.meet.short_lap_suspects || []).length,
    motor_sample: agg.motors.slice(0, 2).map((motor: any) => ({
      motor: motor.motor_number, runs: motor.stats.runs, avg_finish: motor.stats.avg_finish,
      official_m2: motor.official.m2, residual: motor.stats.residual,
    })),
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
  const budget = Date.now() + Math.min(55000, Math.max(15000, Number(body?.budget_ms) || 45000));
  const today = jstDate();
  const action = String(body?.action || (Array.isArray(body?.dates) ? 'backfill' : 'incremental'));
  const meetLimit = clamp(1, 24, Number(body?.meet_limit) || 10);
  let lock: any = null;

  try {
    lock = await acquireLock(client, 'MOTOR_LAB_AGGREGATE', 'motorLabAggregate', 300000);
    if (!lock) return Response.json({ok: true, skipped: 'locked', message: 'other run in progress'});

    const control = await readV8Rows(sr.MotorLabBuild, {name: 'default'}, {budget: Math.min(budget, Date.now() + 8000), maxPages: 1}).catch(() => []);
    const ctrl: any = control[0] || null;
    const processed: string[] = Array.isArray(ctrl?.processed_dates) ? ctrl.processed_dates : [];

    let dates: string[] = [];
    let cursorNext: string | null = null;
    // 保存済みの開催を対象に作り直す再計算用(誤った集計の置き換え。履歴は変更しない)。
    const meetMap = new Map<string, any>();
    if (action === 'incremental') {
      const maxDays = clamp(1, 3, Number(body?.max_days) || 2);
      const from: string = body?.from_date || (ctrl?.last_date ? shift(ctrl.last_date, 1) : shift(today, -maxDays + 1));
      let to: string = body?.to_date || shift(from, maxDays - 1);
      if (to > today) to = today;
      if (from > to) return Response.json({ok: true, skipped: 'NO_NEW_DATES', last_date: ctrl?.last_date || null});
      for (let d = from; d <= to; d = shift(d, 1)) dates.push(d);
    } else if (action === 'backfill') {
      const explicit = sanitizeDates(body?.dates);
      const maxDates = clamp(1, 8, Number(body?.max_dates) || 3);
      if (explicit.length) dates = explicit.filter((d) => d <= today).slice(0, maxDates);
      else {
        const floor: string = body?.floor_date || '2026-01-01';
        let cursor: string = ctrl?.backfill_cursor ? shift(ctrl.backfill_cursor, -1)
          : ctrl?.first_date ? shift(ctrl.first_date, -1) : shift(today, -1);
        while (dates.length < maxDates && cursor >= floor) { dates.push(cursor); cursor = shift(cursor, -1); }
        cursorNext = cursor >= floor ? cursor : null;
      }
    } else if (action === 'recompute') {
      // 既存の開催行を対象に、その開催だけを作り直す(日付に依存しない)。
      const rows = await readV8Rows(sr.MotorLabMeet, {}, {
        budget: Math.min(budget, Date.now() + 12000), maxPages: 4,
        fields: ['meet_key', 'venue_code', 'venue_name', 'meet_start', 'meet_identity', 'series_name'],
      }).catch(() => null);
      if (rows == null) return Response.json({ok: false, error: 'READ_INCOMPLETE'}, {status: 503});
      for (const row of rows) {
        if (!row?.meet_key) continue;
        meetMap.set(row.meet_key, {
          meet_key: row.meet_key, venue_code: row.venue_code, venue_name: row.venue_name,
          meet_start: row.meet_start, meet_identity: row.meet_identity, series_name: row.series_name,
          series_end_date: null,
        });
      }
    } else if (action === 'rebuild') {
      const explicit = sanitizeDates(body?.dates);
      dates = explicit.length ? explicit : [today];
    } else {
      return Response.json({ok: false, error: 'INVALID_ACTION'}, {status: 400});
    }

    const summary: any = {
      ok: true, action, revision: MOTOR_LAB_REVISION, dates: dates.length, meets: 0,
      motors_updated: 0, motors_created: 0, motors_removed: 0, slots: 0, issues: 0,
      no_finish: 0, short_lap: 0, per_meet: [], processed: [],
    };

    // 対象日のレースから開催を特定する(開催キーは場+開始日+シリーズ名で検証済み)。
    const datesWithRaces: string[] = [];
    for (const date of dates) {
      if (Date.now() > budget - 20000) { summary.ok = false; summary.stopped = 'TIME_BUDGET'; break; }
      const races = await readV8Rows(sr.Race, {race_date: date}, {budget, maxPages: 5, fields: RACE_FIELDS}).catch(() => null);
      // 読めなかった日は「データなし」と区別し、処理済みにしない。
      if (races == null) { summary.read_errors = (summary.read_errors || 0) + 1; continue; }
      if (races.length) datesWithRaces.push(date);
      for (const race of races) {
        const identity = meetIdentity(race);
        if (meetMap.has(identity.meet_key)) continue;
        meetMap.set(identity.meet_key, {
          meet_key: identity.meet_key,
          venue_code: identity.venue_code,
          venue_name: race.venue_name || null,
          meet_start: identity.meet_start,
          meet_identity: identity.identity,
          series_name: identity.series_name,
          series_end_date: race.series_end_date || null,
        });
      }
    }

    // 開催は巡回して処理する。毎回同じ先頭だけを処理すると後ろの場が更新されないため。
    const allMeets = [...meetMap.values()].sort((a: any, b: any) => String(a.venue_code).localeCompare(String(b.venue_code)));
    const cursor = allMeets.length ? (Number(ctrl?.meet_cursor) || 0) % allMeets.length : 0;
    const rotated = [...allMeets.slice(cursor), ...allMeets.slice(0, cursor)];
    const meets = rotated.slice(0, meetLimit);
    const nextCursor = allMeets.length ? (cursor + meets.length) % allMeets.length : 0;
    summary.meets_found = meetMap.size;
    summary.meets_skipped = Math.max(0, meetMap.size - meets.length);

    for (const meet of meets) {
      if (Date.now() > budget - 9000) { summary.ok = false; summary.stopped = 'TIME_BUDGET'; break; }
      try {
        const result: any = await processMeet({sr, meet, budget, force: action === 'rebuild' || action === 'recompute'});
        summary.per_meet.push(result);
        if (result.status !== 'NO_RACES') {
          summary.meets += 1;
          summary.motors_updated += result.updated || 0;
          summary.motors_created += result.created || 0;
          summary.motors_removed += result.removed || 0;
          summary.slots += result.slots || 0;
          summary.issues += result.issues || 0;
          summary.no_finish += result.no_finish || 0;
          summary.short_lap += result.short_lap || 0;
        }
      } catch (error: any) {
        const message = String(error?.message || error);
        if (message === 'BUDGET') { summary.ok = false; summary.stopped = 'TIME_BUDGET'; break; }
        if (RATE_HINT.test(message) || message.includes('INCOMPLETE_READ')) {
          // 429・読取未完は再試行しない。進捗を保存して次回再開する。
          summary.ok = false;
          summary.stopped = RATE_HINT.test(message) ? 'RATE_LIMITED' : 'READ_INCOMPLETE';
          summary.error = message.slice(0, 160);
          break;
        }
        throw error;
      }
    }

    summary.processed = [...new Set(summary.per_meet.map((row: any) => row.venue_code))].filter(Boolean);
    summary.elapsed_ms = Date.now() - started;

    const payload: any = {
      revision: MOTOR_LAB_REVISION,
      status: summary.ok ? 'idle' : summary.stopped === 'RATE_LIMITED' ? 'error' : 'partial',
      built_at: new Date().toISOString(),
      last_summary: summary,
    };
    if (action === 'incremental') {
      payload.last_date = [ctrl?.last_date, ...datesWithRaces].filter(Boolean).sort().at(-1) || null;
      payload.first_date = [ctrl?.first_date, ...datesWithRaces].filter(Boolean).sort()[0] || null;
    } else if (action === 'backfill') {
      payload.first_date = [ctrl?.first_date, ...datesWithRaces].filter(Boolean).sort()[0] || null;
      payload.last_date = ctrl?.last_date || null;
      payload.backfill_cursor = cursorNext ?? ctrl?.backfill_cursor ?? null;
    } else {
      payload.last_date = ctrl?.last_date || null;
      payload.first_date = ctrl?.first_date || null;
    }
    payload.processed_dates = [...new Set([...processed, ...datesWithRaces])].sort().slice(-200);
    payload.processed_meets = [...new Set([...(ctrl?.processed_meets || []), ...summary.per_meet.map((row: any) => row.meet_key)])].slice(-200);
    payload.meet_cursor = nextCursor;
    payload.meet_count = Number(ctrl?.meet_count) || 0;
    payload.motor_count = Number(ctrl?.motor_count) || 0;
    if (ctrl?.id) await sr.MotorLabBuild.update(ctrl.id, payload);
    else await sr.MotorLabBuild.create({name: 'default', ...payload});

    return Response.json(summary);
  } catch (error: any) {
    const message = String(error?.message || error).slice(0, 200);
    console.error('[MOTOR_LAB_AGGREGATE]', message);
    return Response.json({ok: false, error: 'AGGREGATE_FAILED', message}, {status: 503});
  } finally {
    if (lock) await releaseLock(client, lock).catch(() => {});
  }
}