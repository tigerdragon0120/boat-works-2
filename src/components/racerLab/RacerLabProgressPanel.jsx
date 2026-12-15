import { Activity } from "lucide-react";
import { count, dateText, timeText } from "@/lib/racerLabClient";

const Cell = ({ label, value, note }) => (
  <div className="rounded-xl bg-white px-3 py-2">
    <div className="text-[10px] text-slate-500">{label}</div>
    <div className="text-[14px] font-bold text-slate-900">{value}</div>
    {note ? <div className="text-[9px] text-slate-400">{note}</div> : null}
  </div>
);

/** 集計の進捗。実測した件数だけを出し、未計測は「未計測」と書く。 */
export default function RacerLabProgressPanel({ progress }) {
  if (!progress) return null;
  const measured = progress.date_distribution_measured;
  const dateRate = progress.progress_rate_date;
  const rowRate = progress.progress_rate_rows;
  return (
    <section className="mt-3 rounded-2xl border border-slate-200 bg-slate-50/60 p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 text-[14px] font-bold text-slate-900">
          <Activity className="h-4 w-4 text-sky-600" />集計の進捗（実測）
        </h2>
        <span className="text-[11px] text-slate-500">
          更新 {timeText(progress.last_updated)}
          {progress.audited_at ? `・再計測 ${timeText(progress.audited_at)}` : "・再計測 未実行"}
        </span>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
        <Cell label="集計済みの日数（実測）" value={measured ? `${count(progress.dates_processed)}日` : "未計測"} note={measured ? `分母 ${count(progress.dates_with_data)}日` : null} />
        <Cell label="進捗率（日数が分母）" value={dateRate == null ? "未計測" : `${dateRate}%`} note={measured ? `${count(progress.dates_processed)} / ${count(progress.dates_with_data)}日` : null} />
        <Cell label="進捗率（件数が分母）" value={rowRate == null ? "未計測" : `${rowRate}%`} note="未処理件数は概算" />
        <Cell label="未処理の日数" value={measured ? count(progress.dates_unprocessed) : "未計測"} />
        <Cell label="履歴の総件数" value={measured ? count(progress.history_total_rows) : "未計測"} note="再計測値" />
        <Cell label="着順が確定" value={measured ? count(progress.history_confirmed_rows) : "未計測"} note={measured ? `着順なし ${count(progress.history_rows_without_finish)}` : null} />
        <Cell label="集計で確認したユニーク件数" value={count(progress.unique_measured_rows)} note="選手×レース" />
        <Cell label="未処理の件数" value={measured ? count(progress.rows_unprocessed) : "未計測"} note="概算（日別件数の合計）" />
        <Cell label="集計期間" value={`${dateText(progress.period_from)}〜${dateText(progress.period_to)}`} />
        <Cell label="訂正を反映した日" value={count(progress.corrected_days)} note="内容が変わって再適用" />
      </div>

      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500">
        <span>直近の実行: {progress.last_run?.action || "—"}</span>
        <span>適用 {count(progress.last_run?.applied)}日 / 変更なし {count(progress.last_run?.unchanged)}日 / 訂正 {count(progress.last_run?.corrected)}日</span>
        {progress.last_run?.stopped ? <span className="font-semibold text-amber-700">停止理由 {progress.last_run.stopped}</span> : null}
        <span>遡りカーソル {dateText(progress.backfill_cursor)}</span>
      </div>

      <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
        進捗率は分母が2種類あります。日数の進捗率は「データのある日（{count(progress.dates_with_data)}日）のうち集計済みの日」、
        件数の進捗率は「履歴の総件数（{count(progress.history_total_rows)}件）のうち未処理件数を除いた割合」です。
        日数は日別参照表の実測、件数と総件数は再計測（{timeText(progress.audited_at)}）時点の値で、更新時点が異なります。
        日次の増分と過去の遡りは別処理で、日付ごとの確定内容ハッシュが変わったときだけ、その日の寄与を置き換えます（同じ日を二重に足しません）。
      </p>
    </section>
  );
}