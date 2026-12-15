import { RefreshCw } from "lucide-react";

// 研究室の詳細画面で使う手動更新。保持している読取キャッシュを無視して取り直す。
export default function LabRefreshButton({ onRefresh, refreshing = false }) {
  if (!onRefresh) return null;
  return (
    <button
      type="button"
      onClick={onRefresh}
      disabled={refreshing}
      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 text-[11px] font-semibold text-slate-600 hover:border-sky-300 hover:text-sky-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-50"
    >
      <RefreshCw className={refreshing ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} aria-hidden="true" />
      再読込
    </button>
  );
}