// A saved explanation of every possible head. It does not select or buy tickets.
import {validateTrifectaDistribution} from './v8TrifectaProbability.js';

export const HEAD_ALTERNATIVES_REVISION='V8_HEAD_ALTERNATIVES_1';
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const legal=ticket=>typeof ticket==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(ticket)
  &&new Set(ticket.split('-')).size===3;
const time=(value,storage=false)=>{
  if(typeof value!=='string')return null;
  // Base44 created_date is UTC when the storage boundary omits its zone.
  const valueWithZone=storage&&!/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)?value+'Z':value;
  if(!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:0\d|1[0-4]):?[0-5]\d)$/.test(valueWithZone))return null;
  const day=Date.parse(valueWithZone.slice(0,10)+'T00:00:00Z');
  if(!Number.isFinite(day)||new Date(day).toISOString().slice(0,10)!==valueWithZone.slice(0,10))return null;
  const at=Date.parse(valueWithZone);return Number.isFinite(at)?at:null;
};
const numeric=value=>finite(value)?value:typeof value==='string'&&/^\d+(?:\.\d+)?$/.test(value)?Number(value):null;
const ratio=(value,denominator)=>denominator>0?value/denominator:0;

function savedOdds(snapshot,{race,stage,at}){
  const unavailable=reason=>({evidence:{status:'UNAVAILABLE',reason,quoted_tickets:0},prices:new Map()});
  if(!snapshot)return unavailable('ODDS_SNAPSHOT_MISSING');
  if(snapshot.synthetic===true||snapshot.__synthetic===true||snapshot.odds_map?.__synthetic===true
    ||snapshot.odds_map?.synthetic===true)return unavailable('SYNTHETIC_ODDS');
  if(!snapshot.id||snapshot.race_id!==race.id||snapshot.stage!==stage)return unavailable('ODDS_IDENTITY_MISMATCH');
  const captured=time(snapshot.captured_at),fetched=time(snapshot.fetched_at),created=time(snapshot.created_date,true);
  const declared=snapshot.available_at==null?created:time(snapshot.available_at);
  if([captured,fetched,created,declared].some(value=>value==null))return unavailable('ODDS_TIME_UNCONFIRMED');
  const available=Math.max(created,declared),deadline=time(race.deadline);
  if(deadline==null||at>=deadline-60000)return unavailable('PREDICTION_CUTOFF_PASSED');
  if(captured>fetched||fetched>available||available>at||created>at)return unavailable('ODDS_AFTER_PREDICTION_OR_CLOCK_CONFLICT');
  if(at-captured>300000)return unavailable('ODDS_STALE');
  const prices=new Map(Object.entries(snapshot.odds_map||{}).flatMap(([ticket,raw])=>{
    const price=numeric(raw);return legal(ticket)&&finite(price)&&price>=1&&price<=1000000?[[ticket,price]]:[];
  }));
  return {prices,evidence:{status:prices.size?'VERIFIED_SNAPSHOT':'UNAVAILABLE',reason:prices.size?null:'ODDS_QUOTES_MISSING',
    snapshot_id:snapshot.id,race_id:snapshot.race_id,stage,captured_at:new Date(captured).toISOString(),
    fetched_at:new Date(fetched).toISOString(),available_at:new Date(available).toISOString(),
    quoted_tickets:prices.size,price_kind:'SAVED_OBSERVATION'}};
}

