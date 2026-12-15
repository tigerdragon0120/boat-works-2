import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { count, dateText, pct } from "@/lib/venueLabClient";

export default function VenueLabCard({ venue }) {
  const running = venue.today?.races > 0;
  const hasData = venue.data_status === "READY";
  return (
    <Link
      to={`/lab/${venue.venue_code}`}
      className="group flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-sky-300 hover:shadow-md"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold tracking-widest text-slate-400">#{venue.venue_code}</div>
          <div className="truncate text-[17px] font-bold text-slate-900">{venue.venue_name}</div>
        </div>
        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-bold ${
          running ? "border-rose-200 bg-rose-50 text-rose-600" : "border-slate-200 bg-slate-50 text-slate-500"
        }`}>
          {running ? `開催中 本日${venue.today.races}R` : "非開催"}
        </span>
      </div>

      {hasData ? (
        <div className="grid grid-cols-2 gap-2 text-[13px]">
          <div>
            <div className="text-[11px] text-slate-500">1コース1着率</div>
            <div className="font-bold text-slate-900">{pct(venue.head1_rate)}</div>
            <div className="text-[10px] text-slate-400">n={count(venue.head1_runs)}</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">万舟率（1万円以上）</div>
            <div className="font-bold text-slate-900">{pct(venue.manzou_rate)}</div>
            <div className="text-[10px] text-slate-400">n={count(venue.payout_races)}</div>
          </div>
        </div>
      ) : (
        <div className="rounded-xl bg-slate-50 px-3 py-2 text-[12px] text-slate-500">
          確定結果の蓄積なし（0%表示はしません）
        </div>
      )}

      <div className="mt-auto flex items-end justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] text-slate-500">
        <div>
          <div>蓄積 {count(venue.samples?.races)}R</div>
          <div>最終更新 {dateText(venue.samples?.last_date)}</div>
        </div>
        <span className="inline-flex items-center gap-0.5 font-semibold text-sky-600 group-hover:text-sky-700">
          場別詳細<ChevronRight className="h-3.5 w-3.5" />
        </span>
      </div>
    </Link>
  );
}