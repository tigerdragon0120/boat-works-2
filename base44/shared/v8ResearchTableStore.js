// Persistence for the one-row-per-race research table. Shared by the read/build
// endpoint and the scheduled whole-day research function, so the same rules are
// used wherever a row is written.
//
// Every race of the day gets a row, including a race with no pre-deadline
// forecast: the day's collection quality must describe the whole programme, not
// only the races that happened to be predicted.
//
// Dedupe is by the stable race key plus whether the row already carried a
// settled result. A row written before its result existed is rebuilt once the
// result arrives (the derived row carries its own result version); every later
// run skips it. The source forecast is never touched.
import {readV8Rows,groupBy} from './v8Repository.js';
import {selectResearchForecast,buildResearchRow,researchCoverage,resultComplete} from './v8ResearchTable.js';

const STUB_FIELDS=['id','race_id','race_key','stage','record_mode','forecast_key','revision','generated_at','created_date','deadline','exhibition_complete'];
const VERIFICATION_FIELDS=['id','revision','source_kind','forecast_id','verification_key','status','research_hit','buy_selected','buy_hit','result_trifecta','result_payout','research_return','research_stake','model_agreement'];
const EXISTING_FIELDS=['research_key','coverage'];
const BATCH=25;

/**
 * Rows are written in bounded batches: only the forecasts of the races in the
 * current batch are read, so a whole day can be filled across several calls
 * without reading the entire forecast ledger each time.
 */
export async function buildResearchRows(sr,date,options={}){
  const started=Date.now(),budget=started+Math.max(5000,Math.min(40000,Number(options.budgetMs)||25000));
  const maxRows=Math.max(1,Math.min(120,Number(options.max_rows)||40));
  const [races,existing]=await Promise.all([
    readV8Rows(sr.Race,{race_date:date},{budget,maxPages:8}),
    readV8Rows(sr.V8RaceResearch,{race_date:date},{budget,maxPages:24,fields:EXISTING_FIELDS})
  ]);
  const seenAny=new Set(existing.map(row=>row.research_key));
  const seenResult=new Set(existing.filter(row=>row.coverage?.has_result===true).map(row=>row.research_key));
  const raceIds=races.map(row=>row.id);
  const summary={ok:true,date,races:races.length,selected:0,created:0,skipped:0,no_forecast:0,errors:0,remaining:0,
    already:seenAny.size,already_with_result:seenResult.size};
  if(!raceIds.length)return summary;
  const [results,proof,verifications]=await Promise.all([
    readV8Rows(sr.RaceResult,{race_id:{$in:raceIds}},{budget,maxPages:20}),
    readV8Rows(sr.ResultProvenance,{race_id:{$in:raceIds},evidence_type:'LIVE'},{budget,maxPages:20}),
    readV8Rows(sr.V8ForecastVerification,{race_date:date},{budget,maxPages:40,fields:VERIFICATION_FIELDS})
  ]);
  const verificationByForecast=new Map(verifications.filter(row=>row.source_kind==='FORECAST').map(row=>[row.forecast_id,row]));
  const resultByRace=groupBy(results,'race_id'),proofByRace=groupBy(proof,'race_id');
  const pending=[];
  for(let offset=0;offset<races.length;offset+=BATCH){
    if(Date.now()>=budget-4000)break;
    const batch=races.slice(offset,offset+BATCH);
    const stubs=await readV8Rows(sr.V8RaceForecast,{race_id:{$in:batch.map(row=>row.id)}},{budget,maxPages:12,fields:STUB_FIELDS});
    const byRace=groupBy(stubs,'race_id');
    for(const race of batch){
      const forecast=selectResearchForecast(byRace.get(race.id)||[],race.id);
      const verification=forecast?verificationByForecast.get(forecast.id)||null:null;
      const result=(resultByRace.get(race.id)||[])[0]||null;
      const researchKey=forecast?`${race.race_key}|${forecast.stage}|${forecast.forecast_key}`:`${race.race_key}|NONE|NO_FORECAST`;
      const settled=resultComplete(result);
      // A pending row is not rebuilt again while the result is still missing;
      // once the result exists the row is rebuilt with its new version.
      if(seenAny.has(researchKey)&&(!settled||seenResult.has(researchKey)))continue;
      pending.push({race,forecast,researchKey,verification,result,settled});
    }
    if(pending.length>=maxRows)break;
  }
  summary.remaining=Math.max(0,pending.length-maxRows);
  const selected=pending.slice(0,maxRows);
  summary.selected=selected.length;
  summary.skipped=Math.max(0,pending.length-selected.length);
  if(!selected.length)return {...summary,duration_ms:Date.now()-started};
  const forecastIds=selected.map(item=>item.forecast?.id).filter(Boolean);
  const full=forecastIds.length?await readV8Rows(sr.V8RaceForecast,{id:{$in:forecastIds}},{budget,maxPages:6}):[];
  const fullById=groupBy(full,'id');
  for(const item of selected){
    if(Date.now()>=budget-2000)break;
    let forecast=null;
    if(item.forecast){
      const matches=fullById.get(item.forecast.id)||[];
      if(matches.length!==1){summary.errors++;continue;}
      forecast=matches[0];
    }else summary.no_forecast++;
    const row=buildResearchRow({
      race:item.race,forecast,
      verification:item.verification,
      result:item.result,
      provenance:(proofByRace.get(item.race.id)||[])[0]||null,
    });
    if(!row){summary.errors++;continue;}
    // A dry run builds the same row without writing it, so the path can be
    // checked against real saved data without adding records.
    if(options.dry_run===true){
      summary.preview=summary.preview||[];
      if(summary.preview.length<2)summary.preview.push(row);
      summary.dry_run_count=(summary.dry_run_count||0)+1;
      continue;
    }
    try{
      const saved=await sr.V8RaceResearch.create(row);
      if(!saved?.id)throw new Error('SAVE_NOT_CONFIRMED');
      summary.created++;seenAny.add(row.research_key);
      if(row.coverage?.has_result===true)seenResult.add(row.research_key);
    }catch{summary.errors++;}
  }
  return {...summary,duration_ms:Date.now()-started,completed_at:new Date().toISOString()};
}

