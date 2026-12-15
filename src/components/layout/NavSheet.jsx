import { useEffect } from "react";
import { Link } from "react-router-dom";
import { X } from "lucide-react";

// 下部シート。研究室と その他 の実導線を並べる。Escで閉じ、背景はスクロールさせない。
export default function NavSheet({ open, onClose, title, items }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="メニューを閉じる" onClick={onClose} className="absolute inset-0 h-full w-full bg-slate-900/30" />
      <div className="absolute inset-x-0 bottom-0 rounded-t-2xl border-t border-slate-200 bg-white pb-[calc(env(safe-area-inset-bottom)+0.5rem)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-1.5">
          <h2 className="text-[13px] font-bold text-slate-900">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <X className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">閉じる</span>
          </button>
        </div>
        <nav aria-label={title} className="p-2">
          <ul className="space-y-1">
            {items.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.to}>
                  <Link
                    to={item.to}
                    onClick={onClose}
                    aria-current={item.active ? "page" : undefined}
                    className={`flex min-h-[48px] items-center gap-3 rounded-xl px-3 text-[13px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
                      item.active ? "bg-sky-50 text-sky-700" : "text-slate-700 hover:bg-slate-50"}`}
                  >
                    {Icon ? <Icon className="h-4 w-4 shrink-0" aria-hidden="true" /> : null}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{item.label}</span>
                      {item.desc ? <span className="block truncate text-[10px] font-normal text-slate-500">{item.desc}</span> : null}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
    </div>
  );
}