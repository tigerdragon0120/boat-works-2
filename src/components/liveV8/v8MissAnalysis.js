import {finalSelectionResultView,finalSelectionStats} from './v8FinalTicketsView.js';
import {studySettlementIndex} from './v8StudyView.js';
const ticketValid=t=>typeof t==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(t)&&new Set(t.split('-')).size===3;
export const missLabels={hit:'的中',third:'3着違い',second:'2着違い',first:'1着違い'};
export function classifyResult(tickets,actual){
  if(!ticketValid(actual)||!Array.isArray(tickets)||!tickets.length||!tickets.every(ticketValid))return null;
  if(tickets.includes(actual))return 'hit';
  if(tickets.some(t=>t.slice(0,4)===actual.slice(0,4)))return 'third';
  if(tickets.some(t=>t[0]===actual[0]))return 'second';
  return 'first';
}
export function analysisRows(forecasts,settlements,buyOnly=false){
  const out=[];
  for(const f of new Map(forecasts.filter(f=>f?.id&&f.stage==='FINAL'&&f.record_mode!=='REPLAY').map(f=>[f.id,f])).values()){
    const receipt=settlements.get(f.id);
    if(finalSelectionStats([f],settlements,{buyOnly}).n!==1)continue;
    const view=finalSelectionResultView(f,receipt),s=view.result;
    if(receipt?.race_key!==f.race_key||receipt?.race_id!==f.race_id||receipt?.race_date!==f.race_date||receipt.status!=='SETTLED')continue;
    const category=classifyResult(s.tickets,receipt.result_trifecta);
    if(!category||(category==='hit')!==s.hit||(s.hit&&s.tickets[s.hit_rank-1]!==receipt.result_trifecta))continue;
    const payout=Number.isFinite(receipt.result_payout)&&receipt.result_payout>=0&&(!s.hit||receipt.result_payout===s.return)?receipt.result_payout:null;
    out.push({id:f.id,date:f.race_date,venue:f.venue_name||f.venue_code,venueCode:f.venue_code,race:f.race_number,category,actual:receipt.result_trifecta,tickets:s.tickets,payout,stake:s.stake,returns:s.return,method:receipt.actual_winning_method||'不明',form:f.provenance?.meet_form_key&&f.provenance.meet_form_key!=='NONE'?'節間データあり':f.provenance?.meet_form_key==='NONE'?'節間データなし':'記録なし'});
  }
  return out;
}
export function aggregate(rows){
  const counts={hit:0,third:0,second:0,first:0};let stake=0,returns=0;
  for(const r of rows){counts[r.category]++;stake+=r.stake;returns+=r.returns;}
  return {n:rows.length,...counts,stake,returns};
}
export function byField(rows,field){
  const groups=new Map();
  for(const r of rows){const k=r[field]||'不明';if(!groups.has(k))groups.set(k,[]);groups.get(k).push(r);}
  return [...groups].map(([label,items])=>({label,...aggregate(items)})).sort((a,b)=>b.n-a.n||String(a.label).localeCompare(String(b.label),'ja'));
}
export function pointComparison(rows){
  const eligible=rows.filter(r=>r.tickets.length===12&&r.payout!==null);
  return [6,8,10,12].map(points=>{const hits=eligible.filter(r=>r.tickets.slice(0,points).includes(r.actual));return {points,n:eligible.length,hits:hits.length,stake:eligible.length*points*100,returns:hits.reduce((s,r)=>s+r.payout,0)};});
}
export function pairedExhibition(studyRows){
  const rows=[];
  for(const row of studyRows){
    const {pre,final,preResult:a,finalResult:b}=row;
    if(!pre||!final||pre.record_mode==='REPLAY'||final.record_mode==='REPLAY'||a?.status!=='SETTLED'||b?.status!=='SETTLED'||a.result_trifecta!==b.result_trifecta||!ticketValid(a.result_trifecta)||a.research_tickets?.length!==8||b.research_tickets?.length!==8||a.research_stake!==800||b.research_stake!==800||typeof a.research_hit!=='boolean'||typeof b.research_hit!=='boolean')continue;
    rows.push({pre:a.research_hit,final:b.research_hit});
  }
  return {n:rows.length,pre:rows.filter(r=>r.pre).length,final:rows.filter(r=>r.final).length,improved:rows.filter(r=>!r.pre&&r.final).length,worsened:rows.filter(r=>r.pre&&!r.final).length};
}
export function cohorts(summary,data){
  return {all:analysisRows(summary.studyRecords,summary.allSettled),buy:analysisRows((data.buy_forecasts||[]).filter(f=>summary.studyRows.some(r=>r.race.id===f.race_id)),studySettlementIndex([...(data.verifications||[]),...(data.buy_verifications||[])]),true)};
}
