import React,{useEffect,useMemo,useRef,useState} from 'react';
import {base44} from '@/api/base44Client';
import {useAuth} from '@/lib/AuthContext';
import {jstDate} from '@/lib/v7Verification';
import {readResearchRows} from './v8ResearchPagination.js';
import {buildPatternLabView,patternCourseRate,patternMetrics,patternRateText,patternRepairMessage,VENUE_NAMES} from './v8PatternLabView.js';

const SELECT='min-h-10 max-w-full rounded-lg border bg-white px-2';
const pct=(wins,n)=>n?(100*wins/n).toFixed(1)+'%':'—';
export default function V8PatternLab(){
 const {user}=useAuth(),admin=user?.role==='admin';
 const [records,setRecords]=useState(null),[error,setError]=useState(null),[loading,setLoading]=useState(false);
 const [venue,setVenue]=useState('ALL'),[model,setModel]=useState('ALL'),[view,setView]=useState('weather');
 const [days,setDays]=useState(30),[detail,setDetail]=useState('WIND_WAVE'),[playerBasis,setPlayerBasis]=useState('COURSE');
 const [selectedCourse,setSelectedCourse]=useState('ALL');
 const [readProgress,setReadProgress]=useState(null),[loadedAt,setLoadedAt]=useState(null),requestId=useRef(0);
 const [repairing,setRepairing]=useState(false),[repairMessage,setRepairMessage]=useState(null);
 const period={start:jstDate(-(days-1)),end:jstDate(0)};
 const reload=async()=>{
  if(!admin)return;
  const request=++requestId.current,asOf=new Date().toISOString();
  setLoading(true);setError(null);setRecords(null);setReadProgress(null);
  try{
   const rows=await readResearchRows(base44.entities.V8PatternEvidence,{
    race_date:{$gte:period.start,$lte:period.end},created_date:{$lte:asOf},
    ...(venue==='ALL'?{}:{venue_code:venue}),...(model==='ALL'?{}:{model})
   },{maxPages:250,onProgress:progress=>{if(requestId.current===request)setReadProgress(progress)}});
   if(requestId.current===request){setRecords(rows);setLoadedAt(asOf)}
  }catch(e){if(requestId.current===request){setRecords(null);setError(e?.message||'データ取得に失敗しました')}}
  finally{if(requestId.current===request)setLoading(false)}
 };
 const repair=async()=>{
  if(!admin||repairing||loading)return;
  setRepairing(true);setRepairMessage(null);setError(null);
  try{
   const response=await base44.functions.invoke('v8CapturePatternEvidence',{days:7,max_races:40,budget_ms:45000,max_fetches:6});
   setRepairMessage(patternRepairMessage(response?.data));
   await reload();
  }catch(e){setError(e?.response?.data?.error||e?.message||'欠損の補完が完了しませんでした。再取得してください。')}
  finally{setRepairing(false)}
 };
 useEffect(()=>{void reload();return()=>{requestId.current++}},[admin,days,venue,model]);
 const data=useMemo(()=>buildPatternLabView(records||[],{
  venue,model,periodStart:period.start,periodEnd:period.end,asOf:loadedAt||new Date().toISOString(),
  detail,playerBasis
 }),[records,venue,model,period.start,period.end,loadedAt,detail,playerBasis]);
 if(!admin)return null;
 const busy=loading||repairing;
 return <section data-testid="v8-pattern-lab" className="space-y-4 rounded-xl border border-sky-200 bg-white p-3 sm:p-5">
  <div className="flex flex-wrap items-start justify-between gap-3">
   <div><h2 className="text-lg font-black text-slate-900">V8・水面×気象の展開実績</h2>
    <p className="mt-1 text-xs leading-5 text-slate-600">同じ場・風向・風速・波高の確定結果を集計。V8の展開評価と照合するための実績です。表示する割合は、今回のレースの予測確率とは区別します。</p></div>
   <div className="flex flex-wrap gap-2">
    <button type="button" onClick={reload} disabled={busy} className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-semibold disabled:opacity-50">{loading?'読込中…':'データ更新'}</button>
    <button type="button" onClick={repair} disabled={busy} className="min-h-11 rounded-lg border border-sky-200 bg-sky-50 px-4 text-sm font-semibold text-sky-800 disabled:opacity-50">{repairing?'欠損を補完中…':'直近7日の欠損を補完'}</button>
   </div>
  </div>
  <div className="flex flex-wrap items-center gap-3">
   <label className="text-sm">期間 <select disabled={busy} className={SELECT} value={days} onChange={e=>setDays(Number(e.target.value))}>{[7,30,90].map(n=><option key={n} value={n}>直近{n}日</option>)}</select></label>
   <label className="text-sm">開催場 <select disabled={busy} className={SELECT} value={venue} onChange={e=>setVenue(e.target.value)}><option value="ALL">全24場</option>{Object.entries(VENUE_NAMES).map(([code,name])=><option key={code} value={code}>{name}</option>)}</select></label>
   <label className="text-sm">レース <select disabled={busy} className={SELECT} value={model} onChange={e=>setModel(e.target.value)}><option value="ALL">全種別</option><option value="OPEN">一般</option><option value="WOMENS">女子</option></select></label>
   <label className="text-sm">分析 <select className={SELECT} value={view} onChange={e=>setView(e.target.value)}><option value="weather">場×気象×展開</option><option value="racer">選手別</option></select></label>
   {view==='weather'?<label className="text-sm">条件 <select className={SELECT} value={detail} onChange={e=>setDetail(e.target.value)}><option value="WIND_WAVE">風向・風速・波高</option><option value="WIND">風向・風速</option></select></label>
    :<label className="text-sm">区分 <select className={SELECT} value={playerBasis} onChange={e=>setPlayerBasis(e.target.value)}><option value="COURSE">実進入コース</option><option value="BOAT">枠番</option></select></label>}
   {view==='weather'&&<label className="text-sm">勝ち方 <select className={SELECT} value={selectedCourse} onChange={e=>setSelectedCourse(e.target.value)}><option value="ALL">全コースの1着</option>{[1,2,3,4,5,6].map(course=><option key={course} value={course}>{course}コースの決まり手</option>)}</select></label>}
  </div>
  <p className="text-xs text-slate-500">対象 {period.start.replaceAll('-','/')}〜{period.end.replaceAll('-','/')}。当日分を含む保存済みの確定結果です。予想の履歴集計は対象レースの前日までに限定します。</p>
  {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
  {repairMessage&&<p role="status" className="rounded-lg bg-sky-50 p-3 text-sm text-sky-900">{repairMessage}</p>}
  {loading&&<p role="status" className="text-sm text-slate-500">保存記録を全ページ読み込み中…{readProgress?` ${readProgress.rowCount.toLocaleString('ja-JP')}件取得`:''}</p>}
  {records&&<>
   <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
    {[['保存済みレース記録',data.raceCount],['当該レースの気象と結果を照合',data.weatherCount],['実進入・決まり手まで確認',data.eligibleCount]].map(([k,v])=><div key={k} className="rounded-lg border bg-slate-50 p-3"><p className="text-xs text-slate-500">{k}</p><p className="mt-1 text-xl font-black">{v.toLocaleString('ja-JP')}<span className="ml-1 text-xs font-normal text-slate-500">R</span></p></div>)}
   </div>
   <p className="text-xs leading-5 text-slate-600">「気象と結果を照合」は、同じ日・場・レースの公式結果に、そのレースの風向・風速を結びつけられた件数です。別レースの天気や未取得項目は埋め合わせません。</p>
   {data.missing.length>0&&<div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
    <p className="font-bold">集計に必要な情報の不足・確認待ち</p>
    <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1">{data.missing.map(row=><li key={row.key}>{row.label}：{row.count}R</li>)}</ul>
    <p className="mt-2 text-amber-900">同じレースに複数の不足があるため、件数は重複します。欠損の補完は直近7日を少しずつ進めます。</p>
   </div>}
   {view==='weather'?<>
    <p className="text-xs leading-5 text-slate-600">分母は、同じ気象条件で実進入と決まり手まで確認できた全レースです。30走未満は件数のみ表示します。波高が未取得の記録は「風向・風速」で確認できます。</p>
    <p className="text-xs leading-5 text-slate-600">{selectedCourse==='ALL'?'実進入の1〜6コースを比較します。各カードから、そのコースの差し・まくり・まくり差しなどの内訳を確認できます。1コース1着には、逃げ以外の決まり手も含みます。':'公式の決まり手6種類を、同じ気象条件の全レースに対する割合で表示します。直まくりの細分類は取得していないため、公式記録の「まくり」として集計します。'}</p>
    {selectedCourse!=='ALL'&&<button type="button" onClick={()=>setSelectedCourse('ALL')} className="min-h-10 rounded-lg border border-sky-200 px-3 text-xs font-semibold text-sky-800">全コースの1着に戻る</button>}
    <div className="space-y-3">{data.patterns.map(group=><article key={group.key} className="rounded-xl border border-slate-200 p-3 sm:p-4">
     <div className="flex flex-wrap items-start justify-between gap-2"><h3 className="text-sm font-bold text-slate-900">{group.label}</h3><span className={`rounded-full px-2 py-1 text-xs font-semibold ${group.rates.display_rates?'bg-sky-50 text-sky-800':'bg-amber-50 text-amber-800'}`}>{group.sampleSize}走{group.rates.display_rates?'':'・標本不足'}</span></div>
     <p className="mt-1 text-[11px] text-slate-500">{group.periodLabel}</p>
     {selectedCourse!=='ALL'&&<p className="mt-2 text-xs font-semibold text-sky-900">{selectedCourse}コースの1着合計：{patternRateText(patternCourseRate(group.rates,selectedCourse),group.rates.display_rates)}（{patternCourseRate(group.rates,selectedCourse)?.count??'—'} / {group.sampleSize}走）</p>}
     <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-3">{patternMetrics(group.rates,selectedCourse).map(({key,label,rate,course})=>{
      const content=<><p className="text-[11px] text-slate-600">{label}</p><p className="mt-1 text-lg font-black text-slate-900">{patternRateText(rate,group.rates.display_rates)}</p><p className="text-[11px] text-slate-500">{rate?.count??'—'} / {rate?.denominator??group.sampleSize}走</p></>;
      return selectedCourse==='ALL'?<button type="button" key={key} onClick={()=>setSelectedCourse(String(course))} className="min-h-24 rounded-lg border border-transparent bg-slate-50 p-2.5 text-left hover:border-sky-300 focus-visible:outline-sky-500">{content}<p className="mt-1 text-[11px] font-semibold text-sky-700">勝ち方を見る</p></button>:<div key={key} className="rounded-lg bg-slate-50 p-2.5">{content}</div>;
     })}</div>
     {group.directionNote&&<p className="mt-2 text-[11px] leading-5 text-slate-500">{group.directionNote}</p>}
    </article>)}</div>
    {!data.patterns.length&&<p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-700">{data.emptyMessage}</p>}
    {data.hiddenPatternCount>0&&<p className="text-xs text-slate-500">件数の多い30条件を表示しています。ほか{data.hiddenPatternCount}条件は開催場を絞ると確認できます。</p>}
   </>:<>
    <p className="text-xs leading-5 text-slate-600">{playerBasis==='COURSE'?'公式結果で実進入を確認できたレースを、選手登録番号×実進入コースで集計します。':'選手登録番号×枠番の実績です。進入変更があるため、コース別成績とは分けて表示します。'} 10走未満は件数のみ表示します。</p>
    <div className="overflow-x-auto"><table className="w-full min-w-[450px] text-xs">
     <thead className="bg-slate-50"><tr><th className="p-2 text-left">登録番号</th><th>{playerBasis==='COURSE'?'コース':'枠'}</th><th>出走</th><th>1着率</th><th>2連対率</th><th>3連対率</th></tr></thead>
     <tbody>{data.players.map(player=><tr key={player.key} className="border-t">
      <td className="p-2 font-bold">{player.registration}</td><td className="text-center">{player.lane}</td><td className="text-center">{player.n}</td>
      <td className="text-center">{player.n>=10?pct(player.w,player.n):`${player.w}/${player.n}`}</td><td className="text-center">{player.n>=10?pct(player.two,player.n):`${player.two}/${player.n}`}</td><td className="text-center">{player.n>=10?pct(player.three,player.n):`${player.three}/${player.n}`}</td>
     </tr>)}</tbody>
    </table></div>
    {!data.players.length&&<p className="rounded-lg bg-slate-50 p-4 text-sm">この区分で確認できる選手の記録がまだありません。</p>}
   </>}
   <p className="text-xs leading-5 text-slate-500">風向コードは公式の観測コードとして扱い、未確認のまま向かい風・追い風へ変換しません。潮位・潮流は未取得のため、この集計には含めていません。過去の発生割合と展開評価の点数は別の数値です。</p>
  </>}
 </section>;
}
