import { Wind } from "lucide-react";
import { count, dateText, pct } from "@/lib/venueLabClient";
import VenueLabInsufficient from "./VenueLabInsufficient";

const GroupTable = ({ rows, empty }) => {
  if (!rows?.length) return <p className="mt-2 text-[12px] text-slate-500">{empty}</p>;
  return (
    <div className="mt-1 overflow-hidden rounded-xl border border-slate-200">
      <table className="w-full text-left text-[13px]">
        <thead className="bg-slate-50 text-[11px] font-semibold text-slate-500">
          <tr>
            <th className="px-3 py-2">条件</th>
            <th className="px-3 py-2 text-right">母数</th>
            <th className="px-3 py-2 text-right">1コース1着率</th>
            <th className="px-3 py-2 text-right">3コース以降1着率</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label || row.key} className="border-t border-slate-100">
              <td className="px-3 py-2 text-slate-700">{row.label || `${row.direction}・風速${row.wind}・波高${row.wave}`}</td>
              <td className="px-3 py-2 text-right text-slate-600">{count(row.sample_size || row.races)}</td>
              <td className="px-3 py-2 text-right font-semibold text-slate-900">{pct(row.head1_rate)}</td>
              <td className="px-3 py-2 text-right text-slate-700">{pct(row.outside_rate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export default function VenueLabWeatherPanel({ stat }) {
  const weather = stat.weather || {};
  const temperature = stat.temperature || {};
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <Wind className="h-4 w-4 text-sky-600" />気象条件別の実績
      </h2>
      <p className="mt-1 text-[12px] text-slate-500">
        実測値のみを使います。未取得は欠損として数え、推定値では埋めません。
      </p>

      <div className="mt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[12px] font-semibold text-slate-700">風向・風速・波高</div>
          <div className="text-[11px] text-slate-500">
            {weather.status === "READY"
              ? `${dateText(weather.period_from)}〜${dateText(weather.period_to)}・実測${count(weather.weather_sample_size)}R（母数${count(weather.sample_size)}）`
              : "場別気象集計は未作成"}
          </div>
        </div>
        <GroupTable rows={weather.groups || []} empty="条件別の母数がまだ揃っていません（5件以上の条件のみ表示）。" />
        {weather.status === "READY" ? (
          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
            全体の1コース1着率 {pct(weather.baseline?.head1_rate)}（n={count(weather.baseline?.sample_size)}）／
            気象未取得 {count(weather.missing?.missing_weather)}R・コース未確認 {count(weather.missing?.missing_course)}R は集計から除外。
            集計時点 {dateText(weather.as_of)}。
          </p>
        ) : (
          <div className="mt-2">
            <VenueLabInsufficient title="気象条件別の集計は未作成です">
              90日分の実測気象が揃った場から順に作成されます。0件を0%として表示しません。
            </VenueLabInsufficient>
          </div>
        )}
      </div>

      <div className="mt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[12px] font-semibold text-slate-700">水温・気温</div>
          <div className="text-[11px] text-slate-500">
            水温n={count(temperature.water_samples)}・気温n={count(temperature.air_samples)}・未取得{count(temperature.missing)}R
          </div>
        </div>
        <div className="mt-1 grid gap-3 lg:grid-cols-2">
          <div>
            <div className="text-[11px] font-semibold text-slate-600">水温</div>
            <GroupTable rows={temperature.water || []} empty="水温の実測値がまだありません。" />
          </div>
          <div>
            <div className="text-[11px] font-semibold text-slate-600">気温</div>
            <GroupTable rows={temperature.air || []} empty="気温の実測値がまだありません。" />
          </div>
        </div>
        <p className="mt-1 text-[11px] text-slate-500">出典: {temperature.source || "—"}。同一レースの実測のみ使用。</p>
      </div>
    </section>
  );
}