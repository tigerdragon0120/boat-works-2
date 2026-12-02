import React, { useMemo, useState } from "react";
import { buildV5ScenarioForecast } from "@/lib/v5ScenarioEngine";
import StartTimingPanel from "@/components/race/StartTimingPanel";
import { formatRacerDisplayName } from "@/lib/racerIdentity";

const TABS = ["出走表", "スタート", "1マーク", "予想順位"];
const BOAT = {
  1: { fill: "#fff", text: "#111827", line: "#e5e7eb" },
  2: { fill: "#475569", text: "#fff", line: "#64748b" },
  3: { fill: "#e11d48", text: "#fff", line: "#fb7185" },
  4: { fill: "#2563eb", text: "#fff", line: "#60a5fa" },
  5: { fill: "#fbbf24", text: "#111827", line: "#fcd34d" },
  6: { fill: "#059669", text: "#fff", line: "#34d399" },
};

export default function RaceFlowSimulation({ entries = [], activePred, activeBoats = [] }) {
  const [tab, setTab] = useState("出走表");
  const forecast = useMemo(
    () => entries.length && activePred ? buildV5ScenarioForecast(entries, activePred) : null,
    [entries, activePred]
  );
  const topScenario = forecast?.scenarios?.[0] || null;

  return (
    <section className="mb-4 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2.5">
        <div>
          <div className="text-sm font-black text-slate-900">レース展開シミュレーション</div>
          <div className="text-[10px] text-slate-500">出走表・展示・既存予想を表示</div>
        </div>
        <span className="rounded-full bg-sky-50 px-2 py-1 text-[10px] font-bold text-sky-700">予想図</span>
      </div>
      <nav className="grid grid-cols-4 gap-1 border-b border-slate-200 bg-slate-50 p-1.5" aria-label="レース情報">
        {TABS.map((item) => (
          <button key={item} type="button" onClick={() => setTab(item)}
            className={"min-h-9 rounded-lg px-1 text-[11px] font-bold transition-colors " +
              (tab === item ? "bg-slate-900 text-white shadow-sm" : "text-slate-600 hover:bg-white")}>
            {item}
          </button>
        ))}
      </nav>
      <div className="p-3 sm:p-4">
        {tab === "出走表" && <QuickEntries entries={entries} activeBoats={activeBoats} />}
        {tab === "スタート" && <StartTimingPanel entries={entries} />}
        {tab === "1マーク" && <CourseDiagram entries={entries} scenario={topScenario} activeBoats={activeBoats} />}
        {tab === "予想順位" && <PredictionOrder entries={entries} activeBoats={activeBoats} />}
      </div>
    </section>
  );
}

