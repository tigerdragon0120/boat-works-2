import { useEffect, useState } from "react";
import { Database } from "lucide-react";
import { base44 } from "@/api/base44Client";

const STATUS_LABEL = {
  COMPLETE: "補完済み",
  READY: "未補完あり",
  APPLIED: "追記済み",
  APPLIED_PARTIAL: "一部追記",
  PARTIAL: "一部のみ",
  PENDING: "結果待ち",
  CONFLICT: "矛盾あり",
  SKIP: "対象外",
};
const STATUS_STYLE = {
  COMPLETE: "border-emerald-200 bg-emerald-50 text-emerald-700",
  APPLIED: "border-emerald-200 bg-emerald-50 text-emerald-700",
  READY: "border-amber-200 bg-amber-50 text-amber-800",
  APPLIED_PARTIAL: "border-amber-200 bg-amber-50 text-amber-800",
  PARTIAL: "border-amber-200 bg-amber-50 text-amber-800",
  CONFLICT: "border-rose-200 bg-rose-50 text-rose-700",
  PENDING: "border-slate-200 bg-slate-50 text-slate-600",
};
const MISSING_LABELS = [
  ["weather", "気象"], ["exhibition", "展示"], ["race_time", "実走タイム"],
  ["motor", "モーター"], ["course", "進入"], ["st", "ST"], ["winning_method", "決まり手"],
];

const num = (value) => (value == null ? "未取得" : Number(value).toLocaleString("ja-JP"));
const pct = (value) => (value == null ? "—" : `${Number(value).toFixed(1)}%`);
const dateText = (value) => (value ? String(value).replace(/-/g, "/") : "—");
const timeText = (value) => (value
  ? new Date(value).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })
  : "—");

const Metric = ({ label, value, tone = "text-slate-900" }) => (
  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
    <div className="text-[10px] font-semibold text-slate-500">{label}</div>
    <div className={`text-[15px] font-black leading-tight ${tone}`}>{value}</div>
  </div>
);

export default function AiResearchCollectionQuality() {
  const [days, setDays] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const response = await base44.functions.invoke("racerHistoryBackfill", { action: "quality" });
        if (alive) setDays(response?.data?.days || []);
      } catch {
        if (alive) setDays([]);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const latest = days[0] || null;
  if (loading) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex items-center gap-2 text-[13px] font-bold text-slate-700">
          <Database className="h-4 w-4 text-sky-600" />収集品質
        </div>
        <div className="mt-2 h-5 w-40 animate-pulse rounded bg-slate-100" />
      </section>
    );
  }
  if (!latest) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="flex items-center gap-2 text-[13px] font-bold text-slate-900">
          <Database className="h-4 w-4 text-sky-600" />収集品質
        </h2>
        <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
          まだ点検記録がありません。日次補完の初回実行後に、日付ごとの収集状況をここに表示します。
        </p>
      </section>
    );
  }

  const missing = latest.missing_items || {};
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-[13px] font-bold text-slate-900">
          <Database className="h-4 w-4 text-sky-600" />収集品質（選手履歴の自動補完）
        </h2>
        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${STATUS_STYLE[latest.status] || "border-slate-200 bg-slate-50 text-slate-600"}`}>
          {dateText(latest.race_date)}・{STATUS_LABEL[latest.status] || latest.status}
        </span>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
        確定した出走表と結果を艇番で照合し、不足している履歴だけを追記します。既存の履歴は上書きも削除もしません。
        欠損は0で埋めず、予測値でも補いません。最終更新 {timeText(latest.last_run_at)}（定義版 {latest.revision}）。
      </p>

      <div className="mt-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-5">
        <Metric label="期待艇数" value={num(latest.expected_slots)} />
        <Metric label="確定結果の艇" value={num(latest.result_boats)} />
        <Metric label="実履歴(ユニーク)" value={num(latest.history_unique)} />
        <Metric label="未補完" value={num(latest.missing_rows)} tone={latest.missing_rows ? "text-amber-700" : "text-emerald-700"} />
        <Metric label="矛盾(要確認)" value={num(latest.conflicts)} tone={latest.conflicts ? "text-rose-700" : "text-slate-900"} />
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-semibold text-slate-600">カバー率 {pct(latest.coverage_pct)}</span>
        <span className="text-[11px] text-slate-400">／</span>
        <span className="text-[11px] text-slate-600">欠場 {num(latest.absent_rows)}艇</span>
        <span className="text-[11px] text-slate-400">／</span>
        <span className="text-[11px] text-slate-600">照合除外 {num(latest.excluded_slots)}艇</span>
      </div>

      <div className="mt-2 flex flex-wrap gap-1">
        {MISSING_LABELS.map(([key, label]) => {
          const value = missing[key];
          const alert = Number(value) > 0;
          return (
            <span key={key} className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
              alert ? "border-amber-200 bg-amber-50 text-amber-800" : "border-slate-200 bg-slate-50 text-slate-600"}`}>
              {label}欠損 {value == null ? "未取得" : `${Number(value).toLocaleString("ja-JP")}件`}
            </span>
          );
        })}
      </div>

      <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full min-w-[560px] text-left text-[12px]">
          <thead className="bg-slate-50 text-[10px] font-semibold text-slate-500">
            <tr>
              <th className="px-2.5 py-1.5">日付</th>
              <th className="px-2.5 py-1.5 text-right">期待艇</th>
              <th className="px-2.5 py-1.5 text-right">実履歴</th>
              <th className="px-2.5 py-1.5 text-right">未補完</th>
              <th className="px-2.5 py-1.5 text-right">矛盾</th>
              <th className="px-2.5 py-1.5 text-right">カバー率</th>
              <th className="px-2.5 py-1.5">最終更新</th>
            </tr>
          </thead>
          <tbody>
            {days.map((day) => (
              <tr key={day.audit_key} className="border-t border-slate-100">
                <td className="px-2.5 py-1.5 font-semibold text-slate-800">{dateText(day.race_date)}</td>
                <td className="px-2.5 py-1.5 text-right text-slate-600">{num(day.expected_slots)}</td>
                <td className="px-2.5 py-1.5 text-right text-slate-600">{num(day.history_unique)}</td>
                <td className={`px-2.5 py-1.5 text-right font-semibold ${day.missing_rows ? "text-amber-700" : "text-emerald-700"}`}>
                  {num(day.missing_rows)}
                </td>
                <td className={`px-2.5 py-1.5 text-right ${day.conflicts ? "font-semibold text-rose-700" : "text-slate-500"}`}>
                  {num(day.conflicts)}
                </td>
                <td className="px-2.5 py-1.5 text-right text-slate-600">{pct(day.coverage_pct)}</td>
                <td className="px-2.5 py-1.5 text-slate-500">{timeText(day.last_run_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1.5 text-[10px] leading-relaxed text-slate-500">
        矛盾として隔離した艇は自動で書き換えず、要確認として残します。気象・モーターは既存保存データの照合と欠損診断のみで、外部取得は行いません。
      </p>
    </section>
  );
}