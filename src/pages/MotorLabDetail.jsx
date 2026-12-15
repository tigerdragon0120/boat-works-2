import { Link, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, Gauge } from "lucide-react";
import {
  backLabel, count, dateText, diffText, identityLabel, num, pct, raceTimeText, safeBackPath, useMotorLab,
} from "@/lib/motorLabClient";
import LabRefreshButton from "@/components/lab/LabRefreshButton";
import MotorLabOfficialPanel from "@/components/motorLab/MotorLabOfficialPanel";
import MotorLabConditionPanel from "@/components/motorLab/MotorLabConditionPanel";
import MotorLabEvidencePanel from "@/components/motorLab/MotorLabEvidencePanel";
import MotorLabRacerPanel from "@/components/motorLab/MotorLabRacerPanel";
import MotorLabNotes from "@/components/motorLab/MotorLabNotes";

const Stat = ({ label, value, note, tone }) => (
  <div className="rounded-xl bg-white px-3 py-2">
    <div className="text-[10px] text-slate-500">{label}</div>
    <div className={`text-[16px] font-bold ${tone || "text-slate-900"}`}>{value}</div>
    {note ? <div className="text-[9px] text-slate-400">{note}</div> : null}
  </div>
);

export default function MotorLabDetail() {
  const { code, motor: motorParam } = useParams();
  const [params] = useSearchParams();
  const from = safeBackPath(params.get("from"));
  const meetKey = params.get("meet") || undefined;
  const motorNumber = Number(motorParam);
  const { data, loading, error, refresh } = useMotorLab({ mode: "motor", venue_code: code, motor_number: motorNumber, meet_key: meetKey });
  const meet = data?.meet || null;
  const motor = data?.motor || null;
  const stats = motor?.stats || {};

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
        ) : !motor ? (
          <div className="mt-4 rounded-2xl border border-slate-200 bg-white px-4 py-8 text-center">
            <p className="text-[13px] font-semibold text-slate-700">この開催に モーター{motorParam} の実測記録はありません。</p>
            <p className="mt-1 text-[12px] text-slate-500">出走表のモーター番号、または開催の範囲が変わった可能性があります。</p>
            <Link to={`/motor-lab/${code}`} className="mt-3 inline-block rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-[12px] font-bold text-sky-700">
              この場のモーター一覧へ
            </Link>
          </div>
        ) : (
          <>
            <header className="mt-2 rounded-2xl border border-slate-200 bg-gradient-to-br from-white to-sky-50/60 p-4 sm:p-5">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <div className="font-mono text-[11px] font-bold tracking-widest text-slate-400">#{data?.venue_code} {data?.venue_name}</div>
                  <h1 className="flex items-center gap-2 text-[24px] font-black leading-tight text-slate-900">
                    <Gauge className="h-5 w-5 text-sky-600" />モーター {motor.motor_number}
                  </h1>
                  <div className="mt-0.5 text-[12px] text-slate-600">{meet?.series_name || "開催名未取得"}</div>
                </div>
                <div className="flex flex-wrap gap-2 text-[11px]">
                  <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-slate-600">
                    {dateText(meet?.meet_start)}〜{dateText(meet?.race_dates?.[meet.race_dates.length - 1])}
                  </span>
                  <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 font-bold text-amber-700">
                    {identityLabel[meet?.meet_identity] || "識別未確認"}
                  </span>
                  <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-slate-600">
                    交換期 未確認（開催内の暫定識別）
                  </span>
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
                <Stat label="着順確定の出走" value={`${count(stats.runs)}走`} note={`全${count(stats.starts)}走・非完走${count(stats.no_finish)}`} />
                <Stat label="平均着順" value={num(stats.avg_finish)} note={`n=${count(stats.runs)}`} />
                <Stat label="コース補正後の残差" value={diffText(stats.residual)} note={`n=${count(stats.residual_n)}・負が好走`} tone={Number(stats.residual) < 0 ? "text-sky-700" : "text-slate-900"} />
                <Stat label="3連対率" value={pct(stats.top3_rate)} note={`1着${count(stats.wins)}・2着${count(stats.second)}・3着${count(stats.third)}`} />
                <Stat label="平均ST" value={num(stats.avg_st, 3)} note={`n=${count(stats.st_n)}`} />
                <Stat label="平均展示タイム" value={num(stats.avg_exhibition)} note={`n=${count(stats.exhibition_n)}`} />
                <Stat label="平均実走タイム" value={raceTimeText(stats.avg_race_time)} note={`n=${count(stats.race_time_n)}・除外${count(stats.time_excluded)}`} />
                <Stat label="開催平均との差" value={diffText(motor.relative?.diff)} note={`開催平均 ${num(motor.relative?.meet_avg_finish)}`} />
              </div>
            </header>

            <div className="mt-3 space-y-3">
              <MotorLabOfficialPanel motor={motor} meet={meet} />
              <MotorLabConditionPanel motor={motor} />
              <MotorLabEvidencePanel motor={motor} />
              <MotorLabRacerPanel motor={motor} venueCode={data?.venue_code} from={`/motor-lab/${data?.venue_code}/${motor.motor_number}`} />
              <MotorLabNotes meet={meet} motor={motor} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}