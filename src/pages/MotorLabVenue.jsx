import { Link, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, CalendarDays } from "lucide-react";
import { backLabel, count, dateText, identityLabel, safeBackPath, timeText, useMotorLab } from "@/lib/motorLabClient";
import MotorLabMotorTable from "@/components/motorLab/MotorLabMotorTable";
import LabRefreshButton from "@/components/lab/LabRefreshButton";
import MotorLabNotes from "@/components/motorLab/MotorLabNotes";

const Stat = ({ label, value, note }) => (
  <div className="rounded-xl bg-white px-3 py-2">
    <div className="text-[10px] text-slate-500">{label}</div>
    <div className="font-bold text-slate-900">{value}</div>
    {note ? <div className="text-[9px] text-slate-400">{note}</div> : null}
  </div>
);

export default function MotorLabVenue() {
  const { code } = useParams();
  const [params] = useSearchParams();
  const from = safeBackPath(params.get("from"));
  const { data, loading, error, refresh } = useMotorLab({ mode: "venue", venue_code: code });
  const meet = data?.meet || null;
  const motors = data?.motors || [];

  return (
    <div className="min-h-screen bg-white">
      <div className="mx-auto max-w-[1100px] px-3 py-4 sm:px-5 sm:py-6">
        <Link to={from} className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-slate-500 hover:text-sky-700">
          <ArrowLeft className="h-3.5 w-3.5" />{backLabel(from)}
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
                  <div className="font-mono text-[11px] font-bold tracking-widest text-slate-400">#{data?.venue_code}</div>
                  <h1 className="text-[24px] font-black leading-tight text-slate-900">{data?.venue_name}</h1>
                  <div className="mt-0.5 text-[12px] text-slate-600">{meet?.series_name || "開催名未取得"}</div>
                </div>
                <div className="flex flex-wrap gap-2 text-[11px]">
                  <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-slate-600">
                    <CalendarDays className="mr-1 inline h-3 w-3" />
                    {dateText(meet?.meet_start)}〜{dateText(meet?.race_dates?.[meet.race_dates.length - 1])}
                  </span>
                  <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 font-bold text-amber-700">
                    {identityLabel[meet?.meet_identity] || "識別未確認"}
                  </span>
                </div>
              </div>

              {meet ? (
                <div className="mt-3 grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
                  <Stat label="登録モーター" value={count(meet.motor_count)} />
                  <Stat label="照合した艇" value={count(meet.slot_count)} note={`着順確定 ${count(meet.valid_finishes)}`} />
                  <Stat label="気象実測" value={count(meet.wind_measured)} note={`未取得 ${count(meet.wind_missing)}`} />
                  <Stat label="未確定レース" value={count(meet.pending_races)} note={`結合不可 ${count(meet.issue_count)}`} />
                </div>
              ) : null}
            </header>

            {meet ? (
              <section className="mt-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
                <h2 className="text-[15px] font-bold text-slate-900">モーター一覧（今節）</h2>
                <p className="mt-1 text-[12px] text-slate-500">
                  番号を押すと個別ページへ移動します。公式2連率・3連率は出走表の記載値、その他は確定結果から数えた実測です。
                  母数が少ないため、いずれも参考値として扱ってください。
                </p>
                <MotorLabMotorTable motors={motors} venueCode={data?.venue_code} meetKey={meet.meet_key} from={`/motor-lab/${data?.venue_code}`} />
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500">
                  <span>集計 {timeText(meet.built_at)}</span>
                  <span>実走タイム中央値 {meet.time_median ?? "—"}秒</span>
                  <span>短縮周回の疑い {count(meet.short_lap_suspects?.length)}R</span>
                  <span>結合不可 {count(meet.issue_count)}件</span>
                </div>
              </section>
            ) : (
              <div className="mt-3 rounded-2xl border border-slate-200 bg-white px-4 py-8 text-center text-[13px] text-slate-500">
                この場のモーター集計はまだありません。
              </div>
            )}

            <MotorLabNotes meet={meet} />
          </>
        )}
      </div>
    </div>
  );
}