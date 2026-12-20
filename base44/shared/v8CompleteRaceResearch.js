// V8-only replay engine; preserve LIVE/REPLAY verification separation.
// Persistent whole-day recovery: official inputs -> missing hypotheses -> result verification.
// 本体はここに置き、v8CompleteRaceResearch(関数) と統合候補(v8VerifyResearch) が共有する。
import {acquireLock,releaseLock} from './concurrencyLock.js';
import {jstDate,dateValid,readV8Rows,buildRaceProgress} from './v8Repository.js';
import {selectResearchDay,researchDayComplete,researchWindowDates,researchBootstrapDates,resolveResearchQueue} from './v8ResearchQueue.js';
import {recoverRaceResearchInputs} from './v8ResearchRecovery.js';
import {runV8ReplayForecasts,readResearchForecastIndex} from './v8ReplayCapture.js';
import {runV8VerifyForecasts} from './v8VerificationRunner.js';
import {SETTLEMENT_REVISION} from './v8Settlement.js';
import {buildResearchRows} from './v8ResearchTableStore.js';

const QUEUE_FIELDS=['id','race_date','status','last_attempt_at','attempt_count','recovery_cursor','replay_cursor','completed_at','research_table_cursor'];
const PROGRESS_RACE_FIELDS=['id','race_key','race_date','venue_code','race_number','deadline','status','exhibition_ready'];
const PROGRESS_VERIFICATION_FIELDS=['id','revision','source_kind','forecast_id','verification_key','status','race_id','race_key','race_date'];
const PROGRESS_RESULT_FIELDS=['id','race_id','is_finished','result_status'];

