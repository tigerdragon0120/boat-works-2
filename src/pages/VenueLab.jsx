import { useState } from "react";
import { BookOpen } from "lucide-react";
import VenueLabCard from "@/components/venueLab/VenueLabCard";
import LabHeader from "@/components/lab/LabHeader";
import { count, dateText, timeText, useVenueLab } from "@/lib/venueLabClient";

const FILTERS = [
  { key: "all", label: "すべて" },
  { key: "live", label: "本日開催" },
  { key: "data", label: "データあり" },
];

export default function VenueLab() {
  const [filter, setFilter] = useState("all");
  const { data, loading, error, refresh } = useVenueLab({ mode: "index" });
  const venues = (data?.venues || []).filter((venue) => {
    if (filter === "live") return venue.today?.races > 0;
    if (filter === "data") return venue.data_status === "READY";
    return true;
  });
  const summary = data?.summary || {};

  return (
    <div className="min-h-screen bg-white">
      <div className="mx-auto max-w-[1100px] px-3 py-4 sm:px-5 sm:py-6">
        <LabHeader
          onRefresh={refresh}
          refreshing={loading}
          eyebrow="競艇を知る。競艇を楽しむ。"
          icon={BookOpen}
          title="24場研究室"
          description="24場すべての水面を、確定結果の実データで読み解く観戦のための百科事典です。予想や買い目とは独立しています。"
          notes={["割合には必ず母数（n）を添えています。データが無い場は0%ではなく「未蓄積」として表示します。"]}
          chips={[
            { label: "掲載場", value: `${count(summary.venues)}場` },
            { label: "データあり", value: `${count(summary.with_data)}場` },
            { label: "本日開催", value: `${count(summary.running_today)}場` },
            { label: "蓄積レース", value: `${count(summary.races)}R` },
            { label: "集計期間", value: `${dateText(summary.period_from)}〜${dateText(summary.period_to)}` },
            { label: "最終更新", value: timeText(summary.built_at) },
          ]}
          links={[{ to: "/racer-lab", label: "選手研究室" }, { to: "/motor-lab", label: "モーター研究室" }, { to: "/ai-lab", label: "AIデータ研究室" }]}
        />

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label="表示する場の絞り込み" className="flex flex-wrap gap-1.5">
            {FILTERS.map((item) => (
              <button key={item.key} onClick={() => setFilter(item.key)} aria-pressed={filter === item.key}
                className={`inline-flex min-h-[44px] items-center rounded-full border px-3.5 text-[12px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                  filter === item.key ? "border-sky-600 bg-sky-600 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-sky-300"
                }`}>
                {item.label}
              </button>
            ))}
          </div>
          <div className="text-[11px] text-slate-500">{venues.length}場を表示</div>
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