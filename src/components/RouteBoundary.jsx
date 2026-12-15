import { Component, Suspense } from "react";
import { useLocation } from "react-router-dom";
import { AlertTriangle, RotateCw } from "lucide-react";

// 遅延読み込みした画面の待機表示。ヘッダー・ナビは Layout 側に残るため消えない。
function RouteLoading() {
  return (
    <div role="status" aria-live="polite" className="flex min-h-[240px] items-center justify-center">
      <div className="flex flex-col items-center gap-2">
        <div className="h-7 w-7 animate-spin rounded-full border-4 border-slate-200 border-t-sky-600" />
        <span className="text-[11px] font-semibold text-slate-500">読み込み中</span>
      </div>
    </div>
  );
}

// 分割ファイルの取得失敗(回線断・更新後の古い参照)は、再試行か再読み込みを案内する。
class ChunkErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="mx-auto mt-4 max-w-[560px] rounded-xl border border-amber-200 bg-amber-50 px-4 py-5 text-center">
        <AlertTriangle className="mx-auto h-6 w-6 text-amber-600" aria-hidden="true" />
        <div className="mt-1.5 text-[13px] font-bold text-amber-900">画面を読み込めませんでした</div>
        <p className="mt-1 text-[12px] leading-relaxed text-amber-900/80">
          通信状況をご確認のうえ再試行してください。更新後は最新の画面を読み込み直します。
        </p>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={() => this.setState({ failed: false })}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3.5 text-[12px] font-bold text-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />再試行
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex min-h-[44px] items-center rounded-lg bg-amber-600 px-3.5 text-[12px] font-bold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            再読み込み
          </button>
        </div>
      </div>
    );
  }
}

// ページ遷移のたびに境界を戻す(別ルートなら失敗状態を引き継がない)。
export default function RouteBoundary({ children }) {
  const { pathname } = useLocation();
  return (
    <ChunkErrorBoundary key={pathname}>
      <Suspense fallback={<RouteLoading />}>{children}</Suspense>
    </ChunkErrorBoundary>
  );
}