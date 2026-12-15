import { AlertTriangle, Info } from "lucide-react";
import { count, dateText, identityLabel, issueLabel } from "@/lib/motorLabClient";

/** この画面で言えないこと・前提を必ず出す。 */
export default function MotorLabNotes({ meet, motor }) {
  const issues = (meet?.issues || []).slice(0, 6);
  return (
    <section className="mt-3 space-y-2">
      <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-3 sm:p-4">
        <h2 className="flex items-center gap-1.5 text-[13px] font-bold text-amber-800">
          <AlertTriangle className="h-3.5 w-3.5" />この数字の前提
        </h2>
        <ul className="mt-1.5 space-y-1 text-[11px] leading-relaxed text-amber-900">
          <li>・モーターの交換期は公式情報を取得できていないため、識別は<strong>同一開催内の暫定</strong>です。開催をまたいだ長期成績は表示しません。</li>
          <li>・着順には選手の能力・進入コース・枠順が混ざります。<strong>選手の効果とモーターの効果は分離できません</strong>。</li>
          <li>・部品交換の公式データは未取得です（推測で補いません）。</li>
          <li>・周回数は公式データに無いため未確認です。同一開催の中央値より15%以上速いレースは短縮周回の疑いとしてタイム集計から除外し、除外件数を表示します。</li>
          <li>・気象による補正は行っていません。「コース・級別補正後の残差」は気象が揃う行に限った着順の差で、気象補正の結果ではありません。</li>
          <li>・安定板・周回減の公式値は未取得のため、周回数を揃えた比較はできていません。</li>
          <li>・照合は同一レース・同一艇番に加え、確認できる登録番号と氏名を突き合わせています。結果に登録番号が無い艇は「艇番のみ」と表示し、登録番号で照合済みとは扱いません。</li>
          <li>・母数3件未満は参考値です。欠損は「—」で示し、推定値では埋めません。</li>
          {motor ? (
            <li>・V9の<strong>motor_trend</strong>は「選手と環境補正をかけた着順の傾向」であり、モーター単体の性能ではありません。ここでは表示しません。</li>
          ) : null}
        </ul>
      </div>

      {meet ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4">
          <h2 className="flex items-center gap-1.5 text-[13px] font-bold text-slate-800">
            <Info className="h-3.5 w-3.5 text-slate-500" />データの状態
          </h2>
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-600">
            <span>開催識別: {identityLabel[meet.meet_identity] || "未確認"}</span>
            <span>対象日: {count(meet.race_dates?.length)}日（{dateText(meet.race_dates?.[0])}〜）</span>
            <span>レース: {count(meet.race_count)}R</span>
            <span>未確定: {count(meet.pending_races)}R</span>
            <span>気象未取得: {count(meet.wind_missing)}艇</span>
            {motor?.stats?.verification ? (
              <span>
                照合: 登録番号＋氏名 {count(motor.stats.verification.registration_and_name)}艇 /
                登録番号のみ {count(motor.stats.verification.registration_only)}艇 /
                艇番のみ {count(motor.stats.verification.boat_only)}艇
              </span>
            ) : null}
          </div>
          {issues.length ? (
            <div className="mt-2 rounded-xl bg-slate-50 px-2.5 py-2">
              <div className="text-[10px] font-bold text-slate-500">結合できなかった内訳</div>
              <ul className="mt-1 space-y-0.5 text-[11px] text-slate-600">
                {issues.map((issue, index) => (
                  <li key={`${issue.race_key}-${issue.reason}-${index}`}>
                    {issue.race_key}{issue.boat ? `・${issue.boat}号艇` : ""} — {issueLabel[issue.reason] || issue.reason}
                  </li>
                ))}
              </ul>
              {meet.issue_count > issues.length ? <div className="mt-1 text-[10px] text-slate-400">ほか {meet.issue_count - issues.length}件</div> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}