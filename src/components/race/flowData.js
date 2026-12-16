import {getScenarioLayout} from '@/components/liveV8/raceScenarioLayout';
import {buildV5ScenarioForecast} from '@/lib/v5ScenarioEngine';
import {validateTrifectaDistribution} from '../../../base44/shared/v8TrifectaProbability.js';

export const colors=['','#fff','#223147','#d83545','#1467d1','#facb29','#058257'];
export const ink=n=>[1,5].includes(n)?'#10243d':'white';
export const pct=p=>Number.isFinite(p)?(p*100).toFixed(1)+'%':'—';
export const fmt=(v,d=2)=>v==null||v===''||!Number.isFinite(Number(v))?'—':Number(v).toFixed(d);
export const stLabel=v=>fmt(v)==='—'?'—':(v<0?'F':'')+Math.abs(v).toFixed(2).replace(/^0/,'');
const absent=b=>b?.active===false||b?.is_scratched===true||b?.is_absent===true;

export function flowData(race,entries,f,legacy){
  const saved=f?.boats||[], final=f?.stage==='FINAL'||(!f&&legacy?.stage==='FINAL');
  const observed=final&&f?.racer_evidence?.course_basis!=='EXPECTED';
  const table=new Map([...entries].sort((a,b)=>String(a.updated_date||'').localeCompare(String(b.updated_date||''))).map(e=>[Number(e.boat_number),e]));
  const rows=[1,2,3,4,5,6].map(n=>{
    const snap=saved.find(b=>Number(b.boat_number)===n);
    const e=table.get(n);
    const b={...e,...snap}, scratch=absent(e)||absent(snap)||race?.scratched_boats?.some(x=>Number(x)===n);
    const st=final?(snap?snap.exhibition_st:e?.exhibition_st_raw??e?.exhibition_st):b.avg_st;
    const timing=fmt(st)==='—'||(final&&b.exhibition_late)?null:final&&b.exhibition_flying?-Math.abs(st):Number(st);
    // entry/snap は元の行をそのまま持つ。表示側で登録番号を突き合わせるため、
    // 混ぜた b だけでは「予想時の選手」と「現在の出走選手」を区別できない。
    return {...b,n,scratch,timing,known:!!(snap||e),late:final&&b.exhibition_late,entry:e||null,snap:snap||null};
  });
  const active=rows.filter(r=>r.known&&!r.scratch);
  const layout=getScenarioLayout(f?saved:active.map(r=>({...r,expected_course:r.n,observed_course:r.exhibition_course,expected_course_basis:'FRAME_ORDER_ASSUMPTION'})),observed?'FINAL':'PRE');
  const matches=ns=>ns.length===active.length&&active.every(r=>ns.includes(r.n));
  const model=f?.probability_model;
  const heads=validateTrifectaDistribution(model).ok&&matches(model.head.map(h=>h.boat_number))?model.head:[];
  for(const row of active) row.win=heads.find(h=>h.boat_number===row.n)?.probability;
  const ordered=layout.valid&&matches(layout.order)?layout.order.map(n=>rows[n-1]):[];
  let scenarios=f?.scenarios||[];
  if(!f&&legacy?.pred&&ordered.length===6&&ordered.every((r,i)=>r.n===i+1)){
    scenarios=buildV5ScenarioForecast(entries,legacy.pred).scenarios.map(s=>({...s,leader:Number(s.key[0]),method:s.key.split('_').pop(),beneficiaries:s.followers}));
  }
  const choices=scenarios.filter((s,i)=>s?.key&&ordered.some(r=>r.n===Number(s.leader))&&scenarios.findIndex(a=>a?.key===s.key)===i);
  return {rows,ordered,choices,layout,final,rank:heads.length?[...active].sort((a,b)=>b.win-a.win):[],calibrated:model?.probability_calibrated};
}