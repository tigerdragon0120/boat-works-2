import { Link } from "react-router-dom";
import { BellRing, BookOpen, FlaskConical, Home, Menu } from "lucide-react";
import { cn } from "@/lib/utils";
import { activeBottomKey } from "@/components/layout/navConfig";

// スマホ・タブレット縦用の下部ナビ。5項目までに固定する。
export default function BottomNav({ pathname, onOpenLabs, onOpenOther }) {
  const activeKey = activeBottomKey(pathname);
  const items = [
    { key: "race", label: "レース", icon: Home, to: "/" },
    { key: "labs", label: "研究室", icon: BookOpen, onClick: onOpenLabs },
    { key: "ai", label: "AI研究", icon: FlaskConical, to: "/ai-lab" },
    { key: "alerts", label: "通知", icon: BellRing, to: "/alerts" },
    { key: "other", label: "その他", icon: Menu, onClick: onOpenOther },
  ];

  const itemClass = (active) => cn(
    "flex min-h-[52px] flex-1 flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[10px] font-semibold",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500",
    active ? "text-sky-700" : "text-slate-500",
  );

  return (
    <nav
      aria-label="下部ナビゲーション"
      className="fixed inset-x-0 bottom-0 z-40 flex border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_14px_rgba(15,23,42,0.06)] backdrop-blur lg:hidden"
    >
      {items.map((item) => {
        const Icon = item.icon;
        const active = activeKey === item.key;
        const content = (
          <>
            <Icon className="h-5 w-5" aria-hidden="true" />
            <span>{item.label}</span>
          </>
        );
        if (item.to) {
          return (
            <Link key={item.key} to={item.to} className={itemClass(active)} aria-current={active ? "page" : undefined}>
              {content}
            </Link>
          );
        }
        return (
          <button key={item.key} type="button" onClick={item.onClick} className={itemClass(active)} aria-current={active ? "page" : undefined} aria-haspopup="dialog">
            {content}
          </button>
        );
      })}
    </nav>
  );
}