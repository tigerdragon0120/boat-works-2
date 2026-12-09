import React, {useMemo, useState} from 'react';
import {useAuth} from '@/lib/AuthContext';
import {buildStudyRows, completeStudyFinal, isReplay, studyStageLabel, studySettlementIndex, studyStats, studyPairs} from './v8StudyView';
import {finalSelectionView, finalSelectionResultView, finalSelectionStats} from './v8FinalTicketsView';
import {BUTTON_CLASS, FIELD_CLASS, STAGES, formatTime, jstDate, latestRows, timeMs, venueName} from './v8Client';

import {useV8VerificationDashboard} from './useV8VerificationDashboard';
import V8MissAnalysis from './V8MissAnalysis';
import V8HeadAnalysis from './V8HeadAnalysis';
import V9ResearchPanel from './V9ResearchPanel';

const yen=value=>new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY',maximumFractionDigits:0}).format(value);
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const rate=(numerator,denominator)=>denominator>0?`${(100*numerator/denominator).toFixed(1)}%`:'—';
function stats(rows,kind='research') {
  const valid=rows.filter(row=>row.status==='SETTLED'&&finite(row[`${kind}_stake`])&&row[`${kind}_stake`]>0&&finite(row[`${kind}_return`])&&typeof row[`${kind}_hit`]==='boolean');
  return {n:valid.length,hits:valid.filter(row=>row[`${kind}_hit`]).length,stake:valid.reduce((sum,row)=>sum+row[`${kind}_stake`],0),returns:valid.reduce((sum,row)=>sum+row[`${kind}_return`],0),fees:valid.reduce((sum,row)=>sum+(finite(row.information_fee)?row.information_fee:0),0)};
}
function settlementIndex(rows,field) {return new Map((rows||[]).filter(row=>row.status==='SETTLED'&&row[field]).map(row=>[row[field],row]));}

