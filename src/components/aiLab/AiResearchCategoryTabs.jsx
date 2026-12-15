import { CATEGORY_STATUS } from "@/lib/aiResearchClient";

export default function AiResearchCategoryTabs({ categories = [], value, onChange }) {
  return (
    <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
      {categories.map((block) => {
        const active = block.key === value;
        return (
          <button
            key={block.key}
            type="button"
            onClick={() => onChange(block.key)}
            className={`shrink-0 rounded-full border px-3 py-1.5 text-[12px] font-bold transition ${
              active ? "border-sky-600 bg-sky-600 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-sky-300"}`}
          >
            {block.label}
            <span className={`ml-1 text-[10px] font-semibold ${active ? "text-sky-100" : "text-slate-400"}`}>
              {block.findings}
            </span>
            {block.status !== "OK" ? (
              <span className={`ml-1 text-[9px] ${active ? "text-sky-100" : "text-amber-600"}`}>{CATEGORY_STATUS[block.status] || block.status}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}