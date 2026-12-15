import { Link } from "react-router-dom";
import { RefreshCw } from "lucide-react";

// 研究室共通の見出し。余白・見出し階層・チップ(母数/期間/最終更新/状態)を揃える。
// onRefresh を渡すと、保持している読取キャッシュを無視して取り直すボタンを出す。
export default function LabHeader({ eyebrow, title, icon: Icon, description, notes = [], chips = [], links = [], onRefresh, refreshing = false }) {
  return (
    <header className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[11px] font-bold tracking-widest text-sky-600">
            {Icon ? <Icon className="h-4 w-4" aria-hidden="true" /> : null}
            {eyebrow}
          </div>
          <h1 className="mt-1 text-[22px] font-black leading-tight text-slate-900 sm:text-[26px]">{title}</h1>
          {description ? (
            <p className="mt-1 max-w-[72ch] text-[12px] leading-relaxed text-slate-600 sm:text-[13px]">{description}</p>
          ) : null}
        </div>
        {links.length || onRefresh ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {links.length ? (
              <nav aria-label="他の研究室" className="flex flex-wrap gap-1.5">
                {links.map((link) => (
                  <Link
                    key={link.to}
                    to={link.to}
                    className="inline-flex min-h-[44px] items-center rounded-full border border-slate-200 px-3.5 text-[11px] font-semibold text-slate-600 hover:border-sky-300 hover:text-sky-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                  >
                    {link.label}
                  </Link>
                ))}
              </nav>
            ) : null}
            {onRefresh ? (
              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-slate-200 px-3.5 text-[11px] font-semibold text-slate-600 hover:border-sky-300 hover:text-sky-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-50"
              >
                <RefreshCw className={refreshing ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} aria-hidden="true" />
                再読込
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {chips.length ? (
        <dl className="mt-2.5 flex flex-wrap gap-1.5">
          {chips.map((chip) => (
            <div key={chip.label} className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1">
              <dt className="text-[10px] font-semibold text-slate-500">{chip.label}</dt>
              <dd className="text-[12px] font-bold text-slate-900">{chip.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {notes.length ? (
        <ul className="mt-2 space-y-0.5 text-[11px] leading-relaxed text-slate-500">
          {notes.map((note) => (
            <li key={note} className="flex gap-1.5">
              <span aria-hidden="true" className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-slate-300" />
              <span>{note}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </header>
  );
}