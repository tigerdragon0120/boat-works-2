import { Link } from "react-router-dom";
import { BookOpen, Database, Gauge, ListOrdered, Users } from "lucide-react";
import AiResearchTodayCard from "@/components/aiLab/AiResearchTodayCard";

// トップの研究室入口。AI研究カード(既存)と合わせて6つの行き先に絞り、重複カードを作らない。
const TILES = [
  { key: "venue", to: "/lab", label: "24場研究室", desc: "水面と実測", icon: BookOpen },
  { key: "racer", to: "/racer-lab", label: "選手研究室", desc: "登録番号で検索", icon: Users },
  { key: "motor", to: "/motor-lab", label: "モーター研究室", desc: "開催内の実測", icon: Gauge },
];

const tileClass =
  "flex min-h-[56px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-left transition hover:border-sky-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500";

export default function HomeResearchEntry() {
  const scrollToRaces = () => {
    const target = document.getElementById("today-races");
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    target.focus({ preventScroll: true });
  };

  return (
    <section aria-label="研究室と本日のレース" className="space-y-1.5">
      <AiResearchTodayCard />
      <div className="grid grid-cols-2 gap-1.5">
        <button type="button" onClick={scrollToRaces} className={tileClass}>
          <ListOrdered className="h-4 w-4 shrink-0 text-sky-600" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block truncate text-[12px] font-bold text-slate-900">本日のレース</span>
            <span className="block truncate text-[10px] text-slate-500">24場の開催状況</span>
          </span>
        </button>
        {TILES.map((tile) => {
          const Icon = tile.icon;
          return (
            <Link key={tile.key} to={tile.to} className={tileClass}>
              <Icon className="h-4 w-4 shrink-0 text-sky-600" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block truncate text-[12px] font-bold text-slate-900">{tile.label}</span>
                <span className="block truncate text-[10px] text-slate-500">{tile.desc}</span>
              </span>
            </Link>
          );
        })}
        <Link to="/ai-lab?focus=quality" className={`${tileClass} col-span-2`}>
          <Database className="h-4 w-4 shrink-0 text-sky-600" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block truncate text-[12px] font-bold text-slate-900">データ蓄積</span>
            <span className="block truncate text-[10px] text-slate-500">収集品質と実測件数（AIデータ研究室）</span>
          </span>
        </Link>
      </div>
    </section>
  );
}