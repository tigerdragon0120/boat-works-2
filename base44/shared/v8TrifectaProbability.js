// A coherent joint distribution derived from the SAME adopted scenarios and
// complete conditional ticket scorer used by the forecast. Scores remain
// research indices until a held-out JOINT calibration has been validated.
import {roleAdjustedBoatScore} from './v8RacerParameters.js';
import {rankScenarioTicketCandidates,SCENARIO_TICKET_REVISION} from './v8ScenarioTickets.js';
import {applyJointCalibration} from './v8JointCalibration.js';

export const TRIFECTA_PROBABILITY_REVISION='V8_TRIFECTA_PROB_3_JOINT';
export const PROBABILITY_FEATURE_REVISION='V8_CONTEXT_JOINT_1|'+SCENARIO_TICKET_REVISION;
export const HEAD_TEMPERATURE=7;
export const ROLE_TEMPERATURE=10;
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const boatNumber=n=>Number.isInteger(n)&&n>=1&&n<=6;
const legal=t=>typeof t==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(t)&&new Set(t.split('-')).size===3;
const activeBoats=boats=>(Array.isArray(boats)?boats:[]).filter(b=>b&&b.active!==false&&!b.is_absent&&!b.is_scratched);
const softmax=(rows,t)=>{
  if(!rows.length||!finite(t)||t<=0||rows.some(r=>!finite(r.value)))return new Map();
  const maximum=Math.max(...rows.map(r=>r.value));
  const weights=rows.map(r=>[r.key,Math.exp((r.value-maximum)/t)]);
  const sum=weights.reduce((n,r)=>n+r[1],0);
  return new Map(weights.map(r=>[r[0],r[1]/sum]));
};

export function buildScenarioHeadBaseline({boats=[],scenarios=[]}={}){
  const active=activeBoats(boats);
  if(active.length<3||active.some(b=>!boatNumber(b.boat_number)||!finite(b.score))
    ||new Set(active.map(b=>b.boat_number)).size!==active.length)return null;
  const values=active.map(boat=>{
    const own=(scenarios||[]).filter(s=>s.leader===boat.boat_number&&finite(s.score));
    return {key:boat.boat_number,value:own.length?Math.max(...own.map(s=>
      finite(s.score_before_placement)?s.score_before_placement:s.score)):boat.score};
  });
  const probabilities=softmax(values,HEAD_TEMPERATURE);
  return {revision:'V8_PLACEMENT_BASELINE_1',head:values.map(r=>({boat_number:r.key,probability:probabilities.get(r.key)}))};
}

