import { Loader2, Radio, RefreshCw } from "lucide-react";

// 保存済み予想が未保存のときの操作。再読込は全閲覧者、展示の再取得は管理者だけが押せる。
// ここから外部取得を自動で始めない(押した1回だけ、対象の1レースだけ)。
const TONE = {
  saved: "border-emerald-200 bg-emerald-50 text-emerald-900",
  saved_no_forecast: "border-amber-200 bg-amber-50 text-amber-900",
  not_ready: "border-amber-200 bg-amber-50 text-amber-900",
  not_published: "border-amber-200 bg-amber-50 text-amber-900",
  blocked: "border-rose-200 bg-rose-50 text-rose-900",
  failed: "border-rose-200 bg-rose-50 text-rose-900",
  error: "border-rose-200 bg-rose-50 text-rose-900",
  closed: "border-slate-200 bg-white text-slate-700",
  busy: "border-slate-200 bg-white text-slate-700",
  skipped: "border-slate-200 bg-white text-slate-700",
};
const LABEL = {
  saved: "展示情報を取り込み、保存済み予想を再確認しました。",
  saved_no_forecast: "展示情報は取得済みです。展示後予想はまだ保存されていません。",
  not_ready: "展示情報の一部のみ取得しました。全艇が揃うまで保存済みの値を保持します。",
  not_published: "公式の展示情報がまだ公開されていません。",
  blocked: "取得元がアクセスを拒否しています。時間を置いて再試行してください。",
  closed: "締切後・終了・中止のため取得しません。保存済みの記録のみ表示します。",
  busy: "このレースの再取得は実行中です。少し待ってください。",
  skipped: "直近の取得失敗から間もないため見送りました。少し待って再試行してください。",
  failed: "展示情報を取得できませんでした。保存済みの記録はそのままです。",
  error: "再取得を完了できませんでした。",
};

export default function ForecastCardActions({ onReload, reloading = false, refetch = null }) {
  const result = refetch?.result || null;
  const kind = result?.kind || null;
  return <div className="mt-4 w-full max-w-sm">
    <div className="flex flex-wrap items-center justify-center gap-2">
      <button type="button" onClick={() => void onReload?.()} disabled={reloading} aria-busy={reloading}
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 text-sm font-bold text-white transition hover:bg-sky-700 disabled:cursor-wait disabled:opacity-60">
        {reloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
        {reloading ? "再読込中…" : "再読込"}
      </button>
      {refetch?.available ? <button type="button" onClick={() => void refetch.onClick?.()}
        disabled={refetch.running === true || reloading || refetch.closed === true}
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-sky-300 bg-white px-4 text-sm font-bold text-sky-800 transition hover:bg-sky-50 disabled:cursor-not-allowed disabled:opacity-50">
        {refetch.running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Radio className="h-4 w-4" />}
        {refetch.running ? "取得中…" : "展示情報を再取得"}
      </button> : null}
    </div>
    <p className="mt-2 text-[10px] leading-5 text-slate-500">
      再読込は保存済みのレース・出走表・予想だけを読み直します（外部取得なし）。
      {refetch?.available ? "展示情報を再取得は管理者の操作で、この1レースだけ公式を確認します。" : ""}
    </p>
    {refetch?.available && refetch.closed === true
      ? <p className="mt-1 text-[10px] leading-5 text-slate-500">締切後・終了・中止のため、展示の再取得はできません。</p> : null}
    {kind ? <p role="status" className={`mt-2 rounded-lg border px-3 py-2 text-left text-[11px] leading-5 ${TONE[kind] || TONE.failed}`}>
      {result?.message || LABEL[kind] || LABEL.failed}
    </p> : null}
  </div>;
}