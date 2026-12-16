import React from 'react';
import {Link,useLocation} from 'react-router-dom';
import {ChevronRight} from 'lucide-react';
import {colors,ink,fmt,pct,stLabel} from '@/components/race/flowData';
import {racerLabLink,resolveRacerIdentity} from '@/lib/racerLink';

// 選手セルは氏名を主役にし、登録番号・級別・支部は小さな補助行へ分ける。
// 登録番号は出走表と保存予想の実フィールドだけで決め、氏名や艇番からの推測はしない。
// 欠損・不一致の行はリンクにせず、その理由を同じ行に出す。
function RacerCell({row,race,tab}){
  const location=useLocation();
  const id=resolveRacerIdentity({entry:row.entry,snapshot:row.snap});
  const link=id.linkable?racerLabLink(id.registration,{race,tab,location}):null;
  const parts=[id.registration?`登録${id.registration}`:null,id.playerClass||null,id.branch?`${id.branch}支部`:null].filter(Boolean);
  const note=id.status==='conflict'?'予想時と出走選手が異なります':id.linkable?'':'登録番号を確認できません';
  const body=<>
    <span className="flex min-w-0 items-center gap-0.5 text-[13px] font-bold">
      <span className="truncate">{id.name||'—'}</span>
      {link&&<ChevronRight aria-hidden="true" className="h-3 w-3 shrink-0"/>}
      {row.scratch&&<span className="shrink-0 rounded bg-rose-100 px-1 text-[9px] font-bold text-rose-700">欠場</span>}
    </span>
    <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1 text-[10px] font-medium leading-4">
      <span className="truncate text-slate-500" title={id.birthplace?`出身 ${id.birthplace}`:undefined}>{parts.join('・')||'—'}</span>
      {note&&<span className={id.status==='conflict'?'text-amber-700':'text-slate-400'}>{note}</span>}
    </span>
  </>;
  return link
    ? <Link to={link.to} state={link.state} title="選手研究室で見る" className="flex min-h-11 min-w-0 flex-col justify-center rounded text-sky-700 hover:underline">{body}</Link>
    : <div className="flex min-h-11 min-w-0 flex-col justify-center text-slate-900">{body}</div>;
}

export default function FlowRows({data,ranking,activeBoats=[],race=null,tab=0}){
  const fallback=ranking&&!data.rank.length;
  const score=n=>activeBoats.find(b=>Number(b.boat_number)===n)?.first_power;
  const rows=!ranking?data.rows:!fallback?data.rank:data.rows.filter(r=>!r.scratch&&fmt(score(r.n))!=='—').sort((a,b)=>score(b.n)-score(a.n));
  if(!rows.length)return <p className="p-4 text-sm">艇別の推定1着率はまだありません。</p>;
  return <>
    <table className="w-full table-fixed text-left text-xs tabular-nums sm:text-sm">
      <thead className="text-[10px] text-slate-500"><tr>
        {ranking&&<th className="w-6">順位</th>}<th className="w-8">艇</th><th>選手</th>
        {!ranking?<><th className="w-[3.4rem] text-right">{data.final?'展示ST':'平均ST'}</th><th className="w-[3.2rem] text-right">M2連率</th><th className="hidden w-14 text-right sm:table-cell">当地勝率</th></>:<th className="w-14"/>}
        <th className="w-14 text-right">{fallback?'評価点':'推定1着率'}</th>
      </tr></thead>
      <tbody>{rows.map((r,i)=><tr key={r.n} className="border-b border-slate-100">
        {ranking&&<td className="w-6 font-bold">{i+1}</td>}
        <td className="w-8 py-1"><b className="grid size-6 place-items-center rounded-md border border-black/20 text-[11px]" style={{background:colors[r.n],color:ink(r.n)}}>{r.n}</b></td>
        <td className="min-w-0 pr-1"><RacerCell row={r} race={race} tab={tab}/></td>
        {!ranking?<><td className="text-right font-mono">{r.late?'L':stLabel(r.timing)}</td><td className="text-right">{fmt(r.motor_2rate??r.motor_f2_rate,1)}{(r.motor_2rate??r.motor_f2_rate)!=null?'%':''}</td><td className="hidden text-right sm:table-cell">{fmt(r.local_win_rate)}</td></>:
          <td className="w-14"><div className="h-2 rounded-full bg-slate-100"><div className="h-full rounded-full bg-sky-600" style={{width:fallback?Math.min(100,score(r.n))+'%':pct(r.win)}}/></div></td>}
        <td className="text-right font-black text-sky-900">{r.scratch?'欠場':fallback?fmt(score(r.n),0):pct(r.win)}</td>
      </tr>)}</tbody>
    </table>
    <p className="mt-2 text-xs text-slate-500">{ranking?(fallback?'1着評価点の高い順':'推定1着率の高い順'):'M2連率はモーターの2連対率。'}
      <span className="sm:hidden"> 当地勝率は「詳しい出走表」で確認できます。</span>
      {data.rank.length>0&&!data.calibrated&&' 確率は未校正の参考値です。'}</p>
  </>;
}