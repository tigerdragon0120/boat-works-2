import { Wind } from "lucide-react";
import { count, pct } from "@/lib/racerLabClient";

const GroupTable = ({ title, rows, empty }) => (
  <div className="min-w-0">
    <div className="text-[11px] font-bold text-slate-600">{title}</div>
    {rows?.length ? (
      <div className="mt-1 overflow-hidden rounded-xl border border-slate-200">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[280px] text-left text-[12px]">
            <thead className="bg-slate-50 text-[10px] font-semibold text-slate-500">
              <tr>
                <th className="px-2 py-1.5">条件</th>
                <th className="px-2 py-1.5 text-right">母数</th>
                <th className="px-2 py-1.5 text-right">1着</th>
                <th className="px-2 py-1.5 text-right">1着率</th>
                <th className="px-2 py-1.5 text-right">3連対率</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} className="border-t border-slate-100">
                  <td className="px-2 py-1.5 text-slate-800">{row.label}</td>
                  <td className="px-2 py-1.5 text-right text-slate-600">{count(row.runs)}</td>
                  <td className="px-2 py-1.5 text-right text-slate-700">{count(row.wins)}</td>
                  <td className="px-2 py-1.5 text-right font-bold text-slate-900">{pct(row.first_rate)}</td>
                  <td className="px-2 py-1.5 text-right text-slate-700">{pct(row.top3_rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    ) : (
      <p className="mt-1 text-[12px] text-slate-500">{empty}</p>
    )}
  </div>
);

export default function RacerLabConditionPanel({ stat }) {
  const conditions = stat?.conditions || {};
  const excluded = stat?.excluded || {};
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <Wind className="h-4 w-4 text-sky-600" />気象条件別の実績
      </h2>
      <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
        同一レースの RESULT_ACTUAL（結果ページの実測気象）だけを結合しています。気象が未取得の走は分母から除外し、件数を明示します。
      </p>

      <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
        <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-slate-600">気象結合 {count(conditions.joined)}走</span>
        <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-amber-800">気象欠損 {count(conditions.missing)}走</span>
        <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-slate-600">
          除外（欠場{count(excluded.absent)}・失格{count(excluded.disqualified)}・返還{count(excluded.returned)}・着順なし{count(excluded.no_finish)}）
        </span>
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <GroupTable title="風向（公式コードの原値）" rows={conditions.wind || []} empty="風向の記録がありません。" />
        <GroupTable title="風速" rows={conditions.wind_speed || []} empty="風速の記録がありません。" />
        <GroupTable title="波高" rows={conditions.wave || []} empty="波高の記録がありません。" />
        <GroupTable title="水温" rows={conditions.water || []} empty="水温の記録がありません。" />
      </div>

      <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
        風向は公式アイコンコードの原値をそのまま表示しています。向かい風・追い風・横風への変換は、公式の風向定義と各場の水面方向の対応が確認できていないため行いません。
        風速0〜2mを一律に「無風」とは扱っていません。
      </p>
    </section>
  );
}