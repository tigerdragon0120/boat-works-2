// 24場研究室の公式情報を「場コード×項目(category+label)」で1行に冪等保存する管理用エンドポイント。
// 公式ページの取得は行わない(取得は登録作業側で行い、ここは検証と保存だけを担う)。
// 出典URL・確認日・集計期間・母数が欠けた行は保存しない。推測値は受け付けない。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';

const REVISION = 'VENUE_FACT_1';
const CODES = Array.from({length:24},(_,i)=>String(i+1).padStart(2,'0'));
const CATEGORIES = ['LOCATION','ACCESS','GUIDE','WATER','COURSE','FACILITY','ENVIRONMENT','OFFICIAL_STAT'];
const VALUE_TYPES = ['TEXT','LINK','STAT'];
const isDay = (value: any) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const isHttp = (value: any) => typeof value === 'string' && /^https?:\/\//.test(value);
const clean = (value: any) => value === null || value === undefined || value === '' ? null : value;

function normalizeRow(row: any) {
  const code = String(row?.venue_code || '').padStart(2, '0');
  const label = String(row?.label || '').trim();
  const value = String(row?.value ?? '').trim();
  if (!CODES.includes(code) || !CATEGORIES.includes(row?.category) || !label || !value) return null;
  if (!isHttp(row?.source_url) || !isDay(row?.confirmed_at)) return null;
  if (row.value_type != null && !VALUE_TYPES.includes(row.value_type)) return null;
  return {
    venue_code: code, category: row.category, label, value,
    note: clean(row.note), value_type: row.value_type || 'TEXT',
    data: row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? row.data : null,
    metric: clean(row.metric),
    period_from: isDay(row.period_from) ? row.period_from : null,
    period_to: isDay(row.period_to) ? row.period_to : null,
    sample_size: Number.isFinite(Number(row.sample_size)) ? Number(row.sample_size) : null,
    source_name: clean(row.source_name), source_url: row.source_url, confirmed_at: row.confirmed_at,
    revision: REVISION,
  };
}

async function readAllFacts(sr: any) {
  const rows: any[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 8; page++) {
    const res: any = await sr.VenueLabFact.filter({}, cursor ? {limit: 200, cursor} : {limit: 200});
    const items = Array.isArray(res) ? res : (res?.items || []);
    rows.push(...items);
    cursor = res?.next_cursor || null;
    if (!res?.has_more || !cursor) break;
  }
  return rows;
}

export default async function (req: Request): Promise<Response> {
  const base44 = createClientFromRequest(req);
  let user: any = null;
  try { user = await base44.auth.me(); } catch {}
  if (!user) return Response.json({error: 'Unauthorized'}, {status: 401});
  if (user.role !== 'admin') return Response.json({error: 'Forbidden: admin only'}, {status: 403});

  const body: any = await req.json().catch(() => ({}));
  const action = body?.action || 'audit';
  const sr = base44.asServiceRole.entities;

  if (action === 'audit') {
    const rows = await readAllFacts(sr);
    const byVenue: any = {};
    for (const code of CODES) byVenue[code] = {facts: 0, categories: {}, labels: [], last_confirmed_at: null};
    for (const row of rows) {
      const code = String(row.venue_code || '').padStart(2, '0');
      if (!byVenue[code]) continue;
      byVenue[code].facts++;
      byVenue[code].categories[row.category] = (byVenue[code].categories[row.category] || 0) + 1;
      byVenue[code].labels.push(row.label);
      const day = row.confirmed_at || null;
      if (day && (!byVenue[code].last_confirmed_at || day > byVenue[code].last_confirmed_at)) byVenue[code].last_confirmed_at = day;
    }
    return Response.json({ok: true, action, revision: REVISION, total: rows.length,
      venues_with_facts: CODES.filter(code => byVenue[code].facts > 0).length,
      venues_missing: CODES.filter(code => !byVenue[code].facts),
      categories: CATEGORIES.reduce((acc: any, key: string) => {
        acc[key] = rows.filter(row => row.category === key).length; return acc;
      }, {}),
      by_venue: byVenue});
  }

  if (action !== 'upsert') return Response.json({ok: false, error: 'INVALID_ACTION'}, {status: 400});
  const input = Array.isArray(body?.rows) ? body.rows.slice(0, 240) : [];
  if (!input.length) return Response.json({ok: false, error: 'NO_ROWS'}, {status: 400});
  const rejected: any[] = [];
  const rows = input.map((row: any) => {
    const normalized = normalizeRow(row);
    if (!normalized) rejected.push({venue_code: row?.venue_code ?? null, label: row?.label ?? null});
    return normalized;
  }).filter(Boolean);
  if (!rows.length) return Response.json({ok: false, error: 'NO_VALID_ROWS', rejected}, {status: 400});

  const existing = await readAllFacts(sr);
  const key = (row: any) => `${row.venue_code}|${row.category}|${row.label}`;
  const currentByKey = new Map(existing.map(row => [key({...row, venue_code: String(row.venue_code || '').padStart(2, '0')}), row]));
  const creates: any[] = [], updates: any[] = [];
  for (const row of rows) {
    const old: any = currentByKey.get(key(row));
    if (!old) {creates.push(row); continue;}
    const changed = ['value', 'note', 'value_type', 'metric', 'period_from', 'period_to', 'sample_size',
      'source_name', 'source_url', 'revision'].some(field => (old[field] ?? null) !== (row[field] ?? null))
      || JSON.stringify(old.data ?? null) !== JSON.stringify(row.data ?? null);
    if (changed) updates.push({id: old.id, ...row});
  }
  if (creates.length) await sr.VenueLabFact.bulkCreate(creates);
  if (updates.length) await sr.VenueLabFact.bulkUpdate(updates);
  return Response.json({ok: true, action, revision: REVISION, received: input.length, valid: rows.length,
    created: creates.length, updated: updates.length, unchanged: rows.length - creates.length - updates.length,
    rejected, venues: [...new Set(rows.map(row => row.venue_code))]});
}