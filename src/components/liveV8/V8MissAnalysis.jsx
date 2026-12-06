import React,{useMemo,useState,useEffect,useRef} from 'react';
import {base44} from '@/api/base44Client';
import {aggregate,byField,cohorts,missLabels,pointComparison,pairedExhibition} from './v8MissAnalysis';
const rate=(a,b)=>b>0?(100*a/b).toFixed(1)+'%':'—';
const yen=n=>Number(n).toLocaleString('ja-JP')+'円';
const categories=['hit','third','second','first'];
function GroupTable({title,rows,field}){
 const groups=byField(rows,field);
 return <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-bold">{title}</summary><div className="overflow-x-auto"><table className="mt-2 w-full min-w-[440px] text-xs text-left"><thead><tr>{['区分','対象','的中','3着違い','2着違い','1着違い','的中率','回収率'].map(x=><th className="p-2" key={x}>{x}</th>)}</tr></thead><tbody>{groups.map(g=><tr className="border-t" key={g.label}>{[g.label,g.n,g.hit,g.third,g.second,g.first,rate(g.hit,g.n),rate(g.returns,g.stake)].map((x,i)=><td key={i} className="p-2">{x}</td>)}</tr>)}</tbody></table></div></details>;
}
export default function V8MissAnalysis({summary,data,partial}){
 const [cohort,setCohort]=useState('buy'),[filter,setFilter]=useState('miss');
 const sets=useMemo(()=>cohorts(summary,data),[summary,data]),rows=sets[cohort],stats=aggregate(rows),points=pointComparison(rows),pair=pairedExhibition(summary.studyRows);
 const expected=cohort==='buy'?summary.buyStats.n:summary.finalStats.n;
 const key=JSON.stringify(rows.map(r=>[r.id,r.actual]));
 const [rankState,setRankState]=useState({key:'',values:{},loading:false,error:false});
 const seq=useRef(0);
 useEffect(()=>()=>{seq.current++},[key]);
 const rank=rankState.key===key?rankState:{values:{},loading:false,error:false};
 async function loadRanks(){
  const token=++seq.current,values={};setRankState({key,values,loading:true,error:false});
  const dates=[...new Set(rows.map(r=>r.date))];
  let failed=false;
  for(const date of dates){
   const items=rows.filter(r=>r.date===date);
   for(let i=0;i<items.length;i+=100){
    if(seq.current!==token)return;
    try{
     const chunk=items.slice(i,i+100).map(r=>({id:r.id,ticket:r.actual}));
     let timer;const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('timeout')),12000)});
     let response;try{response=await Promise.race([base44.functions.invoke('v8ReadDashboard',{mode:'verification',days:1,race_date:date,rank_items:chunk}),timeout]);}finally{clearTimeout(timer);}
     if(response?.data?.ok!==true||response.data.race_date!==date||!Array.isArray(response.data.ranks))throw new Error('rank unavailable');
     for(const row of response.data.ranks)if(chunk.some(c=>c.id===row.id&&c.ticket===row.ticket)&&Number.isInteger(row.rank)&&row.rank>=1&&row.rank<=120)values[row.id]=row.rank;
    }catch{failed=true;}
    if(seq.current!==token)return;
    setRankState({key,values:{...values},loading:true,error:failed});
   }
  }
  if(seq.current===token)setRankState({key,values:{...values},loading:false,error:failed});
 }
 const visible=rows.filter(r=>filter==='all'||(filter==='miss'?r.category!=='hit':r.category===filter));
 return <section className="rounded-xl border border-sky-200 bg-white p-4 space-y-4" aria-label="V8自動精度分析">
  <div><h3 className="text-base font-black text-sky-900">V8 自動精度分析</h3><p className="mt-1 text-xs text-slate-600">保存時点の予想と確定結果を比較。実購入ではない検証です。{partial?' 取得済みの日のみの暫定集計。':''}</p></div>
  <div className="flex flex-wrap gap-2">{[['buy','BUY（最初の保存）'],['all','全レース（最新の展示後）']].map(([k,label])=><button key={k} onClick={()=>setCohort(k)} aria-pressed={cohort===k} className={'rounded-lg border px-3 py-2 text-xs font-bold '+(cohort===k?'bg-sky-700 text-white':'bg-white text-sky-800')}>{label}</button>)}</div>
  <p className="text-xs text-slate-600">分析対象 {stats.n}R / 成績対象 {expected}R · 内容不一致等 {Math.max(0,expected-stats.n)}R を除外</p>
  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{categories.map(k=><div key={k} className="rounded-lg border border-slate-200 p-3"><p className="text-xs text-slate-600">{missLabels[k]}</p><p className="text-xl font-black text-sky-900">{stats[k]}R</p><p className="text-xs text-slate-500">{rate(stats[k],stats.n)}</p></div>)}</div>
  <p className="text-xs leading-5 text-slate-600">同じ1・2着の組がある場合は3着違い、勝者を1着に含むが同じ1・2着の組がない場合は2着違い、勝者が1着候補にない場合は1着違い。原因の断定ではありません。</p>
  <div className="rounded-lg border p-3"><h4 className="text-sm font-bold">点数別の過去成績（同じ12点保存レース）</h4><p className="text-xs text-slate-500">保存順の先頭6・8・10・12点を同じ対象で比較。全120通りの順位とは別。払戻不明・12点未満は除外。</p><div className="overflow-x-auto"><table className="mt-2 w-full text-xs text-left min-w-[360px]"><thead><tr>{['点数','対象','的中','的中率','回収率'].map(x=><th key={x} className="p-2">{x}</th>)}</tr></thead><tbody>{points.map(p=><tr key={p.points} className="border-t">{[p.points+'点',p.n+'R',p.hits+'R',rate(p.hits,p.n),rate(p.returns,p.stake)].map((x,i)=><td className="p-2" key={i}>{x}</td>)}</tr>)}</tbody></table></div></div>
  <GroupTable title="会場別の精度" rows={rows} field="venue"/><GroupTable title="決まり手別の精度" rows={rows} field="method"/><GroupTable title="節間データの有無別（参考比較）" rows={rows} field="form"/>
  <p className="text-xs text-slate-500">節間データの有無は異なるレース・条件を含むため、追加効果の因果比較ではありません。</p>
  <div className="rounded-lg border p-3"><h4 className="text-sm font-bold">展示前・展示後の比較（全レース、総合研究8点）</h4><p className="mt-1 text-xs text-slate-600">同じレース・締切前保存・同じ点数の両段階 {pair.n}R：展示前 {rate(pair.pre,pair.n)} → 展示後 {rate(pair.final,pair.n)}。不的中から的中 {pair.improved}R／逆 {pair.worsened}R。</p></div>
  <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-bold">レース別詳細・全120通りの順位</summary>
   <div className="mt-3 flex flex-wrap gap-2 items-center"><select value={filter} onChange={e=>setFilter(e.target.value)} className="rounded border p-2 text-xs">{[['miss','不的中のみ'],['all','すべて'],...categories.map(k=>[k,missLabels[k]])].map(([k,v])=><option key={k} value={k}>{v}</option>)}</select><button disabled={rank.loading||!rows.length} onClick={loadRanks} className="rounded-lg border border-sky-200 px-3 py-2 text-xs font-bold text-sky-800 disabled:opacity-50">{rank.loading?'順位取得中…':'全120通りの保存順位を取得'}</button><span className="text-xs text-slate-500">順位確認 {Object.keys(rank.values).length}/{rows.length}R{rank.error?' · 一部取得失敗（再取得可）':''}</span></div>
   <p className="mt-2 text-xs text-slate-500">保存済みの全120通りが揃う場合のみ順位を表示。未取得・旧モデル等は「—」。</p>
   <div className="mt-2 overflow-x-auto max-h-96"><table className="w-full min-w-[640px] text-left text-xs"><thead><tr>{['開催日・会場','結果','分類','保存点数','払戻','全120順位'].map(x=><th key={x} className="p-2">{x}</th>)}</tr></thead><tbody>{visible.map(r=><tr className="border-t" key={r.id}><td className="p-2">{r.date} {r.venue}{r.race}R</td><td className="p-2 font-mono">{r.actual}</td><td className="p-2">{missLabels[r.category]}</td><td className="p-2">{r.tickets.length}</td><td className="p-2">{r.payout===null?'—':yen(r.payout)}</td><td className="p-2">{rank.values[r.id]??'—'}</td></tr>)}</tbody></table></div>
  </details>
 </section>;
}
