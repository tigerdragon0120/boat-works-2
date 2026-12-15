import { MapPin } from "lucide-react";
import { count, num, pct } from "@/lib/racerLabClient";

export default function RacerLabVenuePanel({ stat }) {
  const venues = stat?.by_venue || [];
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <MapPin className="h-4 w-4 text-sky-600" />全24場の実測成績
      </h2>
      <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
        確定着順から数えた場別の実測値です。公式の当地勝率・全国勝率とは別集計で、勝率（公式の得点定義）は算出しません。
      </p>

      {venues.length ? (
        <>
          <div className="mt-2 overflow-hidden rounded-xl border border-slate-200">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] text-left text-[12px]">
                <thead className="bg-slate-50 text-[11px] font-semibold text-slate-500">
                  <tr>
                    <th className="px-3 py-2">場</th>
                    <th className="px-2 py-2 text-right">出走</th>
                    <th className="px-2 py-2 text-right">1着</th>
                    <th className="px-2 py-2 text-right">1着率</th>
                    <th className="px-2 py-2 text-right">2連対率</th>
                    <th className="px-2 py-2 text-right">3連対率</th>
                    <th className="px-3 py-2 text-right">平均ST</th>
                  </tr>
                </thead>
                <tbody>
                  {venues.map((row) => (
                    <tr key={row.venue_code} className="border-t border-slate-100">
                      <td className="whitespace-nowrap px-3 py-1.5 text-slate-800">
                        <span className="mr-1 font-mono text-[10px] text-slate-400">{row.venue_code}</span>{row.venue_name}
                      </td>
                      <td className="px-2 py-1.5 text-right text-slate-600">{count(row.runs)}</td>
                      <td className="px-2 py-1.5 text-right font-semibold text-slate-900">{count(row.wins)}</td>
                      <td className="px-2 py-1.5 text-right font-bold text-slate-900">{pct(row.first_rate)}</td>
                      <td className="px-2 py-1.5 text-right text-slate-700">{pct(row.top2_rate)}</td>
                      <td className="px-2 py-1.5 text-right text-slate-700">{pct(row.top3_rate)}</td>
                      <td className="px-3 py-1.5 text-right font-mono text-slate-700">{num(row.avg_st, 3)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
            24場のうち{count(venues.length)}場で出走実績があります。記載の無い場は実測0走（—）です。平均STはST記録のある走のみの平均で、件数は各場の出走数に含まれます。
          </p>
        </>
      ) : (
        <p className="mt-3 text-[13px] text-slate-500">場別の実測データがまだありません（参照表が未集計です）。</p>
      )}
    </section>
  );
}