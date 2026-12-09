import React from 'react';
import {buildV9DisplayOdds} from './v8TicketOdds';
import {formatTime} from './v8Client';

const colors={
  1:'border-slate-400 bg-white text-slate-900',
  2:'border-slate-900 bg-slate-900 text-white',
  3:'border-red-600 bg-red-600 text-white',
  4:'border-blue-600 bg-blue-600 text-white',
  5:'border-yellow-400 bg-yellow-400 text-slate-950',
  6:'border-emerald-600 bg-emerald-600 text-white',
};
const pct=x=>Number.isFinite(x)?(100*x).toFixed(1)+'%':'—';
const oddsText=x=>Number.isFinite(x)&&x>=1?x.toLocaleString('ja-JP',{minimumFractionDigits:1,maximumFractionDigits:1})+'倍':'—';
const ticketValid=t=>typeof t==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(t)&&new Set(t.split('-')).size===3;
function BoatNumbers({ticket}){
  return <span className="inline-flex items-center gap-0.5" role="img" aria-label={ticket.split('-').map((n,i)=>(i+1)+'着'+n+'号艇').join('、')}>
    {ticket.split('-').map((n,i)=><React.Fragment key={i}>{i>0&&<span aria-hidden="true" className="px-0.5 text-xs font-bold text-slate-400">−</span>}<span aria-hidden="true" className={'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border text-xl font-black tabular-nums '+colors[n]}>{n}</span></React.Fragment>)}
  </span>;
}

export default function V9LivePlanPanel({forecast,displayOdds,savedDisplayOdds,race,now,blocked=false}){
  const plan=forecast.final_selection,v9=forecast.provenance?.v9;
  const rows=Array.isArray(v9?.plans)?v9.plans.filter(p=>p.basis==='PROBABILITY_ORDER'):[];
  const tickets=Array.isArray(plan?.tickets)&&plan.tickets.every(ticketValid)&&new Set(plan.tickets).size===plan.tickets.length&&plan.ticket_count===plan.tickets.length?plan.tickets:[];
  // Display the latest single snapshot for both stages without rewriting
  // frozen prediction data or mixing snapshots.
  const view=buildV9DisplayOdds({tickets,displayOdds,savedDisplayOdds,race,now:Math.max(now||0,Date.now()),blocked});
  const composite=view.composite!=null?view.composite.toFixed(2)+'倍':'—';
  const high=view.status==='AVAILABLE'?tickets.filter(t=>view.quotes[t]>=100).length:null;
  const quoteLabel=view.capturedAt?formatTime(view.capturedAt,true)+' 取得 · '+(view.saved?'保存済み参考値':view.historical?'締切前参考値':view.stale?'更新待ち・前回取得値':'最新取得値'):view.status==='UNAVAILABLE'?'オッズ読込失敗・再取得待ち':'オッズ未取得・取得待ち';
  return <section className="overflow-hidden rounded-xl border border-sky-200 bg-white" aria-label="V9保存買い目">
    <header className="space-y-3 border-b border-sky-100 bg-sky-50/60 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><h5 className="text-base font-black text-sky-900">V9 {forecast.stage==='FINAL'?'直前':'事前'}の買い目</h5><span className="rounded-md bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-900">研究用・BUY保留</span></div>
      <div className="grid grid-cols-3 gap-2">{[['点数',tickets.length?tickets.length+'点':'—'],['合成オッズ',composite],['100倍以上',high===null?'—':high+'点']].map(([label,value])=><div key={label} className="min-w-0 rounded-lg border border-sky-100 bg-white p-2 sm:p-3"><p className="text-[10px] font-semibold text-slate-500">{label}</p><p className="mt-1 text-base font-black tabular-nums text-slate-900 sm:text-xl">{value}</p></div>)}</div>
      <p className="text-[11px] text-slate-600">{quoteLabel} · {view.available}/{view.total}点</p>
    </header>
    {tickets.length>0?<ol className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-2 p-3" aria-label="保存順の三連単">
      {tickets.map((t,i)=><li key={t} className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-lg border border-slate-200 px-2 py-2.5"><span className="w-5 shrink-0 text-center text-xs font-bold tabular-nums text-slate-500">{i+1}</span><BoatNumbers ticket={t}/><span className="ml-auto shrink-0 text-right text-xs font-semibold tabular-nums text-slate-700">{view.quotes[t]==null?'未取得':oddsText(view.quotes[t])}</span></li>)}
    </ol>:<p className="p-4 text-sm text-slate-600">有効な保存買い目を確認できません。</p>}
    <footer className="space-y-3 border-t border-slate-100 p-3">
      <details><summary className="cursor-pointer text-xs font-bold text-sky-800">4〜24点の比較・保存時オッズ（予想時点）</summary><div className="mt-2 overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr>{['点数','モデル比重','合成オッズ','万舟候補'].map(x=><th key={x} className="p-2">{x}</th>)}</tr></thead><tbody>{rows.map(p=><tr key={p.ticket_count} className="border-t"><td className="p-2">{p.ticket_count}点</td><td className="p-2">{pct(p.estimated_hit_probability)}</td><td className="p-2">{!blocked&&Number.isFinite(p.composite_odds)?p.composite_odds.toFixed(2):'—'}</td><td className="p-2">{!blocked?(p.high_payout_count??'—'):'—'}</td></tr>)}</tbody></table></div></details>
      <p className="text-[11px] leading-5 text-slate-500">未校正の研究予想です。自動BUYは保留。上部のオッズは取得時点の参考値であり、確定払戻や予想保存時の値とは異なる場合があります。下の比較表は予想保存時の値です。参考の展開図は旧データ処理由来です。</p>
    </footer>
  </section>;
}
