import React from 'react';
import {empiricalScenarioEvidenceView} from './v8ScenarioEvidenceView.js';

export default function V8ScenarioEvidencePanel({forecast,scenario}){
 const data=empiricalScenarioEvidenceView(forecast,scenario);
 if(!data)return null;
 return <section aria-label="選択した展開の実績根拠" className="mt-3 rounded-xl border border-sky-200 bg-white p-3">
  <h5 className="text-xs font-bold text-sky-900">この展開を評価した実績</h5>
  {data.unavailable?<p className="mt-2 text-xs text-amber-900">この展開の根拠を確認できません。</p>:<>
   <p className="mt-1 text-[11px] leading-5 text-slate-600">{scenario.leader}号艇・{data.course??'—'}コース / {data.basisLabel}</p>
   <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
    {[['直近30日・コース1着実績',data.recentLabel],['公式期別・コース1着実績',data.officialLabel],[`本人の${data.methodLabel}`,data.methodLabelCount]].map(([label,value])=><div key={label} className="rounded-lg bg-slate-50 p-2.5"><p className="text-[10px] leading-5 text-slate-500">{label}</p><p className="mt-1 text-sm font-bold text-slate-800">{value}</p></div>)}
   </div>
   <p className="mt-2 text-[10px] leading-5 text-slate-500">本人の決まり手は、同コースで決まり手を確認できた勝利の内訳です。今回のレースで勝つ確率ではありません。</p>
   {data.venueMethodLabel&&<p className="mt-1 text-[11px] leading-5 text-slate-600">場の同コースで勝ったレースのうち、{data.methodLabel}は{data.venueMethodLabel}。場の実績を参照し、少数の本人履歴だけで勝ち方を決めません。</p>}
   {data.notes.length>0&&<ul className="mt-2 space-y-1 rounded-lg bg-amber-50 p-2.5 text-[11px] leading-5 text-amber-900">{data.notes.map(note=><li key={note}>{note}</li>)}</ul>}
  </>}
 </section>;
}
