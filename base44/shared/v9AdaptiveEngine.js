// V9 independent research model. Does not read results or mutate V8 forecasts.
// The coefficients are initial hypotheses, NOT fitted or calibrated probabilities.
export const V9_MODEL_REVISION='V9_ADAPTIVE_RESEARCH_1';
export const V9_COUNTS=Object.freeze([4,6,8,10,12,16,18,24]);
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const bounded=(x,min,max)=>finite(x)&&x>=min&&x<=max?x:null;
const clamp=(x,min,max)=>Math.max(min,Math.min(max,x));
const stamp=x=>{
  if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}T/.test(x))return null;
  const t=Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(x)?x:x+'Z');
  return Number.isFinite(t)?t:null;
};
const ticket=(a,b,c)=>[a,b,c].join('-');
const normalize=rows=>{
  const total=rows.reduce((sum,r)=>sum+r.weight,0);
  return rows.map(r=>({...r,probability:r.weight/total}));
};
const order=(a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket);
const baseCourse=[.55,.145,.125,.09,.06,.03];
function relative(boats,read){
  const values=boats.map(read).filter(finite);
  if(values.length<3)return ()=>0;
  const mean=values.reduce((a,b)=>a+b,0)/values.length;
  const sd=Math.sqrt(values.reduce((a,b)=>a+(b-mean)**2,0)/values.length);
  return b=>finite(read(b))&&sd>1e-6?clamp((read(b)-mean)/sd,-2,2):0;
}
export function buildV9Distribution({boats=[],stage='PRE',exhibitionComplete=false}={}){
  const active=boats.filter(b=>b&&b.active!==false&&!b.is_absent&&!b.is_scratched);
  const ids=active.map(b=>b.boat_number);
  const course=b=>stage==='FINAL'&&exhibitionComplete?b.observed_course:b.expected_course;
  const fail=reason=>({revision:V9_MODEL_REVISION,status:'INSUFFICIENT',reason,probability_calibrated:false,combinations:[],head:[]});
  if(!['DAY_BEFORE','PRE','FINAL'].includes(stage))return fail('INVALID_STAGE');
  if(stage==='FINAL'&&!exhibitionComplete)return fail('EXHIBITION_INCOMPLETE');
  if(active.length<3||active.length>6||new Set(ids).size!==ids.length||ids.some(n=>!Number.isInteger(n)||n<1||n>6))return fail('INVALID_ENTRANTS');
  const courses=active.map(course);
  if(new Set(courses).size!==active.length||courses.some(n=>!Number.isInteger(n)||n<1||n>6))return fail('INVALID_ENTRY');
  const win=relative(active,b=>bounded(b.national_win_rate,0,10));
  const local=relative(active,b=>bounded(b.local_win_rate,0,10));
  const motor=relative(active,b=>bounded(b.motor_2rate,0,100));
  const form=relative(active,b=>bounded(b.meet_form?.score_adjustment,-20,20));
  const start=relative(active,b=>{const x=bounded(b.avg_st,0,1);return x===null?null:-x;});
  const exhibition=relative(active,b=>stage==='FINAL'?bounded(b.sum_speed_score,0,100):null);
  const exStart=relative(active,b=>{const x=stage==='FINAL'&&!b.exhibition_flying&&!b.exhibition_late?bounded(b.exhibition_st,0,1):null;return x===null?null:-x;});
  // Use already-smoothed course-specific data when present, else explicitly
  // label the generic prior. No implicit duplicate course-strength addition.
  const prior=b=>{
    const p=bounded(b.racer_parameters?.adjusted?.first_rate,0,100);
    const n=bounded(b.racer_parameters?.sample_size,0,1000000);
    const usable=b.racer_parameters?.profile_valid===true&&b.racer_parameters?.selected_course===course(b)&&p!==null&&n!==null&&n>=5;
    return {value:usable?clamp(p/100,.002,.98):baseCourse[course(b)-1],source:usable?'RACER_COURSE_ADJUSTED':'GENERIC_COURSE_PRIOR'};
  };
  const strength=b=>.18*win(b)+.08*local(b)+.12*motor(b)+.10*form(b)+.12*start(b)+.15*exhibition(b)+.08*exStart(b);
  const head=normalize(active.map(b=>({boat_number:b.boat_number,course:course(b),prior_source:prior(b).source,weight:prior(b).value*Math.exp(strength(b))})));
  const role=(b,k)=>{
    const p=bounded(b.racer_parameters?.adjusted?.[k===2?'second_rate':'third_rate'],0,100);
    const same=b.racer_parameters?.profile_valid===true&&b.racer_parameters?.selected_course===course(b);
    // Generic role priors are flat, so missing role data cannot create a
    // false strong course signal. These initial parameters require testing.
    return (same&&p!==null?Math.max(.02,p/100):1/6)*Math.exp(strength(b)*.65);
  };
  const combinations=[];
  for(const h of head){
    const others=active.filter(b=>b.boat_number!==h.boat_number);
    const second=normalize(others.map(b=>({boat:b,weight:role(b,2)})));
    for(const s of second){
      const third=normalize(others.filter(b=>b!==s.boat).map(b=>({boat:b,weight:role(b,3)})));
      for(const t of third)combinations.push({ticket:ticket(h.boat_number,s.boat.boat_number,t.boat.boat_number),probability:h.probability*s.probability*t.probability});
    }
  }
  combinations.sort(order);
  return {revision:V9_MODEL_REVISION,status:'READY',stage,probability_calibrated:false,head:head.map(({weight,...r})=>r),combinations,
    diagnostics:{active_boats:active.length,generic_head_priors:head.filter(h=>h.prior_source==='GENERIC_COURSE_PRIOR').length,
      sum:combinations.reduce((a,b)=>a+b.probability,0),coefficient_status:'INITIAL_UNFITTED',outside_head_mass:head.filter(h=>h.course>=3).reduce((s,h)=>s+h.probability,0)}};
}
function validateQuotes({race,stage,now,odds,model}){
  const at=stamp(now),deadline=stamp(race?.deadline);
  if(stage!=='FINAL'||at===null||deadline===null||at>=deadline-60000||['finished','cancelled'].includes(race?.status))return {ok:false,reason:'NOT_LIVE_FINAL'};
  const captured=stamp(odds?.captured_at),created=stamp(odds?.created_date),fetched=stamp(odds?.fetched_at),available=stamp(odds?.available_at);
  if(!race?.id||!odds?.id||odds.race_id!==race.id||odds.stage!=='FINAL'||odds.synthetic===true||odds.odds_map?.__synthetic===true)return {ok:false,reason:'INVALID_ODDS_IDENTITY'};
  // The existing LOCAL collector writes captured_at and server-created_date,
  // but not fetched_at/available_at. The creation time proves the snapshot
  // existed; do not manufacture missing source timestamps.
  const legacyLocal=odds.source==='LOCAL'&&odds.fetched_at==null&&odds.available_at==null;
  const required=legacyLocal?[captured,created]:[captured,created,fetched,available];
  if(required.some(t=>t===null||t>at||t>=deadline-60000)||at-captured>=300000||created<captured
    ||(!legacyLocal&&(fetched<captured||created<fetched||available<fetched)))return {ok:false,reason:'ODDS_TIME_INVALID'};
  const map=new Map();
  for(const r of model.combinations){
    const raw=odds.odds_map?.[r.ticket];
    const price=typeof raw==='string'&&/^\d+(?:\.\d+)?$/.test(raw)?Number(raw):raw;
    if(!finite(price)||price<1||price>1000000)return {ok:false,reason:'INCOMPLETE_ODDS'};
    map.set(r.ticket,price);
  }
  return {ok:true,map,snapshot_id:odds.id};
}
function evaluate(rows,quotes,basis){
  const p=rows.reduce((s,r)=>s+r.probability,0);
  const n=rows.length;
  const result={basis,tickets:rows.map(r=>r.ticket),ticket_count:n,estimated_hit_probability:p,stake_yen:n*100,probability_calibrated:false};
  if(!quotes.ok)return {...result,composite_odds:null,hypothetical_equal_stake_return_ratio:null,high_payout_count:null};
  const prices=rows.map(r=>quotes.map.get(r.ticket));
  const mean=rows.reduce((s,r,i)=>s+r.probability*prices[i]/n,0);
  const second=rows.reduce((s,r,i)=>s+r.probability*(prices[i]/n)**2,0);
  return {...result,composite_odds:1/prices.reduce((s,o)=>s+1/o,0),
    hypothetical_equal_stake_return_ratio:mean,hypothetical_return_sd:Math.sqrt(Math.max(0,second-mean**2)),
    hypothetical_loss_probability:1-rows.reduce((s,r,i)=>s+(prices[i]>=n?r.probability:0),0),
    high_payout_count:prices.filter(o=>o>=100).length,
    high_payout_estimated_mass:rows.reduce((s,r,i)=>s+(prices[i]>=100?r.probability:0),0),
    minimum_hit_payout_yen:Math.min(...prices)*100};
}
// Pure comparison only; no BUY is emitted until V9 has its own prospective
// calibration evidence and a separately validated activation policy.
export function compareV9Plans({boats,stage='PRE',exhibitionComplete=false,race,now,odds}={}){
  const model=buildV9Distribution({boats,stage,exhibitionComplete});
  if(model.status!=='READY')return {model,status:'WAIT',plans:[],reason:model.reason,auto_buy:false};
  const quotes=validateQuotes({race,stage,now,odds,model});
  const plans=[];
  for(const n of V9_COUNTS.filter(n=>n<=model.combinations.length)){
    plans.push(evaluate(model.combinations.slice(0,n),quotes,'PROBABILITY_ORDER'));
  }
  if(quotes.ok){
    // Compare estimated disagreement with market prices. Discount extreme
    // odds for ranking stability; do not call this a calibrated edge.
    const valueOrder=[...model.combinations].sort((a,b)=>
      b.probability*Math.min(quotes.map.get(b.ticket),100)-a.probability*Math.min(quotes.map.get(a.ticket),100)||order(a,b));
    for(const n of V9_COUNTS.filter(n=>n<=valueOrder.length))plans.push(evaluate(valueOrder.slice(0,n),quotes,'MARKET_DISAGREEMENT_RESEARCH'));
  }
  return {revision:V9_MODEL_REVISION,model,status:'WATCH',auto_buy:false,plans,
    quote_status:quotes.ok?'COMPLETE':quotes.reason,snapshot_id:quotes.snapshot_id||null,
    reason:'V9_CALIBRATION_AND_PROSPECTIVE_VALIDATION_REQUIRED'};
}
