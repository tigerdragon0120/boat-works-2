import { Wind } from "lucide-react";
import { diffText, num } from "@/lib/motorLabClient";

const Box = ({ label, value, note }) => (
  <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-center">
    <div className="text-[10px] text-slate-500">{label}</div>
    <div className="text-[15px] font-bold text-slate-900">{value}</div>
    {note ? <div className="text-[9px] text-slate-400">{note}</div> : null}
  </div>
);

export default function MotorLabConditionPanel({ motor }) {
  const conditions = motor?.conditions || {};
  const measured = Number(conditions.measured_runs) || 0;
  const corrected = Number(conditions.course_corrected_n) || 0;
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <Wind className="h-4 w-4 text-sky-600" />条件を揃えた比較（気象補正なし）
      </h2>
      <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
        風速・波高・水温が実測で揃ったレースだけを対象にしています。揃わないレースは分母から外し、件数を表示します。
        下段の残差は「同じ開催・同じ進入コース（級別の母数が3件以上あれば級別も）の平均着順」との差で、負の値ほど良い走りです。
        <strong className="text-slate-700">気象による補正は行っていません</strong>。気象が揃った行だけを見た比較です。
      </p>

      {measured ? (
        <>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Box label="条件が揃う出走" value={`${measured}走`} note={`揃わない ${Number(conditions.missing_runs) || 0}走`} />
            <Box label="補正前 平均着順" value={num(conditions.raw_avg_finish)} note={`n=${measured}`} />
            <Box label="コース・級別補正後の残差" value={diffText(conditions.course_corrected_residual)} note={`n=${corrected}`} />
            <Box label="平均風速・波高" value={`${num(conditions.wind_avg, 1)}m / ${num(conditions.wave_avg, 1)}cm`} note="実測平均" />
          </div>
          {corrected < 3 ? (
            <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
              残差の母数が{corrected}件のため参考値です。3件未満では傾向として扱いません。
            </p>
          ) : null}
        </>
      ) : (
        <p className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-[12px] text-slate-500">
          気象が揃うレースがまだありません。条件を揃えた比較は作成できません（推定では埋めません）。
        </p>
      )}
      <p className="mt-2 text-[11px] text-slate-500">
        気象は確定結果に記録された実測のみを使います。安定板・周回数は公式値が未取得のため条件に含めていません。
        この残差は気象補正の結果ではなく、周回数・安定板を揃えた比較でもありません。
      </p>
    </section>
  );
}