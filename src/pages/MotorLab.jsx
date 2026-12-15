import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, Gauge } from "lucide-react";
import { backLabel, dateText, identityLabel, safeBackPath, timeText, useMotorLab } from "@/lib/motorLabClient";
import MotorLabCard from "@/components/motorLab/MotorLabCard";

export default function MotorLab() {
  const [params] = useSearchParams();
  const back = safeBackPath(params.get("from"));
  const { data, loading, error } = useMotorLab({ mode: "index" });
  const venues = data?.venues || [];
  const progress = data?.progress || {};
  const withData = venues.filter((venue) => venue.meet && venue.meet.valid_finishes > 0);

  return (
    <div className="min-h-screen bg-white">
      <div className="mx-auto max-w-[1100px] px-3 py-4 sm:px-5 sm:py-6">
        <Link to={back} className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-slate-500 hover:text-sky-700">
          <ArrowLeft className="h-3.5 w-3.5" />{backLabel(back)}
        </Link>

        <header className="mt-2 rounded-2xl border border-slate-200 bg-gradient-to-br from-white to-sky-50/60 p-4 sm:p-5">
          <h1 className="flex items-center gap-2 text-[22px] font-black text-slate-900">
            <Gauge className="h-5 w-5 text-sky-600" />モーター研究室
          </h1>
          <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
            全国24場のモーター番号ごとに、出走表の公式2連率・3連率と、確定結果から数えた実測（着順・ST・展示タイム・実走タイム）を分けて掲載します。
            交換期の公式情報が未取得のため、モーターは<strong>同一開催内の暫定識別</strong>として扱い、開催をまたいだ長期成績は表示しません。
          </p>
          <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
            <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-slate-600">
              集計済み {withData.length}場 / {venues.length}場
            </span>
            <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-slate-600">
              最終更新 {timeText(progress.last_updated)}
            </span>
            <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-slate-600">
              日次処理済み {progress.dates_processed || 0}日
            </span>
          </div>
        </header>

        {loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="h-7 w-7 animate-spin rounded-full border-4 border-slate-200 border-t-sky-600" />
          </div>
        ) : error ? (
          <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-6 text-center text-[13px] font-semibold text-rose-800">{error}</div>
        ) : (
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {venues.map((venue) => <MotorLabCard key={venue.venue_code} venue={venue} />)}
          </div>
        )}

        <p className="mt-4 text-[11px] leading-relaxed text-slate-500">
          開催の識別は「場コード＋開始日＋シリーズ名」で検証しています（{identityLabel.VERIFIED}）。
          開始日やシリーズ名が取れない場合は日単位の弱い識別として明示します。
          欠損は「—」、母数3件未満は参考値として扱い、実在しない過去推移は表示しません。
        </p>
      </div>
    </div>
  );
}