/** All values are derived during the prediction, from its complete frozen model. */
export function buildHeadAlternatives({race,stage,generatedAt,probabilityModel,selection,oddsSnapshot=null}={}){
  const base={revision:HEAD_ALTERNATIVES_REVISION,status:'UNAVAILABLE',reason:null,
    race_id:race?.id||null,race_key:race?.race_key||null,stage:stage||null,generated_at:generatedAt||null,
    model_revision:probabilityModel?.revision||null,selection_status:selection?.status||null,
    probability_calibrated:false,value_label:'未校正のモデル内比重',heads:[],comparison_only:true};
  const fail=reason=>({...base,reason});
  const at=time(generatedAt);
  if(!race?.id||!race.race_key||at==null||!['PRE','FINAL','DAY_BEFORE'].includes(stage))return fail('FORECAST_IDENTITY_INVALID');
  const deadline=time(race.deadline);
  if(deadline==null||at>=deadline-60000)return fail('FORECAST_CUTOFF_UNCONFIRMED');
  if(probabilityModel?.status!=='READY'||probabilityModel.stage!==stage)return fail('JOINT_MODEL_UNAVAILABLE');
  const valid=validateTrifectaDistribution(probabilityModel);
  if(!valid.ok||probabilityModel.combinations?.length!==120||probabilityModel.head?.length!==6)return fail('FULL_120_MODEL_INVALID');
  const chosen=selection?.tickets;
  if(!Array.isArray(chosen)||chosen.some(ticket=>!legal(ticket))||new Set(chosen).size!==chosen.length)return fail('SELECTION_INVALID');
  const ranked=[...probabilityModel.combinations].sort((a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket));
  const selected=new Set(chosen),selectedHeads=new Set(chosen.map(ticket=>Number(ticket[0])));
  const indexed=new Map(ranked.map((row,index)=>[row.ticket,{...row,global_rank:index+1}]));
  if(chosen.some(ticket=>!indexed.has(ticket)))return fail('SELECTION_OUTSIDE_MODEL');
  const odds=savedOdds(oddsSnapshot,{race,stage,at});
  const top=ranked[0],selectedWeight=chosen.reduce((sum,ticket)=>sum+indexed.get(ticket).probability,0);
  const calibrated=probabilityModel.probability_calibrated===true
    &&probabilityModel.calibration_scope==='TRIFECTA_JOINT'&&probabilityModel.calibration==='CALIBRATED_MODEL_APPLIED';
  const heads=[...probabilityModel.head].sort((a,b)=>a.boat_number-b.boat_number).map(head=>{
    const number=head.boat_number,own=ranked.filter(row=>Number(row.ticket[0])===number);
    const adopted=probabilityModel.conditional_evidence?.find(row=>row.boat_number===number);
    const selectedOwn=own.filter(row=>selected.has(row.ticket));
    const role=selection.role_evidence?.find(row=>row.boat_number===number);
    const tickets=own.slice(0,2).map(row=>{
      const methods=probabilityModel.ticket_method_evidence?.[row.ticket];
      return {ticket:row.ticket,global_rank:indexed.get(row.ticket).global_rank,
        model_weight:row.probability,selected:selected.has(row.ticket),ratio_to_top:ratio(row.probability,top.probability),
        gap_to_top:Math.max(0,top.probability-row.probability),odds:odds.prices.get(row.ticket)??null,
        representative_scenario_key:methods?.representative_scenario_key??adopted?.scenario_key??null,
        representative_method:methods?.representative_method??adopted?.method??null,
        method_basis:methods?'SCENARIO_METHOD_MIXTURE':'ADOPTED_SCENARIO'};
    });
    return {boat_number:number,weight:head.probability,selected_count:selectedOwn.length,
      selected_weight:selectedOwn.reduce((sum,row)=>sum+row.probability,0),head_selected:selectedHeads.has(number),
      scenario_key:adopted?.scenario_key||null,method:adopted?.method||null,
      best_global_rank:tickets[0].global_rank,best_to_top_ratio:tickets[0].ratio_to_top,
      selection_reason:typeof role?.selection_reason==='string'?role.selection_reason:selectedHeads.has(number)
        ?'この艇を1着にした買い目が最終選抜に含まれています'
        :'最良の買い目も最終選抜の範囲外です。比較候補として保存しています',tickets};
  });
  return {...base,status:'READY',probability_calibrated:calibrated,
    value_label:calibrated?'校正後のモデル内比重':'未校正のモデル内比重',combination_count:120,
    selected_tickets:[...chosen],selected_head_numbers:[...selectedHeads].sort((a,b)=>a-b),
    selected_weight:selectedWeight,unselected_weight:Math.max(0,1-selectedWeight),
    unselected_head_weight:heads.filter(row=>!row.head_selected).reduce((sum,row)=>sum+row.weight,0),
    top_ticket:top.ticket,top_weight:top.probability,heads,odds_evidence:odds.evidence,
    note:'頭別の比較記録です。買い目の追加やBUY判定は変更していません。比重はモデルの配分で、未校正時は実測の的中確率ではありません。'};
}
