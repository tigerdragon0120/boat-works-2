import { Sparkles } from "lucide-react";
import { LAB_LEVEL, count } from "@/lib/venueLabClient";
import VenueLabInsufficient from "./VenueLabInsufficient";

export default function VenueLabFindingsPanel({ findings = [] }) {
  const solid = findings.filter((item) => item.level !== "INSUFFICIENT");
  const weak = findings.filter((item) => item.level === "INSUFFICIENT");
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <Sparkles className="h-4 w-4 text-sky-600" />データから発見した特徴
      </h2>
      <p className="mt-1 text-[12px] text-slate-500">すべて母数（n）付き。母数が少ないものは「参考」「不足」として区別します。</p>

      {solid.length ? (
        <ul className="mt-3 space-y-2">
          {solid.map((item) => {
            const level = LAB_LEVEL[item.level] || LAB_LEVEL.REFERENCE;
            return (
              <li key={item.key} className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-[13px] leading-relaxed text-slate-800">{item.text}</p>
                  <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${level.tone}`}>{level.label}</span>
                </div>
                <div className="mt-1 text-[10px] text-slate-400">母数 n={count(item.sample)}</div>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="mt-3">
          <VenueLabInsufficient title="特徴を言えるだけの母数がありません">
            レース数が増えると、コース・決まり手・配当の傾向を母数付きで表示します。
          </VenueLabInsufficient>
        </div>
      )}

      {weak.length ? (
        <div className="mt-3 space-y-1 rounded-xl bg-amber-50/60 px-3 py-2">
          <div className="text-[11px] font-bold text-amber-800">参考・母数不足（断定しません）</div>
          {weak.map((item) => (
            <p key={item.key} className="text-[11px] leading-relaxed text-amber-900/80">{item.text}</p>
          ))}
        </div>
      ) : null}
    </section>
  );
}