// 24場研究室の参照表を更新する管理用エンドポイント。
// 既存の日次処理から呼び、公開画面はここで作った VenueLabStat だけを読む。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {refreshVenueLabStats} from '../../shared/venueLabStore.js';
import {readV8Rows} from '../../shared/v8Repository.js';

export default async function (req: Request): Promise<Response> {
  const base44 = createClientFromRequest(req);
  let user: any = null;
  try { user = await base44.auth.me(); } catch {}
  if (!user) return Response.json({error: 'Unauthorized'}, {status: 401});
  if (user.role !== 'admin') return Response.json({error: 'Forbidden: admin only'}, {status: 403});

  const body: any = await req.json().catch(() => ({}));
  const action = body?.action || 'refresh';
  const sr = base44.asServiceRole.entities;

  if (action === 'status') {
    const rows = await readV8Rows(sr.VenueLabStat, {}, {budget: Date.now() + 9000, maxPages: 2});
    return Response.json({
      ok: true,
      venues: rows.length,
      ready: rows.filter((row: any) => row.data_status === 'READY').length,
      races: rows.reduce((sum: number, row: any) => sum + (Number(row.samples?.races) || 0), 0),
      weather_ready: rows.filter((row: any) => row.weather?.status === 'READY').length,
      built_at: rows.map((row: any) => row.built_at).filter(Boolean).sort().at(-1) || null,
    });
  }
  if (action !== 'refresh') return Response.json({ok: false, error: 'INVALID_ACTION'}, {status: 400});

  try {
    const result = await refreshVenueLabStats(base44, {
      days: Number(body?.days) > 0 ? Number(body.days) : 120,
      budgetMs: Number(body?.budgetMs) > 0 ? Number(body.budgetMs) : 55000,
    });
    return Response.json(result);
  } catch (error: any) {
    console.error('[VENUE_LAB_REFRESH_FAILED]', String(error?.message || error).slice(0, 200));
    return Response.json({ok: false, error: 'REFRESH_FAILED', message: String(error?.message || '').slice(0, 200)}, {status: 503});
  }
}