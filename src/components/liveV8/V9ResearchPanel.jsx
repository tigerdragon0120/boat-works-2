import React,{useMemo,useState} from 'react';
const counts=[4,6,8,10,12,16,18,24];
const bands=[['LT1000','1,000円未満'],['1000_2999','1,000〜2,999円'],['3000_4999','3,000〜4,999円'],['5000_9999','5,000〜9,999円'],['10000_29999','1万〜29,999円'],['GE30000','3万円以上']];
const yen=n=>n.toLocaleString('ja-JP')+'円';
const pct=(a,b)=>b?(a/b*100).toFixed(1)+'%':'—';
const metrics=(rows,n)=>rows.reduce((a,r)=>{const p=r.plans?.find(x=>x.count===n);if(p){a.n++;a.hits+=Number(p.hit);a.stake+=p.stake;a.returned+=p.returned;if(p.hit&&r.payout>=10000)a.high++;}return a;},{n:0,hits:0,stake:0,returned:0,high:0});
export default function V9ResearchPanel({rows,partial}){
  const [stage,setStage]=useState('FINAL'),[count,setCount]=useState(12);
  const all=useMemo(()=>(rows||[]).filter(r=>r.stage===stage),[rows,stage]);
  const settled=all.filter(r=>r.status==='SETTLED'),high=settled.filter(r=>r.payout>=10000);
  const sample=metrics(settled,count),h=metrics(high,count);
  return <section className="rounded-xl border border-sky-200 bg-white p-4 space-y-4" aria-label="V9検証">
    <div><p className="text-xs font-bold tracking-widest text-sky-700">V9 ADAPTIVE</p><h3 className="mt-1 text-lg font-black">V9 可変点数・配当別検証</h3><p className="mt-2 text-xs leading-6 text-slate-600">事後検証（V8の締切前固定入力からV9で再計算）。V9の実運用成績ではありません。1点100円で仮想集計。オッズ連動・自動BUYは未接続です。</p></div>
    <div className="flex flex-wrap gap-2">{[['PRE','事前'],['FINAL','直前']].map(([key,label])=><button key={key} type="button" aria-pressed={stage===key} onClick={()=>setStage(key)} className={stage===key?'rounded-lg bg-sky-700 px-4 py-2 text-white text-sm font-bold':'rounded-lg border border-sky-200 px-4 py-2 text-sky-800 text-sm font-bold'}>{label}</button>)}<label className="ml-auto flex items-center gap-2 text-xs">配当別評価点数<select className="rounded-lg border border-slate-300 bg-white p-2" value={count} onChange={e=>setCount(Number(e.target.value))}>{counts.map(n=><option key={n} value={n}>{n}点</option>)}</select></label></div>
    {partial&&<p className="text-xs text-amber-800">取得済み日だけの暫定集計です。</p>}
    {rows==null?<p role="status" className="text-sm text-slate-600">V9検証データ未取得。再読込してください。</p>:<>
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{[['照合済み',settled.length+'R'],['的中率（'+count+'点）',pct(sample.hits,sample.n)],['回収率（'+count+'点）',pct(sample.returned,sample.stake)],['万舟捕捉',h.hits+' / '+h.n+'R']].map(([label,value])=><div key={label} className="rounded-lg border border-slate-200 p-3"><p className="text-xs text-slate-500">{label}</p><p className="mt-1 text-xl font-black tabular-nums">{value}</p></div>)}</div>
    <p className="text-xs text-slate-600">保存入力 {all.length}R · 未照合 {all.filter(r=>r.status==='RESULT_PENDING').length}R · 入力不足 {all.filter(r=>r.status==='INPUT_MISSING').length}R · 矛盾 {all.filter(r=>r.status==='RESULT_CONFLICT').length}R · 返還等 {all.filter(r=>r.status==='EXCLUDED_REFUND').length}R。点数別に対象数が異なる場合があります。</p>
    <div className="overflow-x-auto"><table className="w-full min-w-[620px] text-left text-xs"><thead className="bg-slate-50"><tr>{['点数','照合','的中率','回収率','仮想損益','万舟的中'].map(x=><th key={x} className="p-3">{x}</th>)}</tr></thead><tbody>{counts.map(n=>{const s=metrics(settled,n);return <tr key={n} className="border-t border-slate-100"><th className="p-3">{n}点</th><td className="p-3">{s.n}R</td><td className="p-3">{pct(s.hits,s.n)}</td><td className="p-3 font-bold">{pct(s.returned,s.stake)}</td><td className={s.returned<s.stake?'p-3 text-rose-700':'p-3 text-slate-900'}>{s.n?yen(s.returned-s.stake):'—'}</td><td className="p-3">{s.high}</td></tr>})}</tbody></table></div>
    <h4 className="font-bold text-sm">配当別捕捉率（{count}点）</h4><div className="overflow-x-auto"><table className="w-full min-w-[420px] text-left text-xs"><thead className="bg-slate-50"><tr>{['確定配当','対象','的中','捕捉率'].map(x=><th key={x} className="p-3">{x}</th>)}</tr></thead><tbody>{bands.map(([key,label])=>{const s=metrics(settled.filter(r=>r.payout_band===key),count);return <tr key={key} className="border-t border-slate-100"><th className="p-3">{label}</th><td className="p-3">{s.n}R</td><td className="p-3">{s.hits}R</td><td className="p-3">{pct(s.hits,s.n)}</td></tr>})}</tbody></table></div>
    <p className="text-xs leading-5 text-slate-500">確定配当は結果分析だけに使用。点数選択の入力には使っていません。同じ過去データでの比較は将来の回収率を保証しません。</p></>}
  </section>;
}
