import { Link } from "react-router-dom";
import { Users } from "lucide-react";
import { count } from "@/lib/motorLabClient";

export default function MotorLabRacerPanel({ motor, venueCode, from }) {
  const rows = motor?.evidence || [];
  const racers = new Map();
  for (const row of rows) {
    const reg = row.registration_number;
    if (!reg) continue;
    const current = racers.get(reg) || { reg, name: row.racer_name, rides: 0 };
    current.rides += 1;
    racers.set(reg, current);
  }
  const list = [...racers.values()].sort((a, b) => b.rides - a.rides);
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <Users className="h-4 w-4 text-sky-600" />この開催で搭乗した選手
      </h2>
      <p className="mt-1 text-[12px] text-slate-500">
        同じモーターでも搭乗選手が変わります。選手の力量とモーターの状態は分離できないため、組み合わせは「誰が乗ったか」の記録として扱います。
      </p>
      {list.length ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {list.map((item) => (
            <Link key={item.reg} to={`/racer-lab/${item.reg}?from=${encodeURIComponent(from || `/motor-lab/${venueCode}`)}`}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 px-2.5 py-1 text-[11px] text-slate-700 hover:border-sky-300 hover:bg-sky-50">
              <span className="font-mono text-[10px] text-slate-400">{item.reg}</span>
              {item.name || "—"}
              <span className="text-[10px] text-slate-400">{item.rides}走</span>
            </Link>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-[12px] text-slate-500">搭乗選手の記録はまだありません。</p>
      )}
      <p className="mt-2 text-[11px] text-slate-500">この開催の搭乗は{count(list.length)}名です。長期成績は交換期確認後にのみ扱います。</p>
    </section>
  );
}