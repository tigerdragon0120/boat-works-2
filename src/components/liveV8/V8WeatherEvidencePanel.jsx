import React from 'react';
import {weatherEvidenceView,weatherScoreText} from './v8WeatherEvidenceView.js';

export default function V8WeatherEvidencePanel({forecast,race}){
 const view=React.useMemo(()=>weatherEvidenceView(forecast,race||forecast),[forecast,race]);
 if(!forecast)return null;
 return <section className="mt-4 border-t border-slate-100 pt-3" aria-label="気象による展開評価">
  <div className="flex flex-wrap items-center justify-between gap-2"><h6 className="text-xs font-black text-sky-900">気象による展開評価</h6><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${view.used?'bg-sky-50 text-sky-800':'bg-slate-50 text-slate-600'}`}>{view.badge}</span></div>
  <p className="mt-2 text-[11px] leading-6 text-slate-600">{view.reason_text}</p>
  {view.history_note&&<p className="mt-1 text-[10px] leading-5 text-slate-500">{view.history_note}</p>}
  {view.weather&&<div className="mt-3 rounded-lg border border-sky-100 bg-sky-50/50 p-3">
   <p className="text-xs font-bold text-slate-800">保存時の気象：{view.weather.direction} / 風速 {view.weather.wind_speed}m / 波高 {view.weather.wave_height==null?'未取得':view.weather.wave_height+'cm'}</p>
   <p className="mt-1 text-[10px] leading-5 text-slate-500">取得 {view.weather.observed_label}{view.weather.source_display_label?` · 取得元の気象時刻 ${view.weather.source_display_label}`:''}（日本時間）</p>
   {view.reference_note&&<p className="mt-1 text-[10px] leading-5 text-slate-600">{view.reference_note}</p>}
   {view.weather.direction_is_code&&<p className="mt-1 text-[10px] leading-5 text-slate-500">風向は公式コードで区分。向かい風・追い風への変換は未確認です。</p>}
  </div>}
  {!!view.rows.length&&<div className="mt-3">
   <p className="text-xs font-bold text-slate-700">同条件の実績 {view.sample_size}走<span className="ml-1 text-[10px] font-normal">（{view.selected_level==='WIND_WAVE'?'風向・風速・波高':'風向・風速'}）</span></p>
   <p className="mt-1 text-[10px] leading-5 text-slate-500">対象 {view.period} · 対象レース当日は含めません</p>
   {view.backoff&&<p className="mt-1 text-[10px] leading-5 text-slate-600">{view.backoff}</p>}
   <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-3">{view.rows.map(row=><div key={row.key} className="rounded-lg bg-slate-50 p-2">
    <p className="text-[10px] text-slate-600">{row.label}</p><p className="mt-1 text-base font-black tabular-nums text-slate-900">{row.rate_text}</p><p className="text-[10px] text-slate-500">{row.count} / {row.denominator}走</p>
   </div>)}</div>
   <p className="mt-2 text-[10px] leading-5 text-slate-500">割合の分母は、同じ条件で実進入・決まり手まで確認した全レースです。{view.sample_size<view.min_sample?`${view.min_sample}走未満のため、割合は表示していません。`:''}過去の発生割合であり、今回のレースの予測確率ではありません。</p>
  </div>}
  {!!view.changes.length&&<details className="mt-3" open>
   <summary className="cursor-pointer text-xs font-semibold text-sky-800">気象で展開評価がどう変わったか</summary>
   <div className="mt-2 overflow-x-auto rounded-lg border border-slate-200"><table className="w-full min-w-[420px] text-left text-[11px]">
    <thead className="bg-slate-50 text-[10px] text-slate-500"><tr><th scope="col" className="px-2 py-2">展開</th>{view.is_final&&<th scope="col" className="px-2 py-2">事前の保存評価</th>}<th scope="col" className="px-2 py-2">{view.is_final?'展示等の反映後':'気象補正前'}</th><th scope="col" className="px-2 py-2">気象の補正</th><th scope="col" className="px-2 py-2">{view.is_final?'最終評価':'保存評価'}</th></tr></thead>
    <tbody>{view.changes.map(row=><tr key={row.key} className="border-t border-slate-100"><th scope="row" className="px-2 py-2 font-semibold">{row.label}</th>{view.is_final&&<td className="px-2 py-2 tabular-nums">{weatherScoreText(row.baseline_score)}</td>}<td className="px-2 py-2 tabular-nums">{weatherScoreText(row.score_before_weather)}</td><td className="px-2 py-2 tabular-nums">{weatherScoreText(row.weather_adjustment,{signed:true})}</td><td className="px-2 py-2 font-bold tabular-nums">{weatherScoreText(row.final_score)}</td></tr>)}</tbody>
   </table></div>
   <p className="mt-2 text-[10px] leading-5 text-slate-500">上の表は100点満点の未校正の評価スコアです。勝率の％とは異なります。気象の加減点を分けて表示しています。</p>
   {view.model_changed&&<p className="mt-1 text-[10px] leading-5 text-amber-800">事前と直前で評価方式が更新されています。事前との差には、展示以外の変更も含まれます。</p>}
  </details>}
 </section>;
}
