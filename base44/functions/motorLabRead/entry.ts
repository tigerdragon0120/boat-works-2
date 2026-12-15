// モーター研究室の公開読み取り。場・開催・モーターの参照表だけを読み、
// 必要な場の行だけを返す(全開催・全履歴の走査はしない)。作成者IDなどの内部項目は返さない。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {readV8Rows, jstDate, publicRow} from '../../shared/v8Repository.js';
import {VENUE_NAME} from '../../shared/venueLab.js';
import {MOTOR_LAB_REVISION} from '../../shared/motorLab.js';

const HEADERS = {'Cache-Control': 'public, max-age=120'};
const MEET_FIELDS = ['meet_row_key', 'venue_code', 'venue_name', 'meet_key', 'meet_start', 'meet_identity',
  'series_name', 'period_key', 'identity_level', 'race_dates', 'race_count', 'slot_count', 'motor_count',
  'valid_finishes', 'no_finish', 'wind_measured', 'wind_missing', 'issue_count', 'issues', 'time_median',
  'short_lap_suspects', 'abnormal_time_races', 'meet_avg_finish', 'status', 'revision', 'built_at'];
const STAT_LIST_FIELDS = ['motor_key', 'venue_code', 'venue_name', 'meet_key', 'meet_start', 'series_name',
  'motor_number', 'period_key', 'identity_level', 'official', 'parts', 'stats', 'conditions', 'relative',
  'racers', 'data_status', 'revision', 'built_at'];
const STAT_FIELDS = [...STAT_LIST_FIELDS, 'evidence'];
const BUILD_FIELDS = ['last_date', 'first_date', 'backfill_cursor', 'status', 'built_at', 'last_summary',
  'processed_dates', 'processed_meets', 'revision'];

const pad = (value: any) => String(value ?? '').padStart(2, '0');
const pickMeet = (rows: any[], today: string, meetKey?: string) => {
  if (meetKey) return rows.find((row) => String(row.meet_key) === meetKey) || null;
  return rows.find((row) => Array.isArray(row.race_dates) && row.race_dates.includes(today)) || rows[0] || null;
};

