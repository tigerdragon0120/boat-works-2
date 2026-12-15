import { Link } from "react-router-dom";
import { CalendarDays } from "lucide-react";
import { count, dateText, num, pct, timeText } from "@/lib/racerLabClient";

export default function RacerLabMeetPanel({ meet }) {
  const condition = meet?.condition || [];
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <CalendarDays className="h-4 w-4 text-sky-600" />同一開催の節間成績
      </h2>
      <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
        開催の識別はRaceのシリーズ名（series_name）で行い、推定はしていません。得点率は公式の得点定義を確認できていないため算出しません。
      </p>

      {meet ? (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
            <span className="font-bold text-slate-900">{meet.venue_name}</span>
            <span className="text-slate-600">{meet.series_name}</span>
            <span className="text-slate-500">基準日 {dateText(meet.race_date)}</span>
            <Link to={`/motor-lab/${meet.venue_code}?from=/racer-lab`} className="font-semibold text-sky-700 hover:underline">
              この開催のモーター研究室へ
            </Link>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
            <div className="rounded-xl bg-slate-50 px-3 py-2">
              <div className="text-[10px] text-slate-500">節間 出走</div>
              <div className="font-bold text-slate-900">{count(meet.races)}走</div>
            </div>
            <div className="rounded-xl bg-slate-50 px-3 py-2">
              <div className="text-[10px] text-slate-500">1着率</div>
              <div className="font-bold text-slate-900">{pct(meet.first_rate)}</div>
            </div>
            <div className="rounded-xl bg-slate-50 px-3 py-2">
              <div className="text-[10px] text-slate-500">3連対率</div>
              <div className="font-bold text-slate-900">{pct(meet.top3_rate)}</div>
            </div>
            <div className="rounded-xl bg-slate-50 px-3 py-2">
              <div className="text-[10px] text-slate-500">節間 平均ST</div>
              <div className="font-bold text-slate-900">{num(meet.avg_st, 3)}<span className="ml-1 text-[10px] font-normal text-slate-500">n={count(meet.st_n)}</span></div>
            </div>
          </div>

          <div className="mt-2 flex flex-wrap gap-1.5">
            {(meet.finishes || []).map((row, index) => (
              <span key={`${row.race_date}-${row.race_number}-${index}`} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] text-slate-700">
                <span className="text-slate-400">{dateText(row.race_date).slice(5)}</span>
                <span className="font-bold">{row.race_number}R</span>
                <span className="font-black text-slate-900">{row.finish ?? "—"}着</span>
                {row.st != null ? <span className="font-mono text-[10px] text-slate-500">ST{row.st.toFixed(2)}</span> : null}
              </span>
            ))}
          </div>

          <div className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
            得点率: —（公式の得点定義を確認できていないため算出しません）
          </div>

          <div className="mt-3">
            <div className="text-[11px] font-bold text-slate-600">V9MeetCondition（節間コンディション評価・予想用の内部評価）</div>
            {condition.length ? (
              <div className="mt-1 overflow-hidden rounded-xl border border-slate-200">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[520px] text-left text-[12px]">
                    <thead className="bg-slate-50 text-[10px] font-semibold text-slate-500">
                      <tr>
                        <th className="px-2 py-1.5">評価日</th>
                        <th className="px-2 py-1.5 text-right">観測R</th>
                        <th className="px-2 py-1.5 text-right">補正後評価</th>
                        <th className="px-2 py-1.5 text-right">信頼度</th>
                        <th className="px-2 py-1.5">状態</th>
                        <th className="px-2 py-1.5 text-right">評価時点</th>
                      </tr>
                    </thead>
                    <tbody>
                      {condition.map((row, index) => (
                        <tr key={`${row.race_date}-${index}`} className="border-t border-slate-100">
                          <td className="whitespace-nowrap px-2 py-1.5 text-slate-600">{dateText(row.race_date)}</td>
                          <td className="px-2 py-1.5 text-right text-slate-600">{count(row.races_observed)}</td>
                          <td className="px-2 py-1.5 text-right font-bold text-slate-900">{num(row.condition_score, 1)}</td>
                          <td className="px-2 py-1.5 text-right text-slate-600">{num(row.confidence, 0)}</td>
                          <td className="px-2 py-1.5 text-[11px] text-slate-600">
                            {row.status === "READY" ? "評価済み" : "参考（実走不足）"}
                            {row.adjusted?.applied ? <span className="ml-1 text-[10px] text-sky-600">環境補正あり</span> : null}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right text-[11px] text-slate-500">{timeText(row.as_of)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <p className="mt-1 text-[12px] text-slate-500">この開催の評価スナップショットはありません。</p>
            )}
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              推移は保存済みのスナップショットのみを表示します（後から再計算した値は混ぜません）。この評価は予想エンジン内部の参考値で、公式の得点や順位ではありません。
            </p>
          </div>
        </>
      ) : (
        <p className="mt-3 text-[13px] text-slate-500">同一開催と判定できる節間データがありません（シリーズ情報が未登録、または出走実績なし）。</p>
      )}
    </section>
  );
}