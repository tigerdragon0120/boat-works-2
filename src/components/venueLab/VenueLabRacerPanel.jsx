import { Link } from "react-router-dom";
import { Users } from "lucide-react";
import { count, dateText, timeText } from "@/lib/venueLabClient";
import VenueLabInsufficient from "./VenueLabInsufficient";

export default function VenueLabRacerPanel({ stat, meet, venueCode }) {
  const racers = meet?.racers || [];
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <Users className="h-4 w-4 text-sky-600" />選手データ・節間成績
      </h2>
      <p className="mt-1 text-[12px] text-slate-500">
        既存データがある範囲だけを表示します（選手名・観測数・評価時点）。
      </p>

      {racers.length ? (
        <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full min-w-[420px] text-left text-[13px]">
            <thead className="bg-slate-50 text-[11px] font-semibold text-slate-500">
              <tr>
                <th className="px-3 py-2">選手</th>
                <th className="px-3 py-2 text-right">観測</th>
                <th className="px-3 py-2 text-right">状態</th>
                <th className="px-3 py-2 text-right whitespace-nowrap">評価時点</th>
              </tr>
            </thead>
            <tbody>
              {racers.map((racer, index) => (
                <tr key={`${racer.registration_number || racer.racer_name}-${index}`} className="border-t border-slate-100">
                  <td className="px-3 py-2 text-slate-800">
                    {racer.registration_number ? (
                      <Link to={`/racer-lab/${racer.registration_number}?from=/lab/${venueCode}`}
                        className="font-semibold hover:text-sky-700 hover:underline">{racer.racer_name || "—"}</Link>
                    ) : (racer.racer_name || "—")}
                  </td>
                  <td className="px-3 py-2 text-right text-slate-600">{count(racer.races_observed)}R</td>
                  <td className="px-3 py-2 text-right text-[12px] text-slate-600">{racer.status === "READY" ? "評価済み" : "参考"}</td>
                  <td className="px-3 py-2 text-right text-[11px] whitespace-nowrap text-slate-500">{timeText(racer.as_of)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="mt-3">
          <VenueLabInsufficient title="開催中の節間成績はありません">
            開催期間中に実走データが溜まると、選手名・観測数・評価時点を表示します。
          </VenueLabInsufficient>
        </div>
      )}

      <div className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-[12px] text-slate-600">
        当地成績: {stat.racers?.available ? "掲載あり" : "未蓄積"}（{stat.racers?.note || "データなし"}）
      </div>
      <div className="mt-2 flex flex-wrap gap-2 text-[12px]">
        <Link to={`/venue/${venueCode}`} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:border-sky-300 hover:bg-sky-50">
          この場のレース一覧へ
        </Link>
      </div>
      <p className="mt-2 text-[11px] text-slate-500">集計時点 {dateText(stat.built_at)}。予想画面の判定とは独立した観戦用データです。</p>
    </section>
  );
}