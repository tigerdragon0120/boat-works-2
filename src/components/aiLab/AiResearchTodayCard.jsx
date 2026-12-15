import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, FlaskConical } from "lucide-react";
import { REPORT_STATUS, dateText, fetchAiLabCard, timeText } from "@/lib/aiResearchClient";

// トップ画面の小さなカード。対象日・状態(完全版/部分版)・生成日時・未取得を明示し、
// 取得できないときもレース一覧を巻き添えにしない(このカードの中だけで完結する)。
export default function AiResearchTodayCard() {
  const [state, setState] = useState({ status: "loading", report: null });

  useEffect(() => {
    let alive = true;
    fetchAiLabCard()
      .then((data) => {
        if (alive) setState({ status: data?.available ? "ready" : "empty", report: data?.report || null });
      })
      .catch(() => {
        if (alive) setState({ status: "error", report: null });
      });
    return () => { alive = false; };
  }, []);

  if (state.status === "loading") return null;

  const report = state.report;
  const unavailable = report
    ? (report.categories || []).filter((block) => block.status === "UNAVAILABLE" || block.status === "NO_DATA")
    : [];

  return (
    <Link
      to="/ai-lab"
      className="block rounded-xl border border-sky-200 bg-white px-3 py-2 transition hover:border-sky-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-black text-sky-800">
          <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />今日のAI研究
        </span>
        <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-sky-700">
          AIデータ研究室<ArrowRight className="h-3 w-3" aria-hidden="true" />
        </span>
      </div>

      {state.status === "ready" && report ? (
        <>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-500">
            <span className="font-bold text-slate-700">対象日 {dateText(report.report_date)}</span>
            <span className={`rounded-full border px-1.5 py-px font-bold ${
              report.status === "COMPLETE" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-amber-200 bg-amber-50 text-amber-800"}`}>
              {REPORT_STATUS[report.status] || report.status}
            </span>
            <span>生成 {timeText(report.generated_at)}</span>
            {report.revision > 1 ? <span>訂正{report.revision}</span> : null}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px]">
            <span className="text-slate-500">発見{report.stats?.findings ?? (report.categories || []).reduce((sum, block) => sum + (block.findings || 0), 0)}件</span>
            <span className={unavailable.length ? "font-semibold text-amber-700" : "text-slate-500"}>
              未取得 {unavailable.length ? `${unavailable.length}区分（${unavailable.map((block) => block.label || block.key).join("・")}）` : "なし"}
            </span>
            {report.missing ? <span className="text-slate-500">欠損項目{report.missing}件</span> : null}
          </div>
          <p className="mt-0.5 line-clamp-1 text-[11px] leading-snug text-slate-700">
            {(report.summary_lines || [])[0] || "前日の確定データから観察した内容をまとめています。"}
          </p>
        </>
      ) : (
        <p className="mt-0.5 text-[11px] leading-snug text-slate-600">
          {state.status === "empty"
            ? "まだ研究レポートがありません。日次更新のあとに作成されます。"
            : "研究レポートを読み取れませんでした。レース一覧はこのまま利用できます。"}
        </p>
      )}
    </Link>
  );
}