function QuickEntries({ entries, activeBoats }) {
  const rows = [1, 2, 3, 4, 5, 6].map((n) => ({
    boat: n,
    entry: entries.find((item) => Number(item.boat_number) === n),
    score: activeBoats.find((item) => Number(item.boat_number) === n),
  }));
  return (
    <div className="overflow-x-auto">
      <div className="mb-2 text-[10px] font-semibold text-slate-500">選手名をタップせずに主要データを一覧できます</div>
      <table className="w-full min-w-[430px] text-left text-xs">
        <thead><tr className="border-b border-slate-200 text-[10px] text-slate-500">
          <th className="py-2 pr-2">艇</th><th className="py-2 pr-2">選手</th><th className="py-2 pr-2">級</th>
          <th className="py-2 pr-2 text-right">平均ST</th><th className="py-2 pr-2 text-right">展示ST</th><th className="py-2 text-right">総合力</th>
        </tr></thead>
        <tbody>{rows.map(({ boat, entry, score }) => (
          <tr key={boat} className="border-b border-slate-100 last:border-0">
            <td className="py-2 pr-2"><BoatBadge boat={boat} /></td>
            <td className="max-w-32 truncate py-2 pr-2 font-semibold text-slate-800">{formatRacerDisplayName(entry?.player_name) || "—"}{entry?.is_absent && <span className="ml-1 text-rose-600">欠場</span>}</td>
            <td className="py-2 pr-2 text-slate-600">{entry?.player_class || entry?.grade_class || "—"}</td>
            <td className="py-2 pr-2 text-right font-mono text-slate-700">{fmt(entry?.avg_st)}</td>
            <td className="py-2 pr-2 text-right font-mono text-slate-700">{fmt(entry?.exhibition_st)}</td>
            <td className="py-2 text-right font-bold text-slate-800">{score?.total_power != null ? Number(score.total_power).toFixed(0) : "—"}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function CourseDiagram({ entries, scenario, activeBoats }) {
  if (!scenario) return <EmptyState text="予想データが揃うと、1マークの展開予想を表示します。" />;
  const attacker = Number(scenario.key?.match(/^([1-6])_/)?.[1]) || 1;
  const order = [...new Set([attacker, ...(scenario.followers || [])])];
  const remaining = [...activeBoats].sort((a, b) => (b.first_power || b.total_power || 0) - (a.first_power || a.total_power || 0)).map((b) => Number(b.boat_number));
  for (let n = 1; n <= 6; n++) if (!order.includes(n)) order.push(remaining.find((x) => !order.includes(x)) || n);
  const positions = new Map(order.map((boat, index) => [boat, index]));
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div><div className="text-[10px] font-bold text-sky-700">V5 展開シナリオ</div><div className="font-black text-slate-900">{scenario.label}</div></div>
        <div className="rounded-xl bg-amber-50 px-3 py-1.5 text-right"><div className="text-[9px] text-amber-800">シナリオ確率</div><div className="text-lg font-black text-amber-900">{scenario.probability}%</div></div>
      </div>
      <div className="overflow-hidden rounded-xl border border-sky-100 bg-gradient-to-br from-sky-50 to-cyan-100">
        <svg viewBox="0 0 720 300" role="img" aria-label={"1マーク展開予想: " + scenario.label} className="block w-full">
          <text x="28" y="24" fill="#475569" fontSize="12" fontWeight="700">スタートライン</text>
          <line x1="90" y1="35" x2="90" y2="260" stroke="#ef4444" strokeWidth="3" strokeDasharray="7 6" />
          <circle cx="540" cy="150" r="27" fill="#fff" stroke="#f97316" strokeWidth="5" />
          <path d="M526 136 L554 164 M554 136 L526 164" stroke="#f97316" strokeWidth="3" />
          <text x="516" y="195" fill="#9a3412" fontSize="12" fontWeight="700">1マーク</text>
          {[1, 2, 3, 4, 5, 6].map((boat) => {
            const lane = Number(entries.find((e) => Number(e.boat_number) === boat)?.exhibition_course || boat);
            const y = 56 + (lane - 1) * 34;
            const rank = positions.get(boat) ?? 5;
            const endX = 465 + rank * 24;
            const endY = 117 + rank * 15;
            const color = BOAT[boat];
            const emphasized = rank < 3;
            return (
              <g key={boat} opacity={emphasized ? 1 : 0.38}>
                <path d={"M 104 " + y + " C 220 " + y + " 310 " + y + " 382 150 C 430 150 438 " + endY + " " + endX + " " + endY}
                  fill="none" stroke={color.line} strokeWidth={emphasized ? 5 : 3} strokeLinecap="round" />
                <circle cx={endX} cy={endY} r="15" fill={color.fill} stroke="#fff" strokeWidth="2" />
                <text x={endX} y={endY + 5} textAnchor="middle" fill={color.text} fontSize="14" fontWeight="900">{boat}</text>
              </g>
            );
          })}
          <text x="95" y="282" fill="#64748b" fontSize="11">進入コースと予想シナリオから描いた模式図</text>
        </svg>
      </div>
      <div className="mt-2 flex items-start gap-2 text-[10px] leading-relaxed text-slate-600">
        <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-bold">予想表示</span>
        <span>実際の航跡や確定した進路ではありません。確率は1着率ではなく、この展開シナリオが選ばれる割合です。</span>
      </div>
    </div>
  );
}

function PredictionOrder({ entries, activeBoats }) {
  const ranked = [...activeBoats].sort((a, b) => (b.first_power || b.total_power || 0) - (a.first_power || a.total_power || 0));
  if (!ranked.length) return <EmptyState text="予想順位データはまだありません。" />;
  const max = Math.max(...ranked.map((item) => Number(item.first_power ?? item.total_power ?? 0)), 1);
  return (
    <div>
      <div className="mb-2 text-xs font-black text-slate-900">艇別予想評価</div>
      <div className="space-y-2">{ranked.map((item, index) => {
        const boat = Number(item.boat_number);
        const value = Number(item.first_power ?? item.total_power ?? 0);
        const name = entries.find((e) => Number(e.boat_number) === boat)?.player_name;
        return <div key={boat} className="flex items-center gap-2">
          <span className="w-5 text-right text-xs font-black text-slate-500">{index + 1}</span><BoatBadge boat={boat} />
          <span className="w-20 truncate text-[11px] font-semibold text-slate-700">{formatRacerDisplayName(name) || "—"}</span>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-gradient-to-r from-sky-500 to-cyan-400" style={{ width: (value / max * 100) + "%" }} /></div>
          <span className="w-8 text-right text-xs font-bold text-slate-700">{value.toFixed(0)}</span>
        </div>;
      })}</div>
      <div className="mt-2 text-[10px] text-slate-500">表示値は予想エンジンの評価点です。勝率・確率ではありません。</div>
    </div>
  );
}

function BoatBadge({ boat }) {
  const color = BOAT[boat] || BOAT[1];
  return <span className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[11px] font-black" style={{ backgroundColor: color.fill, color: color.text }}>{boat}</span>;
}

function EmptyState({ text }) {
  return <div className="rounded-xl bg-slate-50 p-5 text-center text-xs text-slate-500">{text}</div>;
}

function fmt(value) {
  const n = Number(value);
  return value == null || !Number.isFinite(n) ? "—" : n.toFixed(2);
}
