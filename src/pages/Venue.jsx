import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, RefreshCw, Waves } from "lucide-react";
import { getRaceEntries, readVenueRaceList } from "@/lib/raceScreenRead";
import { cn } from "@/lib/utils";
import RaceScreen from "@/components/race/RaceScreen";
import { fetchOnlineData } from "@/lib/dataManagementService";
import { getRaceResult, readSavedRaceResult } from "@/lib/raceResultService";
import { useAuth } from "@/lib/AuthContext";

// 開催場画面。レースの表示は /race/:id と同じ RaceScreen を使う。
// 予想は保存済みのV9予想だけを読み、この画面から予想生成・保存は行わない。
export default function Venue() {
  const { code } = useParams();
  const { user } = useAuth();
  // 外部補完(保存を伴う取得)は管理者の明示操作だけに限る。
  const isAdmin = user?.role === "admin";
  const [searchParams] = useSearchParams();
  const todayJst = new Date().toLocaleDateString('sv-SE', {timeZone:'Asia/Tokyo'});
  const requestedDate = searchParams.get('date');
  const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate||'') && Number.isFinite(Date.parse(requestedDate+'T00:00:00Z')) ? requestedDate : todayJst;
  const requestedRace = searchParams.get('race');
  const [races, setRaces] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [listNotice, setListNotice] = useState(null);

  // 選択中レースの詳細データ
  const [race, setRace] = useState(null);
  const [entries, setEntries] = useState([]);
  const [raceResult, setRaceResult] = useState(null);
  const sectionFetchTried = useRef(new Set());
  const exhibitionFetchTried = useRef(new Set());
  // 保存データの読取と外部補完は別々に管理する。補完中もDBを読めるようにする。
  const detailSeq = useRef(0);
  const savedReadSeq = useRef(0);
  const savedRefreshInFlight = useRef(null);
  const collectionInFlight = useRef(new Map());
  const resultInFlight = useRef(new Map());
  const latestRaceRef = useRef(null);
  const selectionScope = useRef(null);
  const selectionKey = `${selectedDate}:${String(code).padStart(2, '0')}:${selectedId || ''}`;
  if (selectionScope.current?.key !== selectionKey) selectionScope.current = { key: selectionKey };
  const listSeq = useRef(0);

  const readVenueRaces = async ({ force = false } = {}) =>
    readVenueRaceList({ venueCode: code, raceDate: selectedDate, force });

  const loadList = async ({ force = false } = {}) => {
    const request = ++listSeq.current;
    setLoading(true);
    try {
    const list = await readVenueRaces({ force });
    if (request !== listSeq.current) return;
    if (!list.length) {
      setListNotice(`${selectedDate} のレース情報はまだ確認できません。番組の取得待ち、または非開催の可能性があります。`);
      return;
    }
    setRaces(list);
    setListNotice(null);
    setSelectedId((prev) => {
      // ホーム画面で表示していた「現在○R」をURLで明示的に受け取る。
      // これによりiPad/iPhoneやRace.status更新タイミングの差で1Rへ戻らない。
      const requestedRaceNo = Number(searchParams.get("race"));
      const requested = Number.isFinite(requestedRaceNo)
        ? list.find((r) => Number(r.race_number) === requestedRaceNo)
        : null;
      if (requested) return requested.id;
      if (prev && list.some((r) => r.id === prev)) return prev;

      const nowMs = Date.now();
      const nextByDeadline = list.find((r) =>
        r.status !== "finished" &&
        r.status !== "cancelled" &&
        (!r.deadline || new Date(r.deadline).getTime() > nowMs)
      );
      return (nextByDeadline || list[list.length - 1] || list[0])?.id;
    });
    } catch (error) {
      if (request === listSeq.current) setListNotice('選択日のレース情報を読み込めませんでした。取得済みの表示を保ったまま、再読込をお待ちしています。');
      console.warn('[Venue] race list load failed:', error?.message || error);
    } finally {
      if (request === listSeq.current) setLoading(false);
    }
  };
  useEffect(() => {
    detailSeq.current++; void loadList();
    return () => { listSeq.current++; detailSeq.current++; };
  }, [code,selectedDate,requestedRace]);

  const raceList = useMemo(() => races.filter(r=>r.race_date===selectedDate && String(r.venue_code).padStart(2,'0')===String(code).padStart(2,'0')), [races,selectedDate,code]);
  const visibleRace = race?.id===selectedId && race?.race_date===selectedDate && String(race?.venue_code).padStart(2,'0')===String(code).padStart(2,'0');
  // A closed race must not trap users on an empty view when a future race is available.
  const nextOpenRace = useMemo(() => {
    const now = Date.now();
    return raceList.find(r => r.id !== selectedId && !['finished','cancelled'].includes(r.status) &&
      r.deadline && Number.isFinite(Date.parse(r.deadline)) && Date.parse(r.deadline) > now);
  }, [raceList, selectedId]);

  const venueName = raceList[0]?.venue || raceList[0]?.venue_name || `場コード ${code}`;

  const captureScope = () => ({ view: selectionScope.current, detail: detailSeq.current });
  const isCurrentScope = (scope) => scope.view === selectionScope.current && scope.detail === detailSeq.current;

  // DB読取だけを行う。外部取得・結果補完は表示の完了条件にしない。
  const readSavedDetail = async ({ initialRace = null, refreshList = true, force = false, scope = captureScope() } = {}) => {
    if (!selectedId || !isCurrentScope(scope)) return null;
    const request = ++savedReadSeq.current;
    const stale = () => !isCurrentScope(scope) || request !== savedReadSeq.current;
    let selectedRace = initialRace || (latestRaceRef.current?.id === selectedId ? latestRaceRef.current : raceList.find((r) => r.id === selectedId));
    try {
      if (refreshList) {
        const listRequest = ++listSeq.current;
        const latestList = await readVenueRaces({ force });
        if (stale() || listRequest !== listSeq.current) return null;
        setLoading(false);
        if (!latestList.length) {
          setListNotice('選択日の最新番組が未取得のため、直前に確認できた内容を表示しています。');
          return null;
        }
        selectedRace = latestList.find((r) => r.id === selectedId)
          || latestList.find((r) => selectedRace?.race_key && r.race_key === selectedRace.race_key);
        if (!selectedRace) {
          setListNotice('選択中のレースを最新番組で確認できないため、取得済みの表示を保持しています。');
          return null;
        }
        setRaces(latestList);
        if (selectedRace.id !== selectedId) {
          setSelectedId(selectedRace.id);
          return null;
        }
      }
      if (!selectedRace || selectedRace.race_date !== selectedDate || String(selectedRace.venue_code).padStart(2, '0') !== String(code).padStart(2, '0')) return null;
      latestRaceRef.current = selectedRace;
      setRace(selectedRace);
      const freshEntries = await getRaceEntries(selectedRace.id, selectedRace.race_key);
      if (stale()) return null;
      if (!Array.isArray(freshEntries)) throw new Error('出走表の保存データを確認できませんでした');
      if (freshEntries.length) setEntries(freshEntries);
      setListNotice(null);
      return { race: selectedRace, entries: freshEntries, scope };
    } catch (error) {
      if (!stale()) setListNotice('最新情報を更新できませんでした。取得済みの表示を保持しています。');
      console.warn('[Venue] saved detail read failed:', error?.message || error);
      return null;
    }
  };

  // 結果は保存値を読む。外部補完は管理者の明示操作(更新)のときだけ行う。
  const refreshRaceResult = async (r, scope, { complement = false } = {}) => {
    if (!isCurrentScope(scope) || resultInFlight.current.has(r.id)) return;
    const token = {};
    resultInFlight.current.set(r.id, token);
    try {
      const result = complement ? await getRaceResult(r) : await readSavedRaceResult(r);
      if (isCurrentScope(scope) && result) setRaceResult(result);
    } catch (error) {
      console.warn('[Venue] result refresh failed:', error?.message || error);
    } finally {
      if (resultInFlight.current.get(r.id) === token) resultInFlight.current.delete(r.id);
    }
  };

  // 外部補完は同一レースで重ねない。この待ち時間はDBの表示pollを止めない。
  const completeRaceData = async (r, es, { initial = false, scope } = {}) => {
    const currentRace = () => latestRaceRef.current?.id === r.id ? latestRaceRef.current : r;
    const canCollect = () => isCurrentScope(scope) && !['finished', 'cancelled'].includes(currentRace().status)
      && !['CANCELLED', 'POSTPONED'].includes(currentRace().schedule_status);
    if (!canCollect() || collectionInFlight.current.has(r.id)) return;
    const token = {};
    collectionInFlight.current.set(r.id, token);
    const sectionKey = `${r.race_date}_${String(r.venue_code).padStart(2, '0')}_${r.race_number}`;
    const collect = async (type) => {
      if (!canCollect()) return;
      try {
        await fetchOnlineData(type, r.race_date, r.venue_code, r.race_number, r.id);
      } catch (error) {
        console.warn(`[Venue] ${type} supplement failed:`, sectionKey, error?.message || error);
      }
      if (isCurrentScope(scope)) await readSavedDetail({ force: true, scope });
    };
    try {
      const hasSection = (es || []).some((e) => e.section_points != null || e.section_st != null || !!e.section_finishes || e.section_momentum != null);
      if (!hasSection && !sectionFetchTried.current.has(sectionKey)) {
        sectionFetchTried.current.add(sectionKey);
        await collect('section');
      }
      if (!canCollect()) return;
      const activeEntries = (es || []).filter((e) => !e.is_absent && !e.is_scratched);
      const hasCompleteExhibition = activeEntries.length > 0 && activeEntries.every((e) => e.exhibition_time != null && e.exhibition_st != null);
      const minsToDeadline = (Date.parse(currentRace().deadline || '') - Date.now()) / 60000;
      const initialExhibition = initial && !hasCompleteExhibition && minsToDeadline <= 60 && minsToDeadline >= -30 && !exhibitionFetchTried.current.has(sectionKey);
      if (initialExhibition || (!initial && minsToDeadline <= 60 && minsToDeadline > 0)) {
        if (initialExhibition) exhibitionFetchTried.current.add(sectionKey);
        await collect('exhibition');
      }
      const minsToOddsDeadline = (Date.parse(currentRace().deadline || '') - Date.now()) / 60000;
      if (!initial && minsToOddsDeadline <= 25 && minsToOddsDeadline > 0) await collect('odds');
    } finally {
      if (collectionInFlight.current.get(r.id) === token) collectionInFlight.current.delete(r.id);
    }
  };

  const loadDetail = async () => {
    if (!selectedId) return;
    ++detailSeq.current;
    const scope = captureScope();
    const r = raceList.find((x) => x.id === selectedId);
    // 切替直後に前レースの艇・結果を新しいレース名の下へ表示しない。
    setEntries([]);
    setRaceResult(null);
    latestRaceRef.current = r || null;
    setRace(r || null);
    if (!r) return;
    const saved = await readSavedDetail({ initialRace: r, refreshList: false, scope });
    if (!saved) return;
    // 閲覧では外部補完を開始しない(一般・匿名はDB読取だけ)。
    void refreshRaceResult(saved.race, scope);
  };
  useEffect(() => {
    loadDetail().catch((e) => console.warn("[Venue] detail load failed:", e?.message || e));
  }, [selectedId, races.length]);

  // 締切直前にバックエンドで保存された予想・結果を、ページを開いたままでも反映する。
  // loadDetailのように表示を一度クリアせず、保存値だけを静かに読み直す。
  const refreshPredictions = async ({ force = false } = {}) => {
    if (!selectedId) return;
    if (!force && typeof document !== "undefined" && document.hidden) return;
    const scope = captureScope();
    // DB poll同士だけをまとめる。手動更新・別レースは遅い旧読取を待たない。
    if (!force && savedRefreshInFlight.current && isCurrentScope(savedRefreshInFlight.current.scope)) return;
    const token = { scope };
    savedRefreshInFlight.current = token;
    try {
      const saved = await readSavedDetail({ force, scope });
      if (!saved) return;
      void refreshRaceResult(saved.race, saved.scope);
    } finally {
      if (savedRefreshInFlight.current === token) savedRefreshInFlight.current = null;
    }
  };

  const refreshDeadlineMs = Date.parse(race?.deadline || '');
  const nearDeadline = Number.isFinite(refreshDeadlineMs) && Math.abs(Date.now() - refreshDeadlineMs) <= 30 * 60 * 1000;
  useEffect(() => {
    if (!selectedId || !visibleRace) {
      const waitingTimer = window.setInterval(() => { if (!document.hidden) void loadList(); }, 90000);
      return () => window.clearInterval(waitingTimer);
    }
    // 締切前後30分は20秒、それ以外は90秒。外部補完の完了を待たず保存値を読む。
    const intervalId = window.setInterval(() => {
      void refreshPredictions();
    }, nearDeadline ? 20000 : 90000);
    return () => window.clearInterval(intervalId);
  }, [selectedId, visibleRace, race?.deadline, nearDeadline, selectedDate, code]);

  const refreshAll = async () => {
    if (!(selectedId && visibleRace)) {
      await loadList({ force: true });
      return;
    }
    await refreshPredictions({ force: true });
    // 外部補完は管理者の明示操作のみ(閲覧時の自動補完は権限エラーになるため行わない)。
    if (!isAdmin || !race?.id) return;
    const scope = captureScope();
    await completeRaceData(race, entries, { scope });
    await refreshRaceResult(race, scope, { complement: true });
  };

  if (loading && !raceList.length) return <div className="py-24 text-center text-slate-500">{selectedDate} のレースを読み込み中…</div>;
  if (!raceList.length) return <div className="space-y-4"><Link to="/" className="text-blue-400 text-sm">← レース場一覧へ</Link><div className="space-y-4 py-16 text-center text-sm text-slate-500"><p>{listNotice || `${selectedDate} のレース情報をまだ取得できていません`}</p><button type="button" onClick={()=>void loadList()} className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-semibold text-slate-700">再読込</button></div></div>;

  return (
    <div className="text-slate-900 space-y-3">
      {/* ヘッダー */}
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <Link to="/" className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 flex items-center gap-2 text-xs font-semibold">
          <ArrowLeft className="w-4 h-4" /><span className="hidden xs:inline">レース場一覧</span>
        </Link>
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-blue-600/15 border border-blue-500/30 flex items-center justify-center shrink-0">
            <Waves className="w-4 h-4 text-blue-400" />
          </div>
          <div className="min-w-0">
            <div className="font-black text-lg sm:text-xl truncate">{venueName}</div>
            <div className="text-[9px] sm:text-[10px] tracking-widest text-slate-500">VENUE {String(code).padStart(2, "0")} · {selectedDate}</div>
          </div>
        </div>
        <button onClick={refreshAll} className="ml-auto h-9 min-w-9 px-3 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 flex items-center justify-center gap-2 text-xs font-semibold">
          <RefreshCw className="w-4 h-4" /><span className="hidden sm:inline">更新</span>
        </button>
      </div>

      {listNotice && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-6 text-amber-900">{listNotice}</p>}

      {/* 1R-12R タブ */}
      <div className="flex gap-1.5 overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch] pb-1">
        {raceList.map((r) => (
          <button key={r.id} onClick={() => setSelectedId(r.id)}
            className={cn("min-w-[48px] h-10 rounded-md border text-xs font-bold transition active:scale-95 flex flex-col items-center justify-center",
              r.id === selectedId ? "bg-[#f9c836] text-slate-950 border-amber-300" :
              r.status === "finished" ? "bg-white text-slate-600 border-slate-200" :
              "bg-slate-50 text-slate-700 border-slate-300 hover:border-slate-500")}>
            <span>{r.race_number}R</span>
            {r.exhibition_ready && r.id !== selectedId && <span className="text-[8px] text-blue-500">展</span>}
          </button>
        ))}
      </div>

      {visibleRace && (
        <RaceScreen
          key={race.id}
          race={race}
          entries={entries}
          raceResult={raceResult}
          nextOpenRace={nextOpenRace || null}
          onSelectNextRace={() => nextOpenRace && setSelectedId(nextOpenRace.id)}
          onReloadSaved={() => refreshPredictions({ force: true })}
        />
      )}
    </div>
  );
}