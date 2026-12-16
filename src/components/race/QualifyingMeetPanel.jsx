import React,{useMemo} from 'react';
import {formatRacerDisplayName} from '@/lib/racerIdentity';
import QualifyingMeetRow from '@/components/race/QualifyingMeetRow';
import {buildQualifyingMeetView} from '@/components/race/qualifyingMeetView';

// 見出しと要約・注目選手は常に表示し、艇別の長い補助情報だけを折りたたむ。
export default function QualifyingMeetPanel({race,entries,forecast,tab=0}){
  const view=useMemo(()=>buildQualifyingMeetView(race,entries,forecast),[race,entries,forecast]);
  if(!view)return null;
  const attention=view.rows.filter(row=>row.attention).length;
  return <section aria-label="予選の節間成績と注目選手" className="border-t border-slate-200 bg-white px-3 py-3">
    <header className="mb-2">
      <h3 className="text-sm font-bold text-slate-900">予選の節間成績</h3>
      <p className="mt-0.5 text-[11px] text-slate-500">6艇中{attention}艇が注目{view.hasOfficial?'・予選順位あり':'・予選順位は未取得'}</p>
      {view.highlights.length?<div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        <span className="font-bold text-sky-800">注目</span>
        {view.highlights.map(row=><span key={row.n} className="rounded-full border border-sky-200 bg-sky-50 px-2 py-1 font-bold text-sky-900">{row.n} {formatRacerDisplayName(row.name)}</span>)}
      </div>:<p className="mt-1 text-xs text-slate-500">取得済みの今節成績では、注目判定はまだありません。</p>}
    </header>
    <details className="rounded-lg border border-slate-200">
      <summary className="min-h-11 cursor-pointer px-2 py-2.5 text-xs font-bold text-sky-800">艇別の節間成績を開く（着順・予選順位）</summary>
      <ul className="space-y-1 px-1 pb-1">{view.rows.map(row=><QualifyingMeetRow key={row.n} row={row} race={race} tab={tab}/>)}</ul>
    </details>
    <p className="mt-2 text-[11px] leading-relaxed text-slate-500">着順は左から出走順。注目は今節3走以上の好成績、または予選上位から最大2艇。
      {view.hasPoints&&' 着順点は今節着順の参考評価です。'}{!view.hasOfficial&&' 予選順位・得点率は未取得です。'}</p>
  </section>;
}