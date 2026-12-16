import React, {useEffect, useMemo, useRef, useState} from 'react';
import {useAuth} from '@/lib/AuthContext';
import RaceScenarioDiagram from './RaceScenarioDiagram';
import V8ExternalPanel from './V8ExternalPanel';
import TicketList from './V8TicketList';
import V8SumPanel, {SumTheoryModelDetails} from './V8SumPanel';
import V8RacerEvidencePanel from './V8RacerEvidencePanel';
import V8RecentLaneEvidencePanel from './V8RecentLaneEvidencePanel';
import V8VenueEvidencePanel from './V8VenueEvidencePanel';
import V9LivePlanPanel from './V9LivePlanPanel';
import V8EntryEvidencePanel from '../liveV7/V8EntryEvidencePanel';
import V8ScenarioEvidencePanel from './V8ScenarioEvidencePanel';
import V8DecisionSummary from '@/components/liveV8/V8DecisionSummary';
import {finalSelectionView, finalSelectionDecision, finalSelectionResultView} from './v8FinalTicketsView';
import {originalTimingSummary, savedSumView, SUM_LABELS, sumModelStatus, sumTimeText} from './v8SumView';
import {isReplay, studyStageLabel, studySettlementIndex} from './v8StudyView';
import {scenarioViews, scenarioChoiceGroups, scenarioSelectionContext, selectedScenarioView} from './v8ScenarioView';
import {isV9LiveRow, isV9Revision, selectV9LiveJourney, v9EmptyState} from './v8LiveV9View';
import {BUTTON_CLASS, formatTime, timeMs, useClock, useV8Dashboard} from './v8Client';
import ForecastCardActions from './ForecastCardActions';
import {refetchRaceExhibition} from '@/lib/exhibitionRefetch';

const COMPARE={SUPPORTED:'事前の読みを支持',CHANGED:'展示で展開を修正',NO_BASE:'比較元の保存待ち',PARTIAL:'情報が揃うまで保留'};
const THEORIES={UICHI_MAIN:'ういち基本型',UICHI_URA:'裏ういち型',UICHI_NEW_MAIN:'新ういち型',UICHI_NEW_URA:'新裏ういち型',EXHIBITION_RELATIVE:'展示・スタート相対評価（従来式）',SUM_BASIC:'基本SUM',SUM_AMAGASAKI:'尼崎・3項SUM',V8_ALL_FACTOR:'V8多因子評価'};
const score=value=>typeof value==='number'&&Number.isFinite(value)?Math.round(value):null;
const measured=(value,digits=2)=>typeof value==='number'&&Number.isFinite(value)?value.toFixed(digits):'—';

