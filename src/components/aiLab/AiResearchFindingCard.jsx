import { Link } from "react-router-dom";
import { ArrowUpRight, Info } from "lucide-react";
import { FINDING_STATUS, LEVEL_LABEL, ciText, countText, periodText, signedText, scopePath } from "@/lib/aiResearchClient";

const Cell = ({ label, value, sub }) => (
  <div className="rounded-lg bg-slate-50 px-2.5 py-1.5">
    <div className="text-[10px] text-slate-500">{label}</div>
    <div className="text-[13px] font-bold text-slate-900">{value}</div>
    {sub ? <div className="text-[10px] text-slate-500">{sub}</div> : null}
  </div>
);

export default function AiResearchFindingCard({ finding }) {
  const metric = finding.metric || {};
  const observation = finding.kind === "OBSERVATION";
  const link = scopePath(finding.scope || {});
  const ledger = finding.ledger || null;
  const status = finding.status || ledger?.status || null;
  return (
    <article className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="text-[13px] font-bold leading-snug text-slate-900">{finding.title}</h3>
        <div className="flex flex-wrap items-center gap-1">
          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
            observation ? "border-slate-200 bg-slate-50 text-slate-600"
              : finding.level === "OK" ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                : "border-amber-200 bg-amber-50 text-amber-800"}`}>
            {observation ? LEVEL_LABEL.OBSERVATION : LEVEL_LABEL[finding.level] || finding.level}
          </span>
          {status ? (
            <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-700">
              {FINDING_STATUS[status] || status}
            </span>
          ) : null}
        </div>
      </div>

      <p className="mt-1.5 text-[12px] leading-relaxed text-slate-700">{finding.statement}</p>

      <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        <Cell label="条件の母数" value={countText(metric.condition_n)} sub={metric.condition_rate != null ? `${metric.condition_rate}%` : null} />
        <Cell label="比較群の母数" value={countText(metric.baseline_n)} sub={metric.baseline_rate != null ? `${metric.baseline_rate}%` : null} />
        <Cell label={observation ? "差(着)" : "差"} value={observation ? (metric.diff_finish ?? "—") : `${signedText(metric.diff_pt)}pt`} />
        <Cell label="95%区間" value={ciText(metric)} sub={metric.method ? null : "区間推定なし"} />
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
        <span>集計期間 {periodText(finding.period)}</span>
        {finding.period?.kind === "SNAPSHOT" ? <span className="text-amber-700">参照表のスナップショット</span> : null}
        {ledger?.first_seen_date ? <span>初出 {ledger.first_seen_date}</span> : null}
        {ledger?.last_confirmed_date ? <span>最終確認 {ledger.last_confirmed_date}</span> : null}
        {ledger?.occurrences ? <span>確認{ledger.occurrences}回</span> : null}
        {ledger?.evidence_repeats ? <span className="text-slate-400">同一根拠の再掲{ledger.evidence_repeats}回</span> : null}
        {ledger?.correction_reason ? <span className="text-rose-700">訂正: {ledger.correction_reason}</span> : null}
        {link ? (
          <Link to={link} className="inline-flex items-center gap-0.5 font-semibold text-sky-700 hover:underline">
            元の研究室<ArrowUpRight className="h-3 w-3" />
          </Link>
        ) : null}
      </div>

      {(finding.caveats || []).length ? (
        <details className="mt-1.5 rounded-lg bg-amber-50/60 px-2.5 py-1.5">
          <summary className="flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-amber-900">
            <Info className="h-3 w-3" />注意と限界（{(finding.caveats || []).length}）
          </summary>
          <ul className="mt-1 space-y-0.5 pl-3 text-[11px] leading-relaxed text-amber-900">
            {(finding.caveats || []).map((text) => <li key={text} className="list-disc">{text}</li>)}
          </ul>
        </details>
      ) : null}
      {finding.note ? <div className="mt-1 text-[10px] text-slate-500">{finding.note}</div> : null}
    </article>
  );
}