import React, { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { racerLabLink, resolveRacerIdentity } from "@/lib/racerLink";
import PlayerPhoto from "@/components/race/PlayerPhoto";
import StartTimingPanel from "@/components/race/StartTimingPanel";
import LanePast10Table from "@/components/race/LanePast10Table";
import { formatRacerDisplayName } from "@/lib/racerIdentity";
import { base44 } from "@/api/base44Client";
import { useAuth } from "@/lib/AuthContext";

// 出走表・直前情報の実データだけを表示する。買い目・3連単・6艇評価・オッズは
// V9保存予想のパネル(V8RaceJourney)に一本化したため、ここでは扱わない。
const boatColors = {
  1: "bg-white text-black",
  2: "bg-slate-500 text-slate-900",
  3: "bg-rose-600 text-slate-900",
  4: "bg-blue-600 text-slate-900",
  5: "bg-amber-400 text-black",
  6: "bg-emerald-600 text-slate-900",
};

const rowTint = {
  1: "bg-white/[0.02]",
  2: "bg-white/[0.02]",
  3: "bg-rose-500/[0.06]",
  4: "bg-blue-500/[0.06]",
  5: "bg-amber-400/[0.06]",
  6: "bg-emerald-500/[0.06]",
};

const subTabs = ["出走表", "直前情報"];
const filterTabs = ["選手成績", "得点率早見", "枠番過去10走", "節間成績", "モーター履歴", "全国成績", "当地成績"];

// 選手名の表示整形は @/lib/racerIdentity に集約

export default function EntryTable({ race, entries, v8Forecasts = null }) {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [subTab, setSubTab] = useState("出走表");
  const [filter, setFilter] = useState("選手成績");
  const [tokutenEntries, setTokutenEntries] = useState(entries);
  const [tokutenLoading, setTokutenLoading] = useState(false);
  useEffect(() => { setTokutenEntries(entries); }, [entries]);
  // 得点率早見の取得は保存を伴うため、閲覧では自動実行しない。
  // 保存済みの値を表示し、取得は管理者が明示的に押した時だけ行う。
  const fetchTokuten = async () => {
    if (!isAdmin || tokutenLoading || !race?.id || !race?.race_date || !race?.venue_code) return;
    setTokutenLoading(true);
    try {
      await base44.functions.invoke("fetchBoatcastTokutenHayami", {
        race_date: race.race_date,
        venue_code: String(race.venue_code),
        race_number: Number(race.race_number || 1),
      });
      const fresh = await base44.entities.RaceEntry.filter({ race_id: race.id });
      if (Array.isArray(fresh) && fresh.length) setTokutenEntries(fresh);
    } catch (e) {
      console.error("得点率早見取得失敗", e);
    } finally { setTokutenLoading(false); }
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 overflow-hidden flex flex-col h-full">
      {/* レースタイトル */}
      <div className="px-3 sm:px-4 py-3 border-b border-slate-200">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="px-1.5 py-0.5 rounded bg-blue-500/15 border border-blue-400/30 text-blue-700 text-[11px] font-bold">{displayGrade(race.grade)}</span>
          {race.series_day && <span className="text-xs font-bold text-amber-600">{race.is_final_day ? "最終日" : `${race.series_day}日目`}</span>}
          {race.is_womens && <span className="text-pink-500 text-sm" title="女子戦">♥</span>}
          <div className="font-bold text-slate-900 text-sm sm:text-base truncate">{race.event_name || race.race_name || race.race_type || "一般"}</div>
        </div>
        <div className="text-[11px] text-slate-500 mt-1">{race.venue} · {race.race_number}R · 締切 {fmtTime(race.deadline)}</div>
      </div>

      {/* サブタブ */}
      <div className="px-2 sm:px-3 py-2 border-b border-slate-200 flex gap-1 overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch]">
        {subTabs.map((t) => (
          <button key={t} onClick={() => setSubTab(t)}
            className={cn("px-2.5 h-8 rounded-md text-xs font-bold whitespace-nowrap transition-colors", subTab === t ? "bg-[#f9c836] text-slate-950" : "text-slate-600 hover:text-slate-900 hover:bg-slate-100")}>
            {t}
          </button>
        ))}
      </div>

      {/* フィルタタブ (出走表時) */}
      {subTab === "出走表" && (
        <div className="px-2 sm:px-3 py-1.5 border-b border-slate-200 flex gap-1 overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch]">
          {filterTabs.map((t) => (
            <button key={t} onClick={() => setFilter(t)}
              className={cn("px-2 h-7 rounded text-[11px] font-semibold whitespace-nowrap transition-colors", filter === t ? "bg-slate-100 text-slate-900" : "text-slate-500 hover:text-slate-700")}>
              {t}
            </button>
          ))}
        </div>
      )}

      {/* メインコンテンツ */}
      <div className="flex-1 overflow-auto">
        {subTab === "出走表" && <>
          {filter === "得点率早見" && isAdmin && (
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-1.5">
              <span className="text-[10px] leading-4 text-slate-500">保存済みの値を表示しています。</span>
              <button type="button" onClick={() => void fetchTokuten()} disabled={tokutenLoading}
                className="h-8 shrink-0 rounded-md border border-slate-300 bg-white px-2 text-[11px] font-semibold text-slate-700 disabled:opacity-50">
                {tokutenLoading ? "取得中…" : "得点率を取得"}
              </button>
            </div>
          )}
          <EntryGrid entries={filter === "得点率早見" ? tokutenEntries : entries} filter={filter} race={race} v8Forecasts={v8Forecasts}/>
        </>}
        {subTab === "直前情報" && <ExhibitionInfo entries={entries} race={race} />}
      </div>
    </div>
  );
}

// フィルタ別の列定義 (boat+nameは固定、中央のデータ列を切替)
// ※ grid-cols-[...] はリテラル文字列として記述しTailwindのJITに検出させる
const filterCols = {
  "選手成績": {
    gridCls: "grid-cols-[28px_1fr_28px_40px_64px_64px] sm:grid-cols-[32px_1fr_36px_48px_76px_76px]",
    headers: ["FL", "ST", "全国勝率", "当地勝率"],
  },
  "得点率早見": {
    gridCls: "grid-cols-[28px_1fr_36px_42px_34px_34px_34px_34px_34px_34px] sm:grid-cols-[32px_1fr_42px_48px_40px_40px_40px_40px_40px_40px]",
    headers: ["順位", "得点率", "1着", "2着", "3着", "4着", "5着", "6着"],
  },
  "節間成績": {
    gridCls: "grid-cols-[28px_1fr_42px_42px_1fr_46px] sm:grid-cols-[32px_1fr_48px_48px_1fr_56px]",
    headers: ["Pts", "節ST", "今節着順", "勢い"],
  },
  "モーター履歴": {
    gridCls: "grid-cols-[28px_1fr_36px_46px_46px_36px_46px] sm:grid-cols-[32px_1fr_40px_54px_54px_40px_54px]",
    headers: ["MNo", "M2連", "M3連", "BNo", "B2連"],
  },
  "全国成績": {
    gridCls: "grid-cols-[28px_1fr_54px_46px_46px_28px_40px] sm:grid-cols-[32px_1fr_60px_54px_54px_36px_48px]",
    headers: ["勝率", "2連率", "3連率", "FL", "ST"],
  },
  "当地成績": {
    gridCls: "grid-cols-[28px_1fr_54px_46px_46px_28px_40px] sm:grid-cols-[32px_1fr_60px_54px_54px_36px_48px]",
    headers: ["勝率", "2連率", "3連率", "FL", "ST"],
  },
};

function EntryGrid({ entries, filter, race, v8Forecasts }) {
  const location = useLocation();
  // 外部データ更新でRaceEntryが一時重複しても、画面は1〜6号艇を各1件だけ表示する。
  const uniqueEntries = Array.from(
    new Map(
      [...(entries || [])]
        .filter((e) => Number(e?.boat_number) >= 1 && Number(e?.boat_number) <= 6)
        .sort((a, b) => new Date(a.updated_date || a.created_date || 0) - new Date(b.updated_date || b.created_date || 0))
        .map((e) => [Number(e.boat_number), e])
    ).values()
  ).sort((a, b) => Number(a.boat_number) - Number(b.boat_number));
  if (!uniqueEntries.length) return <Empty msg="出走表データがありません" />;
  if (filter === "枠番過去10走") return <LanePast10Table entries={uniqueEntries} race={race} v8Forecasts={v8Forecasts}/>;
  const scratchedBoats = race?.scratched_boats || [];
  const isScratched = (n) => scratchedBoats.includes(n);
  const cfg = filterCols[filter] || filterCols["選手成績"];

  return (
    <div className="text-[11px]">
      {/* ヘッダ行 */}
      <div className={cn("grid gap-1 px-2 py-1.5 bg-white border-b border-slate-200 text-slate-500 font-bold text-[10px] sticky top-0 items-center", cfg.gridCls)}>
        <div className="text-center">枠</div>
        <div>選手名</div>
        {cfg.headers.map((h) => <div key={h} className="text-center">{h}</div>)}
      </div>
      {uniqueEntries.map((e) => {
        const scratched = isScratched(e.boat_number) || e.is_scratched || e.is_absent;
        // 選手研究室への導線は展開表示と同じ共通ルール(登録番号の実フィールドのみ)に揃える。
        const who = resolveRacerIdentity({ entry: e });
        const racerLink = racerLabLink(who.registration, { race, location });
        const racerLabel = who.name || `#${e.boat_number}`;
        const racerSub = [who.registration ? `登録${who.registration}` : null, who.playerClass || null,
          who.branch ? `${who.branch}支部` : null].filter(Boolean).join("・");
        return (
          <div key={e.boat_number} className={cn("grid gap-1 px-2 py-2 border-b border-slate-200 items-center", cfg.gridCls, rowTint[e.boat_number], scratched && "opacity-40 bg-slate-100")}>
            <div className="flex justify-center">
              <span className={cn("w-6 h-6 rounded flex items-center justify-center font-black text-xs", boatColors[e.boat_number])}>{e.boat_number}</span>
            </div>
            <div className="min-w-0 flex items-center gap-1.5">
              <PlayerPhoto src={e.player_photo} registrationNumber={who.registration || undefined} alt={e.player_name} />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  {racerLink ? (
                    <Link to={racerLink.to} state={racerLink.state} title="選手研究室で見る"
                      className="inline-flex min-w-0 items-center gap-0.5 font-bold text-sky-700 text-xs hover:underline">
                      <span className="truncate">{racerLabel}</span><ChevronRight aria-hidden="true" className="h-3 w-3 shrink-0"/>
                    </Link>
                  ) : (
                    <span className="font-bold text-slate-900 text-xs truncate">{racerLabel}</span>
                  )}
                  {scratched && <span className="text-[9px] px-1 rounded bg-red-500 text-white font-bold shrink-0">欠場</span>}
                </div>
                <div className="text-[10px] text-slate-500 truncate">{racerSub || "登録番号を確認できません"}</div>
              </div>
            </div>
            {scratched ? (
              <>
                {cfg.headers.map((h) => <div key={h} className="text-center text-slate-400 text-[10px]">—</div>)}
              </>
            ) : renderDataCols(filter, e)}
          </div>
        );
      })}
    </div>
  );
}

// 出走表からモーター研究室へ渡す場コード(race_key = 日付_場_R)
const venueOfEntry = (e) => String(e?.race_key || "").split("_")[1] || "";

// フィルタ別のデータセル
function renderDataCols(filter, e) {
  const num = (v, d = 2) => (v != null ? Number(v).toFixed(d) : "—");
  const pct = (v) => (v != null ? `${v}%` : "—");

  switch (filter) {
    case "得点率早見":
      return [
        <div key="qr" className="text-center font-black text-slate-900">{e.qualifying_rank != null ? e.qualifying_rank : (e.series_rank ?? "—")}</div>,
        <div key="qp" className="text-center font-black text-amber-600">{num(e.qualifying_point_rate ?? e.point_rate)}</div>,
        ...[1,2,3,4,5,6].map(n => <div key={`if${n}`} className="text-center font-semibold text-slate-700">{num(e[`point_rate_if_${n}st`] ?? e[`point_rate_if_${n}nd`] ?? e[`point_rate_if_${n}rd`] ?? e[`point_rate_if_${n}th`])}</div>),
      ];
    case "節間成績":
      return [
        <div key="pts" className="text-center font-bold text-slate-900">{e.section_points != null ? e.section_points : "—"}</div>,
        <div key="sst" className="text-center font-mono text-slate-700">{num(e.section_st)}</div>,
        <div key="fin" className="text-center text-slate-700 truncate" title={e.section_finishes || ""}>{e.section_finishes || "—"}</div>,
        <div key="mom" className={cn("text-center font-bold", (e.section_momentum || 0) >= 60 ? "text-emerald-600" : (e.section_momentum || 0) >= 40 ? "text-amber-600" : "text-slate-600")}>{num(e.section_momentum, 0)}</div>,
      ];
    case "モーター履歴":
      return [
        <div key="mno" className="text-center font-bold text-slate-900">
          {e.motor_number ? (
            <Link to={`/motor-lab/${venueOfEntry(e)}/${e.motor_number}?from=${encodeURIComponent(`/race/${e.race_id || ""}`)}`}
              className="text-sky-700 hover:underline" title="モーター研究室で見る">{e.motor_number}</Link>
          ) : "—"}
        </div>,
        <div key="m2" className="text-center"><div className="font-bold text-slate-900">{pct(e.motor_f2_rate ?? e.motor_2rate)}</div></div>,
        <div key="m3" className="text-center text-slate-600">{pct(e.motor_f3_rate ?? e.motor_3rate)}</div>,
        <div key="bno" className="text-center font-bold text-slate-900">{e.boat_number_id || "—"}</div>,
        <div key="b2" className="text-center"><div className="font-bold text-slate-900">{pct(e.boat_f2_rate ?? e.boat_2rate)}</div></div>,
      ];
    case "全国成績":
      return [
        <div key="wr" className="text-center font-bold text-slate-900">{num(e.national_win_rate)}</div>,
        <div key="f2" className="text-center text-slate-700">{pct(e.national_f2_rate ?? e.national_2rate)}</div>,
        <div key="f3" className="text-center text-slate-600">{pct(e.national_f3_rate ?? e.national_3rate)}</div>,
        <div key="fl" className="text-center">{e.f_count > 0 ? <span className="text-rose-500 font-bold">F{e.f_count}</span> : <span className="text-slate-400">—</span>}</div>,
        <div key="st" className="text-center font-mono text-slate-700">{num(e.avg_st)}</div>,
      ];
    case "当地成績":
      return [
        <div key="wr" className="text-center font-bold text-slate-900">{num(e.local_win_rate)}</div>,
        <div key="f2" className="text-center text-slate-700">{pct(e.local_f2_rate ?? e.local_2rate)}</div>,
        <div key="f3" className="text-center text-slate-600">{pct(e.local_f3_rate ?? e.local_3rate)}</div>,
        <div key="fl" className="text-center">{e.f_count > 0 ? <span className="text-rose-500 font-bold">F{e.f_count}</span> : <span className="text-slate-400">—</span>}</div>,
        <div key="st" className="text-center font-mono text-slate-700">{num(e.avg_st)}</div>,
      ];
    default: // 選手成績
      return [
        <div key="fl" className="text-center">{e.f_count > 0 ? <span className="text-rose-500 font-bold">F{e.f_count}</span> : <span className="text-slate-400">—</span>}</div>,
        <div key="st" className="text-center font-mono text-slate-700">{num(e.avg_st)}</div>,
        <div key="nw" className="text-center"><div className="font-bold text-slate-900">{num(e.national_win_rate)}</div><div className="text-[9px] text-slate-500">2連{pct(e.national_f2_rate ?? e.national_2rate)}</div></div>,
        <div key="lw" className="text-center"><div className="font-bold text-slate-900">{num(e.local_win_rate)}</div><div className="text-[9px] text-slate-500">2連{pct(e.local_f2_rate ?? e.local_2rate)}</div></div>,
      ];
  }
}

function ExhibitionInfo({ entries, race }) {
  if (!entries.length) return <Empty msg="展示データがありません" />;
  const scratchedBoats = race?.scratched_boats || [];
  const isScratched = (n) => scratchedBoats.includes(n) || entries.find(e => e.boat_number === n)?.is_scratched || entries.find(e => e.boat_number === n)?.is_absent;
  return (
    <div className="p-2.5 sm:p-3 space-y-2.5">
      {/* スタート展示パネル */}
      <StartTimingPanel entries={entries} />
      {/* 各艇展示データ詳細 */}
      {entries.map((e) => {
        const hasEntryChange = e.exhibition_course != null && Number(e.exhibition_course) !== Number(e.boat_number);
        const scratched = isScratched(e.boat_number);
        return (
        <div key={e.boat_number} className={cn("flex items-center gap-2 rounded-lg border bg-white p-2", scratched ? "border-red-400/50 opacity-40 bg-slate-100" : hasEntryChange ? "border-amber-400/50" : "border-slate-200")}>
          <span className={cn("w-6 h-6 rounded flex items-center justify-center font-black text-xs", boatColors[e.boat_number])}>{e.boat_number}</span>
          <PlayerPhoto src={e.player_photo} registrationNumber={e.register_number || e.registration_number} alt={e.player_name} size="sm" />
          <span className="text-xs font-bold text-slate-900 w-20 truncate">{formatRacerDisplayName(e.player_name)}</span>
          {scratched && <span className="text-[9px] px-1 rounded bg-red-500 text-white font-bold shrink-0">欠場</span>}
          <div className="flex-1 grid grid-cols-4 gap-1 text-center text-[10px]">
            <div><div className="text-slate-500">展示T</div><div className="font-mono font-bold text-slate-900">{e.exhibition_time?.toFixed(2) || "—"}</div></div>
            <div><div className="text-slate-500">展示ST</div><div className="font-mono font-bold text-slate-900">{e.exhibition_st?.toFixed(2) || "—"}</div></div>
            <div><div className="text-slate-500">進入</div><div className={cn("font-bold", hasEntryChange ? "text-amber-600" : "text-slate-900")}>{e.exhibition_course || "—"}{hasEntryChange && <span className="ml-0.5 text-[8px] text-amber-600">変</span>}</div></div>
            <div><div className="text-slate-500">チルト</div><div className="font-bold text-slate-900">{e.tilt?.toFixed(1) || "—"}</div></div>
          </div>
        </div>
        );
      })}
    </div>
  );
}

function Empty({ msg }) {
  return <div className="py-12 text-center text-slate-500 text-sm">{msg}</div>;
}

function displayGrade(v) { const g = String(v || "").toUpperCase(); return !g || g === "GENERAL" ? "一般" : g; }
function fmtTime(v) { return v ? new Date(v).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }) : "--:--"; }