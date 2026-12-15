import { Link } from "react-router-dom";
import { BellRing, BookOpen, ChevronDown, FlaskConical, Home, Menu } from "lucide-react";
import { cn } from "@/lib/utils";
import { isAiActive, isAlertActive, isLabActive, isOtherActive, isRaceActive } from "@/components/layout/navConfig";

const itemClass = (active) => cn(
  "inline-flex h-11 items-center gap-1.5 rounded-lg px-3 text-[13px] font-semibold transition-colors",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-1",
  active ? "bg-sky-50 text-sky-700" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
);

// タブレット横・PC用の上部ナビ。項目は5つに整理し、研究室と その他 はシートで開く。
export default function TopNav({ pathname, onOpenLabs, onOpenOther, otherActive }) {
  const race = isRaceActive(pathname);
  const lab = isLabActive(pathname);
  const ai = isAiActive(pathname);
  const alerts = isAlertActive(pathname);
  const other = otherActive ?? isOtherActive(pathname);

  return (
    <nav aria-label="メインナビゲーション" className="hidden items-center gap-0.5 lg:flex">
      <Link to="/" className={itemClass(race)} aria-current={race ? "page" : undefined}>
        <Home className="h-4 w-4" aria-hidden="true" />レース
      </Link>
      <button type="button" onClick={onOpenLabs} className={itemClass(lab)} aria-current={lab ? "page" : undefined} aria-haspopup="dialog">
        <BookOpen className="h-4 w-4" aria-hidden="true" />研究室<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <Link to="/ai-lab" className={itemClass(ai)} aria-current={ai ? "page" : undefined}>
        <FlaskConical className="h-4 w-4" aria-hidden="true" />AI研究
      </Link>
      <Link to="/alerts" className={itemClass(alerts)} aria-current={alerts ? "page" : undefined}>
        <BellRing className="h-4 w-4" aria-hidden="true" />通知
      </Link>
      <button type="button" onClick={onOpenOther} className={itemClass(other)} aria-current={other ? "page" : undefined} aria-haspopup="dialog">
        <Menu className="h-4 w-4" aria-hidden="true" />その他
      </button>
    </nav>
  );
}