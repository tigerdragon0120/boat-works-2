import React from 'react';
import {bands, headCourses, topMethods, topVenues, topWinds, windLabel, yen} from './v9LearningView';

const cell = 'p-2.5 text-xs';
const head = 'p-2.5 text-xs font-bold text-slate-600';

export default function V9LearningStats({summary}) {
  if (!summary) return null;
  return (
    <div className="space-y-5">
      <div>
        <h4 className="text-sm font-bold text-slate-900">配当区分別の発生状況</h4>
        <p className="mt-1 text-xs text-slate-500">確定配当を区分ごとに数えた実績です。万舟だけを抽出せず、全レースを母数にしています。</p>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[420px] text-left">
            <thead className="bg-slate-50"><tr><th className={head}>配当区分</th><th className={head}>レース</th><th className={head}>割合</th></tr></thead>
            <tbody>{bands(summary).map(row => (
              <tr key={row.band} className="border-t border-slate-100">
                <th className={`${cell} font-bold`}>{row.label}</th>
                <td className={cell}>{row.races}R</td>
                <td className={cell}>{row.share.toFixed(1)}%</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <h4 className="text-sm font-bold text-slate-900">1着の実進入コース</h4>
          <ul className="mt-2 space-y-1 text-xs">
            {headCourses(summary).map(row => (
              <li key={row.course} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2">
                <span>{row.course}コース</span><span className="tabular-nums">{row.races}R · {row.share.toFixed(1)}%</span>
              </li>
            ))}
            {!headCourses(summary).length && <li className="text-slate-500">集計待ち</li>}
          </ul>
          <p className="mt-2 text-xs text-slate-500">3コース以降の1着率 {summary.outside_win_rate}% · 1万円以上の発生率 {summary.high_payout_rate}%</p>
        </div>
        <div>
          <h4 className="text-sm font-bold text-slate-900">決まり手（全レース）</h4>
          <ul className="mt-2 space-y-1 text-xs">
            {topMethods(summary).map(row => (
              <li key={row.key} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2">
                <span>{row.head_course ? `${row.head_course}コース ` : ''}{row.method}</span>
                <span className="tabular-nums">{row.races}R · {row.share.toFixed(1)}%</span>
              </li>
            ))}
            {!topMethods(summary).length && <li className="text-slate-500">集計待ち</li>}
          </ul>
        </div>
      </div>
      <div>
        <h4 className="text-sm font-bold text-slate-900">場別（レース数の多い順）</h4>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[560px] text-left">
            <thead className="bg-slate-50"><tr>{['場', 'レース', '平均払戻', '1万円以上', '3コース以降1着'].map(label => <th key={label} className={head}>{label}</th>)}</tr></thead>
            <tbody>{topVenues(summary).map(row => (
              <tr key={row.venue_code} className="border-t border-slate-100">
                <th className={`${cell} font-bold`}>{row.venue_code}</th>
                <td className={cell}>{row.races}R</td>
                <td className={cell}>{yen(row.avg_payout)}</td>
                <td className={cell}>{row.high_payout_rate}%</td>
                <td className={cell}>{row.outside_win_rate}%</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>
      <div>
        <h4 className="text-sm font-bold text-slate-900">風向・風速帯別</h4>
        <p className="mt-1 text-xs text-slate-500">向かい風・追い風は取得元が相対表記のときだけ区分します。公式コードは場ごとの実測区分として扱い、推測で変換しません。</p>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[520px] text-left">
            <thead className="bg-slate-50"><tr>{['風向区分', 'レース', '1コース1着', '3コース以降1着', '1万円以上'].map(label => <th key={label} className={head}>{label}</th>)}</tr></thead>
            <tbody>{topWinds(summary).map(row => (
              <tr key={row.key} className="border-t border-slate-100">
                <th className={`${cell} font-bold`}>{windLabel(row.key.split('|')[0])}<span className="ml-1 text-slate-500">{row.key.split('|')[1] || ''}</span></th>
                <td className={cell}>{row.races}R</td>
                <td className={cell}>{row.head_course_one_rate}%</td>
                <td className={cell}>{row.outside_win_rate}%</td>
                <td className={cell}>{row.high_payout_rate}%</td>
              </tr>
            ))}
            {!topWinds(summary).length && <tr><td className={cell} colSpan={5}>気象が保存されたレースの集計待ち</td></tr>}</tbody>
          </table>
        </div>
      </div>
      <p className="text-xs text-slate-500">集計 {summary.races}R · 返還等 {summary.refunds}R · 平均払戻 {yen(summary.avg_payout)}。発生割合は実績であり、将来の確率ではありません。</p>
    </div>
  );
}