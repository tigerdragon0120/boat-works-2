import { useState } from "react";
import { BookOpen } from "lucide-react";
import VenueLabCard from "@/components/venueLab/VenueLabCard";
import { count, dateText, timeText, useVenueLab } from "@/lib/venueLabClient";

const FILTERS = [
  { key: "all", label: "すべて" },
  { key: "live", label: "本日開催" },
  { key: "data", label: "データあり" },
];

export default function VenueLab() {
  const [filter, setFilter] = useState("all");
  const { data, loading, error } = useVenueLab({ mode: "index" });
  const venues = (data?.venues || []).filter((venue) => {
    if (filter === "live") return venue.today?.races > 0;
    if (filter === "data") return venue.data_status === "READY";
    return true;
  });
  const summary = data?.summary || {};

  return (
    <div className="min-h-screen bg-white">
      <div className="mx-auto max-w-[1100px] px-3 py-4 sm:px-5 sm:py-6">
        <header className="rounded-2xl border border-slate-200 bg-gradient-to-br from-white to-sky-50/60 p-4 sm:p-6">
          <div className="flex items-center gap-2 text-[11px] font-bold tracking-widest text-sky-600">
            <BookOpen className="h-4 w-4" />24場研究室
          </div>
          <h1 className="mt-1 text-[22px] font-black leading-tight text-slate-900 sm:text-[26px]">競艇を知る。競艇を楽しむ。</h1>
          <p className="mt-1 text-[13px] leading-relaxed text-slate-600">
            24場すべての水面を、確定結果の実データで読み解く観戦のための百科事典です。予想や買い目とは独立しています。
          </p>
          <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
            割合には必ず母数（n）を添えています。データが無い場は0%ではなく「未蓄積」として表示します。
          </p>
        </header>

        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {[
            { label: "掲載場", value: `${count(summary.venues)}場` },
            { label: "データあり", value: `${count(summary.with_data)}場` },
            { label: "本日開催", value: `${count(summary.running_today)}場` },
            { label: "蓄積レース", value: `${count(summary.races)}R` },
            { label: "集計期間", value: `${dateText(summary.period_from)}〜${dateText(summary.period_to)}` },
          ].map((item) => (
            <div key={item.label} className="rounded-xl border border-slate-200 bg-white px-3 py-2">
              <div className="text-[10px] font-semibold text-slate-500">{item.label}</div>
              <div className="mt-0.5 truncate text-[13px] font-bold text-slate-900">{item.value}</div>
            </div>
          ))}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-1.5">
            {FILTERS.map((item) => (
              <button key={item.key} onClick={() => setFilter(item.key)}
                className={`rounded-full border px-3 py-1.5 text-[12px] font-semibold transition ${
                  filter === item.key ? "border-sky-600 bg-sky-600 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-sky-300"
                }`}>
                {item.label}
              </button>
            ))}
          </div>
          <div className="text-[11px] text-slate-500">最終更新 {timeText(summary.built_at)}</div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="h-7 w-7 animate-spin rounded-full border-4 border-slate-200 border-t-sky-600" />
          </div>
        ) : error ? (
          <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-6 text-center">
            <p className="text-[13px] font-semibold text-rose-800">{error}</p>
            <button onClick={() => window.location.reload()} className="mt-2 rounded-lg bg-white px-3 py-1.5 text-[12px] font-bold text-rose-700 border border-rose-200">
              再読込
            </button>
          </div>
        ) : venues.length ? (
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {venues.map((venue) => <VenueLabCard key={venue.venue_code} venue={venue} />)}
          </div>
        ) : (
          <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-8 text-center text-[13px] text-slate-600">
            条件に合う場がありません。
          </div>
        )}

        <p className="mt-4 text-[11px] leading-relaxed text-slate-500">
          集計は確定結果と実測気象のみ。予測値・合成オッズ・管理用データは表示しません。集計時点を過ぎた内容は更新後に反映されます。
        </p>
      </div>
    </div>
  );
}