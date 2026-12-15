import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowRight, FlaskConical } from "lucide-react";
import { CATEGORY_STATUS, REPORT_STATUS, dateText, fetchAiLab, timeText } from "@/lib/aiResearchClient";
import LabHeader from "@/components/lab/LabHeader";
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
  // 保持している読取キャッシュを無視して取り直すためのトークン。
  const [reload, setReload] = useState(0);
  const [params] = useSearchParams();
  const qualityRef = useRef(null);
  const focusQuality = params.get("focus") === "quality";

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const data = await fetchAiLab("index", {}, { force: reload > 0 });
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
  }, [reload]);

  const dates = index?.dates || [];
  const selected = date || index?.latest?.report_date || dates[0]?.report_date || null;

  useEffect(() => {
    if (!selected) return undefined;
    let alive = true;
    setLoadingReport(true);
    (async () => {
      try {
        const data = await fetchAiLab("report", { report_date: selected }, { force: reload > 0 });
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
  }, [selected, reload]);

  // トップの「データ蓄積」から来たときは、収集品質パネルまで移動して読み上げ位置も合わせる。
  useEffect(() => {
    if (!focusQuality || loadingIndex) return;
    const node = qualityRef.current;
    if (!node) return;
    node.scrollIntoView({ behavior: "smooth", block: "start" });
    node.focus({ preventScroll: true });
  }, [focusQuality, loadingIndex]);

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
        <LabHeader
          onRefresh={() => setReload((n) => n + 1)}
          refreshing={loadingReport || loadingIndex}
          eyebrow="競艇を知る。競艇を楽しむ。"
          icon={FlaskConical}
          title="AIデータ研究室"
          description="前日の確定データから、観戦を楽しむための観察事実と条件比較を毎日1回まとめます。舟券の購入指示や収益の保証はしません。"
          notes={["条件比較は探索的な観察です。母数が少ない観察は順位や確度として扱いません。"]}
          chips={[
            { label: "対象日", value: dateText(report?.report_date || selected) },
            { label: "状態", value: REPORT_STATUS[report?.status] || "—" },
            { label: "生成", value: timeText(report?.generated_at) },
            { label: "未取得", value: `${(report?.categories || []).filter((block) => block.status === "UNAVAILABLE" || block.status === "NO_DATA").length}区分` },
          ]}
          links={[{ to: "/lab", label: "24場研究室" }, { to: "/racer-lab", label: "選手研究室" }, { to: "/motor-lab", label: "モーター研究室" }]}
        />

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
                className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-[11px] font-bold text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-40">
                <ArrowLeft className="h-3.5 w-3.5" />前日
              </button>
              <div className="-mx-1 flex flex-1 gap-1 overflow-x-auto px-1">
                {dates.slice(0, 20).map((row) => {
                  const active = row.report_date === selected;
                  return (
                    <button key={row.report_key || row.report_date} type="button" onClick={() => navigate(`/ai-lab/${row.report_date}`)}
                      aria-current={active ? "page" : undefined}
                      className={`inline-flex min-h-[44px] shrink-0 items-center rounded-lg border px-2.5 text-[11px] font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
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
                className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-[11px] font-bold text-slate-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-40">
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

        <div id="quality" ref={qualityRef} tabIndex={-1} className="mt-3 scroll-mt-20 focus-visible:outline-none">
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