export function buildTrifectaProbability({boats=[],scenarios=[],placement=null,stage,exhibitionComplete=false,
  headTemperature=HEAD_TEMPERATURE,roleTemperature=ROLE_TEMPERATURE,calibration=null,
  researchTickets=[],venueSujiProfile=null,venueProfile=null,asOf=null}={}){
  const active=activeBoats(boats).sort((a,b)=>a.boat_number-b.boat_number);
  const empty={revision:TRIFECTA_PROBABILITY_REVISION,feature_revision:PROBABILITY_FEATURE_REVISION,
    status:'UNAVAILABLE',stage:stage||null,exhibition_complete:exhibitionComplete===true,
    head_temperature:headTemperature,role_temperature:roleTemperature,
    calibration:'UNCALIBRATED',probability_calibrated:false,calibration_scope:null,
    score_type:'RESEARCH_CONDITIONAL_PROBABILITY',boats:[],head:[],combinations:[],checks:null,
    placement_revision:placement?.revision||null,head_basis:null,conditional_basis:null,given_used:false,
    note:'同じ展開と相手評価から構成した研究確率。全120通りの検証が済むまで期待値BUYには使用しません。'};
  if(active.length<3||active.length>6)return {...empty,reason:'ACTIVE_BOAT_COUNT'};
  // An active boat with missing data is not silently treated as a scratch.
  if(active.some(b=>!boatNumber(b.boat_number)||!finite(b.score))
    ||new Set(active.map(b=>b.boat_number)).size!==active.length)return {...empty,reason:'ACTIVE_BOAT_DATA_INVALID'};
  if(!finite(headTemperature)||headTemperature<=0||!finite(roleTemperature)||roleTemperature<=0)
    return {...empty,reason:'TEMPERATURE_INVALID'};
  const scenarioRows=(Array.isArray(scenarios)?scenarios:[]).filter(s=>s&&finite(s.score)&&boatNumber(s.leader));
  const chosen=new Map(active.map(b=>[b.boat_number,scenarioRows.filter(s=>s.leader===b.boat_number)
    .sort((a,b)=>b.score-a.score||String(a.key).localeCompare(String(b.key)))[0]||null]));
  const weights=softmax(active.map(b=>({key:b.boat_number,value:chosen.get(b.boat_number)?.score??b.score})),headTemperature);
  const combinations=[],head=[],conditionalEvidence=[];
  for(const first of active){
    const scenario=chosen.get(first.boat_number);
    // Saved scenario lists contain only 6/8 tickets. Always score all 20
    // followers here; a truncated presentation list cannot define a full model.
    const full=scenario?rankScenarioTicketCandidates({scenario,boats:active,stage,exhibitionComplete,
      venueSujiProfile,venueProfile}):[];
    const scores=new Map(full.filter(r=>legal(r.ticket)&&finite(r.conditional_score??r.score))
      .map(r=>[r.ticket,r.conditional_score??r.score]));
    const followers=active.filter(b=>b.boat_number!==first.boat_number);
    const pairs=[];
    for(const second of followers)for(const third of followers){
      if(second.boat_number===third.boat_number)continue;
      const ticket=[first.boat_number,second.boat_number,third.boat_number].join('-');
      const fallback=roleAdjustedBoatScore(second,2)*.62+roleAdjustedBoatScore(third,3)*.38;
      pairs.push({key:ticket,value:scores.has(ticket)?scores.get(ticket):fallback,
        source:scores.has(ticket)?'SCENARIO_TICKET_RANKINGS':'ROLE_DATA_FALLBACK'});
    }
    if(pairs.some(p=>!finite(p.value)))return {...empty,reason:'FOLLOWER_DATA_INVALID'};
    const conditional=softmax(pairs,roleTemperature);
    const pHead=weights.get(first.boat_number);
    for(const pair of pairs)combinations.push({ticket:pair.key,probability:pHead*conditional.get(pair.key)});
    const basis=pairs.every(p=>p.source==='SCENARIO_TICKET_RANKINGS')?'SCENARIO_TICKET_RANKINGS':'ROLE_DATA_FALLBACK';
    head.push({boat_number:first.boat_number,probability:pHead,marginal:pHead,
      head_basis:scenario?'SCENARIO_HEAD':'BOAT_SCORE_FALLBACK'});
    conditionalEvidence.push({boat_number:first.boat_number,scenario_key:scenario?.key||null,
      basis,combination_count:pairs.length,method:scenario?.method||null});
  }
  combinations.sort((a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket));
  head.sort((a,b)=>b.probability-a.probability||a.boat_number-b.boat_number);
  let model={...empty,status:'READY',boats:active.map(b=>({boat_number:b.boat_number,score:b.score})),
    head,combinations,base_head:head.map(r=>({...r})),base_combinations:combinations.map(r=>({...r})),
    head_basis:head.every(h=>h.head_basis==='SCENARIO_HEAD')?'SCENARIO_HEAD':'MIXED',
    conditional_basis:conditionalEvidence.every(r=>r.basis==='SCENARIO_TICKET_RANKINGS')
      ?'SCENARIO_TICKET_RANKINGS':'ROLE_DATA_FALLBACK',conditional_evidence:conditionalEvidence,given_used:true,
    active_boat_numbers:active.map(b=>b.boat_number)};
  const check=validateTrifectaDistribution(model);
  if(!check.ok)return {...model,status:'INVALID',reason:check.reason,checks:check};
  if(calibration){
    const applied=applyJointCalibration(model,calibration,{asOf,stage,modelRevision:TRIFECTA_PROBABILITY_REVISION});
    // The calibration module returns a result envelope; only a successful,
    // identity-matched transform may replace the complete joint model.
    if(applied?.ok&&applied.model)model={...model,...applied.model};
    else model.calibration_rejection=applied?.reasons||[applied?.reason||'JOINT_CALIBRATION_UNUSABLE'];
  }
  const checked=validateTrifectaDistribution(model);
  model.checks={...checked,combination_count:model.combinations.length,
    expected_combinations:active.length*(active.length-1)*(active.length-2),
    probability_sum:model.combinations.reduce((sum,r)=>sum+r.probability,0),
    head_marginal_max_error:checked.head_marginal_max_error||0};
  if(!checked.ok)return {...model,status:'INVALID',reason:checked.reason};
  model.combinations.sort((a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket));
  model.top=model.combinations[0]||null;
  model.top6=model.combinations.slice(0,6).map(r=>r.ticket);
  model.top12=model.combinations.slice(0,12).map(r=>r.ticket);
  const recorded=(Array.isArray(researchTickets)?researchTickets:[]).filter(legal);
  model.agreement={recorded_tickets:recorded.length,recorded_top6:recorded.slice(0,6),
    distribution_top6:model.top6,overlap6:recorded.slice(0,6).filter(t=>model.top6.includes(t)).length,
    same_model:model.conditional_basis==='SCENARIO_TICKET_RANKINGS'};
  return model;
}