export default function V8Verification() {
  const {user}=useAuth(),admin=user?.role==='admin';
  const [venue,setVenue]=useState('ALL');
  const [buyPeriod,setBuyPeriod]=useState('TODAY');
  const [buyDate,setBuyDate]=useState(()=>jstDate());
  const today=jstDate(), yesterday=jstDate(-1), oldest=jstDate(-6);
  const selectedBuyDate=buyPeriod==='TODAY'?today:buyPeriod==='YESTERDAY'?yesterday:buyDate;
  const {data,loading,error,refresh,loadedDates,requestedDates}=useV8VerificationDashboard(buyPeriod,selectedBuyDate,admin);
  const periodLabel=buyPeriod==='ALL'?'直近7日間':selectedBuyDate;
  const completePeriod=loadedDates.length===requestedDates.length;
  const summary=useMemo(()=>{
    const legacyData=data?{...data,forecasts:(data.forecasts||[]).filter(f=>!f.revision?.startsWith('V9_'))}:data;
    const studyRows=buildStudyRows(legacyData).filter(row=>venue==='ALL'||String(row.race.venue_code)===venue);
    const allSettled=studySettlementIndex([...(data?.verifications || []),...(data?.replay_verifications || [])]);
    const raceIds=new Set(studyRows.map(row=>row.race.id));
    const studyRecords=latestRows([...(legacyData?.forecasts || []),...(data?.replay_forecasts || [])].filter(row=>raceIds.has(row.race_id)&&['DAY_BEFORE','PRE','FINAL'].includes(row.stage)&&(row.stage!=='FINAL'||completeStudyFinal(row))),row=>`${isReplay(row)?'REPLAY':'LIVE'}:${row.race_id}:${row.stage}`);
    const researchGroups=['LIVE','REPLAY'].flatMap(mode=>(mode==='LIVE'?['DAY_BEFORE','PRE','FINAL']:['PRE','FINAL']).map(stage=>{
      const forecasts=studyRecords.filter(row=>row.stage===stage&&(isReplay(row)?'REPLAY':'LIVE')===mode);
      const records=forecasts.map(row=>allSettled.get(row.id)).filter(Boolean);
      return {mode,stage,forecasts,records,pending:forecasts.length-records.length,excluded:records.filter(row=>row.status==='EXCLUDED_REFUND').length,metrics:studyStats(records)};
    }));
    const liveFinal=researchGroups.find(group=>group.mode==='LIVE'&&group.stage==='FINAL');
    const finalStats=finalSelectionStats(studyRecords,allSettled);
    // The server supplies the first published BUY for each race. Do not replace
    // this cohort with a later forecast or its current/expired display status.
    const buyRecords=(data?.buy_forecasts || []).filter(row=>raceIds.has(row.race_id));
    const buySettled=studySettlementIndex([...(data?.verifications || []),...(data?.buy_verifications || [])]);
    const buyStats=finalSelectionStats(buyRecords,buySettled,{buyOnly:true});
    const studyCoverage={expected:studyRows.length,pre:studyRows.filter(row=>row.pre).length,final:studyRows.filter(row=>row.final).length,verified:studyRows.filter(row=>row.preResult&&row.finalResult).length,replayPre:studyRows.filter(row=>isReplay(row.pre)).length,replayFinal:studyRows.filter(row=>isReplay(row.final)).length,exhibitionPending:studyRows.filter(row=>row.progress?.status==='EXHIBITION_PENDING').length,excluded:studyRows.filter(row=>row.progress?.status==='RESULT_EXCLUDED').length,cancelled:studyRows.filter(row=>row.race.status==='cancelled').length};
    const cohortPairs=['LIVE','REPLAY'].map(mode=>({mode,...studyPairs(studyRows,mode)}));
    const external=(data?.external || []).filter(row=>venue==='ALL'||String(row.venue_code)===venue);
    const extRows=latestRows(external.filter(row=>row.verification_eligible===true),row=>`${row.race_key}:${row.source_name}:${row.forecaster_name}:${row.stage}`);
    const extSettled=settlementIndex([...(data?.verifications || []),...(data?.external_verifications || [])],'external_id');
    const extGroups=new Map();
    for(const row of extRows){
      const key=`${row.source_name}:${row.forecaster_name}:${row.stage}`,group=extGroups.get(key)||{key,source_name:row.source_name,forecaster_name:row.forecaster_name,stage:row.stage,records:[],count:0};
      group.count++;
      const record=extSettled.get(row.id);if(record)group.records.push(record);
      extGroups.set(key,group);
    }
    return {studyRows,studyRecords,allSettled,researchGroups,studyCoverage,cohortPairs,liveFinal,finalStats,buyStats,externalGroups:[...extGroups.values()].map(row=>({...row,metrics:stats(row.records)})),externalExcluded:external.filter(row=>row.verification_eligible!==true).length};
  },[data,venue]);
  const buyDayAvailable=buyPeriod==='ALL'?loadedDates.length>0:loadedDates.includes(selectedBuyDate);
  const dailyBuy=useMemo(()=>{
    const ids=new Set(summary.studyRows.filter(row=>buyPeriod==='ALL'||row.race.race_date===selectedBuyDate).map(row=>row.race.id));
    return finalSelectionStats((data?.buy_forecasts||[]).filter(row=>ids.has(row.race_id)),studySettlementIndex([...(data?.verifications||[]),...(data?.buy_verifications||[])]),{buyOnly:true});
  },[data,summary.studyRows,buyPeriod,selectedBuyDate]);
  const venues=useMemo(()=>[...new Map([...(data?.races || []),...(data?.forecasts || []),...(data?.replay_forecasts || [])].map(row=>[String(row.venue_code),venueName(row)])).entries()].sort((a,b)=>Number(a[0])-Number(b[0])),[data]);
  if(!admin)return null;
  const liveFinal=summary.liveFinal, finalMetrics=liveFinal.metrics;
  return <section className="overflow-hidden rounded-2xl border border-sky-200 bg-white shadow-sm" aria-label="V9の可変点数と成績検証">
    <header className="border-b border-slate-100 bg-gradient-to-r from-sky-50 to-white p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-[10px] font-extrabold tracking-[0.2em] text-sky-700">ALL RACE VERIFICATION</p><h2 className="mt-1 text-lg font-black text-slate-900 sm:text-xl">V9の買い目と結果を検証</h2><p className="mt-2 text-xs leading-6 text-slate-500">V9の検証を先頭に表示。旧V8の実績は履歴として保存しています。</p></div><div className="flex items-center gap-2"><label className="w-36"><span className="sr-only">検証する会場</span><select className={FIELD_CLASS} value={venue} onChange={event=>setVenue(event.target.value)}><option value="ALL">すべての会場</option>{venues.map(([code,name])=><option key={code} value={code}>{name}</option>)}</select></label><button type="button" className={BUTTON_CLASS} disabled={loading} onClick={()=>void refresh()}>{loading?'読込中…':'再読込'}</button></div></div>
      <div className="mt-4 flex flex-wrap gap-2" aria-label="検証集計期間">{[['TODAY','今日'],['YESTERDAY','昨日'],['ALL','直近7日間'],['DATE','日付指定']].map(([key,label])=><button type="button" key={key} aria-pressed={buyPeriod===key} onClick={()=>setBuyPeriod(key)} className={`rounded-lg border px-3 py-2 text-xs font-bold ${buyPeriod===key?'border-sky-700 bg-sky-700 text-white':'border-sky-200 bg-white text-sky-800'}`}>{label}</button>)}</div>
      {buyPeriod==='DATE'&&<label className="mt-3 block max-w-xs text-xs text-slate-600">開催日（直近7日間）<input type="date" className={FIELD_CLASS} min={oldest} max={today} value={buyDate} onChange={event=>{if(event.target.value>=oldest&&event.target.value<=today)setBuyDate(event.target.value);}}/></label>}
      <p role="status" className="mt-3 text-xs text-slate-600">{periodLabel} · 読込済み {loadedDates.length}/{requestedDates.length}日{loading?' · 読込中…':''}{!completePeriod&&data?' · 以下は取得済みの日のみの暫定集計':''}{loadedDates.length?' · '+loadedDates.join('、'):''}</p>
      <p className="mt-4 text-xs text-slate-600">V9締切前保存・事後比較を分けて集計 · 自動BUY保留</p>
    </header>
    <div className="space-y-5 p-4 sm:p-6">
      {error&&<p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      {!!data?.errors?.length&&<p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">一部の照合が完了していません。未照合は的中率・回収率の分母に含めていません。</p>}
      {!data?<div role="status" className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-6 text-sm leading-7 text-slate-600">{loading?'集計対象の保存記録を確認しています。':'保存記録を確認できていないため、件数・的中率・回収率の表示を保留しています。再読込で取得状況を確認できます。'}</div>:<>
      <V9ResearchPanel rows={Array.isArray(data.v9_history)?data.v9_history.filter(row=>venue==='ALL'||String(row.venue_code)===venue):null} partial={!completePeriod}/>
      <details className="rounded-xl border border-slate-200 p-3"><summary className="cursor-pointer text-sm font-bold text-slate-700">旧V8の保存実績・BUY成績（履歴）</summary><div className="mt-4 space-y-5">
      <section className="rounded-xl border border-sky-200 bg-sky-50/40 p-4" aria-label="日別BUY成績">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-black text-slate-900">{buyPeriod==='TODAY'?'本日のBUY成績':buyPeriod==='YESTERDAY'?'昨日のBUY成績':buyPeriod==='ALL'?completePeriod?'直近7日間のBUY成績':'取得済み日分のBUY暫定成績':'指定日のBUY成績'}</h3>
        </div>
        <p className="mt-2 text-xs text-slate-500">{buyPeriod==='ALL'?`${oldest} ～ ${today}`:selectedBuyDate} · 日本時間・選択した会場 · 1点100円の検証</p>
        {(!buyDayAvailable)?<p role="status" className="mt-3 text-sm text-slate-600">対象期間の最新データを確認できていません。再読込してください。</p>:<>
          <div className="mt-3 grid grid-cols-3 gap-2">{[{label:'BUYレース数',value:`${dailyBuy.saved}R`,sub:`照合済み ${dailyBuy.n}R`},{label:'的中率',value:rate(dailyBuy.hits,dailyBuy.n),sub:`的中 ${dailyBuy.hits} / ${dailyBuy.n}R`},{label:'回収率',value:rate(dailyBuy.returns,dailyBuy.stake),sub:dailyBuy.n?`検証額 ${yen(dailyBuy.stake)}`:'照合待ち'}].map(item=><div key={item.label} className="min-w-0 rounded-lg border border-sky-100 bg-white p-2 sm:p-4"><p className="text-xs font-semibold text-slate-500">{item.label}</p><p className="mt-1 text-xl font-black tabular-nums text-sky-900 sm:text-3xl">{item.value}</p><p className="mt-1 text-[10px] text-slate-500">{item.sub}</p></div>)}</div>
          <p className="mt-3 text-xs leading-6 text-slate-600">未照合 {dailyBuy.pending}R · 返還等 {dailyBuy.excluded}R · 内容確認 {dailyBuy.invalid}R · 検証上の損益 {dailyBuy.n?yen(dailyBuy.returns-dailyBuy.stake):'—'}</p>
          <p className="text-[10px] leading-5 text-slate-500">締切前の最初のBUY保存を集計。未照合・返還等は的中率と回収率の分母から除外します。</p>
        </>}
      </section>
      <V8MissAnalysis summary={summary} data={data} partial={!completePeriod}/>
      <V8HeadAnalysis summary={summary} data={data} partial={!completePeriod}/>
      <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-4">
        <h3 className="text-sm font-bold text-slate-900">全レースの蓄積状況</h3>
        <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4">{[{label:'対象レース',value:summary.studyCoverage.expected,sub:'選択した会場・取得済みの開催日'},{label:'事前展開を保存',value:summary.studyCoverage.pre,sub:`事後補完 ${summary.studyCoverage.replayPre}R を含む`},{label:'展示後予想を保存',value:summary.studyCoverage.final,sub:`事後補完 ${summary.studyCoverage.replayFinal}R を含む`},{label:'2段階を結果検証',value:summary.studyCoverage.verified,sub:'事前・展示後の両方を照合'}].map(item=><div key={item.label} className="rounded-lg border border-sky-100 bg-white p-3"><p className="text-[11px] font-semibold text-slate-500">{item.label}</p><p className="mt-1 text-2xl font-black text-sky-900">{data?item.value:'—'}<span className="ml-1 text-xs font-medium text-slate-400">R</span></p><p className="mt-2 text-[10px] leading-5 text-slate-500">{item.sub}</p></div>)}</div>
        <p className="mt-3 text-[11px] leading-5 text-slate-600">展示データ取得待ち {summary.studyCoverage.exhibitionPending}R · 返還等の確認済み {summary.studyCoverage.excluded}R · 中止 {summary.studyCoverage.cancelled}R。未取得の段階は補完し、予想と確定結果が揃ったものから照合します。</p>
      </div>
      <section className="overflow-hidden rounded-xl border border-sky-200 bg-white" aria-label="最終選抜とBUYの独立した検証成績">
        <div className="border-b border-sky-100 bg-sky-50/40 px-4 py-3"><h3 className="text-sm font-black text-slate-900">最終選抜6〜12点・BUYの成績</h3><p className="mt-1 text-[11px] leading-5 text-slate-600">保存した順位付きの買い目を各100円で照合します。総合研究8点・各展開8点とは別の成績です。</p></div>
        <div className="overflow-x-auto"><table className="w-full min-w-[650px] text-left text-xs"><thead className="bg-white text-[10px] text-slate-500"><tr>{['対象','保存','照合済み','未照合','的中率','回収率','検証上の損益'].map(label=><th key={label} scope="col" className="px-3 py-3 font-semibold">{label}</th>)}</tr></thead><tbody>{[{key:'FINAL',label:'最終候補の全点',detail:'1レースにつき最新の展示後保存',metrics:summary.finalStats},{key:'BUY',label:'BUY判定の選抜',detail:'1レースにつき最初に保存したBUY',metrics:summary.buyStats}].map(({key,label,detail,metrics})=><tr key={key} className="border-t border-sky-100"><th scope="row" className="px-3 py-3"><span className="block font-bold text-sky-900">{label}</span><span className="mt-1 block text-[10px] font-normal text-slate-500">{detail}</span></th><td className="px-3 py-3 text-slate-700">{metrics.saved}R</td><td className="px-3 py-3 text-slate-700">{metrics.n}R{metrics.excluded>0&&<span className="mt-1 block text-[10px] text-slate-500">別途返還等 {metrics.excluded}R</span>}</td><td className="px-3 py-3 text-slate-700">{metrics.pending}R{metrics.invalid>0&&<span className="mt-1 block text-[10px] text-amber-800">内容確認 {metrics.invalid}R</span>}</td><td className="px-3 py-3 font-bold text-slate-900">{rate(metrics.hits,metrics.n)}<span className="mt-1 block text-[10px] font-normal text-slate-500">{metrics.hits} / {metrics.n}R</span></td><td className="px-3 py-3 font-bold text-slate-900">{rate(metrics.returns,metrics.stake)}</td><td className="px-3 py-3 font-semibold text-slate-900">{metrics.n?yen(metrics.returns-metrics.stake):'—'}<span className="mt-1 block text-[10px] font-normal text-slate-500">{metrics.n?`検証額 ${yen(metrics.stake)}`:'結果照合後に表示'}</span></td></tr>)}</tbody></table></div>
        <p className="px-4 py-3 text-[10px] leading-5 text-slate-500">締切前に保存した記録だけを集計。BUYの対象は保存時点で固定し、その後の保留・締切表示では入れ替えません。旧記録の最終選抜未保存 {summary.finalStats.legacy}R・候補未生成 {summary.finalStats.unselected}R、未照合・中止・返還等は成績の分母に含めません。</p>
      </section>
      <div className="overflow-hidden rounded-xl border border-slate-200">
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-3"><h3 className="text-sm font-bold text-slate-900">比較用・総合研究8点の成績</h3><p className="mt-1 text-[11px] leading-5 text-slate-500">各時点の最新保存を1レース・1段階につき1件集計。前日・当日の展示前・展示後を分け、締切後の補完も別に集計します。返還等は的中率・回収率の集計対象外です。</p></div>
        <div className="overflow-x-auto"><table className="w-full min-w-[620px] text-left text-xs"><thead className="text-[10px] text-slate-500"><tr>{['記録の種類','予想の段階','保存','未照合','照合済み','的中率','回収率'].map(label=><th key={label} className="px-4 py-3 font-semibold">{label}</th>)}</tr></thead><tbody>{summary.researchGroups.map(group=><tr key={`${group.mode}-${group.stage}`} className="border-t border-slate-100"><td className="px-4 py-3"><span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${group.mode==='REPLAY'?'bg-violet-50 text-violet-700':'bg-sky-50 text-sky-700'}`}>{group.mode==='REPLAY'?'事後検証':'締切前に保存'}</span></td><th className="px-4 py-3 font-bold text-slate-800">{group.mode==='REPLAY'&&group.stage==='PRE'?'展示を使わない予想':STAGES[group.stage]}</th><td className="px-4 py-3 text-slate-600">{group.forecasts.length}R</td><td className="px-4 py-3 text-slate-600">{group.pending}R</td><td className="px-4 py-3 text-slate-600">{group.records.length}R{group.excluded>0&&<span className="mt-1 block text-[10px] text-slate-400">うち返還等 {group.excluded}R</span>}</td><td className="px-4 py-3 font-semibold text-slate-800">{rate(group.metrics.hits,group.metrics.n)}</td><td className="px-4 py-3 font-semibold text-slate-800">{rate(group.metrics.returns,group.metrics.stake)}</td></tr>)}</tbody></table></div>
      </div>
      <div className="overflow-hidden rounded-xl border border-slate-200"><div className="border-b border-slate-200 px-4 py-3"><h3 className="text-sm font-bold text-slate-900">展示情報を加えた効果・総合研究8点</h3><p className="mt-1 text-[11px] leading-5 text-slate-500">事前・展示後の両方を照合できたレースを、同じ買い目点数・検証額で比較します。</p></div><div className="overflow-x-auto"><table className="w-full min-w-[610px] text-left text-xs"><thead className="text-[10px] text-slate-500"><tr>{['比較する記録','照合済み','不的中 → 的中','的中 → 不的中','どちらも的中','どちらも不的中'].map(label=><th key={label} className="px-3 py-3 font-semibold">{label}</th>)}</tr></thead><tbody>{summary.cohortPairs.map(group=><tr key={group.mode} className="border-t border-slate-100"><th className="px-3 py-3 text-slate-700">{group.mode==='REPLAY'?'事後補完を含む比較':'両方とも締切前保存'}</th><td className="px-3 py-3 text-slate-700">{group.count}R</td><td className="px-3 py-3 font-bold text-emerald-700">{group.improved}</td><td className="px-3 py-3 text-rose-700">{group.worsened}</td><td className="px-3 py-3 text-slate-600">{group.both_hit}</td><td className="px-3 py-3 text-slate-600">{group.both_missed}</td></tr>)}</tbody></table></div>{summary.cohortPairs.some(row=>row.excluded_points>0)&&<p className="px-4 py-3 text-[10px] text-slate-500">買い目点数・検証額が異なる比較 {summary.cohortPairs.reduce((sum,row)=>sum+row.excluded_points,0)}R は、この増減表から除外しています。</p>}</div>
      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-2"><h3 className="text-sm font-bold text-slate-900">総合研究8点・締切前に保存した展示後の成績</h3><p className="text-[11px] text-slate-500">総合研究の買い目を1点100円で照合</p></div>
        <div className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4">{[{label:'照合済み・成績対象',value:data?`${finalMetrics.n}R`:'—',sub:`保存 ${liveFinal.forecasts.length}R · 未照合 ${liveFinal.pending}R · 返還等 ${liveFinal.excluded}R`},{label:'的中率',value:rate(finalMetrics.hits,finalMetrics.n),sub:`的中 ${finalMetrics.hits} / ${finalMetrics.n}R`},{label:'回収率',value:rate(finalMetrics.returns,finalMetrics.stake),sub:'払戻総額 ÷ 検証額の総額'},{label:'検証上の損益',value:finalMetrics.n?yen(finalMetrics.returns-finalMetrics.stake):'—',sub:finalMetrics.n?`検証額 ${yen(finalMetrics.stake)}`:'結果照合後に表示'}].map(item=><div key={item.label} className="rounded-xl border border-slate-200 bg-slate-50/60 p-3"><p className="text-[11px] font-semibold text-slate-500">{item.label}</p><p className="mt-1 text-2xl font-black tabular-nums text-slate-900">{item.value}</p><p className="mt-2 text-[10px] leading-5 text-slate-500">{item.sub}</p></div>)}</div>
      </div>
      <div className="rounded-xl border border-slate-200 p-4"><h3 className="text-sm font-bold text-slate-900">現地予想屋・公式記者の独立比較</h3><p className="mt-1 text-[11px] leading-5 text-slate-500">締切前に保存した手動記録を集計。履歴資料 {summary.externalExcluded}件は別扱いです。</p>{!summary.externalGroups.length?<p className="mt-4 rounded-lg bg-slate-50 px-3 py-5 text-center text-xs text-slate-500">比較対象の記録が揃うと、予想者ごとの成績を表示します。</p>:<div className="mt-3 overflow-x-auto"><table className="w-full min-w-[650px] text-left text-xs"><thead className="text-[10px] text-slate-500"><tr>{['予想者・時点','照合／保存','的中率','回収率','点数','情報料込み損益'].map(label=><th key={label} className="px-3 py-2 font-semibold">{label}</th>)}</tr></thead><tbody>{summary.externalGroups.map(group=>{
        const lengths=group.records.map(row=>row.research_tickets?.length).filter(finite),points=lengths.length?`${Math.min(...lengths)}${Math.min(...lengths)!==Math.max(...lengths)?`〜${Math.max(...lengths)}`:''}点`:'—';
        return <tr key={group.key} className="border-t border-slate-100"><th className="px-3 py-3"><span className="block font-bold text-slate-800">{group.forecaster_name}</span><span className="mt-1 block text-[10px] font-normal text-slate-500">{group.source_name} · {STAGES[group.stage]}</span></th><td className="px-3 py-3 text-slate-600">{group.metrics.n}／{group.count}R</td><td className="px-3 py-3 font-semibold text-slate-700">{rate(group.metrics.hits,group.metrics.n)}</td><td className="px-3 py-3 font-semibold text-slate-700">{rate(group.metrics.returns,group.metrics.stake)}</td><td className="px-3 py-3 text-slate-500">{points}</td><td className="px-3 py-3 text-slate-700">{group.metrics.n?yen(group.metrics.returns-group.metrics.stake-group.metrics.fees):'—'}</td></tr>;
      })}</tbody></table></div>}</div>
      {summary.studyRecords.length>0&&<details className="rounded-xl border border-slate-200 px-4 py-3"><summary className="cursor-pointer text-sm font-bold text-slate-800">最近の保存・照合記録</summary><div className="mt-3 overflow-x-auto"><table className="w-full min-w-[720px] text-left text-xs"><thead className="text-[10px] text-slate-500"><tr>{['レース','段階','保存時刻','結果','最終選抜','総合研究'].map(label=><th key={label} className="py-2 pr-3 font-semibold">{label}</th>)}</tr></thead><tbody>{[...summary.studyRecords].sort((a,b)=>(timeMs(b.generated_at)||0)-(timeMs(a.generated_at)||0)).slice(0,24).map(row=>{
        const result=summary.allSettled.get(row.id),selection=finalSelectionView(row),selected=finalSelectionResultView(row,result);
        return <tr key={row.id} className="border-t border-slate-100"><td className="py-3 pr-3 font-semibold text-slate-700">{venueName(row)} {row.race_number}R</td><td className="py-3 pr-3 text-slate-500">{studyStageLabel(row)}{isReplay(row)&&<span className="mt-1 block text-[10px] text-violet-700">事後検証</span>}</td><td className="py-3 pr-3 text-slate-500">{formatTime(row.generated_at,true)}</td><td className="py-3 pr-3 font-mono text-slate-700">{result?.result_trifecta || (result?.status==='EXCLUDED_REFUND'?'返還等':'未照合')}</td><td className={`py-3 pr-3 ${selected.hit?'font-semibold text-emerald-700':'text-slate-500'}`}>{row.stage!=='FINAL'?'展示前候補':selected.status==='SETTLED'?selected.hit?`的中・推定${selected.result.hit_rank}位`:'不的中':selected.status==='EXCLUDED_REFUND'?'返還等・対象外':selection.kind==='LEGACY'?'当時未保存':selection.kind==='REPLAY'?'事後検証は対象外':selection.available?'結果照合待ち':'候補未生成'}{selection.available&&<span className="mt-1 block text-[10px]">保存 {selection.count}点 · {row.decision?.status || selection.plan.status}</span>}</td><td className={`py-3 pr-3 ${result?.research_hit?'font-semibold text-emerald-700':'text-slate-500'}`}>{result?result.status==='EXCLUDED_REFUND'?'返還等・対象外':result.research_hit?'的中':'不的中':'—'}{row.research_tickets?.length?` · ${row.research_tickets.length}点`:''}</td></tr>;
      })}</tbody></table></div></details>}
      <p className="border-t border-slate-100 pt-3 text-[10px] leading-5 text-slate-400">回収率は保存したV8の買い目を各100円とした検証額で計算します。締切前に保存した予想と事後補完の成績は別に集計します。未照合・中止・返還等は的中率・回収率の分母に含めません。</p>
      </div></details>
      </>}
    </div>
  </section>;
}
