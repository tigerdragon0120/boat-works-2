// V9 BUY判定の校正(日次)と状態確認。予想・購入・過去記録は変更しない。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {refreshV9BuyGate, loadV9BuyGate, V9_BUY_GATE_LOOKBACK_DAYS} from '../../shared/v9BuyCalibrationStore.js';
import {V9_BUY_GATE_ENGINE, V9_BUY_POLICY} from '../../shared/v9BuyGate.js';

export default async function (req: Request): Promise<Response> {
  const client = createClientFromRequest(req);
  let user: any = null;
  try { user = await client.auth.me(); } catch {}
  if (user?.role !== 'admin') return Response.json({ok: false, error: 'Forbidden'}, {status: 403});
  const body = await req.json().catch(() => ({}));
  const action = ['refresh', 'status'].includes(body?.action) ? body.action : 'status';
  try {
    if (action === 'refresh') {
      return Response.json(await refreshV9BuyGate(client, {
        date: body?.date, days: Number(body?.days) || V9_BUY_GATE_LOOKBACK_DAYS,
        budgetMs: Number(body?.budgetMs) || 40000,
      }));
    }
    const sr = client.asServiceRole.entities;
    const current = await loadV9BuyGate(sr, {asOf: new Date().toISOString()});
    const recent = (await sr.EngineCalibration.filter({engine: V9_BUY_GATE_ENGINE},
      {sort: '-computed_at', limit: 5}))?.items || [];
    return Response.json({ok: true, policy: V9_BUY_POLICY,
      current: {status: current.status, check: current.check, record: current.record},
      recent: recent.map((row: any) => ({id: row.id, status: row.status, version: row.version,
        parameter: row.parameter, reasons: row.reasons, comparison: row.comparison,
        train_period: row.train_period, eval_period: row.eval_period, observed_days: row.observed_days,
        metrics: row.metrics, computed_at: row.computed_at, available_at: row.available_at}))});
  } catch (error: any) {
    const reason = String(error?.message || 'V9_BUY_GATE_FAILED').slice(0, 200);
    console.error('[V9_BUY_GATE]', reason);
    return Response.json({ok: false, error: 'V9_BUY_GATE_FAILED', detail: reason}, {status: 503});
  }
}