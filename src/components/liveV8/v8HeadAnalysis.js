import {finalSelectionResultView,finalSelectionStats} from './v8FinalTicketsView.js';
import {studySettlementIndex} from './v8StudyView.js';
const boat=n=>Number.isInteger(n)&&n>=1&&n<=6;
const finite=n=>typeof n==='number'&&Number.isFinite(n);
const ticket=t=>typeof t==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(t)&&new Set(t.split('-')).size===3;
export function headDistribution(f){
 const m=f?.probability_model,h=m?.head;
 if(m?.status!=='READY'||!Array.isArray(h)||h.length<3||h.length>6||new Set(h.map(x=>x?.boat_number)).size!==h.length||!h.every(x=>boat(x?.boat_number)&&finite(x.probability)&&x.probability>=0&&x.probability<=1)||Math.abs(h.reduce((s,x)=>s+x.probability,0)-1)>1e-6)return null;
 return [...h].sort((a,b)=>b.probability-a.probability||a.boat_number-b.boat_number);
}
export function headRecord(f,v){
 if(!f||f.record_mode==='REPLAY'||v?.source_kind!=='FORECAST'||v?.status!=='SETTLED'||v.forecast_id!==f.id||v.race_id!==f.race_id||v.race_key!==f.race_key||v.race_date!==f.race_date||v.stage!==f.stage||!ticket(v.result_trifecta))return null;
 const h=headDistribution(f),winner=Number(v.result_trifecta[0]);
 if(!h)return null;
 const rank=h.findIndex(x=>x.boat_number===winner)+1;if(!rank)return null;
 const selected=f.final_selection?.tickets,selection=finalSelectionResultView(f,v),known=selection.status==='SETTLED'&&selection.hit===selected.includes(v.result_trifecta);
 const heads=known?[...new Set(selected.map(x=>Number(x[0])))]:null;
 const b=f.boats?.find(x=>x.boat_number===winner),w=h[rank-1],top=h[0];
 const form=f.provenance?.meet_form_key;
 const course=boat(b?.observed_course)&&f.stage==='FINAL'?b.observed_course:null;
 const facts={prior:w.course_rate??null,priorSource:w.prior_source||null,nonCourse:w.non_course_score??null,topPrior:top.course_rate??null,topNonCourse:top.non_course_score??null,meetAdjustment:b?.meet_form?.score_adjustment??null,course,local:b?.local_win_rate??null,avgST:b?.avg_st??null,motor:b?.motor_2rate??null,exhibition:b?.exhibition_time??null,exhibitionST:b?.exhibition_st??null};
 return {id:f.id,raceId:f.race_id,resultId:v.result_id||null,actual:v.result_trifecta,date:f.race_date,venue:f.venue_name||f.venue_code,race:f.race_number,winner,rank,prob:w.probability,top:top.boat_number,topProb:top.probability,head:h.map(x=>({boat:x.boat_number,p:x.probability})),heads,covered:heads?heads.includes(winner):null,form:form&&form!=='NONE'?'あり':form==='NONE'?'なし':'記録なし',model:f.probability_model.revision||'不明',facts,withoutForm:withoutFormRank(f,h,winner)};
}
export function withoutFormRank(f,h,winner){
 const m=f.probability_model;
 // Only this known uncalibrated formula explicitly adds the saved meet-form score to the log weight.
 if(m.revision!=='V8_TRIFECTA_PROB_4_JOINT'||m.head_basis!=='COURSE_RATE_ANCHOR_AND_NON_COURSE_RESIDUAL'||m.probability_calibrated!==false||m.calibration!=='UNCALIBRATED'||!finite(m.head_temperature)||m.head_temperature<=0||!f.provenance?.meet_form_key||f.provenance.meet_form_key==='NONE')return null;
 const weights=[];
 for(const x of h){
  const b=f.boats?.find(b=>b.boat_number===x.boat_number),adjust=b?.meet_form?.score_adjustment;
  if(!finite(adjust))return null;
  weights.push({boat:x.boat_number,log:x.probability>0?Math.log(x.probability)-adjust/m.head_temperature:-Infinity});
 }
 const max=Math.max(...weights.map(x=>x.log));if(!finite(max))return null;
 const sorted=weights.map(x=>({...x,w:Math.exp(x.log-max)})).sort((a,b)=>b.w-a.w||a.boat-b.boat),total=sorted.reduce((s,x)=>s+x.w,0);
 const i=sorted.findIndex(x=>x.boat===winner);return i>=0?{rank:i+1,prob:sorted[i].w/total}:null;
}
export function headSummary(rows){
 const n=rows.length,rankCounts=Array.from({length:6},(_,i)=>({rank:i+1,n:rows.filter(r=>r.rank===i+1).length,expected:rows.reduce((s,r)=>s+(r.head[i]?.p||0),0),eligible:rows.filter(r=>r.head.length>i).length}));
 const eligible=rows.filter(r=>r.covered!==null),miss=eligible.filter(r=>!r.covered);
 const byBoat=Array.from({length:6},(_,i)=>{const b=i+1,active=rows.filter(r=>r.head.some(h=>h.boat===b));return {boat:b,n:active.length,expected:active.reduce((s,r)=>s+r.head.find(h=>h.boat===b).p,0),wins:active.filter(r=>r.winner===b).length,top:active.filter(r=>r.top===b).length,topWins:active.filter(r=>r.top===b&&r.winner===b).length};});
 const form=rows.filter(r=>r.withoutForm);
 return {n,rankCounts,byBoat,top:rows.filter(r=>r.rank===1).length,top2:rows.filter(r=>r.rank<=2).length,top3:rows.filter(r=>r.rank<=3).length,selectionN:eligible.length,covered:eligible.length-miss.length,missTop:miss.filter(r=>r.rank===1).length,missTop2:miss.filter(r=>r.rank===2).length,missLow:miss.filter(r=>r.rank>=3).length,formN:form.length,formBefore:form.filter(r=>r.withoutForm.rank===1).length,formAfter:form.filter(r=>r.rank===1).length};
}
export function headCohorts(summary,data){
 const index=studySettlementIndex([...(data.verifications||[]),...(data.buy_verifications||[])]);
 const allowed=new Set(summary.studyRows.map(r=>r.race.id));
 const make=(fs,buyOnly=false)=>[...new Map(fs.filter(f=>f.stage==='FINAL'&&allowed.has(f.race_id)).map(f=>[f.id,f])).values()].map(f=>headRecord(f,index.get(f.id))).filter(Boolean).map(r=>buyOnly&&finalSelectionStats([fs.find(f=>f.id===r.id)],index,{buyOnly:true}).n!==1?{...r,heads:null,covered:null}:r);
 return {buy:make((data.buy_forecasts||[]).filter(f=>f.decision?.status==='BUY'),true),all:make(summary.studyRecords)};
}
export function pairedHeads(studyRows){
 const pairs=[];
 for(const s of studyRows){
 const a=headRecord(s.pre,s.preResult),b=headRecord(s.final,s.finalResult);
 if(!a||!b||a.raceId!==b.raceId||a.actual!==b.actual)continue;
 pairs.push({a,b});
 }
 return {n:pairs.length,before:pairs.filter(x=>x.a.rank===1).length,after:pairs.filter(x=>x.b.rank===1).length,improved:pairs.filter(x=>x.b.rank<x.a.rank).length,worsened:pairs.filter(x=>x.b.rank>x.a.rank).length};
}
