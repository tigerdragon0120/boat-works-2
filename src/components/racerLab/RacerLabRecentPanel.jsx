import { TrendingUp } from "lucide-react";
import { count, dateText, num, pct } from "@/lib/racerLabClient";

const WindowCard = ({ window: item }) => (
  <div className="rounded-xl border border-slate-200 px-3 py-2">
    <div className="text-[11px] font-bold text-slate-600">{item.label}</div>
    <div className="mt-1 flex items-baseline gap-1.5">
      <span className="text-[18px] font-black text-slate-900">{pct(item.first_rate)}</span>
      <span className="text-[10px] text-slate-500">1着率</span>
    </div>
    <div className="mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px] text-slate-600">
      <span>出走 {count(item.runs)}</span>
      <span>1着 {count(item.wins)}</span>
      <span>3連対 {pct(item.top3_rate)}</span>
      <span>平均ST {num(item.avg_st, 3)}</span>
    </div>
    <div className="mt-1 text-[10px] text-slate-400">
      {dateText(item.period_from)}〜{dateText(item.period_to)}{item.excluded ? `・除外${count(item.excluded)}走` : ""}
    </div>
  </div>
);

export default function RacerLabRecentPanel({ recent }) {
  const rows = recent?.rows || [];
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <TrendingUp className="h-4 w-4 text-sky-600" />直近の時系列成績
      </h2>
      <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
        保存済みの着順行から、直近10走・30走・90走を数え直したものです。欠場・失格・返還は着順率の分母から外しています。
      </p>

      {recent?.d10?.runs || recent?.d90?.runs ? (
        <>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            <WindowCard window={recent.d10} />
            <WindowCard window={recent.d30} />
            <WindowCard window={recent.d90} />
          </div>

          <div className="mt-3 overflow-hidden rounded-xl border border-slate-200">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] text-left text-[12px]">
                <thead className="bg-slate-50 text-[10px] font-semibold text-slate-500">
                  <tr>
                    <th className="px-2 py-1.5">日付</th>
                    <th className="px-2 py-1.5">場</th>
                    <th className="px-2 py-1.5 text-right">R</th>
                    <th className="px-2 py-1.5 text-right">枠</th>
                    <th className="px-2 py-1.5 text-right">進入</th>
                    <th className="px-2 py-1.5 text-right">着順</th>
                    <th className="px-2 py-1.5 text-right">ST</th>
                    <th className="px-2 py-1.5">決まり手</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => (
                    <tr key={`${row.race_date}-${row.venue_code}-${row.race_number}-${index}`} className="border-t border-slate-100">
                      <td className="whitespace-nowrap px-2 py-1.5 text-slate-600">{dateText(row.race_date)}</td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-slate-800">{row.venue_name || row.venue_code}</td>
                      <td className="px-2 py-1.5 text-right text-slate-600">{row.race_number ?? "—"}</td>
                      <td className="px-2 py-1.5 text-right text-slate-600">{row.boat_number ?? "—"}</td>
                      <td className="px-2 py-1.5 text-right text-slate-600">{row.course ?? "—"}</td>
                      <td className="px-2 py-1.5 text-right font-bold text-slate-900">
                        {row.excluded ? <span className="text-[11px] font-semibold text-rose-600">{row.excluded === "ABSENT" ? "欠場" : "失格"}</span> : (row.finish ?? "—")}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono text-slate-700">{row.st != null ? row.st.toFixed(2) : "—"}</td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-slate-600">{row.winning_method || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-500">直近30走までを表示しています。着順・STは保存済みの確定値のみで、未確定の走は表示しません。</p>
        </>
      ) : (
        <p className="mt-3 text-[13px] text-slate-500">直近の着順データがありません。</p>
      )}
    </section>
  );
}