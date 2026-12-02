import React from 'react';
import {formatRacerDisplayName} from '@/lib/racerIdentity';
import {colors,ink,fmt,pct,stLabel} from '@/components/race/flowData';

export default function FlowRows({data,ranking,activeBoats=[]}){
  const fallback=ranking&&!data.rank.length;
  const score=n=>activeBoats.find(b=>Number(b.boat_number)===n)?.first_power;
  const rows=!ranking?data.rows:!fallback?data.rank:data.rows.filter(r=>!r.scratch&&fmt(score(r.n))!=='—').sort((a,b)=>score(b.n)-score(a.n));
  if(!rows.length)return <p className="p-4 text-sm">艇別の推定1着率はまだありません。</p>;
  return <>
    <table className="w-full text-left text-xs tabular-nums sm:text-sm">
      <thead className="text-[11px] text-slate-500"><tr>
        {ranking&&<th>順位</th>}<th>艇</th><th>選手</th>
        {!ranking?<><th className="text-right">{data.final?'展示':'平均'}ST</th><th className="text-right">M2連率</th><th className="hidden text-right sm:table-cell">当地勝率</th></>:<th/>}
        <th className="text-right">{fallback?'評価点':'推定1着率'}</th>
      </tr></thead>
      <tbody>{rows.map((r,i)=><tr key={r.n} className="border-b border-slate-100">
        {ranking&&<td className="w-8 font-bold">{i+1}</td>}
        <td className="w-8 py-1.5"><b className="grid size-6 place-items-center rounded-md border border-black/20" style={{background:colors[r.n],color:ink(r.n)}}>{r.n}</b></td>
        <td className="font-bold">{formatRacerDisplayName(r.player_name)||'—'} <small className="inline-block text-slate-500">{r.player_class||r.grade_class}</small></td>
        {!ranking?<><td className="text-right">{r.late?'L':stLabel(r.timing)}</td><td className="text-right">{fmt(r.motor_2rate??r.motor_f2_rate,1)}{(r.motor_2rate??r.motor_f2_rate)!=null?'%':''}</td><td className="hidden text-right sm:table-cell">{fmt(r.local_win_rate)}</td></>:
          <td className="w-1/4"><div className="h-2 rounded-full bg-slate-100"><div className="h-full rounded-full bg-sky-600" style={{width:fallback?Math.min(100,score(r.n))+'%':pct(r.win)}}/></div></td>}
        <td className="text-right font-black text-sky-900">{r.scratch?'欠場':fallback?fmt(score(r.n),0):pct(r.win)}</td>
      </tr>)}</tbody>
    </table>
    <p className="mt-2 text-xs text-slate-500">{ranking?(fallback?'1着評価点の高い順':'推定1着率の高い順'):'M2連率はモーターの2連対率。'}{data.rank.length>0&&!data.calibrated&&' 確率は未校正の参考値です。'}</p>
  </>;
}
