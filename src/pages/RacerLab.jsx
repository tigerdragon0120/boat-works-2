import { useState } from "react";
import { Link } from "react-router-dom";
import { Users } from "lucide-react";
import { count, dateText, timeText, useRacerLab } from "@/lib/racerLabClient";
import LabHeader from "@/components/lab/LabHeader";
import RacerLabSearch from "@/components/racerLab/RacerLabSearch";
import RacerLabTodayList from "@/components/racerLab/RacerLabTodayList";
import RacerLabProgressPanel from "@/components/racerLab/RacerLabProgressPanel";

export default function RacerLab() {
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const { data, loading, error, refresh } = useRacerLab(submitted ? { mode: "index", q: submitted } : { mode: "index" });

  return (
    <div className="min-h-screen bg-white">
      <div className="mx-auto max-w-[1100px] px-3 py-4 sm:px-5 sm:py-6">
        <LabHeader
          onRefresh={refresh}
          refreshing={loading}
          eyebrow="競艇を知る。競艇を楽しむ。"
          icon={Users}
          title="選手研究室"
          description="登録番号で選手を探し、確定した着順から数えた実測成績を場・コース・気象条件ごとに見られます。予想やBUY判定とは独立した観戦用のデータです。"
          notes={["データが無い項目は「—」で表示します。全選手の総件数は実測していないため表示しません。"]}
          chips={[
            { label: "当日の出走表", value: dateText(data?.today) },
            { label: "最終更新", value: timeText(data?.progress?.built_at) },
          ]}
          links={[{ to: "/lab", label: "24場研究室" }, { to: "/motor-lab", label: "モーター研究室" }, { to: "/ai-lab", label: "AIデータ研究室" }]}
        />

        <div className="mt-3">
          <RacerLabSearch
            value={query}
            onChange={setQuery}
            onSubmit={() => setSubmitted(query.trim())}
            onClear={() => { setQuery(""); setSubmitted(""); }}
            searching={loading && Boolean(submitted)}
          />
        </div>

        {error ? (
          <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-6 text-center text-[13px] font-semibold text-rose-800">{error}</div>
        ) : loading ? (
          <div className="flex items-center justify-center py-16">
            <div className="h-7 w-7 animate-spin rounded-full border-4 border-slate-200 border-t-sky-600" />
          </div>
        ) : submitted ? (
          <section className="mt-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-[15px] font-bold text-slate-900">検索結果</h2>
              <span className="text-[11px] text-slate-500">「{submitted}」の一致 {count(data?.total)}件（最大20件）</span>
            </div>
            {data?.results?.length ? (
              <ul className="mt-2 divide-y divide-slate-100">
                {data.results.map((row) => (
                  <li key={row.registration_number}>
                    <Link to={`/racer-lab/${row.registration_number}?from=/racer-lab`} className="flex items-center justify-between gap-3 px-1 py-2.5 hover:bg-sky-50/60">
                      <div className="min-w-0">
                        <div className="truncate text-[14px] font-bold text-slate-900">{row.racer_name || `登録${row.registration_number}`}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500">
                          <span className="font-mono">登録{row.registration_number}</span>
                          {row.player_class ? (
                            <span>
                              {row.player_class}
                              <span className="ml-1 text-[10px] text-slate-400">{row.profile_term_key ? `期別 ${row.profile_term_key}` : "期別"}</span>
                            </span>
                          ) : null}
                          {row.branch_name ? <span>{row.branch_name}</span> : null}
                          <span>公式勝率 {Number.isFinite(Number(row.national_win_rate)) ? Number(row.national_win_rate).toFixed(2) : "—"}</span>
                          {Number.isFinite(Number(row.fukusho_rate)) ? (
                            <span>複勝率 {Number(row.fukusho_rate).toFixed(1)}</span>
                          ) : null}
                          <span>実測 {row.in_lab ? `${count(row.lab_runs)}走` : "未集計"}</span>
                        </div>
                      </div>
                      <span className="shrink-0 text-[11px] font-bold text-sky-700">詳細 →</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-[13px] text-slate-500">
                該当する選手が見つかりませんでした。登録番号（4桁）または氏名の一部でお試しください。
              </p>
            )}
          </section>
        ) : (
          <RacerLabTodayList data={data} />
        )}

        <RacerLabProgressPanel progress={data?.progress} />

        <p className="mt-4 text-[11px] leading-relaxed text-slate-500">
          掲載しているのは確定済みの競艇情報（着順・ST・決まり手・公式プロフィール）だけです。
          当日の出走表は{dateText(data?.today)}時点の登録内容で、確定前の情報は結果として扱いません。
          全選手の総件数は実測していないため表示しません。
        </p>
      </div>
    </div>
  );
}