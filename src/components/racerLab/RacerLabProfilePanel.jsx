import { IdCard } from "lucide-react";
import { dateText, num, timeText } from "@/lib/racerLabClient";

const Cell = ({ label, value }) => (
  <div className="rounded-xl bg-slate-50 px-3 py-2">
    <div className="text-[10px] text-slate-500">{label}</div>
    <div className="font-bold text-slate-900">{value}</div>
  </div>
);

export default function RacerLabProfilePanel({ profile, term }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <IdCard className="h-4 w-4 text-sky-600" />公式・既存プロフィール
      </h2>
      <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
        既存プロフィール（RacerProfile）と期別成績の取込データです。公式の公表値と、下段の実測値は集計方法が違うため混ぜていません。
        プロフィールの数値は取込日時ではなく、どの期の値か（対象期）を根拠に選んでいます。
      </p>

      {profile ? (
        <>
          <div className="mt-2 grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
            <Cell label="登録番号" value={<span className="font-mono">{profile.registration_number ?? "—"}</span>} />
            <Cell label="氏名" value={profile.racer_name || "—"} />
            <Cell label="級別" value={profile.player_class || "—"} />
            <Cell label="支部" value={profile.branch_name || "—"} />
            <Cell label="全国勝率" value={num(profile.national_win_rate)} />
            <Cell label="2連対率" value={num(profile.national_2rate)} />
            <Cell label="3連対率" value={num(profile.national_3rate)} />
            <Cell label="平均ST" value={num(profile.avg_st, 3)} />
          </div>
          <div className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600">
            <div className="font-bold text-slate-800">
              対象期: {profile.term_key || "特定できません"}
              {profile.period_from || profile.period_to
                ? `（${dateText(profile.period_from)}〜${dateText(profile.period_to)}）`
                : ""}
            </div>
            <div className="mt-0.5">{profile.note}</div>
            <div className="mt-1 text-slate-500">
              出典: {profile.source}。取込 {timeText(profile.fetched_at)}。F{profile.f_count ?? "—"} / L{profile.l_count ?? "—"}、年齢 {profile.age ?? "—"}・体重 {profile.weight ?? "—"}kg。
            </div>
            {profile.conflict ? (
              <div className="mt-1 font-semibold text-amber-700">
                同じ期の候補が複数あり内容が一致しません。混ぜずに1件だけ表示しています。
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <p className="mt-3 text-[13px] text-slate-500">公式プロフィールが未登録です（登録番号に一致するレコードがありません）。</p>
      )}

      <div className="mt-3 rounded-xl border border-slate-200">
        <div className="bg-slate-50 px-3 py-1.5 text-[11px] font-bold text-slate-500">期別成績（取込データ）</div>
        {term ? (
          <div className="px-3 py-2 text-[12px]">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-bold text-slate-800">{term.term_key || "期不明"}</span>
              <span className="text-slate-600">{dateText(term.period_from)}〜{dateText(term.period_to)}</span>
              <span className="text-slate-600">{term.player_class || "—"}・{term.branch_name || "—"}</span>
            </div>
            <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Cell label="出走数" value={term.race_count ?? "—"} />
              <Cell label="1着" value={term.first_count ?? "—"} />
              <Cell label="2着" value={term.second_count ?? "—"} />
              <Cell label="優勝" value={term.yusho_count ?? "—"} />
              <Cell label="勝率（取込値）" value={num(term.win_rate)} />
              <Cell label="複勝率（取込元表記）" value={num(term.fukusho_rate)} />
              <Cell label="平均ST（取込値）" value={num(term.avg_st, 3)} />
              <Cell label="期間" value={`${dateText(term.period_from)}〜`} />
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
              出典: {term.source}。取り込み済みの最新期のみ表示します。公式サイトの現行値との照合は未実施です。複勝率など定義が確認できない指標は取込元の表記のまま載せ、当アプリで再計算していません。
            </p>
          </div>
        ) : (
          <p className="px-3 py-2 text-[12px] text-slate-500">期別成績の取込データがありません。</p>
        )}
      </div>
    </section>
  );
}