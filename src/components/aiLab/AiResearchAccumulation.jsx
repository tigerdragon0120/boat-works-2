import { Database } from "lucide-react";
import { countText, timeText } from "@/lib/aiResearchClient";

const Row = ({ line }) => (
  <div className="flex items-baseline justify-between gap-2 border-t border-slate-100 px-3 py-1.5 text-[12px]">
    <span className="text-slate-600">{line.label}</span>
    <span className="text-right">
      <span className={`font-bold ${line.value == null ? "text-amber-700" : "text-slate-900"}`}>
        {line.value == null ? "未取得" : `${line.value}${line.unit}`}
      </span>
      {line.value != null && line.text.includes("（") ? (
        <span className="ml-1 text-[10px] text-slate-400">{line.text.slice(line.text.indexOf("（"))}</span>
      ) : null}
    </span>
  </div>
);

export default function AiResearchAccumulation({ accumulation }) {
  const a = accumulation || {};
  const lines = a.lines || [];
  const updates = a.lab_updates || {};
  return (
    <section className="rounded-xl border border-slate-200 bg-white">
      <div className="flex items-center gap-2 border-b border-slate-100 px-3 py-2">
        <Database className="h-4 w-4 text-sky-600" />
        <h2 className="text-[13px] font-bold text-slate-900">前日に蓄積された実測</h2>
      </div>
      <div>
        {lines.map((line) => <Row key={line.label} line={line} />)}
      </div>
      {a.coverage_note ? (
        <p className="border-t border-amber-100 bg-amber-50 px-3 py-1.5 text-[11px] leading-relaxed text-amber-900">{a.coverage_note}</p>
      ) : null}
      <div className="grid gap-1 border-t border-slate-100 px-3 py-2 text-[11px] text-slate-500 sm:grid-cols-2">
        <div>24場研究室の更新 {timeText(updates.venue_lab_built_at)}</div>
        <div>選手研究室の更新 {timeText(updates.racer_lab_built_at)}（対象日まで {updates.racer_lab_last_date || "未取得"}）</div>
        <div>モーター研究室の更新 {timeText(updates.motor_meet_built_at)}</div>
        <div>日別集計の適用 {timeText(updates.racer_day_applied_at)}</div>
      </div>
      <p className="border-t border-slate-100 px-3 py-1.5 text-[10px] leading-relaxed text-slate-500">
        件数は保存済みデータの実測です。取得できなかった項目は0ではなく「未取得」と表示し、対象範囲を各行に併記しています。
        蓄積件数は{countText(a.races_unique_keys)}R（レースキー重複を除く）。
      </p>
    </section>
  );
}