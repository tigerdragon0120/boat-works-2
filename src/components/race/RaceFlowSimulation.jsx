import React,{useEffect,useRef,useState,useMemo} from 'react';
import {useLocation} from 'react-router-dom';
import {Play} from 'lucide-react';
import FlowPlayer from '@/components/race/FlowPlayer';
import FlowRows from '@/components/race/FlowRows';
import QualifyingMeetPanel from '@/components/race/QualifyingMeetPanel';
import RaceMethodPanel from '@/components/race/RaceMethodPanel';
import {flowData,pct} from '@/components/race/flowData';
import {forecastStageLabel} from '@/lib/forecastStageLabel';

export default function RaceFlowSimulation({race,entries=[],snapshots,activePred,activeBoats,stage,children}){
  const location=useLocation(),section=useRef(null);
  // 選手研究室から戻った時は、開いていたタブと同じ位置へ戻す(状態が無ければ先頭タブ)。
  const [tab,setTab]=useState(()=>{const t=Number(location.state?.flowReturn?.tab);return Number.isInteger(t)&&t>=0&&t<=4?t:0;}),
    [pre,setPre]=useState(false),[choice,setChoice]=useState(null);
  useEffect(()=>{if(location.state?.flowReturn)section.current?.scrollIntoView({block:'start'});},[location.key]);
  const f=(pre?snapshots?.baseline:snapshots?.final)||snapshots?.baseline;
  const data=useMemo(()=>flowData(race,entries,f,{pred:activePred,stage}),[race,entries,f,activePred,stage]);
  const context=[race.id,f?.id,f?.stage,stage].join('/');
  const s=data.choices.find(a=>context+a.key===choice)||data.choices[0];
  const one=data.rows[0].win;
  // 見出しの版は保存予想のrevisionから決める(V9保存予想を「V8 展示後」と書かない)。
  const title=forecastStageLabel({forecast:f,final:data.final,activePred});
  return <section ref={section} aria-label="レース展開" className="mb-3 scroll-mt-4 overflow-hidden rounded-xl border border-sky-200 bg-white text-slate-900 shadow-sm">
    <header className="flex items-center justify-between gap-1 bg-sky-50 px-3 py-2">
      <div><h2 className="text-base font-black">{race.venue} {race.race_number}R <span className="text-xs text-sky-800">{title}</span></h2>
        <p className="text-xs text-slate-600">締切 {race.deadline?new Date(race.deadline).toLocaleTimeString('ja-JP',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Tokyo'}):'—'}</p></div>
      {Number.isFinite(one)&&<div className="text-right"><p className="text-xs text-slate-600">1号艇が敗れる推定確率</p><strong className="text-lg text-sky-900">{pct(1-one)}</strong></div>}
    </header>
    <div className="flex flex-wrap items-center justify-between px-3 pt-2">
      <h3 className="text-sm font-bold">レース展開シミュレーション</h3>
      {snapshots?.baseline&&snapshots?.final&&<select aria-label="予想時点" className="rounded border bg-white p-1 text-base" value={pre?'pre':'final'} onChange={e=>setPre(e.target.value==='pre')}><option value="pre">事前</option><option value="final">展示後</option></select>}
    </div>
    <nav aria-label="展開の表示" className="grid grid-cols-5 gap-1 p-2">
      {['出走表','スタート','1マーク','予想順位','展開データ'].map((name,i)=><button type="button" key={name} aria-pressed={tab===i} onClick={()=>setTab(i)}
        className={'flex min-h-11 items-center justify-center rounded-lg px-0.5 text-[10px] font-bold leading-tight sm:text-sm '+(tab===i?'bg-sky-700 text-white':i===2?'bg-amber-100 text-amber-950':'bg-slate-100 text-slate-700')}>{i===2&&<Play size={13}/>}{name}</button>)}
    </nav>
    <div className="px-3 pb-3">
      {(tab===0||tab===3)&&<FlowRows data={data} ranking={tab===3} activeBoats={activeBoats} race={race} tab={tab}/>}
      {tab===2&&(s?<select aria-label="展開を選択" className="mb-2 min-h-11 w-full rounded-lg border border-sky-200 bg-sky-50 px-2 text-base font-bold" value={s.key} onChange={e=>setChoice(context+e.target.value)}>
        {data.choices.map(a=><option key={a.key} value={a.key}>{a.label}{!f?' ・展開確率 '+a.probability+'%':''}</option>)}
      </select>:<p className="p-3 text-sm">出走艇・進入と展開予想がそろうと再生できます。</p>)}
      {(tab===1||(tab===2&&s))&&<FlowPlayer key={context+tab+s?.key} slit={tab===1} scenario={s} data={data}/>}
      {/* 第5タブ: 保存済み予想の検証済み実進入から作る独自集計(事前/展示後の切替を共有)。 */}
      {tab===4&&<RaceMethodPanel race={race} entries={entries} forecast={f} blocks={snapshots?.methods||[]} labBlocks={snapshots?.labMethods||[]} labStatus={snapshots?.labStatus||null}/>}
    </div>
    <QualifyingMeetPanel race={race} entries={entries} forecast={f} tab={tab}/>
    {children&&<details className="border-t border-slate-200"><summary className="cursor-pointer px-3 py-3 text-sm font-bold text-sky-800">詳しい出走表・展示・枠番過去10走</summary>{children}</details>}
  </section>;
}