import { Sparkles } from "lucide-react";
import { count, levelLabel } from "@/lib/racerLabClient";

export default function RacerLabTraitsPanel({ findings = [], stat }) {
  const ready = stat?.data_status === "READY";
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <Sparkles className="h-4 w-4 text-sky-600" />実績から言える特徴
      </h2>
      <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
        実測値から読み取れる傾向だけを載せています。母数10件未満の項目は表示せず、30件未満は「参考」と明示します。因果関係や将来の結果を示すものではありません。
      </p>

      {findings.length ? (
        <ul className="mt-2 space-y-2">
          {findings.map((finding) => (
            <li key={finding.key} className="rounded-xl border border-slate-200 px-3 py-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="min-w-0 flex-1 text-[13px] leading-relaxed text-slate-800">{finding.text}</p>
                <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                  finding.level === "OK" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-amber-200 bg-amber-50 text-amber-800"
                }`}>
                  {levelLabel[finding.level] || "参考"} n={count(finding.sample)}
                </span>
              </div>
              {finding.confound ? <p className="mt-1 text-[11px] leading-relaxed text-slate-500">※ {finding.confound}</p> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-[13px] text-slate-500">
          {ready
            ? "母数が10件に満たないため、特徴として断定できる項目はありません。走数が増えると自動的に表示されます。"
            : "実測データがまだ集計されていません。"}
        </p>
      )}

      <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
        比較する期間・場・コース構成が異なるため、数値の差は選手の能力差だけを示すものではありません。予想や買い目の根拠としても使用していません。
      </p>
    </section>
  );
}