export function validateTrifectaDistribution(model,tolerance=1e-6){
  if(!model||model.status!=='READY')return {ok:false,reason:'MODEL_UNAVAILABLE'};
  const head=Array.isArray(model.head)?model.head:[];
  const entries=Array.isArray(model.combinations)?model.combinations:[];
  const declared=Array.isArray(model.active_boat_numbers)?model.active_boat_numbers
    :(Array.isArray(model.boats)&&model.boats.length?model.boats.map(b=>b.boat_number):head.map(h=>h.boat_number));
  if(declared.length<3||declared.length>6||declared.some(n=>!boatNumber(n))
    ||new Set(declared).size!==declared.length)return {ok:false,reason:'ACTIVE_BOATS_INVALID'};
  if(head.length!==declared.length||head.some(h=>!declared.includes(h.boat_number))
    ||new Set(head.map(h=>h.boat_number)).size!==declared.length)return {ok:false,reason:'HEAD_BOATS_INVALID'};
  const expected=declared.length*(declared.length-1)*(declared.length-2);
  if(entries.length!==expected)return {ok:false,reason:'COMBINATION_COUNT',count:entries.length,expected};
  const seen=new Set(),marginal=new Map(declared.map(n=>[n,0])),counts=new Map(declared.map(n=>[n,0]));
  let sum=0;
  for(const row of entries){
    if(!legal(row?.ticket)||row.ticket.split('-').some(n=>!declared.includes(Number(n))))
      return {ok:false,reason:'ILLEGAL_TICKET'};
    if(seen.has(row.ticket))return {ok:false,reason:'DUPLICATE_TICKET'};
    seen.add(row.ticket);
    if(!finite(row.probability))return {ok:false,reason:'PROBABILITY_NOT_FINITE'};
    if(row.probability<0)return {ok:false,reason:'PROBABILITY_NEGATIVE'};
    if(row.probability>1)return {ok:false,reason:'PROBABILITY_ABOVE_ONE'};
    const n=Number(row.ticket[0]);sum+=row.probability;
    marginal.set(n,marginal.get(n)+row.probability);counts.set(n,counts.get(n)+1);
  }
  if(Math.abs(sum-1)>tolerance)return {ok:false,reason:'SUM_NOT_ONE',sum};
  let error=0;
  for(const h of head){
    if(!finite(h.probability)||h.probability<0||h.probability>1)return {ok:false,reason:'HEAD_PROBABILITY_INVALID'};
    if(counts.get(h.boat_number)!==(declared.length-1)*(declared.length-2))return {ok:false,reason:'HEAD_COMBINATION_COUNT'};
    error=Math.max(error,Math.abs(h.probability-marginal.get(h.boat_number)));
  }
  if(error>tolerance)return {ok:false,reason:'HEAD_MARGINAL_MISMATCH',head_marginal_max_error:error};
  return {ok:true,sum,combination_count:entries.length,head_marginal_max_error:error};
}