function ConditionsPanel({forecast}) {
  if(!forecast)return null;
  const conditions=forecast.conditions || {}, observed=conditions.kind==='PRE_RACE_OBSERVATION', boats=forecast.boats || [];
  const completeExhibition=forecast.exhibition_complete===true;
  const fields=observed?[{label:'天候',value:conditions.weather || '未取得'},{label:'風',value:typeof conditions.wind_speed==='number'?`${conditions.wind_speed} m/s · ${conditions.wind_direction || '方位未確認'}`:'未取得'},{label:'波高',value:typeof conditions.wave_height==='number'?`${conditions.wave_height} cm`:'未取得'}]:[{label:'天気・風の予報',value:'未接続'}];
  return <details className="rounded-xl border border-slate-200 bg-white p-4">
    <summary className="cursor-pointer text-sm font-bold text-slate-800">保存した入力データと取得状況</summary>
    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
      {[...fields,{label:'潮位・潮流',value:'未接続'},{label:'1周・周り足・直線タイム',value:originalTimingSummary(forecast)},{label:'SUM評価',value:savedSumView(forecast).label},{label:'展示進入・ST・タイム',value:forecast.stage!=='FINAL'?'事前予想には不使用':completeExhibition?'出走艇を確認済み':'一部未取得・要確認'}].map(field=><div key={field.label} className="rounded-lg bg-slate-50 p-3"><p className="text-[10px] leading-5 text-slate-500">{field.label}</p><p className="mt-1 text-xs font-semibold text-slate-800">{field.value}</p></div>)}
    </div>
    <p className="mt-2 text-[10px] leading-5 text-slate-500">{conditions.observed_at?`気象の取得 ${formatTime(conditions.observed_at,true)}。`:''}{forecast.weather_evidence?.applied?'同じ場・気象条件の過去実績による補正を加えています。':'この保存予想では気象条件による補正を適用していません。'}潮位・潮流は未取得です。</p>
    <div className="mt-3 overflow-x-auto">
      <table className="w-full min-w-[900px] text-left text-xs">
        <thead className="text-[10px] text-slate-500"><tr>{['艇・選手','想定進入','展示進入','平均ST','展示ST','展示タイム','1周','周り足','直線','モーター2連率','コース1着率'].map(label=><th scope="col" key={label} className="px-2 py-2 font-semibold">{label}</th>)}</tr></thead>
        <tbody>{boats.map(boat=><tr key={boat.boat_number} className="border-t border-slate-100">
          <th scope="row" className="px-2 py-2 font-semibold text-slate-800">{boat.boat_number} {boat.player_name || '選手名未取得'}{boat.active===false&&<span className="ml-1 text-[10px] font-normal text-slate-500">欠場</span>}</th>
          <td className="px-2 py-2 text-slate-600">{boat.expected_course ?? '—'}{boat.expected_course_basis==='FRAME_ORDER_ASSUMPTION'?' 仮定':''}</td>
          <td className="px-2 py-2 text-slate-600">{boat.observed_course ?? '—'}</td>
          <td className="px-2 py-2 text-slate-600">{measured(boat.avg_st)}</td>
          <td className={`px-2 py-2 ${boat.exhibition_flying||boat.exhibition_late?'font-semibold text-rose-700':'text-slate-600'}`}>{boat.exhibition_late?'L':boat.exhibition_flying?`F${measured(Math.abs(boat.exhibition_st))}`:measured(boat.exhibition_st)}</td>
          <td className="px-2 py-2 text-slate-600">{measured(boat.exhibition_time)}</td>
          <td className="px-2 py-2 text-slate-600">{sumTimeText(boat.lap_time)}</td>
          <td className="px-2 py-2 text-slate-600">{sumTimeText(boat.turn_time)}</td>
          <td className="px-2 py-2 text-slate-600">{sumTimeText(boat.straight_time)}</td>
          <td className="px-2 py-2 text-slate-600">{typeof boat.motor_2rate==='number'?`${boat.motor_2rate.toFixed(1)}%`:'—'}</td>
          <td className="px-2 py-2 text-slate-600">{typeof boat.course_win_percent==='number'?`${boat.course_win_percent.toFixed(1)}%`:'未取得'}{boat.course_sample_size?` (${boat.course_sample_size}走)`:''}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <p className="mt-2 text-[10px] leading-5 text-slate-500">展示STは本番のSTとは区別し、展示Fをスタートの速さとして加点しません。タイムの単位は秒です。コース成績は進入コースが明示された値のみ扱います。</p>
  </details>;
}

function ForecastCard({forecast,verification,selectionMode='',title,subtitle,step,empty,displayOdds,savedDisplayOdds,race,now,oddsBlocked,emptyDetail='出走表・選手情報を確認して予想を保存します。締切後の補完分も検証用の記録として蓄積します。',actions=null}) {
  const [selection,setSelection]=useState(null);
  const views=useMemo(()=>scenarioViews(forecast,verification),[forecast,verification]);
  const selectionContext=scenarioSelectionContext(forecast,selectionMode);
  useEffect(()=>{
    if(selection&&(selection.context!==selectionContext||!views.some(view=>view.scenario.key===selection.key)))setSelection(null);
  },[selection,selectionContext,views]);
  const activeView=selectedScenarioView(views,selection,forecast,selectionMode);
  const active=activeView?.scenario;
  const choices=scenarioChoiceGroups(views);
  const choiceButton=view=>{
    const scenario=view.scenario,chosen=active?.key===scenario.key;
    return <button type="button" key={scenario.key} onClick={()=>setSelection({context:selectionContext,key:scenario.key})} aria-pressed={chosen} className={`min-w-0 rounded-lg border px-2.5 py-2 text-left transition ${chosen?'border-sky-500 bg-sky-50 ring-1 ring-sky-100':'border-slate-200 bg-white hover:border-sky-300'}`}>
      <span className="block text-xs font-bold text-slate-800">{scenario.label}</span>
      <span className="mt-1 block text-[10px] text-slate-500">展開評価 {score(scenario.score) ?? '—'} / 100</span>
      <span className="mt-1 block text-[10px] font-semibold leading-4 text-sky-800">展開の根拠・参考記録</span>
      {view.result&&<span className={`mt-1 block text-[10px] font-bold ${view.settled&&view.result.hit?'text-emerald-700':'text-slate-600'}`}>{view.resultLabel}</span>}
    </button>;
  };
  return <article aria-label={title} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4">
    <header className="mb-3 flex items-start gap-3"><span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sky-100 text-sm font-black text-sky-700">{step}</span><div className="min-w-0"><h4 className="font-bold text-slate-900">{title}</h4><p className="mt-0.5 text-[11px] leading-5 text-slate-500">{forecast?`${studyStageLabel(forecast)} · ${formatTime(forecast.generated_at,true)} 保存`:subtitle}</p>{forecast&&<span className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${isReplay(forecast)?'bg-violet-50 text-violet-700':'bg-sky-50 text-sky-700'}`}>{isReplay(forecast)?'事後検証・補完した予想':'締切前に保存'}</span>}</div></header>
    {!forecast?<div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50 px-5 text-center"><span className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-white text-xl text-slate-400">○</span><p className="text-sm font-semibold text-slate-600">{empty}</p><p className="mt-2 max-w-xs text-xs leading-6 text-slate-500">{emptyDetail}</p>{actions}</div>:<>
      {/* 旧V8の買い目・判定パネルへは切り替えない。V9保存値だけを表示する。 */}
      {isV9Revision(forecast)&&<V9LivePlanPanel forecast={forecast} savedDisplayOdds={savedDisplayOdds} displayOdds={displayOdds} race={race} now={now} blocked={oddsBlocked}/>}
      <details key={selectionContext} className="mt-4 rounded-xl border border-slate-200 p-3 sm:p-4">
      <summary className="cursor-pointer text-xs font-bold text-sky-800">勝ち方・選手・場の根拠を詳しく見る</summary>
      <div className="mt-3">
      {forecast.entry_evidence&&<div className="mb-3"><V8EntryEvidencePanel evidence={forecast.entry_evidence}/></div>}
      <RaceScenarioDiagram scenario={active} boats={forecast.boats} stage={forecast.stage==='FINAL'&&forecast.racer_evidence?.course_basis==='EXPECTED'?'PRE':forecast.stage}/>
      <p className="mt-3 text-[11px] leading-5 text-slate-600">決まり手を選ぶと、その展開図と根拠を確認できます。上の選抜出目と点数は変わりません。展開評価は発生確率ではありません。</p>
      <div role="group" aria-label={`${title}の展開選択`} className="mt-2 grid grid-cols-2 gap-2">{choices.primary.map(choiceButton)}</div>
      {choices.additional.length>0&&<details key={selectionContext} className="mt-3 rounded-lg border border-slate-200 p-3"><summary className="cursor-pointer text-xs font-semibold text-sky-800">ほかの展開を見る（{choices.additional.length}通り）</summary><div role="group" aria-label={`${title}の追加展開選択`} className="mt-3 grid grid-cols-2 gap-2">{choices.additional.map(choiceButton)}</div><p className="mt-2 text-[10px] leading-5 text-slate-500">全{views.length}通りを保存した展開評価順で表示しています。評価点は発生確率ではありません。</p></details>}
      {active&&<div className="mt-3 rounded-lg bg-slate-50 p-3"><p className="text-xs font-semibold leading-6 text-slate-800">{active.reason}</p>{!!active.checkpoints?.length&&<><p className="mt-2 text-[11px] font-bold text-sky-700">{forecast.stage==='FINAL'?'判断の確認項目':'展示で確認すること'}</p><ul className="mt-1 space-y-1 text-[11px] leading-5 text-slate-600">{active.checkpoints.map((text,index)=><li key={index}>・{typeof text==='string'?text:text.label || text.description || '確認項目'}</li>)}</ul></>}</div>}
      <V8ScenarioEvidencePanel forecast={forecast} scenario={active}/>
      <V8VenueEvidencePanel forecast={forecast} race={race}/>
      <V8RecentLaneEvidencePanel forecast={forecast} scenario={active}/>
      <V8RacerEvidencePanel forecast={forecast} scenario={active}/>
      <V8SumPanel forecast={forecast}/>
      {activeView&&<details aria-label="展開別の参考記録" data-scenario-key={active.key} className="mt-4 rounded-xl border border-slate-200 p-3 sm:p-4">
        <summary className="cursor-pointer text-xs font-semibold text-slate-600">{active.label}の参考記録{activeView.available?`（${activeView.tickets.length}点）`:''}・結果照合</summary>
        <p className="mt-2 text-[11px] leading-5 text-slate-500">この展開だけを仮定した検証用の組み合わせです。主一覧の選抜出目への追加点数ではありません。</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h5 className="text-xs font-bold text-slate-700">{active.label}の参考組み合わせ</h5>
          <span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${activeView.reconstructed?'bg-amber-50 text-amber-800':'bg-white text-sky-800'}`}>{activeView.sourceLabel}</span>
        </div>
        <p className="mt-1 text-[11px] leading-5 text-slate-600">{active.leader}号艇が「{({ESCAPE:'逃げ',SASHI:'差し',MAKURI:'まくり',MAKURISASHI:'まくり差し'})[active.method] || active.method}」で1着になる展開の組み合わせです。</p>
        {activeView.reconstructed&&<p className="mt-2 text-[11px] leading-5 text-amber-800">当時保存したデータから展開別の買い目を計算しています。当時の保存済み買い目とは区別して表示します。</p>}
        {activeView.available?<>
          <div className="mt-3"><TicketList tickets={activeView.tickets} displayOdds={displayOdds} race={race} now={now} blocked={oddsBlocked}/></div>
          <div className="mt-3 rounded-lg bg-white px-3 py-2">
            <p className={`text-xs font-bold ${activeView.settled&&activeView.result.hit?'text-emerald-700':'text-slate-700'}`}>この展開の買い目：{activeView.resultLabel}</p>
            {activeView.settled&&<p className="mt-1 text-[11px] leading-5 text-slate-500">検証額 {activeView.result.stake.toLocaleString()}円 / 払戻 {activeView.result.returned.toLocaleString()}円 · 1点100円</p>}
            {activeView.excluded&&<p className="mt-1 text-[11px] leading-5 text-slate-500">返還等があるため、的中率・回収率の集計対象外です。</p>}
          </div>
        </>:<p className="mt-3 rounded-lg bg-white p-3 text-xs leading-6 text-slate-500">この展開の買い目を計算できる保存データが揃っていません。</p>}
      </details>}
      {!!forecast.research_tickets?.length&&<details className="mt-4 border-t border-slate-100 pt-3"><summary className="cursor-pointer text-xs font-semibold text-slate-600">比較用の総合研究買い目・保存済み（{forecast.research_tickets.length}点）</summary><p className="mt-2 text-[11px] leading-5 text-slate-500">複数の展開をまとめた研究用の買い目です。最終選抜とは別に、総合研究成績として検証します。</p><div className="mt-2"><TicketList tickets={forecast.research_tickets} displayOdds={displayOdds} race={race} now={now} blocked={oddsBlocked}/></div></details>}
      </div>
      </details>
    </>}
  </article>;
}

function TheoryComparison({rows=[],admin,displayOdds,race,now,oddsBlocked}) {
  const latest=[...rows].sort((a,b)=>(timeMs(b.generated_at) || 0)-(timeMs(a.generated_at) || 0));
  const final=latest.find(row=>['FINAL','LOCK'].includes(row.stage)), pre=latest.find(row=>row.stage==='PRE');
  const [stage,setStage]=useState('FINAL'), record=stage==='FINAL'?final:pre;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h4 className="font-bold text-slate-900">同じレースを、複数の見方で比較</h4><p className="mt-1 text-xs leading-5 text-slate-500">各ロジックの買い目を独立して保存し、一致と違いを比較します。</p></div><div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1">{[['PRE','展示を使わない評価'],['FINAL','展示後']].map(([key,label])=><button type="button" key={key} onClick={()=>setStage(key)} className={`rounded-md px-3 py-1.5 text-xs font-semibold ${stage===key?'bg-white text-sky-700 shadow-sm':'text-slate-500'}`}>{label}</button>)}</div></div>
    {!record?<p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">{admin?'この時点のロジック比較は、まだ保存されていません。':'詳細なロジック比較は管理者の研究画面で確認できます。'}</p>:<>
      <p className="text-[11px] text-slate-500">保存：{formatTime(record.generated_at,true)} · モデル版 {record.revision || '—'}</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{(record.models||[]).map(model=><article key={model.key} className="min-w-0 rounded-xl border border-slate-200 bg-white p-4"><div className="flex items-start justify-between gap-2"><h5 className="text-sm font-bold text-slate-900">{THEORIES[model.key] || model.label}</h5><span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${model.status==='READY'?'bg-sky-50 text-sky-700':'bg-slate-100 text-slate-500'}`}>{SUM_LABELS[model.key]?sumModelStatus(model):model.status==='READY'?'比較可能':'情報不足'}</span></div>{model.key==='EXHIBITION_RELATIVE'&&<p className="mt-2 text-[11px] leading-5 text-slate-500">従来の独自式です。基本SUM・尼崎3項SUMは別のモデルで比較します。</p>}<SumTheoryModelDetails model={model}/><div className="mt-3"><TicketList tickets={model.tickets || []} displayOdds={displayOdds} race={race} now={now} blocked={oddsBlocked}/></div>{typeof model.score==='number'&&<p className="mt-3 text-xs text-slate-600">比較評価 <span className="font-bold text-slate-900">{(model.score<=1?model.score*100:model.score).toFixed(1)}</span><span className="ml-1 text-[10px] text-slate-400">未校正</span></p>}</article>)}</div>
    </>}
  </div>;
}

