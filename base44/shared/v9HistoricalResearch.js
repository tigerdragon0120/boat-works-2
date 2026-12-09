import {buildV9Distribution,V9_COUNTS,V9_MODEL_REVISION} from './v9AdaptiveEngine.js';
const finite=Number.isFinite;
const time=x=>{
  if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}T/.test(x))return NaN;
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(x)?x:x+'Z');
};
const validTicket=t=>typeof t==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(t)&&new Set(t.split('-')).size===3;
const band=p=>p<1000?'LT1000':p<3000?'1000_2999':p<5000?'3000_4999':p<10000?'5000_9999':p<30000?'10000_29999':'GE30000';
// Retrospective only. Recompute from the immutable, pre-cutoff forecast inputs,
// never from results, never from an after-the-fact source. Result is used only
// after the complete ranking is produced. No actual purchase or LIVE V9 claim.
export function buildV9HistoricalRows(forecasts=[],verifications=[]){
  const byId=new Map();
  for(const v of verifications){
    if(v?.source_kind!=='FORECAST'||!v.forecast_id)continue;
    const rows=byId.get(v.forecast_id)||[];rows.push(v);byId.set(v.forecast_id,rows);
  }
  const latest=new Map();
  for(const f of forecasts){
    if(!f?.id||!f.race_id||!f.race_key||!['PRE','FINAL'].includes(f.stage)||(f.record_mode!=null&&f.record_mode!=='LIVE'))continue;
    const generated=time(f.generated_at),created=time(f.created_date),deadline=time(f.deadline),input=time(f.input_as_of);
    if(![generated,created,deadline,input].every(finite)||input>generated||generated>created+1000||Math.max(generated,created)>=deadline-60000)continue;
    if(f.stage==='FINAL'&&f.exhibition_complete!==true)continue;
    const key=f.race_key+':'+f.stage,prev=latest.get(key);
    if(!prev||generated>time(prev.generated_at)||generated===time(prev.generated_at)&&String(f.id)>String(prev.id))latest.set(key,f);
  }
  return [...latest.values()].map(f=>{
    const live=f.revision==='V9_FORECAST_1_ADAPTIVE';
    const common={race_key:f.race_key,race_id:f.race_id,race_date:f.race_date,venue_code:f.venue_code,venue_name:f.venue_name,race_number:f.race_number,stage:f.stage,source_id:f.id,revision:V9_MODEL_REVISION,mode:live?'LIVE':'RETROSPECTIVE'};
    // Require saved six-boat identity/active fields and meaningful stats before
    // a historical cohort is allowed; do not infer fields lost in projection.
    if(!Array.isArray(f.boats)||f.boats.length<3||f.boats.length>6||f.boats.some(b=>typeof b.active!=='boolean'||!finite(b.national_win_rate)||!finite(b.motor_2rate)))return {...common,status:'INPUT_MISSING'};
    const model=live?null:buildV9Distribution({boats:f.boats,stage:f.stage,exhibitionComplete:f.exhibition_complete===true});
    const rank=live?f.provenance?.v9?.ranked24:model?.combinations.map(r=>r.ticket);
    if(!Array.isArray(rank)||!rank.length||!rank.every(validTicket)||new Set(rank).size!==rank.length||live&&f.provenance?.v9?.revision!==V9_MODEL_REVISION)return {...common,status:'INPUT_MISSING'};
    const source=byId.get(f.id)||[];
    if(source.length!==1)return {...common,status:source.length?'RESULT_CONFLICT':'RESULT_PENDING'};
    const v=source[0];
    if(v.race_id!==f.race_id||v.race_key!==f.race_key||v.race_date!==f.race_date||v.stage!==f.stage)return {...common,status:'RESULT_CONFLICT'};
    if(v.status==='EXCLUDED_REFUND')return {...common,status:'EXCLUDED_REFUND'};
    if(v.status!=='SETTLED'||!validTicket(v.result_trifecta)||!Number.isInteger(v.result_payout)||v.result_payout<=0)return {...common,status:'RESULT_PENDING'};
    const i=rank.indexOf(v.result_trifecta);
    if(i<0&&!live)return {...common,status:'RESULT_CONFLICT'};
    return {...common,status:'SETTLED',actual:v.result_trifecta,payout:v.result_payout,payout_band:band(v.result_payout),actual_rank:i<0?null:i+1,
      head_hit:Number(rank[0][0])===Number(v.result_trifecta[0]),
      plans:V9_COUNTS.filter(n=>n<=rank.length).map(n=>({count:n,hit:i>=0&&i<n,stake:n*100,returned:i>=0&&i<n?v.result_payout:0}))};
  });
}
