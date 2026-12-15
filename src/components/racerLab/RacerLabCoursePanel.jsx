import { Route } from "lucide-react";
import { count, num, pct } from "@/lib/racerLabClient";

const Table = ({ title, head, rows }) => (
  <div className="min-w-0">
    <div className="text-[11px] font-bold text-slate-600">{title}</div>
    <div className="mt-1 overflow-hidden rounded-xl border border-slate-200">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[300px] text-left text-[12px]">
          <thead className="bg-slate-50 text-[10px] font-semibold text-slate-500">
            <tr>
              <th className="px-2 py-1.5">{head}</th>
              <th className="px-2 py-1.5 text-right">出走</th>
              <th className="px-2 py-1.5 text-right">1着</th>
              <th className="px-2 py-1.5 text-right">1着率</th>
              <th className="px-2 py-1.5 text-right">3連対率</th>
              <th className="px-2 py-1.5 text-right">ST</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-t border-slate-100">
                <td className="whitespace-nowrap px-2 py-1.5 font-semibold text-slate-800">{row.label}</td>
                <td className="px-2 py-1.5 text-right text-slate-600">{row.runs ? count(row.runs) : "—"}</td>
                <td className="px-2 py-1.5 text-right text-slate-700">{row.runs ? count(row.wins) : "—"}</td>
                <td className="px-2 py-1.5 text-right font-bold text-slate-900">{pct(row.first_rate)}</td>
                <td className="px-2 py-1.5 text-right text-slate-700">{pct(row.top3_rate)}</td>
                <td className="px-2 py-1.5 text-right font-mono text-slate-700">{num(row.avg_st, 3)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  </div>
);

export default function RacerLabCoursePanel({ stat }) {
  const courses = (stat?.by_course || []).map((row) => ({ ...row, label: `${row.course}コース` }));
  const frames = (stat?.by_frame || []).map((row) => ({ ...row, label: `${row.boat}枠` }));
  const methods = stat?.methods?.items || [];
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <Route className="h-4 w-4 text-sky-600" />進入コース別・枠番別・決まり手
      </h2>
      <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
        実際の進入コースと枠番は別項目です（片方が未記録の走を他方へ読み替えません）。決まり手の割合は「勝利数」を分母にしています。
      </p>

      <div className="mt-2 grid gap-3 lg:grid-cols-2">
        <Table title="進入コース別（実進入）" head="進入" rows={courses} />
        <Table title="枠番別（艇番）" head="枠" rows={frames} />
      </div>

      <div className="mt-3 rounded-xl border border-slate-200">
        <div className="bg-slate-50 px-3 py-1.5 text-[11px] font-bold text-slate-500">
          決まり手（分母＝勝利 {count(stat?.methods?.wins)}件）
        </div>
        {methods.length ? (
          <ul className="divide-y divide-slate-100">
            {methods.map((row) => (
              <li key={row.key} className="flex items-center justify-between gap-2 px-3 py-1.5 text-[12px]">
                <span className="font-semibold text-slate-800">{row.label}</span>
                <span className="flex items-center gap-3">
                  <span className="text-slate-600">{count(row.count)}件</span>
                  <span className="w-14 text-right font-bold text-slate-900">{pct(row.share)}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-3 py-2 text-[12px] text-slate-500">決まり手の記録がありません。</p>
        )}
      </div>
      <p className="mt-1.5 text-[11px] text-slate-500">
        決まり手が未記録の勝利は「不明」として数えています。着順が確定していない走（欠場・失格・返還）は、いずれの表の分母にも含めていません。
      </p>
    </section>
  );
}