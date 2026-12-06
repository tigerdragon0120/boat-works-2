import React,{useMemo,useState,useEffect,useRef} from 'react';
import {base44} from '@/api/base44Client';
import {headCohorts,headSummary,pairedHeads} from './v8HeadAnalysis';
const pct=(x,n)=>n>0?(100*x/n).toFixed(1)+'%':'—';
const num=x=>typeof x==='number'&&Number.isFinite(x)?x.toFixed(2):'—';
function Table({headers,rows}){
 return <div className="overflow-x-auto"><table className="w-full min-w-[440px] text-left text-xs"><thead><tr>{headers.map(x=><th key={x} className="p-2 text-slate-600">{x}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={i} className="border-t border-slate-100">{r.map((x,j)=><td key={j} className="p-2">{x}</td>)}</tr>)}</tbody></table></div>;
}
export default function V8HeadAnalysis({summary,data,partial}){
 const [cohort,setCohort]=useState('buy'),[onlyMiss,setOnlyMiss]=useState(true);
 const sets=useMemo(()=>headCohorts(summary,data),[summary,data]),rows=sets[cohort],s=headSummary(rows),pairs=pairedHeads(summary.studyRows);
 const counts=cohort==='buy'?summary.buyStats.n:summary.finalStats.n;
 const courseKey=JSON.stringify(rows.map(r=>[r.resultId,r.raceId,r.actual]));
 const [courseState,setCourseState]=useState({key:'',values:{},loading:false,error:false});
 const seq=useRef(0);
 useEffect(()=>()=>{seq.current++},[courseKey]);
 const actualCourses=courseState.key===courseKey?courseState:{values:{},loading:false,error:false};
 async function loadCourses(){
  const token=++seq.current,values={};let failed=false;
  setCourseState({key:courseKey,values,loading:true,error:false});
  for(const date of new Set(rows.map(r=>r.date))){
   const items=[...new Map(rows.filter(r=>r.date===date&&r.resultId).map(r=>[r.resultId,{id:r.resultId,raceId:r.raceId,actual:r.actual}])).values()];
   for(let i=0;i<items.length;i+=100){
    if(seq.current!==token)return;
    const chunk=items.slice(i,i+100);let timer;
    try{
     const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('timeout')),12000)});
     const response=await Promise.race([base44.functions.invoke('v8ReadDashboard',{mode:'verification',days:1,race_date:date,course_items:chunk}),timeout]);
     if(response?.data?.ok!==true||response.data.race_date!==date||!Array.isArray(response.data.courses))throw new Error('invalid');
     for(const c of response.data.courses)if(chunk.some(x=>x.id===c.id&&x.raceId===c.raceId)&&Number.isInteger(c.course)&&c.course>=1&&c.course<=6)values[c.id]=c.course;
    }catch{failed=true;}finally{clearTimeout(timer);}
    if(seq.current!==token)return;
    setCourseState({key:courseKey,values:{...values},loading:true,error:failed});
   }
  }
  if(seq.current===token)setCourseState({key:courseKey,values:{...values},loading:false,error:failed});
 }
 const miss=rows.filter(r=>r.covered===false);
 const displayed=(onlyMiss?miss:rows).slice().sort((a,b)=>a.date.localeCompare(b.date)||String(a.venue).localeCompare(String(b.venue),'ja')||a.race-b.race);
 return <section className="rounded-xl border border-sky-200 bg-white p-4 space-y-4" aria-label="V8 1着評価の専用検証">
 <div><h3 className="text-base font-black text-sky-900">V8 1着評価の専用検証</h3><p className="mt-1 text-xs text-slate-600">保存されたモデルの1着評価と実際の勝者を比較。艇番とコースは区別します。{partial?' 取得済み日分の暫定集計。':''}</p></div>
 <div className="flex flex-wrap gap-2">{[['buy','BUY（最初の保存）'],['all','全レース（最新の展示後）']].map(([k,v])=><button key={k} aria-pressed={cohort===k} onClick={()=>setCohort(k)} className={'rounded-lg border px-3 py-2 text-xs font-bold '+(cohort===k?'bg-sky-700 text-white':'text-sky-800')}>{v}</button>)}</div>
 <p className="text-xs text-slate-500">1着モデル・照合確認 {s.n}R · 既存最終選抜の成績対象 {counts}R（集計条件が異なります） · 選抜確認 {s.selectionN}R</p>
 <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">{[['1位の勝率',pct(s.top,s.n)],['上位2位に勝者',pct(s.top2,s.n)],['上位3位に勝者',pct(s.top3,s.n)],['最終選抜に勝者',pct(s.covered,s.selectionN)]].map(([k,v])=><div key={k} className="rounded-lg border border-slate-200 p-3"><p className="text-xs text-slate-600">{k}</p><p className="text-xl font-black text-sky-900">{v}</p></div>)}</div>
 <div className="rounded-lg border p-3"><h4 className="text-sm font-bold">1着候補に勝者がいなかったレース</h4><p className="mt-2 text-xs text-slate-600">モデル1位なのに選抜外 {s.missTop}R · モデル2位で選抜外 {s.missTop2}R · モデル3位以下で選抜外 {s.missLow}R。評価と選抜のずれを示すもので原因の断定ではありません。</p></div>
 <div className="rounded-lg border p-3"><h4 className="text-sm font-bold">1着評価順位別の勝率と予測値</h4><Table headers={['モデル順位','対象','実勝利','実勝率','平均予測値','実測−予測']} rows={s.rankCounts.map(r=>[r.rank+'位',r.eligible+'R',r.n+'R',pct(r.n,r.eligible),pct(r.expected,r.eligible),r.eligible?((r.n-r.expected)/r.eligible*100).toFixed(1)+'pt':'—'])}/><p className="text-xs text-slate-500">保存された研究モデルの値。未校正モデルを含み、実際の確率を保証しません。</p></div>
 <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-bold">1〜6号艇別の予測値と実勝率</summary><Table headers={['艇番','対象','実勝利','実勝率','平均予測値','実測−予測','モデル1位／勝利']} rows={s.byBoat.map(r=>[r.boat+'号艇',r.n+'R',r.wins+'R',pct(r.wins,r.n),pct(r.expected,r.n),r.n?((r.wins-r.expected)/r.n*100).toFixed(1)+'pt':'—',r.top+'／'+r.topWins])}/></details>
 <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-bold">展示進入コース別（実際の進入ではない）</summary><Table headers={['勝者の展示進入','対象勝者','モデル1位','1位一致率','選抜に含む']} rows={Array.from({length:7},(_,i)=>{const c=i+1,g=rows.filter(r=>i===6?r.facts.course===null:r.facts.course===c),known=g.filter(r=>r.covered!==null);return [i===6?'不明':c+'コース',g.length+'R',g.filter(r=>r.rank===1).length+'R',pct(g.filter(r=>r.rank===1).length,g.length),pct(known.filter(r=>r.covered).length,known.length)];})}/></details>
 <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-bold">実際の進入コース別（確定結果）</summary><div className="mt-2 flex flex-wrap gap-2 items-center"><button disabled={actualCourses.loading||!rows.some(r=>r.resultId)} onClick={loadCourses} className="rounded border border-sky-200 px-3 py-2 text-xs font-bold text-sky-800 disabled:opacity-50">{actualCourses.loading?'取得中…':'確定結果の進入を取得'}</button><span className="text-xs text-slate-500">確認 {rows.filter(r=>actualCourses.values[r.resultId]).length}/{rows.length}R{actualCourses.error?' · 一部失敗（再取得可）':''}</span></div><Table headers={['勝者の実進入','対象勝者','モデル1位','1位一致率','選抜に含む']} rows={Array.from({length:6},(_,i)=>{const c=i+1,g=rows.filter(r=>actualCourses.values[r.resultId]===c),known=g.filter(r=>r.covered!==null);return [c+'コース',g.length+'R',g.filter(r=>r.rank===1).length+'R',pct(g.filter(r=>r.rank===1).length,g.length),pct(known.filter(r=>r.covered).length,known.length)];})}/><p className="text-xs text-slate-500">照合時の確定結果ID・勝者と一致する実進入だけを集計。未取得は対象外です。</p></details>
 <div className="rounded-lg border p-3"><h4 className="text-sm font-bold">事前 → 展示後（全レース・同一レースの保存予想）</h4><p className="mt-1 text-xs text-slate-600">比較 {pairs.n}R · モデル1位の勝率 {pct(pairs.before,pairs.n)} → {pct(pairs.after,pairs.n)} · 勝者の評価順位が上昇 {pairs.improved}R／低下 {pairs.worsened}R</p></div>
 <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-bold">節間成績の反映状況と参考比較</summary><Table headers={['節間データ','対象','1位勝率','上位2位に勝者']} rows={['あり','なし','記録なし'].map(k=>{const g=rows.filter(r=>r.form===k);return [k,g.length+'R',pct(g.filter(r=>r.rank===1).length,g.length),pct(g.filter(r=>r.rank<=2).length,g.length)];})}/><p className="text-xs text-slate-600 mt-2">保存された節間加点だけを除く感度分析 {s.formN}R：1位勝率 {pct(s.formBefore,s.formN)} → 加点あり {pct(s.formAfter,s.formN)}。対応する未校正モデルで全艇の加点が保存されている場合のみ。モデル全体の再計算ではなく、他の節間影響は残るため因果効果とは扱いません。</p></details>
 <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-bold">勝者の評価根拠・レース別詳細</summary><label className="mt-3 flex gap-2 text-xs"><input type="checkbox" checked={onlyMiss} onChange={e=>setOnlyMiss(e.target.checked)}/> 勝者が最終選抜にいなかったレースのみ</label><p className="text-xs text-slate-500 mt-2">コース率・非コース評価はモデル内部の保存値。個別項目は当時の入力値で、低評価の原因を断定するものではありません。</p><div className="max-h-96 overflow-auto"><Table headers={['開催日・会場','勝者','モデル1位','勝者順位／予測値','選抜の頭','コース率（勝者／1位）','非コース評価（勝者／1位）','節間加点','当地勝率・平均ST','モーター2連率・展示']} rows={displayed.map(r=>[r.date+' '+r.venue+r.race+'R',r.winner+'号艇',r.top+'号艇 '+pct(r.topProb,1),r.rank+'位 '+pct(r.prob,1),r.heads?.join('・')||'—',num(r.facts.prior)+'／'+num(r.facts.topPrior),num(r.facts.nonCourse)+'／'+num(r.facts.topNonCourse),num(r.facts.meetAdjustment),num(r.facts.local)+'／'+num(r.facts.avgST),num(r.facts.motor)+'／'+num(r.facts.exhibition)])}/></div></details>
 </section>;
}
