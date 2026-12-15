import { ListOrdered } from "lucide-react";
import { dateText, num, raceTimeText, timeFlagLabel, timeStatusLabel } from "@/lib/motorLabClient";

export default function MotorLabEvidencePanel({ motor }) {
  const rows = motor?.evidence || [];
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <ListOrdered className="h-4 w-4 text-sky-600" />同一開催内の推移（実測スナップショット）
      </h2>
      <p className="mt-1 text-[12px] text-slate-500">実際に確定した各走だけを並べます。傾向の解釈は母数とあわせて行ってください。</p>
      {rows.length ? (
        <div className="mt-2 overflow-x-auto rounded-xl border border-slate-200">
          <table className="min-w-[760px] w-full text-[12px]">
            <thead className="bg-slate-50 text-[10px] font-semibold text-slate-500">
              <tr>
                <th className="px-2 py-2 text-left">日付</th>
                <th className="px-2 py-2 text-right">R</th>
                <th className="px-2 py-2 text-right">艇</th>
                <th className="px-2 py-2 text-left">選手</th>
                <th className="px-2 py-2 text-right">級</th>
                <th className="px-2 py-2 text-right">進入</th>
                <th className="px-2 py-2 text-right">着</th>
                <th className="px-2 py-2 text-right">ST</th>
                <th className="px-2 py-2 text-right">展示</th>
                <th className="px-2 py-2 text-right">実走</th>
                <th className="px-2 py-2 text-right">風/波/水温</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.race_key}-${row.boat_number}-${index}`} className="border-t border-slate-100">
                  <td className="whitespace-nowrap px-2 py-2 text-slate-600">{dateText(row.race_date)}</td>
                  <td className="px-2 py-2 text-right text-slate-700">{row.race_number}</td>
                  <td className="px-2 py-2 text-right font-bold text-slate-900">{row.boat_number}</td>
                  <td className="max-w-[150px] truncate px-2 py-2 text-slate-800">{row.racer_name || "—"}</td>
                  <td className="px-2 py-2 text-right text-slate-600">{row.player_class || "—"}</td>
                  <td className="px-2 py-2 text-right text-slate-700">{row.course ?? "—"}</td>
                  <td className="px-2 py-2 text-right font-bold text-slate-900">{row.finish ?? "—"}</td>
                  <td className="px-2 py-2 text-right font-mono text-slate-700">{num(row.st, 3)}</td>
                  <td className="px-2 py-2 text-right text-slate-700">{num(row.exhibition_time)}</td>
                  <td className="px-2 py-2 text-right">
                    <span className="font-mono text-slate-900">{raceTimeText(row.race_time)}</span>
                    {row.time_status !== "OK" ? (
                      <span className="ml-1 rounded bg-slate-100 px-1 text-[9px] text-slate-500">{timeStatusLabel[row.time_status] || row.time_status}</span>
                    ) : null}
                    {row.time_flag ? (
                      <span className="ml-1 rounded bg-amber-100 px-1 text-[9px] font-bold text-amber-700">{timeFlagLabel[row.time_flag] || row.time_flag}</span>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 text-right text-slate-600">
                    {num(row.wind_speed, 0)}m / {num(row.wave_height, 0)}cm / {row.water_temp != null ? `${num(row.water_temp, 1)}℃` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="mt-2 text-[12px] text-slate-500">このモーターの実測記録はまだありません。</p>
      )}
      <p className="mt-2 text-[11px] text-slate-500">
        実走タイムは公式表記を秒に正規化しています。欠損・異常・非完走は区別して表示し、平均には含めていません。
        周回数は公式データに無いため、短縮周回の疑いがあるレースは平均タイムから除外しています。
      </p>
    </section>
  );
}