export async function readResearchRows(sr,date,options={}){
  const budget=Date.now()+Math.min(30000,Number(options.budgetMs)||25000);
  const [races,rows]=await Promise.all([
    readV8Rows(sr.Race,{race_date:date},{budget,maxPages:8,fields:['id','race_key','race_date','venue_code','race_number','status']}),
    readV8Rows(sr.V8RaceResearch,{race_date:date},{budget,maxPages:40})
  ]);
  const latest=new Map();
  for(const row of [...rows].sort((a,b)=>String(a.built_at).localeCompare(String(b.built_at))))latest.set(row.race_key,row);
  const values=[...latest.values()].sort((a,b)=>String(a.race_key).localeCompare(String(b.race_key)));
  const compact=values.map(row=>({
    race_key:row.race_key,venue_code:row.venue_code,race_number:row.race_number,stage:row.stage,
    record_mode:row.record_mode||null,record_mode_source:row.record_mode_source||null,
    has_forecast:row.coverage?.has_forecast!==false,
    grades:(row.boats||[]).map(boat=>boat.grade||null),
    placement_order:(row.boats||[]).map(boat=>({boat:boat.boat_number,order:boat.placement_order,strength:boat.strength})),
    grade_adjustment:(row.boats||[]).map(boat=>({boat:boat.boat_number,points:boat.grade_adjustment??null,basis:boat.grade_adjustment_basis||null})),
    relative:row.placement?.relative||null,environment:row.environment||null,
    head:row.probability?.head?.slice(0,3)||[],head_basis:row.probability?.head_basis||null,
    conditional_basis:row.probability?.conditional_basis||null,top_probability:row.probability?.top||null,
    calibration:row.probability?.calibration||null,
    decision_status:row.decision?.status||null,tickets:row.decision?.tickets||[],
    decision_reason:row.decision?.reasons?.[0]||null,buy_policy:row.decision?.buy_policy||null,
    expected_value_status:row.decision?.expected_value_status||null,
    result_trifecta:row.result?.trifecta||null,result_payout:row.result?.payout??null,
    research_hit:row.verification?.research_hit??null,buy_hit:row.verification?.buy_hit??null,
    missing:row.missing||[],
  }));
  return {ok:true,date,coverage:researchCoverage(rows,races),rows:compact};
}