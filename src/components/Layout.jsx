import React, { useEffect, useState } from "react";
import { Link, useLocation, Outlet } from "react-router-dom";
import { BookOpen, Gauge, Users, Waves } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { nextImportPollDelay, sameImportState } from "@/lib/importPolling";
import { useAuth } from "@/lib/AuthContext";
import RouteBoundary from "@/components/RouteBoundary";
import TopNav from "@/components/layout/TopNav";
import BottomNav from "@/components/layout/BottomNav";
import NavSheet from "@/components/layout/NavSheet";
import { LAB_ENTRIES, otherEntriesFor, isOtherActive } from "@/components/layout/navConfig";

const LAB_ICONS = { venue: BookOpen, racer: Users, motor: Gauge };

export default function Layout() {
  const loc = useLocation();
  const { isAuthenticated, user } = useAuth();
  // 匿名閲覧はレース一覧・保存済みアラート・各研究室。管理系(DB・管理)は管理者のみ。
  const isAdmin = isAuthenticated && user?.role === "admin";
  const [sheet, setSheet] = useState(null);
  // 取込状況は管理者の画面でのみ使う。解析モジュールは重いので初期値は空にし、
  // 管理者として実際に確認するときに読み込んで復元する。
  const [kImport, setKImport] = useState({});
  const [termImport, setTermImport] = useState({});

  useEffect(() => {
    // 匿名閲覧では取込・運用状況などの内部データを問い合わせない
    if (!isAuthenticated) return undefined;
    // 取込は管理者の操作なので、一般利用者では状況を問い合わせない(内部データ読取の禁止も維持)。
    if (!isAdmin) return undefined;

    let cancelled = false;
    let unsubK = null, unsubTerm = null, unsubKNow = null, unsubTermNow = null;
    const applyK = (next) => setKImport((prev) => (sameImportState(prev, next) ? prev : next));
    const applyTerm = (next) => setTermImport((prev) => (sameImportState(prev, next) ? prev : next));

    // 期別成績の表示はlocalStorage任せにせず、サーバーの最新ジョブを定期確認する。
    // ページ遷移や再読込があっても、実際に処理中なら必ず全画面バナーを復元する。
    const refreshTermBannerFromServer = async () => {
      try {
        const jobs = await base44.entities.RacerTermImportJob.filter({}, "-created_date", 1);
        if (cancelled) return;
        const job = jobs?.[0];
        const active = job && ["queued", "preparing", "running"].includes(job.status);
        if (!active) {
          setTermImport((prev) => {
            const next = { ...prev, running: false, uploading: false };
            return sameImportState(prev, next) ? prev : next;
          });
          return false;
        }

        let item = null;
        if (job.batch_id) {
          const items = await base44.entities.RacerTermImportItem.filter({ batch_id: job.batch_id }, "order_index", 500);
          if (cancelled) return;
          item = (items || []).find((x) => ["processing", "queued", "awaiting_upload"].includes(x.status)) || items?.[0] || null;
        }

        setTermImport((prev) => {
          const next = {
            ...prev,
            running: true,
            uploading: job.status === "preparing" || item?.status === "awaiting_upload",
            batchId: job.batch_id || "",
            current: Number(job.current_index || 0),
            total: Number(job.total_files || 0),
            file: job.current_file || item?.file_name || "",
            recordCurrent: Number(item?.offset || 0),
            recordTotal: Number(item?.total_records || 0),
          };
          // 値が変わらない確認では再描画しない。
          return sameImportState(prev, next) ? prev : next;
        });
        return true;
      } catch {
        // 一時的に取得できなくても既存表示は消さない。
        return false;
      }
    };

    // 以前は2.5秒ごとに問い合わせていたため、エンティティ一覧のレート制限(429)に
    // 達して各画面の読み込みが失敗していた。取り込み実行中は5秒のまま、
    // 待機中は90秒に広げ、非表示タブでは問い合わせない(復帰時に即確認する)。
    let timer = null;
    const schedule = (running) => {
      const delay = nextImportPollDelay({ enabled: true, running, hidden: document.visibilityState === "hidden" });
      if (delay == null) return;
      timer = window.setTimeout(tick, delay);
    };
    const tick = async () => {
      timer = null;
      const active = await refreshTermBannerFromServer();
      if (cancelled) return;
      schedule(active);
    };
    // 取込の開始・完了イベントでは間隔を待たずに即確認する(サーバー側ジョブは止めない)。
    const refreshNow = () => {
      if (cancelled) return;
      if (timer) clearTimeout(timer);
      void tick();
    };
    const onVisibility = () => {
      if (cancelled) return;
      if (document.visibilityState === "visible") refreshNow();
      else if (timer) { clearTimeout(timer); timer = null; }
    };
    document.addEventListener("visibilitychange", onVisibility);
    // 取込用の解析モジュール(数万バイト)は、管理者が実際に状況を確認するときだけ読み込む。
    void (async () => {
      const k = await import("@/lib/kBatchImportManager");
      const term = await import("@/lib/racerTermImportManager");
      if (cancelled) return;
      k.resumeKBatchImport();
      term.resumeRacerTermImport();
      applyK(k.getKBatchImportState());
      applyTerm(term.getRacerTermImportState());
      unsubK = k.subscribeKBatchImport(applyK);
      unsubTerm = term.subscribeRacerTermImport(applyTerm);
      unsubKNow = k.subscribeKBatchImport(refreshNow);
      unsubTermNow = term.subscribeRacerTermImport(refreshNow);
      void tick();
    })();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      unsubK?.();
      unsubTerm?.();
      unsubKNow?.();
      unsubTermNow?.();
    };
  }, [isAuthenticated, isAdmin]);

  // ページ遷移時はメニューを閉じる(戻る操作でも開きっぱなしにしない)。
  useEffect(() => { setSheet(null); }, [loc.pathname]);

  const labItems = LAB_ENTRIES.map((entry) => ({
    to: entry.to,
    label: entry.label,
    desc: entry.desc,
    icon: LAB_ICONS[entry.key],
    active: loc.pathname === entry.to || loc.pathname.startsWith(`${entry.to}/`),
  }));
  const otherItems = otherEntriesFor({ isAuthenticated, isAdmin }).map((entry) => ({
    to: entry.to,
    label: entry.label,
    desc: entry.desc,
    active: loc.pathname === entry.to,
  }));
  const otherActive = isOtherActive(loc.pathname);
  const bannerVisible = kImport?.running || kImport?.uploading || termImport?.running || termImport?.uploading;

  return (
    <div className="min-h-screen bg-[#f5f7fb] text-slate-800">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-white focus:px-3 focus:py-2 focus:text-[12px] focus:font-bold focus:text-sky-700 focus:shadow"
      >
        本文へ
      </a>
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-14 max-w-[1400px] items-center justify-between gap-3 px-3 sm:px-5 lg:h-16">
          <Link to="/" className="flex min-w-0 items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand">
              <Waves className="h-5 w-5 text-white" strokeWidth={2.4} aria-hidden="true" />
            </span>
            <span className="min-w-0 leading-none">
              <span className="block truncate font-display text-[15px] font-black tracking-tight text-slate-900 sm:text-[17px]">BOAT WORKS 2</span>
              <span className="mt-0.5 block truncate text-[9px] font-semibold tracking-[0.06em] text-sky-700 sm:text-[10px]">競艇を知る。競艇を楽しむ。</span>
            </span>
          </Link>

          <TopNav
            pathname={loc.pathname}
            onOpenLabs={() => setSheet("labs")}
            onOpenOther={() => setSheet("other")}
            otherActive={otherActive}
          />

          <div className="flex shrink-0 items-center gap-1.5">
            {!isAuthenticated && (
              <Link
                to="/login"
                className="inline-flex h-11 items-center rounded-lg bg-brand px-3.5 text-[13px] font-bold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-1"
              >
                ログイン
              </Link>
            )}
          </div>
        </div>
      </header>

      {bannerVisible && (
        <div className="sticky top-14 z-20 border-b border-emerald-700/40 bg-emerald-950 px-3 py-2 text-emerald-100 shadow-sm lg:top-16">
          <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold sm:text-sm">
            {kImport?.running && (
              <span className="inline-flex items-center gap-2">
                <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                K結果をバックグラウンド取込中 {kImport.current || 0}/{kImport.total || 0}{kImport.file ? ` — ${kImport.file}` : ""}
              </span>
            )}
            {termImport?.running && (
              <span className="inline-flex items-center gap-2">
                <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-sky-400" />
                {termImport.uploading
                  ? `選手期別成績を準備・取込中 ${termImport.uploadCurrent || 0}/${termImport.uploadTotal || termImport.total || 0}${termImport.file ? ` — ${termImport.file}` : ""}`
                  : `選手期別成績をバックグラウンド取込中 ${termImport.current || 0}/${termImport.total || 0}${termImport.file ? ` — ${termImport.file}` : ""}${termImport.recordTotal ? ` — ${termImport.recordCurrent || 0}/${termImport.recordTotal}件` : ""}`}
              </span>
            )}
          </div>
        </div>
      )}

      <main id="main" tabIndex={-1} className="mx-auto max-w-[1400px] px-2.5 py-3 pb-28 focus-visible:outline-none sm:px-4 sm:py-5 lg:pb-10">
        <RouteBoundary>
          <Outlet />
        </RouteBoundary>
      </main>

      <BottomNav pathname={loc.pathname} onOpenLabs={() => setSheet("labs")} onOpenOther={() => setSheet("other")} />

      <NavSheet open={sheet === "labs"} onClose={() => setSheet(null)} title="研究室" items={labItems} />
      <NavSheet open={sheet === "other"} onClose={() => setSheet(null)} title="その他" items={otherItems} />
    </div>
  );
}