export default function V8RaceJourney({race,onForecastSnapshots,onReloadSaved}) {
  const {user}=useAuth(), admin=user?.role==='admin', now=useClock();
  // 保存済みの再読込(全閲覧者)と、管理者による対象1レースの展示再取得。
  const [reloading,setReloading]=useState(false),[refetching,setRefetching]=useState(false),[refetchResult,setRefetchResult]=useState(null);
  const [tab,setTab]=useState('JOURNEY'),[baseMode,setBaseMode]=useState('AUTO');
  // 比較・現地予想のタブを開いた時だけ補助データを読む(通常の再読込では読まない)。
  const optionalTab=tab==='THEORIES'?'theories':tab==='EXTERNAL'?'external':null;
  const {data,loading,error,refresh}=useV8Dashboard({mode:'race',race_id:race?.id,...(optionalTab?{tabs:optionalTab}:{})},!!race?.id);
  const finalTicketsRef=useRef(null),[showTickets,setShowTickets]=useState(false);
  useEffect(()=>{setTab('JOURNEY');setBaseMode('AUTO');setShowTickets(false);},[race?.id]);
  useEffect(()=>{
    if(!showTickets || tab!=='JOURNEY' || !finalTicketsRef.current)return;
    finalTicketsRef.current.scrollIntoView({behavior:'smooth',block:'start'});
    finalTicketsRef.current.focus({preventScroll:true});
    setShowTickets(false);
  },[showTickets,tab]);
  // 主画面の段階・判定・買い目・展開は、同一レースのV9保存LIVEだけから選ぶ。
  // 旧V8や締切後REPLAYでは欠けた段階を埋めない(研究記録として別枠に分離)。
  const journey=useMemo(()=>selectV9LiveJourney({forecasts:data?.forecasts,replayForecasts:data?.replay_forecasts,baseMode,raceId:race?.id}),[data?.forecasts,data?.replay_forecasts,baseMode,race?.id]);
  const {dayBefore,pre,final,linked,baseline,legacy:legacyRecords}=journey;
  // Share the already-loaded saved records with the entry table; no second V8 read.
  // 展開データ(第5タブ)も同じ読取結果から渡す(追加取得なし)。
  const methodBlocks=data?.actual_course_methods;
  // 研究室実測(確定結果の累計)は保存時点の集計と別の出典・別の母数として渡す。
  const labMethodBlocks=data?.lab_actual_course_methods;
  const labMethodStatus=data?.lab_method_status||null;
  useEffect(()=>{onForecastSnapshots?.({race_id:race?.id,baseline,final,methods:methodBlocks||[],labMethods:labMethodBlocks||[],labStatus:labMethodStatus});},[onForecastSnapshots,race?.id,baseline,final,methodBlocks,labMethodBlocks,labMethodStatus]);
  const currentRace=(data?.races || []).find(row=>row.id===race?.id || (row.race_key && row.race_key===race?.race_key)) || race;
  const ambiguous=(data?.ambiguous_race_keys || []).includes(currentRace?.race_key);
  const deadlineAt=timeMs(currentRace?.deadline);
  const raceClosed=['finished','cancelled'].includes(currentRace?.status)||(deadlineAt!=null&&now>=deadlineAt);
  // 再読込は保存済みの参照だけを強制更新する(外部取得なし・表示中のレースのみ)。
  const reloadSaved=async()=>{
    if(reloading)return;
    setReloading(true);
    try{ await Promise.all([refresh(),Promise.resolve(onReloadSaved?.())]); }
    finally{ setReloading(false); }
  };
  // 管理者の明示操作。押した1回だけ、表示中の1レースを公式に確認する。
  const refetchExhibition=async()=>{
    if(!admin||refetching||raceClosed||!currentRace?.id)return;
    setRefetching(true);
    setRefetchResult(null);
    try{
      const body=await refetchRaceExhibition(currentRace);
      setRefetchResult({kind:body?.status||'failed',message:body?.message||''});
      await Promise.all([refresh(),Promise.resolve(onReloadSaved?.())]);
    }catch(error){
      setRefetchResult({kind:'error',message:String(error?.message||error)});
    }finally{
      setRefetching(false);
    }
  };
  const reloadWithRefetch=<ForecastCardActions onReload={reloadSaved} reloading={reloading}
    refetch={{available:admin,running:refetching,closed:raceClosed,result:refetchResult,onClick:refetchExhibition}}/>;
  // 照合・比較・オッズが欠けても保存済み予想は表示する。
  // 予想そのものを読み取れない時だけ「確認待ち」として保留する。
  const readFailed=!!error&&!data;
  const oddsBlocked=!data||ambiguous;
  const finalEmpty=v9EmptyState({race:currentRace,now,unavailable:!data,stage:'FINAL'});
  const preEmpty=v9EmptyState({race:currentRace,now,unavailable:!data,stage:'PRE'});
  const settlementMap=useMemo(()=>studySettlementIndex([...(data?.verifications || []),...(data?.replay_verifications || [])]),[data?.verifications,data?.replay_verifications]);
  const finalSettlement=settlementMap.get(final?.id), baselineSettlement=settlementMap.get(baseline?.id);
  const finalPlan=finalSelectionView(final), finalDecision=finalSelectionDecision(final,currentRace,now,{blocked:oddsBlocked});
  // 初回BUYも同じレースのV9 LIVEに限る(旧版のBUY履歴を混ぜない)。
  const savedBuy=(data?.buy_forecasts || []).find(row=>isV9LiveRow(row) && row.race_id===currentRace?.id && row.race_key===currentRace?.race_key) || null;
  const finalResult=finalSelectionResultView(final,finalSettlement);
  const settles=finalSettlement?[finalSettlement]:[];
  const comparison=final?.comparison, priorChoiceCount=Number(!!dayBefore)+Number(!!pre);
  if (!race?.id) return null;
  return <section className="overflow-hidden rounded-2xl border border-sky-200 bg-white shadow-sm" aria-label="事前出目と展示後の比較">
    <header className="border-b border-slate-100 bg-gradient-to-r from-sky-50 via-white to-white p-4 sm:p-5">
      <V8DecisionSummary forecast={final} savedBuy={savedBuy} view={finalPlan} decision={finalDecision} race={currentRace} blocked={oddsBlocked} onShowTickets={()=>{setTab('JOURNEY');setShowTickets(true);}}/>
      <div className="flex items-start justify-between gap-3"><div><p className="text-[10px] font-extrabold tracking-[0.2em] text-sky-700">BOAT WORKS 2 · RACE JOURNEY</p><h3 className="mt-1 text-lg font-black text-slate-900 sm:text-xl">事前の出目から、展示・結果の検証へ</h3><p className="mt-1 text-xs leading-6 text-slate-500">事前・展示後それぞれで出目をまとめて選び、結果と照合する。</p></div><button type="button" disabled={loading} onClick={()=>void refresh()} className={BUTTON_CLASS} aria-label="展開予想を再読込">{loading?'読込中…':'再読込'}</button></div>
      <ol className="mt-4 grid grid-cols-2 gap-2 text-center sm:grid-cols-4">{[{label:'事前の出目',ready:!!(dayBefore || pre),detail:baseline?isReplay(baseline)?'事後補完済み':baseline.stage==='DAY_BEFORE'?'前日保存あり':'展示前を保存':'補完待ち'},{label:'展示で照合',ready:!!final,detail:final?isReplay(final)?'事後補完済み':COMPARE[comparison?.status] || '展示後を保存':finalEmpty.step},{label:'最終買い目',ready:finalPlan.available,detail:finalPlan.available?`${finalDecision.label} · ${finalPlan.count}点`:'展示後に選抜'},{label:'結果で検証',ready:finalResult.available,detail:finalResult.status==='SETTLED'?'最終選抜を照合済み':finalResult.status==='EXCLUDED_REFUND'?'返還等を確認':'最終選抜の結果待ち'}].map((step,index)=><li key={step.label} className={`rounded-lg px-2 py-2 ${step.ready?'bg-sky-50':'bg-slate-50'}`}><span className={`block text-xs font-bold ${step.ready?'text-sky-800':'text-slate-500'}`}>{index+1}. {step.label}</span><span className="mt-1 block text-[10px] leading-4 text-slate-500">{step.detail}</span></li>)}</ol>
    </header>
    <div className="flex overflow-x-auto border-b border-slate-100 px-3 sm:px-5" role="tablist" aria-label="予想の比較内容">{[['JOURNEY','出目・結果検証'],['THEORIES','ロジック別'],['EXTERNAL','現地予想屋']].map(([key,label])=><button type="button" role="tab" aria-selected={tab===key} key={key} onClick={()=>setTab(key)} className={`shrink-0 border-b-2 px-3 py-3 text-sm font-bold transition sm:px-4 ${tab===key?'border-sky-600 text-sky-800':'border-transparent text-slate-500 hover:text-slate-800'}`}>{label}</button>)}</div>
    <div className="space-y-4 p-3 sm:p-5">
      {error&&<p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm leading-6 text-rose-800">{error}{readFailed&&<span className="mt-1 block text-xs text-rose-700">自動で再取得しています。保存済みの予想は取得でき次第表示します。</span>}</p>}
      {!!data?.errors?.length&&<p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">一部の記録を確認できていません。取得済みの記録のみを表示しています。</p>}
      {loading&&!data&&!error?<div role="status" className="grid animate-pulse gap-4 sm:grid-cols-2"><div className="h-64 rounded-xl bg-slate-100"/><div className="h-64 rounded-xl bg-slate-100"/><span className="sr-only">保存済み予想を読み込み中</span></div>:tab==='EXTERNAL'?<V8ExternalPanel race={race} rows={data?.external || []} admin={admin} onSaved={refresh}/>:tab==='THEORIES'?<TheoryComparison rows={data?.theories || []} admin={admin} displayOdds={data?.display_odds} race={currentRace} now={now} oddsBlocked={oddsBlocked}/>:<>
        {(isReplay(baseline)||isReplay(final))&&<div className="rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-xs leading-6 text-violet-800"><strong>事後検証の記録を含みます。</strong> 締切後に取得・再計算した分も、予想と結果の比較に使います。保存時刻を残し、締切前に出した予想の成績と分けて集計します。</div>}
        {priorChoiceCount>1&&<div className="flex flex-wrap items-center gap-2"><span className="text-xs text-slate-500">表示する事前記録</span>{[['AUTO',linked?'照合に使った記録':'最新の事前記録'],['DAY_BEFORE','前日'],['PRE','当日・展示前']].map(([key,label])=><button type="button" key={key} onClick={()=>setBaseMode(key)} className={`rounded-full border px-3 py-1 text-[11px] font-semibold ${baseMode===key?'border-sky-300 bg-sky-50 text-sky-800':'border-slate-200 text-slate-500'}`}>{label}</button>)}</div>}
        <div className="grid items-start gap-3 lg:grid-cols-2">
          <ForecastCard savedDisplayOdds={data?.saved_display_odds} forecast={baseline} verification={baselineSettlement} selectionMode={baseMode} displayOdds={data?.display_odds} race={currentRace} now={now} oddsBlocked={oddsBlocked} title="事前の出目予想" subtitle="展示情報を使わずに出目を選抜" step="1" empty={preEmpty.title} emptyDetail={preEmpty.detail}/>
          <div ref={finalTicketsRef} tabIndex={-1} className="min-w-0 scroll-mt-32 rounded-2xl focus:outline-none" aria-label="展示後の選抜出目">
          <ForecastCard savedDisplayOdds={data?.saved_display_odds} forecast={final} verification={finalSettlement} displayOdds={data?.display_odds} race={currentRace} now={now} oddsBlocked={oddsBlocked} title="展示後の出目予想" subtitle="進入・ST・タイムを加えて照合" step="2" empty={finalEmpty.title} emptyDetail={finalEmpty.detail} actions={reloadWithRefetch}/>
          </div>
        </div>
        {final&&<div className="rounded-xl border border-slate-200 bg-slate-50 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-sm font-bold text-slate-900">展示で何が変わったか</h4><span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${comparison?.status==='SUPPORTED'?'bg-emerald-100 text-emerald-800':comparison?.status==='CHANGED'?'bg-amber-100 text-amber-900':'bg-white text-slate-500'}`}>{COMPARE[comparison?.status] || '照合記録を確認中'}</span></div>{linked?<p className="mt-2 text-[11px] text-slate-500">比較元：{studyStageLabel(linked)}{isReplay(linked)?'（事後検証）':''} {formatTime(linked.generated_at,true)} 保存{baseline?.id!==linked.id?'（現在左側に表示中の版とは異なります）':''}</p>:<p className="mt-2 text-xs leading-5 text-amber-800">この展示後予想に紐づく事前記録を確認中です。補完が済むと、展示を加える前後で結果を比較できます。</p>}<ul className="mt-2 space-y-1 text-xs leading-6 text-slate-700">{(comparison?.changes || []).map((text,index)=><li key={index}>・{text}</li>)}</ul></div>}
        <details className="rounded-xl border border-slate-200 bg-white p-4">
          <summary className="cursor-pointer text-sm font-bold text-slate-700">保存した研究候補・事前／展示後の結果検証</summary>
          <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-sm font-bold text-slate-900">総合研究買い目の結果検証</h4>{(finalSettlement||baselineSettlement)&&<span className="text-xs text-slate-600">確定 <strong className="font-mono text-base text-slate-900">{(finalSettlement||baselineSettlement).result_trifecta || '返還等を確認'}</strong></span>}</div>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">{[{label:'事前の展開予想',forecast:baseline,result:baselineSettlement},{label:'展示後の展開予想',forecast:final,result:finalSettlement}].map(item=><div key={item.label} className="rounded-lg bg-slate-50 p-3"><p className="text-xs font-bold text-slate-700">{item.label}{isReplay(item.forecast)&&<span className="ml-2 text-[10px] font-normal text-violet-700">事後検証</span>}</p><p className={`mt-2 text-lg font-black ${item.result?.research_hit?'text-emerald-700':'text-slate-700'}`}>{item.result?item.result.status==='EXCLUDED_REFUND'?'返還等を確認':item.result.research_hit?'的中':'不的中':item.forecast?'結果照合待ち':'予想補完待ち'}</p>{!item.result&&item.forecast&&<p className="mt-1 text-[11px] leading-5 text-slate-500">研究候補 {item.forecast.research_tickets?.length || 0}点を保存済み · 1点100円で照合</p>}{item.result?.status==='SETTLED'&&<p className="mt-1 text-[11px] leading-5 text-slate-500">{item.result.research_tickets?.length || 0}点 · 検証額 {Number(item.result.research_stake || 0).toLocaleString()}円 / 払戻 {Number(item.result.research_return || 0).toLocaleString()}円</p>}{item.result?.status==='EXCLUDED_REFUND'&&<p className="mt-1 text-[11px] leading-5 text-slate-500">返還等があるため、的中率・回収率の集計対象外です。</p>}</div>)}</div>
          {finalSettlement?.status==='SETTLED'&&baselineSettlement?.status==='SETTLED'?<p className="mt-3 text-xs font-semibold text-sky-800">展示を加えた変化：{baselineSettlement.research_hit?finalSettlement.research_hit?'どちらも的中':'的中 → 不的中':finalSettlement.research_hit?'不的中 → 的中':'どちらも不的中'}</p>:<p className="mt-3 text-[11px] leading-5 text-slate-500">{finalSettlement&&baselineSettlement?'返還等を含むため、成績比較の対象外として検証記録を保存しました。':'予想と確定結果が揃った段階から照合し、2段階の検証記録を蓄積します。'}</p>}
          {!!settles.length&&<p className="mt-2 text-[10px] text-slate-400">照合 {formatTime(settles[0].settled_at,true)}</p>}
        </details>
        <ConditionsPanel forecast={final || baseline}/>
        {!!legacyRecords.length&&<details className="rounded-xl border border-slate-300 bg-slate-50 p-4">
          <summary className="cursor-pointer text-sm font-bold text-slate-700">過去の研究記録（参考・判定には使いません）</summary>
          <p className="mt-2 text-[11px] leading-5 text-slate-600">旧V8の保存や締切後に再計算した記録です。上のV9判定・買い目・成績とは分けて保管しており、混ぜて表示しません。</p>
          <ul className="mt-2 space-y-1 text-[11px] leading-5 text-slate-600">
            {legacyRecords.slice(0,20).map(row=><li key={row.id} className="flex flex-wrap gap-x-2 rounded-lg bg-white px-2 py-1">
              <span className="font-semibold text-slate-800">{studyStageLabel(row)}</span>
              <span>{isReplay(row)?'締切後REPLAY':'旧版LIVE'}</span>
              <span>モデル版 {row.revision || '—'}</span>
              <span>保存 {formatTime(row.generated_at,true)}</span>
              <span>研究候補 {row.research_tickets?.length || 0}点</span>
            </li>)}
          </ul>
        </details>}
      </>}
    </div>
  </section>;
}