export async function runV8CompleteRaceResearch(client,options={}){
  const sr=client.asServiceRole.entities,started=Date.now(),today=jstDate();
  const requested=options.race_date||null;
  if(requested&&(!dateValid(requested)||requested>today))throw new Error('INVALID_RESEARCH_DATE');
  // 統合tickからは絶対時刻(deadline_ms)で予算を受け取る。未指定なら従来どおり90秒。
  const budget=Math.min(started+90000,Number.isFinite(options.deadline_ms)?options.deadline_ms:Infinity),remaining=()=>Math.max(0,budget-Date.now());
  const summary={ok:true,date:null,recovery:null,forecasts:null,verification:null,coverage:null,errors:[]};
  let lock=null,day=null;
  try{
    lock=await acquireLock(client,'V8_COMPLETE_RACE_RESEARCH','v8CompleteRaceResearch',120000);
    if(!lock)return {...summary,skipped:'locked'};
    const bootstrapBudget=Math.min(budget,Date.now()+15000);
    const [queue,recentRaces]=await Promise.all([
      readV8Rows(sr.V8ResearchDay,{}, {budget:bootstrapBudget,maxPages:20,fields:QUEUE_FIELDS}),
      readV8Rows(sr.Race,{race_date:{$in:researchWindowDates(today,requested)}},{budget:bootstrapBudget,maxPages:20,fields:['id','race_date']})
    ]);
    summary.registered_dates=[];
    for(const date of researchBootstrapDates(recentRaces,queue,today,requested)){
      const created=await sr.V8ResearchDay.create({race_date:date,status:'PENDING',attempt_count:0,recovery_cursor:0,replay_cursor:0});
      if(!created?.id)throw new Error('RESEARCH_DAY_SAVE_NOT_CONFIRMED');
      queue.push(created);summary.registered_dates.push(date);
    }
    const resolved=resolveResearchQueue(queue);
    summary.retained_auxiliary_days=resolved.auxiliary;
    summary.blocked_days=resolved.blocked;
    // Ambiguity in one date must not prevent processing a different date.
    if(requested&&resolved.blocked.some(row=>row.race_date===requested))
      return {...summary,ok:false,error:'AMBIGUOUS_RESEARCH_DAY'};
    day=selectResearchDay(resolved.rows,today,requested);
    if(!day)return resolved.blocked.length?{...summary,ok:false,error:'AMBIGUOUS_RESEARCH_DAY'}:{...summary,skipped:'no_pending_dates'};
    summary.date=day.race_date;
    await sr.V8ResearchDay.update(day.id,{status:'RUNNING',last_attempt_at:new Date().toISOString(),attempt_count:Number(day.attempt_count||0)+1,last_error:''});
    // Live capture keeps its own priority workflow. Recovery never waits for an open browser.
    try{summary.recovery=await recoverRaceResearchInputs(client,{date:day.race_date,budgetMs:Math.min(26000,remaining()-55000),max_races:40,cursor:Number(day.recovery_cursor||0)});}
    catch(error){summary.errors.push({phase:'INPUTS',reason:String(error?.message||'INPUT_RECOVERY_FAILED').slice(0,120)});}
    if(remaining()>12000){
      try{summary.forecasts=await runV8ReplayForecasts(client,{date:day.race_date,max_races:40,budgetMs:Math.min(30000,remaining()-12000),cursor:Number(day.replay_cursor||0)});}
      catch(error){summary.errors.push({phase:'FORECASTS',reason:String(error?.message||'FORECAST_RECOVERY_FAILED').slice(0,120)});}
    }
    if(remaining()>10000){
      try{summary.verification=await runV8VerifyForecasts(client,{dates:[day.race_date],max_created:Math.max(20,120-Number(summary.forecasts?.created||0)),budgetMs:Math.min(30000,remaining()-7000)});}
      catch(error){summary.errors.push({phase:'VERIFICATION',reason:String(error?.message||'VERIFICATION_FAILED').slice(0,120)});}
    }
    // Learning has a dedicated hourly workflow; recovery only saves research and results.
    const readBudget=Date.now()+Math.max(1000,Math.min(15000,remaining()));
    const [races,forecasts,verifications]=await Promise.all([
      readV8Rows(sr.Race,{race_date:day.race_date},{budget:readBudget,maxPages:4,fields:PROGRESS_RACE_FIELDS}),
      readResearchForecastIndex(sr.V8RaceForecast,{race_date:day.race_date},{budget:readBudget,maxPages:40}),
      readV8Rows(sr.V8ForecastVerification,{race_date:day.race_date},{budget:readBudget,maxPages:40,fields:PROGRESS_VERIFICATION_FIELDS})
    ]);
    const results=races.length?await readV8Rows(sr.RaceResult,{race_id:{$in:races.map((row)=>row.id)}},{budget:readBudget,maxPages:6,fields:PROGRESS_RESULT_FIELDS}):[];
    const currentVerifications=verifications.filter((row)=>row.revision===SETTLEMENT_REVISION);
    const progress=buildRaceProgress({races,forecasts:forecasts.filter((row)=>row.record_mode!=='REPLAY'),replayForecasts:forecasts.filter((row)=>row.record_mode==='REPLAY'),verifications:currentVerifications.filter((row)=>row.source_kind==='FORECAST'),replayVerifications:currentVerifications.filter((row)=>row.source_kind==='REPLAY'),results});
    summary.coverage=progress.coverage;
    summary.pending=progress.rows.filter((row)=>!['VERIFIED','RESULT_EXCLUDED','CANCELLED'].includes(row.status)).map((row)=>({race_key:row.race_key,status:row.status,missing:row.missing}));
    summary.ok=summary.errors.length===0&&Number(summary.forecasts?.errors||0)===0&&Number(summary.verification?.errors||0)===0;
    // One research row per race, built only from the records saved above. It is
    // additive and budget-guarded, so a slow day never blocks the pipeline.
    if(remaining()>9000){
      try{summary.research=await buildResearchRows(sr,day.race_date,{budgetMs:Math.min(20000,remaining()-4000),max_rows:40});}
      catch(error){summary.errors.push({phase:'RESEARCH',reason:String(error?.message||'RESEARCH_TABLE_FAILED').slice(0,120)});}
    }
    const complete=researchDayComplete(progress.coverage,races);
    // 被覆(結果の確定)と研究表の完読は別の台帳。保留単位が残る日は
    // 被覆が揃っていても研究側は未完了として区別して残す(再試行の無限化はしない)。
    const researchLedger=summary.research?{
      state:summary.research.blocked_units?'BLOCKED':summary.research.failed_units?'PENDING':summary.research.sweep_complete?'FINALIZED':'PENDING',
      blocked_units:Number(summary.research.blocked_units||0),failed_units:Number(summary.research.failed_units||0),
      sweep_complete:summary.research.sweep_complete===true,cursor:summary.research.cursor||null,
    }:null;
    const update={status:complete?'COMPLETE':'PARTIAL',coverage:progress.coverage,recovery_cursor:summary.recovery?.next_cursor??day.recovery_cursor??0,replay_cursor:summary.forecasts?.next_cursor??day.replay_cursor??0,input_failures:summary.recovery?.failures||[],last_summary:{...summary,pending:summary.pending.slice(0,200),research_ledger:researchLedger},last_error:summary.errors.map((row)=>row.phase+':'+row.reason).join(' / ').slice(0,500)};
    if(complete)update.completed_at=day.status==='COMPLETE'&&day.completed_at?day.completed_at:new Date().toISOString();
    await sr.V8ResearchDay.update(day.id,update);
    return {...summary,status:update.status,duration_ms:Date.now()-started,completed_at:new Date().toISOString()};
  }catch(error){
    const reason=String(error?.message||'RESEARCH_PIPELINE_FAILED').split('\n')[0].replace(/Bearer\s+\S+/gi,'Bearer [redacted]').replace(/[a-f0-9]{64,}/gi,'[redacted]').slice(0,160);
    if(day?.id)await sr.V8ResearchDay.update(day.id,{status:'PARTIAL',last_error:reason}).catch(()=>{});
    return {...summary,ok:false,error:reason,duration_ms:Date.now()-started};
  }finally{if(lock)await releaseLock(client,lock).catch(()=>{});}
}