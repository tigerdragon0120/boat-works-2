import { Link } from "react-router-dom";
import { Gauge } from "lucide-react";
import { count, dateText, num } from "@/lib/motorLabClient";

export default function MotorLabCard({ venue }) {
  const meet = venue.meet;
  const status = !meet || !meet.valid_finishes
    ? { label: "データなし", cls: "border-slate-200 bg-white text-slate-500" }
    : meet.includes_today
      ? { label: "開催中", cls: "border-rose-200 bg-rose-50 text-rose-600" }
      : { label: "確定データあり", cls: "border-emerald-200 bg-emerald-50 text-emerald-700" };

  return (
    <Link to={`/motor-lab/${venue.venue_code}?from=/motor-lab`}
      className="block rounded-2xl border border-slate-200 bg-white p-3 transition-colors hover:border-sky-300 hover:bg-sky-50/40">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-mono text-[11px] text-slate-400">#{venue.venue_code}</div>
          <div className="truncate text-[15px] font-black text-slate-900">{venue.venue_name}</div>
        </div>
        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${status.cls}`}>{status.label}</span>
      </div>

      {meet ? (
        <>
          <div className="mt-1.5 truncate text-[11px] text-slate-500">{meet.series_name || "開催名未取得"}</div>
          <div className="mt-0.5 text-[10px] text-slate-400">
            {dateText(meet.meet_start)}〜{meet.race_dates?.length ? dateText(meet.race_dates[meet.race_dates.length - 1]) : "—"}
          </div>
          <div className="mt-2 grid grid-cols-3 gap-1 text-center">
            <div className="rounded-lg bg-slate-50 py-1">
              <div className="text-[9px] text-slate-500">モーター</div>
              <div className="text-[12px] font-bold text-slate-900">{count(meet.motor_count)}</div>
            </div>
            <div className="rounded-lg bg-slate-50 py-1">
              <div className="text-[9px] text-slate-500">着順確定</div>
              <div className="text-[12px] font-bold text-slate-900">{count(meet.valid_finishes)}</div>
            </div>
            <div className="rounded-lg bg-slate-50 py-1">
              <div className="text-[9px] text-slate-500">気象実測</div>
              <div className="text-[12px] font-bold text-slate-900">{count(meet.wind_measured)}</div>
            </div>
          </div>
        </>
      ) : (
        <div className="mt-2 flex items-center gap-1.5 rounded-lg bg-slate-50 px-2 py-2 text-[11px] text-slate-500">
          <Gauge className="h-3.5 w-3.5" />この場の開催データはまだ集計されていません
        </div>
      )}
    </Link>
  );
}