import { createClientFromRequest } from 'npm:@base44/sdk@0.8.44';
import { readForecastGenerationStatus } from '../../shared/forecastGenerationStatus.js';

function getTodayJST(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date());
}
function addCalendarDays(ymd: string, days: number): string {
  const [y,m,d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m-1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth()+1).padStart(2,'0')}-${String(dt.getUTCDate()).padStart(2,'0')}`;
}
const rowsOf = (value: any): any[] => Array.isArray(value) ? value : Array.isArray(value?.items) ? value.items : [];
const countOf = async (promise: Promise<any>): Promise<number | null> => {
  try {
    const value = await promise;
    const count = typeof value === 'number' ? value : Number(value?.count);
    return Number.isFinite(count) ? count : null;
  } catch { return null; }
};

export default async function(req: Request) {
  try {
    const base44 = createClientFromRequest(req);
    // 認証: 未認証は401、管理者以外は403(エラー内容・内部ログを公開しない)
    const user = await base44.auth.me().catch(() => null);
    if (!user) return Response.json({ ok: false, error: "Authentication required" }, { status: 401 });
    if (user.role !== "admin") return Response.json({ ok: false, error: "Forbidden: admin only" }, { status: 403 });
    const sr = base44.asServiceRole.entities;
    const today = getTodayJST();
    const tomorrow = addCalendarDays(today, 1);
    const [statusList, forecastGeneration, todayRacesRaw, tomorrowRacesRaw] = await Promise.all([
      sr.AutoUpdateStatus.filter({ name: 'default' }, '-last_updated', 1),
      readForecastGenerationStatus(sr.AutoUpdateStatus),
      sr.Race.filter({ race_date: today }, 'race_number', 300).catch(() => []),
      sr.Race.filter({ race_date: tomorrow }, 'race_number', 300).catch(() => []),
    ]);
    const status = statusList?.[0] || null;
    const todayRaces = rowsOf(todayRacesRaw), tomorrowRaces = rowsOf(tomorrowRacesRaw);
    const todayIds = todayRaces.map((r:any) => r.id), tomorrowIds = tomorrowRaces.map((r:any) => r.id);
    // 件数は全件を読み込まず、集計APIで数える(表示のための読取で上限を使わない)。
    const [todayEntries, tomorrowGroups, todayResults, todayPre, tomorrowPre] = await Promise.all([
      countOf(sr.RaceEntry.count({ race_date: today })),
      sr.RaceEntry.aggregate({ query: { race_date: tomorrow }, groupBy: 'race_id' })
        .then((result:any) => Array.isArray(result?.rows) ? result.rows : null).catch(() => null),
      todayIds.length ? countOf(sr.RaceResult.count({ race_id: { $in: todayIds } })) : 0,
      todayIds.length ? countOf(sr.RacePrediction.count({ stage: 'PRE', race_id: { $in: todayIds } })) : 0,
      tomorrowIds.length ? countOf(sr.RacePrediction.count({ stage: 'PRE', race_id: { $in: tomorrowIds } })) : 0,
    ]);
    const tomorrowEntries = Array.isArray(tomorrowGroups)
      ? tomorrowGroups.reduce((sum:number, row:any) => sum + Number(row?.count || 0), 0) : null;
    const entryCount = new Map((tomorrowGroups || []).map((row:any) => [row.race_id, Number(row.count || 0)]));
    // 集計を取得できなかった日は「不足なし」ではなく未確認として返す。
    const incomplete = Array.isArray(tomorrowGroups)
      ? tomorrowRaces.filter((r:any) => (entryCount.get(r.id) || 0) < 6).length : null;
    const todayVenues = [...new Set(todayRaces.map((r:any) => r.venue_code).filter(Boolean))];
    const tomorrowVenues = [...new Set(tomorrowRaces.map((r:any) => r.venue_code).filter(Boolean))];
    return Response.json({
      ok: true, today, tomorrow,
      jst_time: new Date().toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo' }),
      status: status?.status || 'idle', last_updated: status?.last_updated || null, current_step: status?.current_step || null,
      severity: status?.severity || null,
      errors: status?.errors || [], error_count: status?.error_count ?? (status?.errors || []).length,
      warnings: status?.warnings || [], warning_count: status?.warning_count ?? (status?.warnings || []).length,
      phases: status?.job_summary?.phases || [],
      collection_quality: status?.job_summary?.collection_quality || null,
      today_venues: todayVenues.length, today_venue_codes: todayVenues,
      today_races: todayRaces.length, today_entries: todayEntries,
      today_results: todayResults, today_pre: todayPre,
      today_exhibition: todayRaces.filter((r:any) => r.exhibition_ready).length,
      tomorrow_venues: tomorrowVenues.length, tomorrow_venue_codes: tomorrowVenues,
      tomorrow_races: tomorrowRaces.length, tomorrow_entries: tomorrowEntries,
      tomorrow_pre: tomorrowPre, tomorrow_incomplete: incomplete,
      forecast_generation: forecastGeneration,
    });
  } catch(error:any){return Response.json({ok:false,error:error.message},{status:500});}
}