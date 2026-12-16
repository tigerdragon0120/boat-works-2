import { AlertTriangle, IdCard } from "lucide-react";
import { dateText, num, timeText } from "@/lib/racerLabClient";

const Cell = ({ label, value }) => (
  <div className="rounded-xl bg-slate-50 px-3 py-2">
    <div className="text-[10px] text-slate-500">{label}</div>
    <div className="font-bold text-slate-900">{value}</div>
  </div>
);

const SOURCE_LABEL = {
  OFFICIAL_CURRENT: "公式の現行プロフィール",
  OFFICIAL_TERM: "公式の最新期別スナップショット",
  SAVED_TERM: "保存済み期別成績",
  PROFILE_TERM: "時点を特定した旧プロフィール",
  PROFILE_UNKNOWN: "時点不明の旧プロフィール",
};

export default function RacerLabProfilePanel({ profile, term, legacy }) {
  const sourceLabel = profile?.source_kind ? SOURCE_LABEL[profile.source_kind] || profile.source_kind : null;
  const current = profile?.current_class;
  const latest = profile?.latest_term_class;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex flex-wrap items-center gap-2 text-[15px] font-bold text-slate-900">
        <IdCard className="h-4 w-4 text-sky-600" />公式プロフィール
        {sourceLabel ? (
          <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-700">{sourceLabel}</span>
        ) : null}
      </h2>
      <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
        取得済みの公式選手成績スナップショットを第一の根拠にしています。期別の級別と現在の級別は別項目で示し、混ぜていません。
      </p>

      {profile ? (
        <>
          {profile.dataset_available === false ? (
            <div className="mt-2 flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              公式の最新スナップショットを読み取れていないため、保存済みデータを表示しています。現在の値としては扱いません。
            </div>
          ) : null}

          <div className="mt-2 grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
            <Cell label="登録番号" value={<span className="font-mono">{profile.registration_number ?? "—"}</span>} />
            <Cell label="氏名" value={profile.racer_name || "—"} />
            <Cell label="支部" value={profile.branch_name || "—"} />
            <Cell label="年齢・体重" value={`${profile.age ?? "—"}歳 / ${profile.weight ?? "—"}kg`} />
            <Cell label="勝率（原表）" value={num(profile.win_rate)} />
            <Cell label="複勝率（原表）" value={num(profile.fukusho_rate, 1)} />
            <Cell label="平均ST（原表）" value={num(profile.avg_st, 2)} />
            <Cell label="F / L" value={`${profile.f_count ?? "—"} / ${profile.l_count ?? "—"}`} />
            <Cell label="出走数" value={profile.race_count ?? "—"} />
            <Cell label="1着" value={profile.first_count ?? "—"} />
            <Cell label="2着" value={profile.second_count ?? "—"} />
            <Cell label="優出・優勝" value={`${profile.yushutsu_count ?? "—"} / ${profile.yusho_count ?? "—"}`} />
          </div>

          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-200 px-3 py-2">
              <div className="text-[10px] text-slate-500">最新期別の級別</div>
              <div className="text-[15px] font-black text-slate-900">{latest?.value || "—"}</div>
              <div className="mt-0.5 text-[10px] leading-relaxed text-slate-500">
                {latest
                  ? `${latest.term_key || "期不明"}・観測 ${dateText(latest.period_from)}〜${dateText(latest.period_to)}${latest.activation ? `・アプリ取込・有効化 ${latest.activation.jst}（JST）／${latest.activation.utc}（UTC）` : ""}${profile.prev_class ? `／前期 ${profile.prev_class}` : ""}`
                  : "期別の級別を確認できません"}
              </div>
              <div className="mt-0.5 text-[10px] leading-relaxed text-slate-500">
                公式の級別適用開始日は未確認です（推定しません）。
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 px-3 py-2">
              <div className="text-[10px] text-slate-500">現行の級別</div>
              <div className="text-[15px] font-black text-slate-900">{current?.value || "未確認"}</div>
              <div className="mt-0.5 text-[10px] leading-relaxed text-slate-500">
                {current
                  ? `${current.basis || ""}${current.date ? ` ${dateText(current.date)}${current.is_today ? "（当日）" : "（直近・当日ではありません）"}` : ""}`
                  : profile.current_class_conflict
                    ? "同じ日の公式出走表で級別が一致しないため未確認です。期別の級別を現在の級別として断定はしません。"
                    : "当日・直近の公式出走表で確認できる級別がありません。期別の級別を現在の級別として断定はしません。"}
              </div>
              {profile.current_class_unavailable ? (
                <div className="mt-0.5 text-[10px] font-semibold text-amber-700">
                  出走表を読み取れませんでした（{profile.current_class_error}）。再読込してください。
                </div>
              ) : null}
            </div>
          </div>

          {profile.class_conflict ? (
            <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900">
              現行級別と最新期別の級別が異なります（{current?.value} / {latest?.value}）。どちらも書き換えず、別項目で表示しています。
            </div>
          ) : null}
          {profile.conflict ? (
            <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
              同じ期の候補が複数あり内容が一致しません。混ぜずに1件だけ表示しています。
            </div>
          ) : null}

          <div className="mt-2 rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600">
            <div className="font-bold text-slate-800">
              出典: {profile.source}
              {profile.verified ? "（検証済みスナップショット）" : ""}
            </div>
            <div className="mt-0.5">{profile.note}</div>
            <div className="mt-1 text-slate-500">
              対象期 {profile.term_key || "特定できません"}・観測 {dateText(profile.period_from)}〜{dateText(profile.period_to)}
            </div>
            <div className="mt-1 text-slate-500">
              {profile.app_activated_dates
                ? `アプリへの取込・有効化 ${profile.app_activated_dates.jst}（JST）／${profile.app_activated_dates.utc}（UTC）`
                : "アプリへの取込・有効化日は未取得"}
              ・公式の級別適用開始日は未確認（推定しません）
            </div>
            <div className="mt-1 text-slate-500">
              勝率・複勝率・平均STは原表の表記のままです。複勝率を2連対率へは変換していません。
            </div>
          </div>

          {legacy ? (
            <div className="mt-2 rounded-xl border border-slate-200 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
              <span className="font-bold text-slate-700">旧プロフィール（参考）</span>
              ：{legacy.player_class || "—"}・勝率 {num(legacy.national_win_rate)}・年齢 {legacy.age ?? "—"}・
              {legacy.term_key ? `${legacy.term_key}時点` : "対象期不明"}・取込 {timeText(legacy.fetched_at)}
            </div>
          ) : null}
        </>
      ) : (
        <p className="mt-3 text-[13px] text-slate-500">プロフィールが未登録です（登録番号に一致するレコードがありません）。</p>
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