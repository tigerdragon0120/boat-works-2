// Use the existing guarded snapshot/feature pipeline, but replace its output
// selection and probability model. V8 records remain immutable.
import {buildRaceForecast} from './v8ForecastEngine.js';
import {compareV9Plans,V9_MODEL_REVISION} from './v9AdaptiveEngine.js';
import {applyMeetConditionToBoats} from './v9MeetCondition.js';
export const V9_FORECAST_REVISION='V9_FORECAST_1_ADAPTIVE';
export const V9_SELECTION_REVISION='V9_FINAL_SELECTION_1';
export const V9_POLICY='V9_RESEARCH_ADAPTIVE_1';
const hash=x=>{let h=2166136261;for(const c of JSON.stringify(x)){h^=c.charCodeAt(0);h=Math.imul(h,16777619);}return (h>>>0).toString(16).padStart(8,'0');};
export function buildV9LiveForecast(input){
  const out=buildRaceForecast(input);
  if(!out.ok)return out;
  const r=out.record;
  // 節間コンディションは検証を通過して有効化された場合だけ反映する。V8記録は変更しない。
  const meetBoats=input.meetCondition?.enabled
    ?applyMeetConditionToBoats(r.boats,{profiles:input.meetCondition.profiles,weight:input.meetCondition.weight})
    :null;
  const v9=compareV9Plans({boats:meetBoats||r.boats,stage:r.stage,exhibitionComplete:r.exhibition_complete,race:input.race,now:r.generated_at,odds:input.odds});
  // Select a *research* coverage budget, not a betting recommendation.
  // The 45% threshold is a provisional hypothesis, not measured accuracy.
  const ordered=v9.plans.filter(p=>p.basis==='PROBABILITY_ORDER');
  const selected=ordered.find(p=>p.estimated_hit_probability>=.45)||ordered.at(-1);
  const tickets=selected?.tickets||[];
  const ranked=tickets.map((ticket,i)=>({ticket,rank:i+1,global_rank:i+1,probability:v9.model.combinations[i].probability,score:100-i,selection_basis:'V9_RESEARCH_RANK'}));
  const status=selected?'WATCH':'WAIT';
  const quotes=selected?.composite_odds!=null?Object.fromEntries(tickets.map(t=>[t,Number(input.odds.odds_map[t])])):{};
  const priceChecked=Object.keys(quotes).length===tickets.length&&tickets.length>0;
  const reason=selected?'V9未校正モデルの検証候補。自動BUYは停止中。':'V9の予想入力を確認中。';
  const finalSelection={revision:V9_SELECTION_REVISION,policy_revision:V9_POLICY,stage:r.stage,status,tickets,ticket_count:tickets.length,ranked_tickets:ranked,
    probability_calibrated:false,research_only:true,selection_reason:reason,head_boats:[...new Set(tickets.map(t=>Number(t[0])))],
    candidate_count:v9.model.combinations.length,odds:quotes,composite_odds:selected?.composite_odds??null,price_checked:priceChecked,
    odds_snapshot_id:priceChecked?input.odds.id:null,odds_captured_at:priceChecked?input.odds.captured_at:null};
  r.forecast_key=V9_FORECAST_REVISION+':'+r.race_key+':'+r.stage+':'+hash([r.forecast_key,tickets,selected?.composite_odds??null,v9.snapshot_id,v9.model.combinations]);
  r.revision=V9_FORECAST_REVISION;r.model_label='V9 ADAPTIVE';r.final_selection=finalSelection;
  r.decision={status,tickets:[...tickets],strategy:V9_POLICY,policy_revision:V9_POLICY,reasons:[reason],research_only:true,probability_calibrated:false,expected_value_used:false,
    price_checked:priceChecked,odds:quotes,odds_snapshot_id:finalSelection.odds_snapshot_id,odds_captured_at:finalSelection.odds_captured_at,composite_odds:finalSelection.composite_odds};
  r.research_tickets=[...tickets];r.research_ticket_rankings=ranked;r.probability_model={...v9.model,feature_revision:V9_MODEL_REVISION,calibration:'UNCALIBRATED',score_type:'V9_RESEARCH_PROBABILITY',
    top:v9.model.combinations[0]||null,top6:v9.model.combinations.slice(0,6).map(x=>x.ticket),top12:v9.model.combinations.slice(0,12).map(x=>x.ticket)};
  r.expected_value={status:'UNVALIDATED',reason:'V9_CALIBRATION_REQUIRED',probability_calibrated:false,expected_value_used:false};
  r.ticket_consistency=null;r.head_alternatives=null;r.scenario_model_comparison=null;
  // V8 scenarios remain labelled as source-pipeline context, not V9 rankings.
  r.provenance={...r.provenance,input_revision:V9_FORECAST_REVISION,decision_revision:V9_POLICY,final_selection_revision:V9_SELECTION_REVISION,buy_policy:V9_POLICY,
    calibration_key:null,calibration_status:'UNVALIDATED',expected_value_gate:'HOLD',odds_snapshot_id:finalSelection.odds_snapshot_id,odds_used:priceChecked,
    v9:{revision:V9_MODEL_REVISION,meet_condition:{applied:!!meetBoats,
      weight:meetBoats?input.meetCondition.weight:0,activation_version:input.meetCondition?.version||null},
      quote_status:v9.quote_status||null,selected_count:tickets.length,plans:v9.plans,ranked24:v9.model.combinations.slice(0,24).map(x=>x.ticket),auto_buy:false}};
  if(priceChecked){
    const sourceTimes=[input.odds.captured_at,input.odds.created_date,input.odds.available_at,input.odds.fetched_at,r.input_as_of].filter(s=>s!=null).map(s=>Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(s)?s:s+'Z'));
    if(sourceTimes.every(Number.isFinite))r.input_as_of=new Date(Math.max(...sourceTimes)).toISOString();
  }
  if(!selected)r.quality='PARTIAL';
  return out;
}