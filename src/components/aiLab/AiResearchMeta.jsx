import { Link } from "react-router-dom";
import { ArrowUpRight, ClipboardList } from "lucide-react";
import { dateText, periodText, timeText } from "@/lib/aiResearchClient";

const Line = ({ label, value, tone }) => (
  <div className="flex items-baseline justify-between gap-2 text-[11px]">
    <span className="text-slate-500">{label}</span>
    <span className={`font-semibold ${tone || "text-slate-800"}`}>{value}</span>
  </div>
);

export default function AiResearchMeta({ report }) {
  if (!report) return null;
  const prerequisites = report.prerequisites || {};
  const period = report.period || {};
  const history = report.history || [];
  const missing = report.missing || [];
  const sources = report.sources || [];
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-3">
      <h2 className="flex items-center gap-2 text-[13px] font-bold text-slate-900">
        <ClipboardList className="h-4 w-4 text-sky-600" />この研究の前提と出典
      </h2>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <div className="rounded-lg bg-slate-50 px-2.5 py-2">
          <div className="text-[10px] font-bold text-slate-500">集計期間と版</div>
          <div className="mt-1 space-y-0.5">
            <Line label="対象日" value={dateText(report.report_date)} />
            <Line label="対象日の集計" value={periodText({ from: period.from, to: period.to })} />
            <Line label="24場研究室" value={periodText(period.venue_snapshot)} />
            <Line label="定義版" value={`${report.definition_version}${report.revision > 1 ? ` / 訂正${report.revision}` : ""}`} />
            <Line label="生成" value={timeText(report.generated_at)} />
          </div>
        </div>
        <div className="rounded-lg bg-slate-50 px-2.5 py-2">
          <div className="text-[10px] font-bold text-slate-500">前提の更新状況</div>
          <div className="mt-1 space-y-0.5">
            <Line label="選手研究室" value={prerequisites.racer_lab?.ready ? "対象日まで更新済み"
              : prerequisites.racer_lab?.as_of_ok === false ? `対象日時点の累積なし（最大実測 ${prerequisites.racer_lab?.max_measured_date || "未取得"}）`
                : `未完了（${prerequisites.racer_lab?.last_date || "未取得"}）`}
              tone={prerequisites.racer_lab?.ready ? "text-emerald-700" : "text-amber-700"} />
            <Line label="モーター研究室" value={prerequisites.motor_lab?.ready ? `${prerequisites.motor_lab?.meets || 0}開催/${prerequisites.motor_lab?.motors || 0}行` : "対象日の実測なし"}
              tone={prerequisites.motor_lab?.ready ? "text-emerald-700" : "text-amber-700"} />
            <Line label="24場研究室" value={prerequisites.venue_lab?.ready ? `${prerequisites.venue_lab?.rows || 0}場（最大実測 ${prerequisites.venue_lab?.max_measured_date || "未取得"}）`
              : prerequisites.venue_lab?.as_of_ok === false ? `対象日時点のスナップショットなし（最大実測 ${prerequisites.venue_lab?.max_measured_date || "未取得"}）` : "実測なし"}
              tone={prerequisites.venue_lab?.ready ? "text-emerald-700" : "text-amber-700"} />
            <Line label="日別集計" value={prerequisites.racer_day?.status || "未作成"}
              tone={prerequisites.racer_day?.ready ? "text-emerald-700" : "text-amber-700"} />
          </div>
        </div>
      </div>

      {missing.length ? (
        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2">
          <div className="text-[10px] font-bold text-amber-900">未取得・未確認（{missing.length}）</div>
          <ul className="mt-1 space-y-0.5 pl-3 text-[11px] leading-relaxed text-amber-900">
            {missing.slice(0, 6).map((text) => <li key={text} className="list-disc">{text}</li>)}
          </ul>
        </div>
      ) : null}

      <div className="mt-2 flex flex-wrap gap-1.5">
        {sources.map((source) => (
          <Link key={source.path + source.label} to={source.path}
            className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-sky-700 hover:border-sky-300">
            {source.label}<ArrowUpRight className="h-3 w-3" />
          </Link>
        ))}
      </div>

      {Array.isArray(report.revisions) && report.revisions.length > 1 ? (
        <div className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-2 text-[11px] leading-relaxed text-rose-900">
          <div className="text-[10px] font-bold">この日付の版（{report.revisions.length}）</div>
          <ul className="mt-1 space-y-0.5 pl-3">
            {report.revisions.map((item) => (
              <li key={item.report_key} className="list-disc">
                {item.revision > 1 ? `訂正${item.revision}` : "初版"}（{timeText(item.generated_at)}）
                {item.invalid ? ` — 誤り: ${item.invalid_reason || "訂正版あり"}` : " — 現行"}
                {!item.invalid && item.change_reason ? ` — 変更理由: ${item.change_reason}` : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {history.length ? (
        <div className="mt-2 border-t border-slate-100 pt-2 text-[10px] text-slate-500">
          版の履歴: {history.slice(-3).map((entry) => `${timeText(entry.at)} ${entry.reason || ""}${entry.revision > 1 ? `(訂正${entry.revision})` : ""}`).join(" / ")}
          {report.change_reason ? ` / 変更理由: ${report.change_reason}` : ""}
        </div>
      ) : null}
    </section>
  );
}