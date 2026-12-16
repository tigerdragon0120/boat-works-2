import { useMemo } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { AlertTriangle, ArrowLeft } from "lucide-react";
import { backLabel, count, dateText, safeBackPath, timeText, useRacerLab } from "@/lib/racerLabClient";
import RacerLabProfilePanel from "@/components/racerLab/RacerLabProfilePanel";
import LabRefreshButton from "@/components/lab/LabRefreshButton";
import RacerLabVenuePanel from "@/components/racerLab/RacerLabVenuePanel";
import RacerLabCoursePanel from "@/components/racerLab/RacerLabCoursePanel";
import RacerLabRecentPanel from "@/components/racerLab/RacerLabRecentPanel";
import RacerLabMeetPanel from "@/components/racerLab/RacerLabMeetPanel";
import RacerLabConditionPanel from "@/components/racerLab/RacerLabConditionPanel";
import RacerLabTraitsPanel from "@/components/racerLab/RacerLabTraitsPanel";

export default function RacerLabDetail() {
  const { reg } = useParams();
  const [params] = useSearchParams();
  // 戻る時に展開のタブなど、遷移元が渡した状態をそのまま返す。
  const location = useLocation();
  const backTo = useMemo(() => safeBackPath(params.get("from")), [params]);
  const { data, loading, error, refresh } = useRacerLab({ mode: "racer", registration_number: reg });

  const name = data?.profile?.racer_name || data?.identity?.reference_name || `登録${reg}`;

  return (
    <div className="min-h-screen bg-white">
      <div className="mx-auto max-w-[1100px] px-3 py-4 sm:px-5 sm:py-6">
        <Link to={backTo} state={location.state} className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-slate-500 hover:text-sky-700">
          <ArrowLeft className="h-3.5 w-3.5" />{backLabel(backTo)}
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
                <div className="min-w-0">
                  <div className="text-[11px] font-bold tracking-widest text-slate-400">登録番号 {data?.registration_number || reg}</div>
                  <h1 className="truncate text-[24px] font-black leading-tight text-slate-900">{name}</h1>
                </div>
                <div className="flex flex-wrap gap-2 text-[12px]">
                  {data?.profile?.player_class ? (
                    <span className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 font-bold text-sky-700">
                      {data.profile.current_class?.value || data.profile.player_class}
                      <span className="ml-1 text-[10px] font-normal">{data.profile.current_class?.value ? "現行" : "最新期別"}</span>
                    </span>
                  ) : null}
                  {data?.profile?.branch_name ? (
                    <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 font-bold text-slate-600">{data.profile.branch_name}支部</span>
                  ) : null}
                  <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-slate-600">
                    実測 {data?.stat?.data_status === "READY" ? `${count(data.stat.overall?.runs)}走（集計期間内）` : "未集計"}
                  </span>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
                <div className="rounded-xl bg-white px-3 py-2">
                  <div className="text-[10px] text-slate-500">実測期間</div>
                  <div className="font-bold text-slate-900">{dateText(data?.stat?.period_from)}〜{dateText(data?.stat?.period_to)}</div>
                </div>
                <div className="rounded-xl bg-white px-3 py-2">
                  <div className="text-[10px] text-slate-500">実測 1着率</div>
                  <div className="font-bold text-slate-900">{data?.stat?.overall?.first_rate != null ? `${data.stat.overall.first_rate}%` : "—"}</div>
                </div>
                <div className="rounded-xl bg-white px-3 py-2">
                  <div className="text-[10px] text-slate-500">実測 3連対率</div>
                  <div className="font-bold text-slate-900">{data?.stat?.overall?.top3_rate != null ? `${data.stat.overall.top3_rate}%` : "—"}</div>
                </div>
                <div className="rounded-xl bg-white px-3 py-2">
                  <div className="text-[10px] text-slate-500">参照表の更新</div>
                  <div className="font-bold text-slate-900">{timeText(data?.stat?.built_at)}</div>
                </div>
              </div>
              {data?.identity?.name_matched === false ? (
                <div className="mt-2 flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  参照表の氏名「{data.identity.reference_name}」が公式氏名「{data.identity.official_name}」と一致しません。登録番号を主キーに集計しています。
                </div>
              ) : null}
              {data?.stat?.scope?.note ? (
                <p className="mt-2 text-[11px] leading-relaxed text-slate-500">{data.stat.scope.note}</p>
              ) : null}
              {data?.stat?.data_quality?.consistent === false ? (
                <div className="mt-2 flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    保存済みの集計値に整合しない件数があるため、該当する率は表示していません（{data.stat.data_quality.reasons.join("／")}）。
                    0で埋めて正常には見せません。
                  </span>
                </div>
              ) : null}
            </header>

            <div className="mt-3 space-y-3">
              <RacerLabProfilePanel profile={data?.profile} term={data?.term} legacy={data?.profile_legacy} />
              <RacerLabVenuePanel stat={data?.stat} />
              <RacerLabCoursePanel stat={data?.stat} />
              <RacerLabRecentPanel recent={data?.recent} />
              <RacerLabMeetPanel meet={data?.meet} />
              <RacerLabConditionPanel stat={data?.stat} />
              <RacerLabTraitsPanel findings={data?.findings || []} stat={data?.stat} />

              <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-[11px] leading-relaxed text-slate-600 sm:p-5">
                <div className="text-[12px] font-bold text-slate-800">このページの前提</div>
                <ul className="mt-1.5 list-disc space-y-1 pl-4">
                  <li>実測値は RacerRaceHistory（確定着順）から数えたもので、公式の勝率・得点率とは集計方法が異なります。</li>
                  <li>着順率の分母は「着順が確定した出走」です。欠場・失格・返還は分母から外し、件数を別に表示します。</li>
                  <li>気象条件は同一レースの RESULT_ACTUAL のみを結合し、未取得は欠損として数えます（推定値では埋めません）。</li>
                  <li>参照表は日次処理で差分更新しています（参照表更新 {timeText(data?.stat?.built_at)}・方式 {data?.stat?.revision || "—"}）。</li>
                  <li>予想・BUY判定・既存の検証データには一切使用していません。</li>
                </ul>
              </section>
            </div>
          </>
        )}
      </div>
    </div>
  );
}