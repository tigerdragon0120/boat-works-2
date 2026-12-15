import { count, pct, yen } from "@/lib/venueLabClient";

export default function VenueLabPayoutPanel({ stat }) {
  const payouts = stat.payouts || {};
  const overall = stat.overall || {};
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="text-[15px] font-bold text-slate-900">決まり手と三連単配当</h2>
      <p className="mt-1 text-[12px] text-slate-500">確定した三連単の結果だけを集計しています（予想値は含みません）。</p>

      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <div>
          <div className="text-[12px] font-semibold text-slate-700">決まり手</div>
          {stat.methods?.length ? (
            <div className="mt-2 space-y-1.5">
              {stat.methods.map((method) => (
                <div key={method.key} className="flex items-center gap-2">
                  <span className="w-20 shrink-0 text-[12px] text-slate-600">{method.label}</span>
                  <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-100">
                    <span className="block h-full rounded-full bg-sky-500" style={{ width: `${Math.min(100, Number(method.share) || 0)}%` }} />
                  </span>
                  <span className="w-14 shrink-0 text-right text-[12px] font-semibold text-slate-800">{pct(method.share)}</span>
                  <span className="w-12 shrink-0 text-right text-[10px] text-slate-400">n={count(method.races)}</span>
                </div>
              ))}
              <p className="pt-1 text-[11px] text-slate-500">
                分母=決まり手が確認できたレース。未確認は「不明」として集計から除外しています。
              </p>
            </div>
          ) : (
            <p className="mt-2 text-[12px] text-slate-500">決まり手の記録がありません。</p>
          )}
        </div>

        <div>
          <div className="text-[12px] font-semibold text-slate-700">三連単配当の分布</div>
          <div className="mt-1 overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[420px] text-left text-[13px]">
              <thead className="bg-slate-50 text-[11px] font-semibold text-slate-500">
                <tr>
                  <th className="px-3 py-2">配当帯</th>
                  <th className="px-3 py-2 text-right">件数</th>
                  <th className="px-3 py-2 text-right">割合</th>
                </tr>
              </thead>
              <tbody>
                {(payouts.bands || []).map((band) => (
                  <tr key={band.key} className="border-t border-slate-100">
                    <td className="px-3 py-2 text-slate-700">{band.label}</td>
                    <td className="px-3 py-2 text-right text-slate-600">{count(band.races)}</td>
                    <td className="px-3 py-2 text-right font-semibold text-slate-900">{pct(band.share)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 grid grid-cols-3 gap-2 text-[12px]">
            <div className="rounded-xl bg-slate-50 px-3 py-2">
              <div className="text-[10px] text-slate-500">万舟率</div>
              <div className="font-bold text-slate-900">{pct(payouts.manzou_rate)}</div>
              <div className="text-[10px] text-slate-400">n={count(payouts.races)}</div>
            </div>
            <div className="rounded-xl bg-slate-50 px-3 py-2">
              <div className="text-[10px] text-slate-500">平均配当</div>
              <div className="font-bold text-slate-900">{yen(payouts.avg)}</div>
              <div className="text-[10px] text-slate-400">n={count(payouts.races)}</div>
            </div>
            <div className="rounded-xl bg-sky-50 px-3 py-2">
              <div className="text-[10px] text-sky-700">全体の万舟率</div>
              <div className="font-bold text-sky-900">{pct(overall.manzou_rate)}</div>
              <div className="text-[10px] text-sky-600/70">比較用・全場合計</div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}