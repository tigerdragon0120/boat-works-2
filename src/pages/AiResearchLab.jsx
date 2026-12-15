import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, FlaskConical } from "lucide-react";
import { CATEGORY_STATUS, REPORT_STATUS, dateText, fetchAiLab, timeText } from "@/lib/aiResearchClient";
import AiResearchCategoryTabs from "@/components/aiLab/AiResearchCategoryTabs";
import AiResearchFindingCard from "@/components/aiLab/AiResearchFindingCard";
import AiResearchAccumulation from "@/components/aiLab/AiResearchAccumulation";
import AiResearchMeta from "@/components/aiLab/AiResearchMeta";
import AiResearchCollectionQuality from "@/components/aiLab/AiResearchCollectionQuality";

export default function AiResearchLab() {
  const { date } = useParams();
  const navigate = useNavigate();
  const [index, setIndex] = useState(null);
  const [report, setReport] = useState(null);
  const [loadingIndex, setLoadingIndex] = useState(true);
  const [loadingReport, setLoadingReport] = useState(false);
  const [error, setError] = useState(null);
  const [category, setCategory] = useState("VENUE");

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const data = await fetchAiLab("index");
        if (!alive) return;
        if (!data?.ok) throw new Error(data?.message || "研究レポートを読み取れませんでした");
        setIndex(data);
      } catch (e) {
        if (alive) setError(String(e?.message || e));
      } finally {
        if (alive) setLoadingIndex(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const dates = index?.dates || [];
  const selected = date || index?.latest?.report_date || dates[0]?.report_date || null;

  useEffect(() => {
    if (!selected) return undefined;
    let alive = true;
    setLoadingReport(true);
    (async () => {
      try {
        const data = await fetchAiLab("report", { report_date: selected });
        if (!alive) return;
        setReport(data?.report || null);
        setError(null);
      } catch (e) {
        if (alive) setError(String(e?.message || e));
      } finally {
        if (alive) setLoadingReport(false);
      }
    })();
    return () => { alive = false; };
  }, [selected]);

  const categories = report?.categories || [];
  const activeBlock = useMemo(
    () => categories.find((block) => block.key === category) || categories[0] || null,
    [categories, category],
  );
  const activeKey = activeBlock?.key || category;
  const findings = (report?.findings || []).filter((finding) => finding.category === activeKey);
  const position = dates.findIndex((row) => row.report_date === selected);
  const older = position >= 0 ? dates[position + 1] : null;
  const newer = position > 0 ? dates[position - 1] : null;

  return (
    <div className="min-h-screen bg-white text-slate-800">
      <div className="mx-auto max-w-[1100px] px-3 py-4 sm:px-5 sm:py-6">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <div className="text-[11px] font-bold tracking-widest text-slate-400">BOAT WORKS 2</div>
            <h1 className="flex items-center gap-2 text-[22px] font-black leading-tight text-slate-900">
              <FlaskConical className="h-5 w-5 text-sky-600" />AIデータ研究室
            </h1>
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
              前日の確定データから、観戦を楽しむための観察事実と条件比較を毎日1回まとめます。舟券の購入指示や収益の保証はしません。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Link to="/lab" className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:border-sky-300">24場研究室</Link>
            <Link to="/racer-lab" className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:border-sky-300">選手研究室</Link>
            <Link to="/motor-lab" className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:border-sky-300">モーター研究室</Link>
          </div>
        </div>

        {loadingIndex ? (
          <div className="flex items-center justify-center py-16">
            <div className="h-7 w-7 animate-spin rounded-full border-4 border-slate-200 border-t-sky-600" />
          </div>
        ) : error && !report ? (
          <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-6 text-center text-[13px] font-semibold text-rose-800">{error}</div>
        ) : !dates.length ? (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-8 text-center">
            <div className="text-[13px] font-bold text-slate-800">まだ研究レポートがありません</div>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
              日次更新の完了後に、前日分のレポートが1日1回作成されます。母数が揃わない日はデータ蓄積の件数だけを表示します。
            </p>
          </div>
        ) : (
          <>
            <div className="mt-3 flex items-center gap-1.5">
              <button type="button" disabled={!older} onClick={() => older && navigate(`/ai-lab/${older.report_date}`)}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2 text-[11px] font-bold text-slate-600 disabled:opacity-40">
                <ArrowLeft className="h-3.5 w-3.5" />前日
              </button>
              <div className="-mx-1 flex flex-1 gap-1 overflow-x-auto px-1">
                {dates.slice(0, 20).map((row) => {
                  const active = row.report_date === selected;
                  return (
                    <button key={row.report_key || row.report_date} type="button" onClick={() => navigate(`/ai-lab/${row.report_date}`)}
                      className={`shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-bold ${
                        active ? "border-sky-600 bg-sky-600 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-sky-300"}`}>
                      {dateText(row.report_date)}
                      <span className={`ml-1 text-[9px] ${active ? "text-sky-100" : row.status === "COMPLETE" ? "text-emerald-600" : "text-amber-600"}`}>
                        {REPORT_STATUS[row.status] || row.status}
                      </span>
                    </button>
                  );
                })}
              </div>
              <button type="button" disabled={!newer} onClick={() => newer && navigate(`/ai-lab/${newer.report_date}`)}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2 text-[11px] font-bold text-slate-600 disabled:opacity-40">
                翌日<ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {loadingReport && !report ? (
              <div className="flex items-center justify-center py-14">
                <div className="h-7 w-7 animate-spin rounded-full border-4 border-slate-200 border-t-sky-600" />
              </div>
            ) : !report ? (
              <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-center text-[12px] text-slate-600">
                この日のレポートはまだありません。
              </div>
            ) : (
              <>
                <div className="mt-3 rounded-xl border border-slate-200 bg-gradient-to-br from-white to-sky-50/60 p-3">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-[15px] font-black text-slate-900">{dateText(report.report_date)}</span>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                      report.status === "COMPLETE" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-amber-200 bg-amber-50 text-amber-800"}`}>
                      {REPORT_STATUS[report.status] || report.status}
                    </span>
                    <span className="text-[10px] text-slate-500">定義版 {report.definition_version}{report.revision > 1 ? `・訂正${report.revision}` : ""}</span>
                    <span className="text-[10px] text-slate-500">生成 {timeText(report.generated_at)}</span>
                  </div>
                  <ul className="mt-1.5 space-y-0.5 text-[12px] leading-relaxed text-slate-700">
                    {(report.summary_lines || []).slice(0, 4).map((line) => <li key={line}>{line}</li>)}
                  </ul>
                </div>

                <div className="mt-3">
                  <AiResearchCategoryTabs categories={categories} value={activeKey} onChange={setCategory} />
                </div>

                <div className="mt-2 space-y-2">
                  {activeKey === "ACCUMULATION" ? (
                    <AiResearchAccumulation accumulation={report.accumulation} />
                  ) : findings.length ? (
                    findings.map((finding) => <AiResearchFindingCard key={finding.finding_key} finding={finding} />)
                  ) : (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-center">
                      <div className="text-[13px] font-bold text-slate-800">
                        {activeBlock ? (CATEGORY_STATUS[activeBlock.status] || activeBlock.status) : "データなし"}
                      </div>
                      <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
                        {activeBlock?.note || "この観点で比較できる母数が揃っていません。"}
                      </p>
                      {activeBlock?.status === "INSUFFICIENT" ? (
                        <p className="mt-1 text-[11px] text-slate-500">
                          母数（双方10件以上）が揃うまでは、データ蓄積の件数と実測の節間成績だけを表示します。
                        </p>
                      ) : null}
                    </div>
                  )}
                </div>

                <div className="mt-3">
                  <AiResearchMeta report={report} />
                </div>
              </>
            )}
          </>
        )}

        <div className="mt-3">
          <AiResearchCollectionQuality />
        </div>

        <p className="mt-4 text-center text-[10px] leading-relaxed text-slate-500">
          条件比較は探索的な観察です。多重比較・交絡・気象補正の未実施を各カードに明記しています。
          母数が少ない観察は順位や確度として扱いません。
        </p>
      </div>
    </div>
  );
}