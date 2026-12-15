import { Link, useParams } from "react-router-dom";
import { ArrowLeft, CalendarDays, Gauge } from "lucide-react";
import { count, dateText, deadlineText, timeText, useVenueLab } from "@/lib/venueLabClient";
import VenueLabFactsPanel from "@/components/venueLab/VenueLabFactsPanel";
import VenueLabOfficialPanel from "@/components/venueLab/VenueLabOfficialPanel";
import VenueLabCoursePanel from "@/components/venueLab/VenueLabCoursePanel";
import VenueLabPayoutPanel from "@/components/venueLab/VenueLabPayoutPanel";
import VenueLabWeatherPanel from "@/components/venueLab/VenueLabWeatherPanel";
import VenueLabRacerPanel from "@/components/venueLab/VenueLabRacerPanel";
import VenueLabFindingsPanel from "@/components/venueLab/VenueLabFindingsPanel";
import VenueLabInsufficient from "@/components/venueLab/VenueLabInsufficient";
import LabRefreshButton from "@/components/lab/LabRefreshButton";

const EMPTY_STAT = {
  venue_code: "", venue_name: "", built_at: null,
  samples: { races: 0 }, course: [], frame: [], methods: [], payouts: {},
  weather: { status: "NO_SOURCE", groups: [] },
  temperature: { water: [], air: [], water_samples: 0, air_samples: 0, missing: 0 },
  overall: {}, findings: [], racers: { available: false, note: "データなし" },
};

export default function VenueLabDetail() {
  const { code } = useParams();
  const { data, loading, error, refresh } = useVenueLab({ mode: "venue", venue_code: code });
  const stat = data?.stat || null;
  // 参照表の行はあっても確定データ0件の場は「未蓄積」として扱う(0%を出さない)。
  const hasData = stat?.data_status === "READY" && Number(stat?.samples?.races) > 0;
  const view = stat || EMPTY_STAT;
  const schedule = data?.schedule || [];
  const today = schedule[0] || null;
  const tomorrow = schedule[1] || null;

  return (
    <div className="min-h-screen bg-white">
      <div className="mx-auto max-w-[1100px] px-3 py-4 sm:px-5 sm:py-6">
        <Link to="/lab" className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-slate-500 hover:text-sky-700">
          <ArrowLeft className="h-3.5 w-3.5" />24場研究室にもどる
        </Link>
        <div className="mt-1 flex justify-end">
          <LabRefreshButton onRefresh={refresh} refreshing={loading} />
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="h-7 w-7 animate-spin rounded-full border-4 border-slate-200 border-t-sky-600" />
          </div>
        ) : error ? (
          <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-6 text-center text-[13px] font-semibold text-rose-800">{error}</div>
        ) : (
          <>
            <header className="mt-2 rounded-2xl border border-slate-200 bg-gradient-to-br from-white to-sky-50/60 p-4 sm:p-5">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <div className="text-[11px] font-bold tracking-widest text-slate-400">#{data?.venue_code}</div>
                  <h1 className="text-[24px] font-black leading-tight text-slate-900">{data?.venue_name}</h1>
                </div>
                <div className="flex flex-wrap gap-2 text-[12px]">
                  <span className={`rounded-full border px-2.5 py-1 font-bold ${
                    today?.races > 0 ? "border-rose-200 bg-rose-50 text-rose-600" : "border-slate-200 bg-white text-slate-500"
                  }`}>
                    {today?.races > 0 ? `開催中 本日${today.races}R` : "本日は開催なし"}
                  </span>
                  {tomorrow?.races > 0 ? (
                    <span className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 font-bold text-sky-700">明日{tomorrow.races}R</span>
                  ) : null}
                  {today?.next_deadline ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-slate-600">
                      <CalendarDays className="h-3.5 w-3.5" />次の締切 {deadlineText(today.next_deadline)}
                    </span>
                  ) : null}
                  <Link to={`/motor-lab/${data?.venue_code}?from=${encodeURIComponent(`/lab/${code}`)}`}
                    className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 font-bold text-sky-700 hover:bg-sky-100">
                    <Gauge className="h-3.5 w-3.5" />モーター研究室
                  </Link>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
                <div className="rounded-xl bg-white px-3 py-2">
                  <div className="text-[10px] text-slate-500">蓄積レース</div>
                  <div className="font-bold text-slate-900">{count(view.samples?.races)}R</div>
                </div>
                <div className="rounded-xl bg-white px-3 py-2">
                  <div className="text-[10px] text-slate-500">集計期間</div>
                  <div className="font-bold text-slate-900">{dateText(view.samples?.first_date)}〜{dateText(view.samples?.last_date)}</div>
                </div>
                <div className="rounded-xl bg-white px-3 py-2">
                  <div className="text-[10px] text-slate-500">最終更新</div>
                  <div className="font-bold text-slate-900">{dateText(view.samples?.last_date)}</div>
                </div>
                <div className="rounded-xl bg-white px-3 py-2">
                  <div className="text-[10px] text-slate-500">集計実行</div>
                  <div className="font-bold text-slate-900">{timeText(view.built_at)}</div>
                </div>
              </div>
            </header>

            <div className="mt-3 space-y-3">
              <VenueLabFactsPanel facts={data?.facts || []} status={data?.facts_status} />
              <VenueLabOfficialPanel facts={data?.facts || []} />

              <div className="flex items-center gap-2 pt-1">
                <span className="text-[11px] font-bold tracking-widest text-slate-400">独自実測</span>
                <span className="h-px flex-1 bg-slate-200" />
                <span className="text-[11px] text-slate-400">確定結果から算出</span>
              </div>

              {hasData ? (
                <>
                  <VenueLabCoursePanel stat={stat} />
                  <VenueLabPayoutPanel stat={stat} />
                  <VenueLabWeatherPanel stat={stat} />
                  <VenueLabRacerPanel stat={stat} meet={data?.meet} venueCode={data?.venue_code} />
                  <VenueLabFindingsPanel findings={stat.findings || []} />
                </>
              ) : (
                <>
                  <VenueLabInsufficient title="この場の確定データはまだ蓄積されていません">
                    集計ができるとコース別実績・配当・気象条件別の傾向を表示します。0件を0%として表示しません。
                  </VenueLabInsufficient>
                  <VenueLabRacerPanel stat={view} meet={data?.meet} venueCode={data?.venue_code} />
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}