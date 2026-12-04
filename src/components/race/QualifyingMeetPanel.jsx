import React,{useMemo} from 'react';
import {formatRacerDisplayName} from '@/lib/racerIdentity';
import QualifyingMeetRow from '@/components/race/QualifyingMeetRow';
import {buildQualifyingMeetView} from '@/components/race/qualifyingMeetView';

export default function QualifyingMeetPanel({race,entries,forecast}){
  const view=useMemo(()=>buildQualifyingMeetView(race,entries,forecast),[race,entries,forecast]);
  if(!view)return null;
  return <section aria-label="予選の節間成績と注目選手" className="border-t border-slate-200 bg-white px-3 py-3">
    <header className="mb-2">
      <h3 className="text-sm font-bold text-slate-900">予選の節間成績</h3>
      {view.highlights.length?<div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        <span className="font-bold text-sky-800">注目</span>
        {view.highlights.map(row=><span key={row.n} className="rounded-full border border-sky-200 bg-sky-50 px-2 py-1 font-bold text-sky-900">{row.n} {formatRacerDisplayName(row.name)}</span>)}
      </div>:<p className="mt-1 text-xs text-slate-500">取得済みの今節成績では、注目判定はまだありません。</p>}
    </header>
    <ul className="space-y-1">{view.rows.map(row=><QualifyingMeetRow key={row.n} row={row}/>)}</ul>
    <p className="mt-2 text-[11px] leading-relaxed text-slate-500">着順は左から出走順。注目は今節3走以上の好成績、または予選上位から最大2艇。
      {view.hasPoints&&' 着順点は今節着順の参考評価です。'}{!view.hasOfficial&&' 予選順位・得点率は未取得です。'}</p>
  </section>;
}
