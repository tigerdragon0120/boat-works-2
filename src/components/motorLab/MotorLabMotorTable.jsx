import { Link } from "react-router-dom";
import { diffText, num, pct, raceTimeText } from "@/lib/motorLabClient";

const Cell = ({ children, strong }) => (
  <td className={`whitespace-nowrap px-2 py-2 text-right ${strong ? "font-bold text-slate-900" : "text-slate-700"}`}>{children}</td>
);

export default function MotorLabMotorTable({ motors = [], venueCode, meetKey, from }) {
  if (!motors.length) return <p className="mt-2 text-[12px] text-slate-500">この開催のモーター実績はまだありません。</p>;
  return (
    <div className="mt-2 overflow-x-auto rounded-xl border border-slate-200">
      <table className="min-w-[720px] w-full text-[12px]">
        <thead className="bg-slate-50 text-[10px] font-semibold text-slate-500">
          <tr>
            <th className="sticky left-0 z-10 bg-slate-50 px-2 py-2 text-left">No</th>
            <th className="px-2 py-2 text-right">公式2連</th>
            <th className="px-2 py-2 text-right">公式3連</th>
            <th className="px-2 py-2 text-right">出走</th>
            <th className="px-2 py-2 text-right">平均着順</th>
            <th className="px-2 py-2 text-right">コース補正</th>
            <th className="px-2 py-2 text-right">3連対率</th>
            <th className="px-2 py-2 text-right">平均ST</th>
            <th className="px-2 py-2 text-right">展示</th>
            <th className="px-2 py-2 text-right">実走</th>
            <th className="px-2 py-2 text-right">開催平均差</th>
          </tr>
        </thead>
        <tbody>
          {motors.map((motor) => (
            <tr key={motor.motor_key || motor.motor_number} className="border-t border-slate-100 hover:bg-sky-50/50">
              <td className="sticky left-0 z-10 bg-white px-2 py-2">
                <Link to={`/motor-lab/${venueCode}/${motor.motor_number}?meet=${encodeURIComponent(meetKey || "")}&from=${encodeURIComponent(from || `/motor-lab/${venueCode}`)}`}
                  className="font-bold text-sky-700 hover:underline">{motor.motor_number}</Link>
              </td>
              <Cell strong>{pct(motor.official?.m2)}</Cell>
              <Cell>{pct(motor.official?.m3)}</Cell>
              <Cell>{motor.stats?.runs ?? "—"}</Cell>
              <Cell strong>{num(motor.stats?.avg_finish)}</Cell>
              <Cell>{diffText(motor.stats?.residual)}</Cell>
              <Cell>{pct(motor.stats?.top3_rate)}</Cell>
              <Cell>{num(motor.stats?.avg_st, 3)}</Cell>
              <Cell>{num(motor.stats?.avg_exhibition)}</Cell>
              <Cell>{raceTimeText(motor.stats?.avg_race_time)}</Cell>
              <Cell>{diffText(motor.relative?.diff)}</Cell>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}