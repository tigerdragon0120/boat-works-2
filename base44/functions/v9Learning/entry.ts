// V9 learning: build samples and condition counters from settled races, then
// store one head-model candidate validated on a later period.
// Read-only actions: status (counters + model + one similar-race example) and
// similar (a specific race). Production forecasts and the BUY policy are untouched.
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {runV9Learning, readV9LearningStatus, findV9SimilarRaces} from '../../shared/v9LearningRunner.js';

export default async function (req: Request): Promise<Response> {
  const client = createClientFromRequest(req);
  let user: any = null;
  try { user = await client.auth.me(); } catch {}
  if (user?.role !== 'admin') return Response.json({ok: false, error: 'Forbidden'}, {status: 403});
  const body = await req.json().catch(() => ({}));
  const action = ['refresh', 'status', 'similar'].includes(body?.action) ? body.action : 'status';
  const sr = client.asServiceRole.entities;
  try {
    if (action === 'refresh') {
      return Response.json(await runV9Learning(sr, {
        date: body?.date, budgetMs: Number(body?.budgetMs) || 70000,
        days: Number(body?.days) || 2, fitDays: Number(body?.fitDays) || 21, force: body?.force === true,
      }));
    }
    if (action === 'similar') return Response.json(await findV9SimilarRaces(sr, {race_key: body?.race_key}));
    return Response.json(await readV9LearningStatus(sr, {race_key: body?.race_key || null}));
  } catch (error: any) {
    const reason = String(error?.message || 'V9_LEARNING_FAILED').slice(0, 160);
    console.error('[V9_LEARNING]', reason);
    return Response.json({ok: false, error: 'V9_LEARNING_FAILED', detail: reason}, {status: 503});
  }
}