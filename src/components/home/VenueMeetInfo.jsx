import React from 'react';

const gradeStyle={SG:'bg-amber-100 text-amber-950',PG1:'bg-rose-100 text-rose-900',G1:'bg-amber-100 text-amber-950',G2:'bg-sky-100 text-sky-900',G3:'bg-emerald-100 text-emerald-900',一般:'bg-slate-100 text-slate-700'};

export default function VenueMeetInfo({meet}){
  return <div className="mt-1 space-y-1 text-[11px] leading-snug" aria-label="開催日程とグレード">
    <div className="flex flex-wrap items-center gap-1">
      <span className={'rounded px-1 font-bold '+(gradeStyle[meet.grade]||'bg-slate-100 text-slate-500')}>{meet.gradeLabel}</span>
      {meet.isFinalDay&&<span className="rounded bg-rose-50 px-1 font-bold text-rose-800">最終日</span>}
    </div>
    <div className="break-words font-semibold text-slate-700">{meet.scheduleLabel}</div>
    {meet.phases.map(item=><div key={item.label} className="flex flex-wrap gap-x-1 font-bold text-[#2457c5]"><span>{item.label}</span><span>{item.races}</span></div>)}
  </div>;
}
