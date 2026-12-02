const finite=value=>typeof value==='number'&&Number.isFinite(value);
const weight=value=>finite(value)&&value>=0&&value<=1+1e-6;
const legal=value=>typeof value==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(value)&&new Set(value.split('-')).size===3;
const close=(a,b)=>finite(a)&&finite(b)&&Math.abs(a-b)<1e-6;
const time=value=>typeof value==='string'?Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)?value:value+'Z'):NaN;
export const weightPercent=value=>weight(value)?`${(value*100).toFixed(1)}%`:'—';

// Display saved comparisons only. Legacy records never receive a new, backdated model.
export function headAlternativesView(forecast){
  const saved=forecast?.head_alternatives;
  const unavailable=(status,message)=>({available:false,status,message});
  if(!saved)return unavailable('NOT_RECORDED','この予想には、保存当時の頭別比較記録がありません。新しい比較を当時の予想として表示することはありません。');
  if(saved.status!=='READY')return unavailable('UNAVAILABLE','保存時に全120通りの比較を確定できませんでした。比較記録が揃った予想から表示します。');
  const invalid=()=>unavailable('INVALID','頭別比較と元の予想の対応を確認しています。確認できた記録から表示します。');
  if(saved.revision!=='V8_HEAD_ALTERNATIVES_1'||saved.comparison_only!==true
    ||saved.race_id!==forecast.race_id||saved.race_key!==forecast.race_key||saved.stage!==forecast.stage
    ||!Number.isFinite(time(saved.generated_at))||time(saved.generated_at)!==time(forecast.generated_at)
    ||saved.model_revision!==forecast.probability_model?.revision||saved.combination_count!==120)return invalid();
  const heads=saved.heads,source=forecast.probability_model;
  if(!Array.isArray(heads)||heads.length!==6||new Set(heads.map(row=>row?.boat_number)).size!==6
    ||heads.some(row=>!Number.isInteger(row?.boat_number)||row.boat_number<1||row.boat_number>6||!weight(row.weight))
    ||!close(heads.reduce((sum,row)=>sum+row.weight,0),1))return invalid();
  if(!Array.isArray(source.combinations)||source.combinations.length!==120||!Array.isArray(source.head)
    ||source.combinations.some(row=>!legal(row?.ticket)||!weight(row.probability))
    ||new Set(source.combinations.map(row=>row.ticket)).size!==120
    ||!close(source.combinations.reduce((sum,row)=>sum+row.probability,0),1))return invalid();
  const indexed=new Map([...source.combinations].sort((a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket))
    .map((row,index)=>[row.ticket,{weight:row.probability,rank:index+1}]));
  const chosen=forecast.final_selection?.tickets;
  if(!Array.isArray(chosen)||!Array.isArray(saved.selected_tickets)||JSON.stringify(chosen)!==JSON.stringify(saved.selected_tickets)
    ||chosen.some(ticket=>!legal(ticket)||!indexed.has(ticket))||new Set(chosen).size!==chosen.length)return invalid();
  const selected=new Set(chosen),selectedHeads=new Set(chosen.map(ticket=>Number(ticket[0])));
  const selectedWeight=chosen.reduce((sum,ticket)=>sum+indexed.get(ticket).weight,0);
  const top=[...indexed][0];
  if(saved.top_ticket!==top[0]||!close(saved.top_weight,top[1].weight))return invalid();
  if(!close(saved.selected_weight,selectedWeight)||!close(saved.unselected_weight,1-selectedWeight)
    ||!close(saved.unselected_head_weight,heads.filter(row=>!selectedHeads.has(row.boat_number)).reduce((sum,row)=>sum+row.weight,0)))return invalid();
  for(const head of heads){
    const own=[...indexed].filter(([ticket])=>Number(ticket[0])===head.boat_number);
    if(!close(head.weight,source.head.find(row=>row.boat_number===head.boat_number)?.probability)
      ||!close(head.weight,own.reduce((sum,[,row])=>sum+row.weight,0))
      ||!Array.isArray(head.tickets)||head.tickets.length!==2||new Set(head.tickets.map(row=>row.ticket)).size!==2
      ||head.selected_count!==chosen.filter(ticket=>Number(ticket[0])===head.boat_number).length
      ||head.best_global_rank!==own[0][1].rank||!close(head.best_to_top_ratio,own[0][1].weight/top[1].weight)
      ||JSON.stringify(head.tickets.map(row=>row.ticket))!==JSON.stringify(own.slice(0,2).map(([ticket])=>ticket)))return invalid();
    for(const row of head.tickets){
      if(!legal(row.ticket)||Number(row.ticket[0])!==head.boat_number||!close(row.model_weight,indexed.get(row.ticket)?.weight)
        ||row.global_rank!==indexed.get(row.ticket)?.rank||row.selected!==selected.has(row.ticket)
        ||!close(row.ratio_to_top,row.model_weight/top[1].weight)||!close(row.gap_to_top,top[1].weight-row.model_weight)
        ||row.odds!=null&&(!finite(row.odds)||row.odds<1))return invalid();
    }
  }
  if(heads.some(head=>head.tickets.some(row=>row.odds!=null))){
    const quote=saved.odds_evidence,at=time(saved.generated_at),deadline=time(forecast.deadline);
    const capture=time(quote?.captured_at),fetch=time(quote?.fetched_at),available=time(quote?.available_at);
    if(quote?.status!=='VERIFIED_SNAPSHOT'||!quote.snapshot_id||quote.race_id!==forecast.race_id||quote.stage!==forecast.stage
      ||![at,deadline,capture,fetch,available].every(Number.isFinite)||at>=deadline-60000||capture>fetch||fetch>available
      ||available>at||at-capture>300000)return invalid();
  }
  const calibrated=saved.probability_calibrated===true&&source.probability_calibrated===true
    &&source.calibration_scope==='TRIFECTA_JOINT'&&source.calibration==='CALIBRATED_MODEL_APPLIED';
  return {available:true,status:'READY',heads,selected_weight:saved.selected_weight,unselected_weight:saved.unselected_weight,
    unselected_head_weight:saved.unselected_head_weight,value_label:calibrated?'校正後のモデル内比重':'未校正のモデル内比重',
    odds:saved.odds_evidence,probability_calibrated:calibrated};
}
