import React from 'react';
const pct=x=>Number.isFinite(x)?(100*x).toFixed(1)+'%':'—';
export default function V9LivePlanPanel({forecast}){
  const plan=forecast.final_selection,v9=forecast.provenance?.v9;
  const rows=v9?.plans?.filter(p=>p.basis==='PROBABILITY_ORDER')||[];
  return <section className="rounded-xl border border-sky-200 bg-white p-4 space-y-3">
    <h5 className="text-sm font-black text-sky-900">V9 ADAPTIVE・保存した研究候補</h5>
    <p className="text-xs text-slate-600">未校正のモデル。購入判断ではなく、締切前の固定予想として検証します。自動BUYは保留。</p>
    <p className="text-lg font-black">{plan?.ticket_count||0}点 <span className="text-xs font-normal">仮想比較用</span></p>
    <div className="flex flex-wrap gap-2">{(plan?.tickets||[]).map(t=><span key={t} className="rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-sm">{t}</span>)}</div>
    <details><summary className="cursor-pointer text-xs font-bold text-sky-800">4〜24点の比較・保存時オッズ</summary><div className="overflow-x-auto mt-2"><table className="w-full text-xs text-left"><thead><tr>{['点数','モデル比重','合成オッズ','万舟候補'].map(x=><th key={x} className="p-2">{x}</th>)}</tr></thead><tbody>{rows.map(p=><tr key={p.ticket_count} className="border-t"><td className="p-2">{p.ticket_count}点</td><td className="p-2">{pct(p.estimated_hit_probability)}</td><td className="p-2">{p.composite_odds?.toFixed(2)??'—'}</td><td className="p-2">{p.high_payout_count??'—'}</td></tr>)}</tbody></table></div></details>
    <p className="text-[11px] text-slate-500">参考の展開図は旧データ処理由来。V9の予測比重とは別です。</p>
  </section>;
}
