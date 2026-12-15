import { ExternalLink, Landmark } from "lucide-react";
import { dateText } from "@/lib/venueLabClient";

const rate = (value) => (Number.isFinite(Number(value)) ? `${Number(value)}%` : "—");
const period = (fact) => (fact.period_from && fact.period_to
  ? `${dateText(fact.period_from)}〜${dateText(fact.period_to)}` : "期間非公表");

// 公式(主催者発表)の集計だけを表示する。独自実測とは分母・期間が異なるため同じ表に混ぜない。
export default function VenueLabOfficialPanel({ facts = [] }) {
  const stats = facts.filter((fact) => fact.category === "OFFICIAL_STAT");
  if (!stats.length) {
    return (
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
          <Landmark className="h-4 w-4 text-amber-600" />公式統計（主催者発表）
        </h2>
        <p className="mt-1 text-[12px] text-slate-500">この場の公式統計は未登録です。取得できていない項目は空のままにしています。</p>
      </section>
    );
  }

  return (
    <section className="rounded-2xl border border-amber-200 bg-amber-50/40 p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <Landmark className="h-4 w-4 text-amber-600" />公式統計（主催者発表）
      </h2>
      <p className="mt-1 text-[12px] leading-relaxed text-slate-600">
        公式サイトが公表している集計です。下の「独自実測」とは集計期間も分母も別です。
      </p>

      {stats.map((fact, index) => {
        const data = fact.data || {};
        const course = Array.isArray(data.course) ? data.course : [];
        const frame = Array.isArray(data.frame) ? data.frame : [];
        const seasons = Array.isArray(data.seasons) ? data.seasons : [];
        return (
          <div key={`${fact.label}-${index}`} className="mt-3 space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="rounded-full border border-amber-300 bg-white px-2 py-0.5 font-bold text-amber-800">
                集計期間 {period(fact)}
              </span>
              <a href={fact.source_url} target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-sky-700 hover:underline">
                {fact.source_name || "出典"}<ExternalLink className="h-3 w-3" />
              </a>
              <span className="text-slate-500">確認日 {dateText(fact.confirmed_at)}</span>
            </div>

            {course.length ? (
              <div>
                <div className="text-[12px] font-semibold text-slate-700">コース別入着率（公式）</div>
                <div className="mt-1 overflow-hidden rounded-xl border border-amber-200 bg-white">
                  <table className="w-full text-left text-[13px]">
                    <thead className="bg-amber-50 text-[11px] font-semibold text-amber-900">
                      <tr>
                        <th className="px-3 py-2">コース</th>
                        <th className="px-3 py-2 text-right">1着</th>
                        <th className="px-3 py-2 text-right">2着</th>
                        <th className="px-3 py-2 text-right">3着</th>
                      </tr>
                    </thead>
                    <tbody>
                      {course.map((row) => (
                        <tr key={row.course} className="border-t border-amber-100">
                          <td className="px-3 py-1.5 font-semibold text-slate-700">{row.course}コース</td>
                          <td className="px-3 py-1.5 text-right font-bold text-slate-900">{rate(row.first)}</td>
                          <td className="px-3 py-1.5 text-right text-slate-700">{rate(row.second)}</td>
                          <td className="px-3 py-1.5 text-right text-slate-700">{rate(row.third)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            {seasons.length ? (
              <div>
                <div className="text-[12px] font-semibold text-slate-700">季節別（1コース1着率・公式）</div>
                <div className="mt-1 grid grid-cols-2 gap-2 lg:grid-cols-4">
                  {seasons.map((season) => {
                    const head = (season.rows || []).find((row) => Number(row.course) === 1);
                    return (
                      <div key={season.season} className="rounded-xl border border-amber-200 bg-white px-3 py-2">
                        <div className="text-[11px] font-bold text-amber-800">{season.season}</div>
                        <div className="text-[16px] font-black text-slate-900">{rate(head?.first)}</div>
                        <div className="text-[10px] text-slate-500">
                          {season.period ? `${dateText(season.period[0])}〜${dateText(season.period[1])}` : "期間非公表"}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {frame.length ? (
              <div>
                <div className="text-[12px] font-semibold text-slate-700">枠番別コース取得率（公式）</div>
                <div className="mt-1 overflow-x-auto rounded-xl border border-amber-200 bg-white">
                  <table className="w-full min-w-[420px] text-left text-[12px]">
                    <thead className="bg-amber-50 text-[10px] font-semibold text-amber-900">
                      <tr>
                        <th className="px-2 py-1.5">枠</th>
                        {[1, 2, 3, 4, 5, 6].map((course) => (
                          <th key={course} className="px-2 py-1.5 text-right">{course}コース</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {frame.map((row) => (
                        <tr key={row.frame} className="border-t border-amber-100">
                          <td className="px-2 py-1.5 font-semibold text-slate-700">{row.frame}枠</td>
                          {(row.courses || []).map((value, i) => (
                            <td key={i} className="px-2 py-1.5 text-right text-slate-700">{rate(value)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            <p className="text-[11px] leading-relaxed text-slate-500">
              {fact.note || "主催者発表の公式集計です。"}
              母数（レース数）は公式に公表されていないため「非公表」としています（推計では埋めません）。
              {data.frame_period ? ` 枠番別の集計期間は${dateText(data.frame_period[0])}〜${dateText(data.frame_period[1])}。` : ""}
            </p>
          </div>
        );
      })}
    </section>
  );
}