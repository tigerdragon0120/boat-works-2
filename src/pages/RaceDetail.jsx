import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, RefreshCw, Waves } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { getRaceEntries, readVenueRaceList } from "@/lib/raceScreenRead";
import { getRaceResult, readSavedRaceResult } from "@/lib/raceResultService";
import { useAuth } from "@/lib/AuthContext";
import RaceScreen from "@/components/race/RaceScreen";
import { cn } from "@/lib/utils";

// /race/:id を開催場画面と同じレース画面にする。
// 予想は保存済みのV9だけを表示し、閲覧では予想生成・保存・外部補完を行わない
// (外部補完は管理者が「更新」を押した時だけ)。
export default function RaceDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [race, setRace] = useState(null);
  const [entries, setEntries] = useState([]);
  const [raceResult, setRaceResult] = useState(null);
  const [siblings, setSiblings] = useState([]);
  const [notice, setNotice] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  // レース切替と読取の競合を防ぐ。最後に要求したレースの内容だけを表示する。
  const viewSeq = useRef(0);
  const savedSeq = useRef(0);
  const resultSeq = useRef(0);
  const savedInFlight = useRef(null);
  const resultInFlight = useRef(null);
  const raceRef = useRef(null);

  // 出走表はDBの保存値だけを読む。失敗しても最後に表示できた内容を保持する。
  const readEntries = async ({ force = false } = {}) => {
    const row = raceRef.current;
    if (!row?.id) return;
    const view = viewSeq.current, request = ++savedSeq.current;
    // 同じ表示の読取だけを重ねない。レースを切り替えたら新しい読取を始める。
    if (!force && savedInFlight.current?.view === view) return;
    const token = { view, request };
    savedInFlight.current = token;
    const current = () => view === viewSeq.current && request === savedSeq.current;
    try {
      const fresh = await getRaceEntries(row.id, row.race_key);
      if (!current()) return;
      if (Array.isArray(fresh) && fresh.length) setEntries(fresh);
    } catch (e) {
      console.warn("[RaceDetail] entries read failed:", e?.message || e);
    } finally {
      if (savedInFlight.current === token) savedInFlight.current = null;
    }
  };

  // 結果もDBの保存値を読む。外部取得は管理者の明示操作に限る。
  const readResult = async ({ complement = false } = {}) => {
    const row = raceRef.current;
    if (!row?.id || resultInFlight.current === row.id) return;
    const view = viewSeq.current, request = ++resultSeq.current;
    resultInFlight.current = row.id;
    try {
      const result = complement ? await getRaceResult(row) : await readSavedRaceResult(row);
      if (view !== viewSeq.current || request !== resultSeq.current) return;
      if (result) setRaceResult(result);
    } catch (e) {
      console.warn("[RaceDetail] result read failed:", e?.message || e);
    } finally {
      if (resultInFlight.current === row.id) resultInFlight.current = null;
    }
  };

  const readSiblings = async (row) => {
    const view = viewSeq.current;
    try {
      const list = await readVenueRaceList({ venueCode: row.venue_code, raceDate: row.race_date });
      if (view !== viewSeq.current) return;
      setSiblings(list);
    } catch (e) {
      if (view !== viewSeq.current) return;
      setNotice("同じ日のレース一覧を確認できませんでした。表示中のレースはそのまま閲覧できます。");
      console.warn("[RaceDetail] race list read failed:", e?.message || e);
    }
  };

  useEffect(() => {
    const view = ++viewSeq.current;
    let alive = true;
    const stale = () => !alive || view !== viewSeq.current;
    setLoading(true);
    setError(null);
    setNotice(null);
    setRace(null);
    setEntries([]);
    setRaceResult(null);
    setSiblings([]);
    raceRef.current = null;
    let loaded = false;
    (async () => {
      const row = await base44.entities.Race.get(id);
      if (stale()) return;
      if (!row?.id) throw new Error("レースが見つかりません");
      raceRef.current = row;
      setRace(row);
      loaded = true;
      setLoading(false);
      // 出走表・結果・同日一覧は独立に読む。結果が遅くても出走表は待たない。
      void readEntries();
      void readResult();
      void readSiblings(row);
    })().catch((e) => {
      if (stale()) return;
      const message = String(e?.message || e);
      // レース自体を読めていない時だけ画面を差し替え、出走表だけの失敗は通知に留める。
      if (loaded) setNotice(`出走表を読み込めませんでした。${message}`);
      else setError(message);
      setLoading(false);
    });
    return () => { alive = false; };
  }, [id, reloadKey]);

  // 開いたままでも保存値の更新を反映する。非表示タブでは問い合わせない。
  const deadlineMs = Date.parse(race?.deadline || "");
  const nearDeadline = Number.isFinite(deadlineMs) && Math.abs(Date.now() - deadlineMs) <= 30 * 60 * 1000;
  useEffect(() => {
    if (!race?.id) return undefined;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void readEntries();
      void readResult();
    }, nearDeadline ? 20000 : 90000);
    return () => window.clearInterval(timer);
  }, [race?.id, nearDeadline]);

  // カード内の「再読込」。保存済みのレース・出走表・結果だけを強制更新する(外部取得なし)。
  const reloadSaved = async () => {
    const row = raceRef.current;
    if (!row?.id) return;
    const view = viewSeq.current;
    try {
      const fresh = await base44.entities.Race.get(row.id);
      if (fresh?.id && view === viewSeq.current) {
        raceRef.current = fresh;
        setRace(fresh);
      }
    } catch (e) {
      console.warn("[RaceDetail] race reload failed:", e?.message || e);
    }
    await Promise.all([readEntries({ force: true }), readResult()]);
  };

  // 手動更新。管理者の明示操作のときだけ外部補完を許す。
  const refreshAll = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([readEntries({ force: true }), readResult({ complement: isAdmin })]);
    } finally {
      setRefreshing(false);
    }
  };

  const nextOpenRace = useMemo(() => {
    const now = Date.now();
    return siblings.find((r) => r.id !== id && !["finished", "cancelled"].includes(r.status) &&
      r.deadline && Number.isFinite(Date.parse(r.deadline)) && Date.parse(r.deadline) > now);
  }, [siblings, id]);

  const venueCode = String(race?.venue_code ?? "").padStart(2, "0");
  const venueName = race?.venue || race?.venue_name || (venueCode ? `場コード ${venueCode}` : "");

  if (loading && !race) return <div className="py-20 text-center text-sm text-slate-500">読み込み中…</div>;
  if (error && !race) {
    return <div className="space-y-4">
      <Link to="/" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-sky-700">
        <ArrowLeft className="h-4 w-4" /> レース一覧
      </Link>
      <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-6 text-center">
        <p className="text-sm font-semibold text-amber-900">レースを表示できませんでした</p>
        <p className="text-xs leading-6 text-amber-900">{error}</p>
        <button type="button" onClick={() => setReloadKey((k) => k + 1)}
          className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700">再読込</button>
      </div>
    </div>;
  }
  if (!race) return null;

  return (
    <div className="space-y-3 text-slate-900">
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <Link to="/" className="flex h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-100">
          <ArrowLeft className="h-4 w-4" /><span className="hidden sm:inline">レース一覧</span>
        </Link>
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-blue-500/30 bg-blue-600/15">
            <Waves className="h-4 w-4 text-blue-500" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-lg font-black sm:text-xl">{venueName} {race.race_number}R</div>
            <div className="text-[9px] tracking-widest text-slate-500 sm:text-[10px]">VENUE {venueCode} · {race.race_date}</div>
          </div>
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <Link to={`/venue/${venueCode}?date=${encodeURIComponent(race.race_date || "")}&race=${Number(race.race_number)}`}
            className="flex h-9 items-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100">
            場のレース一覧
          </Link>
          <button type="button" onClick={() => void refreshAll()} disabled={refreshing}
            className="flex h-9 min-w-9 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50">
            <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} /><span className="hidden sm:inline">{refreshing ? "更新中" : "更新"}</span>
          </button>
        </div>
      </div>

      {notice && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-6 text-amber-900">{notice}</p>}

      {siblings.length > 0 && (
        <div className="flex gap-1.5 overflow-x-auto overscroll-x-contain pb-1 [-webkit-overflow-scrolling:touch]">
          {siblings.map((r) => (
            <Link key={r.id} to={`/race/${r.id}`} aria-current={r.id === race.id ? "page" : undefined}
              className={cn("flex h-10 min-w-[48px] flex-col items-center justify-center rounded-md border text-xs font-bold transition active:scale-95",
                r.id === race.id ? "border-amber-300 bg-[#f9c836] text-slate-950" :
                r.status === "finished" ? "border-slate-200 bg-white text-slate-600" :
                "border-slate-300 bg-slate-50 text-slate-700 hover:border-slate-500")}>
              <span>{r.race_number}R</span>
              {r.exhibition_ready && r.id !== race.id && <span className="text-[8px] text-blue-500">展</span>}
            </Link>
          ))}
        </div>
      )}

      <RaceScreen
        key={race.id}
        race={race}
        entries={entries}
        raceResult={raceResult}
        nextOpenRace={nextOpenRace || null}
        onSelectNextRace={() => nextOpenRace && navigate(`/race/${nextOpenRace.id}`)}
        onReloadSaved={reloadSaved}
      />
    </div>
  );
}