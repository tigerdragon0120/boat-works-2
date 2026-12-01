// Read/build the one-row-per-race research table from data that is already
// saved. No external collection, no new integration credit, and no write to an
// existing prediction, verification or result record.
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {jstDate,dateValid,readV8Rows,groupBy} from '../../shared/v8Repository.js';
import {selectResearchForecast,buildResearchRow,researchCoverage} from '../../shared/v8ResearchTable.js';

const STUB_FIELDS=['id','race_id','race_key','stage','record_mode','forecast_key','revision','generated_at','created_date','deadline','exhibition_complete'];

async function buildRows(sr:any,date:string,options:any){
  const started=Date.now(),budget=started+Math.max(5000,Math.min(50000,Number(options.budgetMs)||45000));
  const maxRows=Math.max(1,Math.min(200,Number(options.max_rows)||80));
  const [races,stubs,verifications]=await Promise.all([
    readV8Rows(sr.Race,{race_date:date},{budget,maxPages:8}),
    readV8Rows(sr.V8RaceForecast,{race_date:date},{budget,maxPages:80,fields:STUB_FIELDS}),
    readV8Rows(sr.V8ForecastVerification,{race_date:date},{budget,maxPages:40,fields:['id','revision','source_kind','forecast_id','verification_key','status','research_hit','buy_selected','buy_hit','result_trifecta','result_payout','research_return','research_stake','model_agreement']})
  ]);
  const raceIds=races.map((row:any)=>row.id);
  const [results,proof]=raceIds.length?await Promise.all([
    readV8Rows(sr.RaceResult,{race_id:{$in:raceIds}},{budget,maxPages:20}),
    readV8Rows(sr.ResultProvenance,{race_id:{$in:raceIds},evidence_type:'LIVE'},{budget,maxPages:20})
  ]):[[],[]];
  const existing=await readV8Rows(sr.V8RaceResearch,{race_date:date},{budget,maxPages:20,fields:['research_key']});
  const known=new Set(existing.map((row:any)=>row.research_key));
  const verificationByForecast=new Map(verifications.filter((row:any)=>row.source_kind==='FORECAST').map((row:any)=>[row.forecast_id,row]));
  const resultByRace=groupBy(results,'race_id'),proofByRace=groupBy(proof,'race_id');
  const targets=[];
  for(const race of races){
    const forecast=selectResearchForecast(stubs.filter((row:any)=>row.race_id===race.id),race.id);
    if(!forecast)continue;
    const key=`${race.race_key}|${forecast.stage}|${forecast.forecast_key}`;
    if(known.has(key))continue;
    targets.push({race,forecast,key});
  }
  const selected=targets.slice(0,maxRows);
  const summary:any={ok:true,date,races:races.length,selected:selected.length,created:0,skipped:targets.length-selected.length,errors:0,remaining:Math.max(0,targets.length-selected.length)};
  if(!selected.length)return summary;
  const full=await readV8Rows(sr.V8RaceForecast,{id:{$in:selected.map(row=>row.forecast.id)}},{budget,maxPages:4});
  const fullById=groupBy(full,'id');
  for(const item of selected){
    if(Date.now()>=budget-2000)break;
    const matches=fullById.get(item.forecast.id)||[];
    if(matches.length!==1){summary.errors++;continue;}
    const row=buildResearchRow({
      race:item.race,forecast:matches[0],
      verification:verificationByForecast.get(item.forecast.id)||null,
      result:(resultByRace.get(item.race.id)||[])[0]||null,
      provenance:(proofByRace.get(item.race.id)||[])[0]||null,
    });
    if(!row){summary.errors++;continue;}
    try{
      const saved=await sr.V8RaceResearch.create(row);
      if(!saved?.id)throw new Error('SAVE_NOT_CONFIRMED');
      summary.created++;known.add(row.research_key);
    }catch{summary.errors++;}
  }
  return {...summary,duration_ms:Date.now()-started,completed_at:new Date().toISOString()};
}

async function readRows(sr:any,date:string,options:any){
  const budget=Date.now()+Math.min(30000,Number(options.budgetMs)||25000);
  const [races,rows]=await Promise.all([
    readV8Rows(sr.Race,{race_date:date},{budget,maxPages:8,fields:['id','race_key','race_date','venue_code','race_number','status']}),
    readV8Rows(sr.V8RaceResearch,{race_date:date},{budget,maxPages:40})
  ]);
  const latest=new Map();
  for(const row of [...rows].sort((a:any,b:any)=>String(a.built_at).localeCompare(String(b.built_at))))latest.set(row.race_key,row);
  const values=[...latest.values()].sort((a:any,b:any)=>String(a.race_key).localeCompare(String(b.race_key)));
  const compact=values.map((row:any)=>({
    race_key:row.race_key,venue_code:row.venue_code,race_number:row.race_number,stage:row.stage,
    grades:(row.boats||[]).map((boat:any)=>boat.grade||null),
    placement_order:(row.boats||[]).map((boat:any)=>({boat:boat.boat_number,order:boat.placement_order,strength:boat.strength})),
    relative:row.placement?.relative||null,environment:row.environment||null,
    head:row.probability?.head?.slice(0,3)||[],top_probability:row.probability?.top||null,
    calibration:row.probability?.calibration||null,
    decision_status:row.decision?.status||null,tickets:row.decision?.tickets||[],
    expected_value_status:row.decision?.expected_value_status||null,
    result_trifecta:row.result?.trifecta||null,result_payout:row.result?.payout??null,
    research_hit:row.verification?.research_hit??null,buy_hit:row.verification?.buy_hit??null,
    missing:row.missing||[],
  }));
  return {ok:true,date,coverage:researchCoverage(values,races),rows:compact};
}

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);let user:any=null;
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});
  const body=await req.json().catch(()=>({}));
  const date=typeof body?.race_date==='string'&&dateValid(body.race_date)?body.race_date:jstDate(-1);
  const mode=body?.mode==='build'?'build':'read';
  const sr=client.asServiceRole.entities;
  try{
    return Response.json(mode==='build'?await buildRows(sr,date,body):await readRows(sr,date,body));
  }catch(error:any){
    console.error('[V8_RESEARCH]',String(error?.message||error).slice(0,160));
    return Response.json({ok:false,error:'RESEARCH_TABLE_INCOMPLETE'},{status:503});
  }
}