export default async function (req: Request): Promise<Response> {
  const base44 = createClientFromRequest(req);
  let body: any = {};
  try { body = await req.json(); } catch { return Response.json({ok: false, error: 'INVALID_JSON'}, {status: 400}); }
  const mode = body?.mode || 'index';
  const sr = base44.asServiceRole.entities;
  const budget = Date.now() + 18000;
  const today = jstDate();

  try {
    if (mode === 'index') {
      const [meets, buildRows] = await Promise.all([
        readV8Rows(sr.MotorLabMeet, {}, {budget, maxPages: 3, sort: '-meet_start', fields: MEET_FIELDS}).catch(() => []),
        readV8Rows(sr.MotorLabBuild, {name: 'default'}, {budget: Math.min(budget, Date.now() + 8000), maxPages: 1, fields: BUILD_FIELDS}).catch(() => []),
      ]);
      const byVenue = new Map<string, any[]>();
      for (const meet of meets) {
        const code = pad(meet.venue_code);
        const list = byVenue.get(code) || [];
        list.push(meet);
        byVenue.set(code, list);
      }
      const venues = Object.keys(VENUE_NAME).map((code) => {
        const rows = byVenue.get(code) || [];
        const meet = pickMeet(rows, today);
        return {
          venue_code: code,
          venue_name: VENUE_NAME[code],
          meet_count: rows.length,
          meet: meet ? {
            meet_key: meet.meet_key, meet_start: meet.meet_start, series_name: meet.series_name,
            meet_identity: meet.meet_identity, race_dates: meet.race_dates || [], race_count: meet.race_count || 0,
            motor_count: meet.motor_count || 0, valid_finishes: meet.valid_finishes || 0,
            wind_measured: meet.wind_measured || 0, wind_missing: meet.wind_missing || 0,
            issue_count: meet.issue_count || 0, status: meet.status || null,
            includes_today: Array.isArray(meet.race_dates) && meet.race_dates.includes(today),
            built_at: meet.built_at || null,
          } : null,
        };
      });
      const build: any = buildRows[0] || null;
      const withData = venues.filter((venue) => venue.meet && venue.meet.valid_finishes > 0).length;
      return Response.json({
        ok: true, mode, today, revision: MOTOR_LAB_REVISION, venues,
        progress: {
          last_updated: build?.built_at || null,
          status: build?.status || null,
          last_date: build?.last_date || null,
          first_date: build?.first_date || null,
          backfill_cursor: build?.backfill_cursor || null,
          dates_processed: Array.isArray(build?.processed_dates) ? build.processed_dates.length : 0,
          meets_processed: Array.isArray(build?.processed_meets) ? build.processed_meets.length : 0,
          last_run: build?.last_summary ? {
            action: build.last_summary.action || null, meets: build.last_summary.meets ?? null,
            motors_created: build.last_summary.motors_created ?? null,
            motors_updated: build.last_summary.motors_updated ?? null,
            stopped: build.last_summary.stopped || null, elapsed_ms: build.last_summary.elapsed_ms ?? null,
          } : null,
        },
        summary: { venues: venues.length, with_data: withData, meets: meets.length },
      }, {headers: HEADERS});
    }

    if (mode === 'venue' || mode === 'motor') {
      const code = pad(body?.venue_code);
      if (!/^\d{2}$/.test(code)) return Response.json({ok: false, error: 'INVALID_VENUE'}, {status: 400});
      const meetRows = await readV8Rows(sr.MotorLabMeet, {venue_code: code},
        {budget, maxPages: 2, sort: '-meet_start', fields: MEET_FIELDS}).catch(() => []);
      const meet = pickMeet(meetRows, today, body?.meet_key ? String(body.meet_key) : undefined);
      if (!meet) {
        return Response.json({ok: true, mode, venue_code: code, venue_name: VENUE_NAME[code], meet: null, motors: [], today}, {headers: HEADERS});
      }
      const fields = mode === 'motor' ? STAT_FIELDS : STAT_LIST_FIELDS;
      const motors = await readV8Rows(sr.MotorLabStat, {meet_key: meet.meet_key},
        {budget, maxPages: 3, sort: 'motor_number', fields}).catch(() => []);
      const list = motors.map((row: any) => publicRow(row)).sort((a: any, b: any) => Number(a.motor_number) - Number(b.motor_number));

      if (mode === 'venue') {
        return Response.json({
          ok: true, mode, venue_code: code, venue_name: VENUE_NAME[code] || meet.venue_name, today,
          revision: MOTOR_LAB_REVISION, meet: publicRow(meet),
          meet_options: meetRows.map((row: any) => ({ meet_key: row.meet_key, meet_start: row.meet_start, series_name: row.series_name })),
          motors: list,
        }, {headers: HEADERS});
      }

      const motorNumber = Number(body?.motor_number);
      const motor = list.find((row: any) => Number(row.motor_number) === motorNumber) || null;
      return Response.json({
        ok: true, mode, venue_code: code, venue_name: VENUE_NAME[code] || meet.venue_name, today,
        revision: MOTOR_LAB_REVISION, meet: publicRow(meet), motor_number: motorNumber,
        motor, siblings: list.filter((row: any) => row.motor_number !== motorNumber)
          .map((row: any) => ({ motor_number: row.motor_number, avg_finish: row.stats?.avg_finish ?? null, runs: row.stats?.runs ?? 0 })),
      }, {headers: HEADERS});
    }

    return Response.json({ok: false, error: 'INVALID_MODE'}, {status: 400});
  } catch (error: any) {
    console.error('[MOTOR_LAB_READ]', String(error?.message || error).slice(0, 160));
    return Response.json({ok: false, error: 'READ_FAILED', message: 'モーター情報を読み取れませんでした。時間を置いて再読込してください。'}, {status: 503});
  }
}