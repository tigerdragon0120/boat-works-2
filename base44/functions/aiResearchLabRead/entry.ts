// AIデータ研究室の公開読み取り。保存済みの日次レポートを読むだけで、閲覧時に再集計しない。
// 参照表・履歴・予想には書き込まない。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {readV8Rows} from '../../shared/v8Repository.js';
import {AI_LAB_DEFINITION_VERSION, CATEGORY_LABELS} from '../../shared/aiResearchLab.js';

const HEADERS = {'Cache-Control': 'public, max-age=120'};
const LIST_FIELDS = ['report_key', 'report_date', 'definition_version', 'revision', 'status', 'generated_at', 'summary_lines', 'categories', 'stats'];
const CARD_FIELDS = ['report_key', 'report_date', 'revision', 'status', 'generated_at', 'summary_lines', 'categories', 'missing', 'stats'];

export default async function (req: Request): Promise<Response> {
  const base44 = createClientFromRequest(req);
  let body: any = {};
  try { body = await req.json(); } catch { return Response.json({ok: false, error: 'INVALID_JSON'}, {status: 400}); }
  const sr = base44.asServiceRole.entities;
  const mode = String(body?.mode || 'index');
  const budget = Date.now() + 15000;

  try {
    if (mode === 'card') {
      // トップ画面用: 直近レポート1件だけを軽く読む。
      const rows = await readV8Rows(sr.AiResearchReport, {definition_version: AI_LAB_DEFINITION_VERSION},
        {budget, maxPages: 1, sort: '-report_date', fields: CARD_FIELDS});
      const latest: any = rows[0] || null;
      return Response.json({ok: true, mode, available: !!latest, report: latest ? {
        report_key: latest.report_key, report_date: latest.report_date, revision: latest.revision,
        status: latest.status, generated_at: latest.generated_at, summary_lines: latest.summary_lines || [],
        categories: (latest.categories || []).map((block: any) => ({key: block.key, label: block.label || CATEGORY_LABELS[block.key], status: block.status, findings: block.findings})),
        stats: latest.stats || null, missing: (latest.missing || []).length,
      } : null}, {headers: HEADERS});
    }

    if (mode === 'index') {
      const [latestRows, dateRows] = await Promise.all([
        readV8Rows(sr.AiResearchReport, {definition_version: AI_LAB_DEFINITION_VERSION},
          {budget, maxPages: 1, sort: '-report_date', fields: CARD_FIELDS}),
        readV8Rows(sr.AiResearchReport, {definition_version: AI_LAB_DEFINITION_VERSION},
          {budget, maxPages: 1, sort: '-report_date', fields: ['report_date', 'report_key', 'revision', 'status', 'generated_at', 'stats']}),
      ]);
      const latest: any = latestRows[0] || null;
      const dates = (dateRows || []).map((row: any) => ({
        report_date: row.report_date, report_key: row.report_key, revision: row.revision || 1,
        status: row.status, generated_at: row.generated_at, findings: row.stats?.findings ?? null,
      })).sort((a: any, b: any) => String(b.report_date).localeCompare(String(a.report_date)));
      return Response.json({ok: true, mode, available: !!latest, dates, latest: latest ? {
        report_key: latest.report_key, report_date: latest.report_date, revision: latest.revision,
        status: latest.status, generated_at: latest.generated_at, summary_lines: latest.summary_lines || [],
        categories: latest.categories || [], stats: latest.stats || null,
      } : null, definition_version: AI_LAB_DEFINITION_VERSION}, {headers: HEADERS});
    }

    if (mode === 'report') {
      const requested = String(body?.report_date || '');
      const filter: any = {definition_version: AI_LAB_DEFINITION_VERSION};
      if (/^\d{4}-\d{2}-\d{2}$/.test(requested)) filter.report_date = requested;
      const rows = await readV8Rows(sr.AiResearchReport, filter, {budget, maxPages: 1, sort: '-report_date', fields: LIST_FIELDS.concat([
        'as_of', 'period', 'accumulation', 'prerequisites', 'findings', 'missing', 'sources', 'change_reason', 'history',
      ])});
      const report: any = rows[0] || null;
      if (!report) return Response.json({ok: true, mode, report: null}, {headers: HEADERS});

      // 発見の状態推移は台帳から読む(レポート本文は固定保存のまま)。
      const keys = (report.findings || []).map((finding: any) => String(finding.finding_key)).filter(Boolean);
      const ledgerRows: any[] = [];
      if (keys.length) {
        const rows2 = await readV8Rows(sr.AiResearchFinding, {finding_key: {$in: keys.slice(0, 100)}},
          {budget: Math.min(budget, Date.now() + 8000), maxPages: 2,
            fields: ['finding_key', 'status', 'first_seen_date', 'last_confirmed_date', 'occurrences', 'transitions']}).catch(() => []);
        ledgerRows.push(...(rows2 || []));
      }
      const ledger = new Map(ledgerRows.map((row: any) => [String(row.finding_key), row]));
      const findings = (report.findings || []).map((finding: any) => ({
        ...finding,
        ledger: ledger.get(String(finding.finding_key)) || null,
      }));
      return Response.json({ok: true, mode, report: {...report, findings}}, {headers: HEADERS});
    }

    return Response.json({ok: false, error: 'INVALID_MODE'}, {status: 400});
  } catch (error: any) {
    console.error('[AI_RESEARCH_LAB_READ]', String(error?.message || error).slice(0, 160));
    return Response.json({ok: false, error: 'READ_FAILED', message: '研究レポートを読み取れませんでした。時間を置いて再読込してください。'}, {status: 503});
  }
}