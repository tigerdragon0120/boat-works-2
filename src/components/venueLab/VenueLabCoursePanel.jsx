import { count, pct } from "@/lib/venueLabClient";

const Row = ({ row, label }) => (
  <tr className="border-t border-slate-100">
    <td className="px-3 py-2 font-bold text-slate-800">{label}</td>
    <td className="px-3 py-2 text-right text-slate-600">{count(row.runs)}</td>
    <td className="px-3 py-2 text-right font-semibold text-slate-900">{pct(row.first_rate)}</td>
    <td className="px-3 py-2 text-right text-slate-700">{pct(row.second_rate)}</td>
    <td className="px-3 py-2 text-right text-slate-700">{pct(row.third_rate)}</td>
  </tr>
);

function Table({ rows, unit, title, note }) {
  return (
    <div className="min-w-0">
      <div className="text-[12px] font-semibold text-slate-700">{title}</div>
      <div className="mt-1 overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full min-w-[420px] text-left text-[13px]">
          <thead className="bg-slate-50 text-[11px] font-semibold text-slate-500">
            <tr>
              <th className="px-3 py-2">{unit}</th>
              <th className="px-3 py-2 text-right">出走</th>
              <th className="px-3 py-2 text-right">1着率</th>
              <th className="px-3 py-2 text-right">2着率</th>
              <th className="px-3 py-2 text-right">3着率</th>
            </tr>
          </thead>
          <tbody>{rows.map((row) => <Row key={unit + (row.course || row.boat)} row={row} label={`${row.course || row.boat}`} />)}</tbody>
        </table>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-slate-500">{note}</p>
    </div>
  );
}

export default function VenueLabCoursePanel({ stat }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="text-[15px] font-bold text-slate-900">コース別・枠番別の実績</h2>
      <p className="mt-1 text-[12px] text-slate-500">
        実進入コースと枠番は別項目です。割合の分母は各コース・各枠の出走数です。
      </p>
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <Table rows={stat.course || []} unit="実進入コース" title="実進入コース別（1〜6コース）"
          note="着順と実際の進入コースが確認できた艇だけを数えています。" />
        <Table rows={stat.frame || []} unit="枠番" title="枠番別（1〜6号艇）"
          note="枠番どおりの進入とは限りません。進入は左表を参照してください。" />
      </div>
    </section>
  );
}