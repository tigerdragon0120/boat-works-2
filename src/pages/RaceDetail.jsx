import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, RefreshCw, Waves } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { getRaceEntries, readVenueRaceList } from "@/lib/raceScreenRead";
import { getRaceResult } from "@/lib/raceResultService";
import RaceScreen from "@/components/race/RaceScreen";
import { cn } from "@/lib/utils";

// /race/:id を開催場画面と同じレース画面にする。
// 表示する予想は保存済みのV9予想だけで、この画面から予想生成・保存は行わない。
export default function RaceDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [race, setRace] = useState(null);
  const [entries, setEntries] = useState([]);
  const [raceResult, setRaceResult] = useState(null);
  const [siblings, setSiblings] = useState([]);
  const [notice, setNotice] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  // レース切替や再読込が重なっても、最後に要求したレースの内容だけを表示する。
  const requestSeq = useRef(0);

  useEffect(() => {
    const request = ++requestSeq.current;
    let alive = true;
    const stale = () => !alive || request !== requestSeq.current;
    setLoading(true);
    setError(null);
    setNotice(null);
    setRace(null);
    setEntries([]);
    setRaceResult(null);
    setSiblings([]);
    let loaded = false;
    (async () => {
      const row = await base44.entities.Race.get(id);
      if (stale()) return;
      if (!row?.id) throw new Error("レースが見つかりません");
      setRace(row);
      loaded = true;
      const [freshEntries, result] = await Promise.all([
        getRaceEntries(row.id, row.race_key),
        getRaceResult(row).catch((e) => {
          console.warn("[RaceDetail] result read failed:", e?.message || e);
          return null;
        }),
      ]);
      if (stale()) return;
      setEntries(Array.isArray(freshEntries) ? freshEntries : []);
      setRaceResult(result || null);
      setLoading(false);
      // R選択用の同じ場・同じ日のレース一覧。取得できなくてもレース画面は表示する。
      try {
        const list = await readVenueRaceList({ venueCode: row.venue_code, raceDate: row.race_date });
        if (stale()) return;
        setSiblings(list);
      } catch (e) {
        if (stale()) return;
        setNotice("同じ日のレース一覧を確認できませんでした。表示中のレースはそのまま閲覧できます。");
        console.warn("[RaceDetail] race list read failed:", e?.message || e);
      }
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
          <button type="button" onClick={() => setReloadKey((k) => k + 1)}
            className="flex h-9 min-w-9 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100">
            <RefreshCw className="h-4 w-4" /><span className="hidden sm:inline">更新</span>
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
      />
    </div>
  );
}