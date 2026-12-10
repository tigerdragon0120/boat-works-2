import React from 'react';
import {rate, windLabel, yen} from './v9LearningView';

const TIER_LABEL = {
  SAME_VENUE_CLOSE_CONDITIONS: '同一場・類似条件',
  SAME_VENUE: '同一場（条件を広げて）',
  ALL_VENUES: '全場（条件を広げて）',
};

export default function V9SimilarRaces({similar}) {
  if (!similar?.summary) return null;
  const {summary, target, tier, rows, candidates} = similar;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <h4 className="text-sm font-bold text-slate-900">類似レース分析</h4>
        <span className="rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs font-bold text-sky-800">{TIER_LABEL[tier] || tier}</span>
        <span className="text-xs text-slate-500">候補 {candidates}R から {summary.races}R</span>
      </div>
      {target && (
        <p className="text-xs text-slate-600">
          対象 {target.race_date} {target.venue_code}場 · 配当 {yen(target.payout)} · 1着 {target.head_course ?? '—'}コース · 風 {windLabel(target.wind_key)}
        </p>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[['類似レース', `${summary.races}R`], ['平均払戻', yen(summary.avg_payout)],
          ['1万円以上', `${summary.high_payout_rate}%`],
          ['1コース1着', rate((summary.head_course.find(row => row.course === 1)?.races || 0) / (summary.races || 1))]].map(([label, value]) => (
          <div key={label} className="rounded-lg border border-slate-200 p-2.5">
            <p className="text-xs text-slate-500">{label}</p>
            <p className="mt-1 text-base font-black tabular-nums">{value}</p>
          </div>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-left text-xs">
          <thead className="bg-slate-50"><tr>{['日付', '場', '類似度', '配当', '1着コース', '決まり手'].map(label => <th key={label} className="p-2.5">{label}</th>)}</tr></thead>
          <tbody>{(rows || []).slice(0, 12).map(row => (
            <tr key={row.race_key} className="border-t border-slate-100">
              <td className="p-2.5">{row.race_date}</td>
              <td className="p-2.5">{row.venue_code}</td>
              <td className="p-2.5 tabular-nums">{row.score.toFixed(2)}</td>
              <td className="p-2.5">{yen(row.payout)}</td>
              <td className="p-2.5">{row.head_course ?? '—'}</td>
              <td className="p-2.5">{row.winning_method || '—'}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className="text-xs leading-5 text-slate-500">条件ごとの類似度を重み付きで比較し、同場・類似条件で件数が足りない場合は段階的に範囲を広げます。母数が少ない区分の割合は参考値です。</p>
    </div>
  );
}