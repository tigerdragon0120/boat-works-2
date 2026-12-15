import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { FlaskConical, ArrowRight } from "lucide-react";
import { REPORT_STATUS, dateText, fetchAiLab } from "@/lib/aiResearchClient";

// トップ画面の小さなカード。予想画面を圧迫しないよう1枚・3行までにする。
export default function AiResearchTodayCard() {
  const [report, setReport] = useState(null);
  const [state, setState] = useState("loading");

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const data = await fetchAiLab("card");
        if (!alive) return;
        setReport(data?.report || null);
        setState(data?.available ? "ready" : "empty");
      } catch {
        if (alive) setState("error");
      }
    })();
    return () => { alive = false; };
  }, []);

  if (state === "loading") return null;

  return (
    <Link to="/ai-lab" className="block rounded-xl border border-sky-200 bg-white px-3 py-2 transition hover:border-sky-400">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-black text-sky-800">
          <FlaskConical className="h-3.5 w-3.5" />今日のAI研究レポート
        </span>
        <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-sky-700">
          開く<ArrowRight className="h-3 w-3" />
        </span>
      </div>
      {state === "ready" && report ? (
        <>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-500">
            <span className="font-bold text-slate-700">{dateText(report.report_date)}</span>
            <span className={report.status === "COMPLETE" ? "text-emerald-700" : "text-amber-700"}>
              {REPORT_STATUS[report.status] || report.status}
            </span>
            <span>発見{report.stats?.findings ?? (report.categories || []).reduce((sum, block) => sum + (block.findings || 0), 0)}件</span>
          </div>
          <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-slate-700">
            {(report.summary_lines || [])[0] || "前日の確定データから観察した内容をまとめています。"}
          </p>
        </>
      ) : (
        <p className="mt-0.5 text-[11px] leading-snug text-slate-600">
          {state === "empty" ? "まだ研究レポートがありません。日次更新のあとに作成されます。" : "研究レポートを読み込めませんでした。"}
        </p>
      )}
    </Link>
  );
}