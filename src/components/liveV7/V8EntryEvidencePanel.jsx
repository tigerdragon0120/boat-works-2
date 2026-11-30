import React from 'react';
import {buildEntryEvidenceView} from './v8EntryEvidenceView.js';

export default function V8EntryEvidencePanel({evidence}){
 const data=buildEntryEvidenceView(evidence);
 if(!data)return null;
 return <section data-testid="v8-entry-evidence" className="space-y-3 rounded-xl border border-sky-200 bg-sky-50/50 p-3 sm:p-4">
  <h4 className="text-sm font-bold text-sky-950">{data.title}</h4>
  {data.unavailable?<p className="text-xs text-slate-600">この保存記録の進入根拠を確認できません。</p>:<>
   <div><p className="text-[11px] text-slate-500">{data.exhibition?'展示で確認した進入':'採用した想定進入'}・内 → 外（艇番号）</p><p className="mt-1 break-words text-base font-black tracking-wide text-sky-950">{data.selectedLabel}</p></div>
   {data.fallback&&<p className="text-xs leading-5 text-amber-900">進入変更を優先する根拠が十分でないため、事前予想は枠なりを仮定しています。</p>}
   {data.status==='ESTIMATED'&&<p className="text-xs leading-5 text-slate-600">選手ごとの枠番と実進入の履歴から6艇の並びを予測しています。本番の進入は確定していません。</p>}
   {data.status==='FIXED_ENTRY'&&<p className="text-xs leading-5 text-slate-600">進入固定のレースとして、枠番の順に評価しています。</p>}
   {data.exhibition&&<div className="rounded-lg border border-sky-100 bg-white p-2.5 text-xs leading-5 text-slate-700">
    {data.priorLabel&&<p>保存した事前想定：{data.priorLabel}</p>}
    {data.comparison==='CHANGED'?<><p className="font-semibold text-sky-900">展示で進入変更を確認</p><ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">{data.changes.map(row=><li key={row.boat}>{row.label}</li>)}</ul></>
     :<p>{data.comparison==='UNCHANGED'?'事前の想定と展示進入は一致しています。':'比較できる事前の進入記録はありません。'}</p>}
    <p className="mt-1 text-[11px] text-slate-500">展示進入は本番進入の確定情報ではありません。</p>
   </div>}
   <details className="rounded-lg border border-sky-100 bg-white p-2.5">
    <summary className="cursor-pointer text-xs font-semibold text-sky-900">6選手の進入履歴と根拠</summary>
    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">{data.boats.map(row=><div key={row.boat} className="rounded-lg bg-slate-50 p-2.5 text-xs leading-5">
     <div className="flex flex-wrap justify-between gap-1"><p className="font-bold text-slate-900">{row.boat}号艇{row.registration&&<span className="ml-2 font-normal text-slate-500">登録 {row.registration}</span>}</p><span className="font-semibold text-sky-900">{row.selectedCourse}コース{data.exhibition?'（展示）':'想定'}</span></div>
     <p className="text-slate-600">{row.historyLabel}</p>
     {row.courseCounts.length>0&&<p className="text-slate-600">実進入：{row.courseCounts.map(item=>`${item.course}コース ${item.count}回`).join(' / ')}</p>}
     {row.inwardCount!==null&&row.sampleSize>0&&<p className="text-slate-600">{row.scope==='OTHER_FRAME'?'出走時の枠より内へ・今回より内側のコース':'出走時の枠より内側へ'}：{row.inwardCount} / {row.sampleSize}回</p>}
     {row.scope==='OTHER_FRAME'&&<p className="text-[11px] text-amber-800">今回と同じ枠の実績ではありません。</p>}
    </div>)}</div>
    <p className="mt-2 text-[11px] leading-5 text-slate-500">内側への進入実績だけでは、前付けの意図や起こしの深さまでは断定できません。</p>
   </details>
   {data.hypotheses.length>1&&!data.exhibition&&<details className="text-xs text-slate-600"><summary className="cursor-pointer font-semibold">比較した進入候補</summary><ol className="mt-2 space-y-1">{data.hypotheses.map((row,i)=><li key={row.label}>{i+1}. {row.label} <span className={row.selected?'font-bold text-sky-800':''}>{row.selected?'採用':'参考'}</span></li>)}</ol><p className="mt-2 text-[11px] leading-5">履歴の比較評価による候補です。順位や評価値は発生確率ではありません。参考候補の展開を最終買い目へ混ぜてはいません。</p></details>}
  </>}
 </section>;
}
