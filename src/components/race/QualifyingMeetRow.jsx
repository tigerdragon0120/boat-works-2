import React from 'react';
import {Link,useLocation} from 'react-router-dom';
import {ChevronRight} from 'lucide-react';
import {formatRacerDisplayName} from '@/lib/racerIdentity';
import {colors,ink} from '@/components/race/flowData';
import {racerLabLink} from '@/lib/racerLink';

// 登録番号を確認できた行だけ、氏名を選手研究室へのリンクにする。
export default function QualifyingMeetRow({row,race=null,tab=0}){
  const location=useLocation();
  const label=row.scratch?'欠場':row.attention;
  const link=racerLabLink(row.registration,{race,tab,location});
  const name=formatRacerDisplayName(row.name);
  return <li className={'grid grid-cols-[1.75rem_minmax(0,1fr)] gap-2 rounded-lg px-2 py-2 '+(row.attention?'bg-sky-50':'bg-white')}>
    <b className="mt-0.5 grid size-6 place-items-center rounded-md border border-black/20 text-xs" style={{background:colors[row.n],color:ink(row.n)}}>{row.n}</b>
    <div className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        {link
          ? <Link to={link.to} state={link.state} title="選手研究室で見る" className="inline-flex min-w-0 items-center gap-0.5 break-words text-sm font-bold text-sky-700 hover:underline">
              <span className="min-w-0 break-words">{name}</span><ChevronRight aria-hidden="true" className="h-3 w-3 shrink-0"/>
            </Link>
          : <span className={'break-words text-sm font-bold '+(row.scratch?'text-slate-500':'text-slate-900')}>{name}</span>}
        {label&&<span className={'rounded px-1.5 py-0.5 text-[11px] font-bold '+(row.scratch?'bg-slate-100 text-slate-500':'bg-sky-100 text-sky-800')}>{label}</span>}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1 text-xs" aria-label={`${row.n}号艇の今節着順`}>
        <span className="mr-1 text-slate-500">着順</span>
        {row.finishes.length?row.finishes.map((finish,i)=><span key={i} className={'min-w-5 rounded px-1 py-0.5 text-center font-bold tabular-nums '+(/^[1-3]$/.test(finish)?'bg-slate-100 text-slate-900':/^[4-6]$/.test(finish)?'text-slate-600':'bg-rose-50 text-rose-700')}>{finish}</span>):<span className="text-slate-500">{row.emptyLabel}</span>}
      </div>
      {(row.rank!=null||row.rate!=null||row.points!=null||row.forecastRuns!=null)&&<div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] tabular-nums text-slate-600">
        {row.rank!=null&&<span>予選順位 <b>{row.rank}位</b></span>}
        {row.rate!=null&&<span>得点率 <b>{row.rate.toFixed(2)}</b></span>}
        {row.points!=null&&<span>着順点 <b>{row.points.toFixed(1)}</b></span>}
        {row.forecastRuns!=null&&<span>予想参照 {row.forecastRuns}走</span>}
      </div>}
      {row.reason&&<p className="mt-1 text-[11px] font-medium text-sky-800">{row.reason}</p>}
    </div>
  </li>;
}