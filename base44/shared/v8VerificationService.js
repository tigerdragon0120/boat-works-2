// Keep today's BUY settlement independent of the historical research queue.
import {acquireLock,releaseLock} from './concurrencyLock.js';
import {jstDate,dateValid,readV8Rows} from './v8Repository.js';
import {recoverRaceResearchInputs} from './v8ResearchRecovery.js';
import {runV8VerifyForecasts} from './v8VerificationRunner.js';
import {operationalReadClient} from './v8OperationalReadClient.js';

export async function runV8VerificationService(client,options={}){
  client=operationalReadClient(client);
  const started=Date.now(),today=jstDate(),requested=options.race_date;
  if(requested!=null&&(!dateValid(requested)||requested>today))throw new Error('INVALID_VERIFICATION_DATE');
  const dates=requested?[requested]:[today,jstDate(-1),jstDate(-2)];
  // 統合tickからは絶対時刻(deadline_ms)で予算を受け取る。未指定なら従来どおり80秒。
  const budget=Math.min(started+80000,Number.isFinite(options.deadline_ms)?options.deadline_ms:Infinity);
  const recoveryDeadline=Math.min(started+25000,budget);
  const recovery=[],errors=[];
  let lock=null;
  try{
    lock=await acquireLock(client,'V8_BUY_VERIFICATION_CYCLE','v8VerifyForecasts',120000);
    if(!lock)return {ok:true,skipped:'locked',created:0,dates};
    // This is only a recovery priority index. The settlement runner still
    // validates the complete immutable ledger and chooses the first BUY.
    let buyRows=[];
    try{
      buyRows=await readV8Rows(client.asServiceRole.entities.V8RaceForecast,
        {race_date:{$in:dates},stage:'FINAL','decision.status':'BUY'},
        {budget:Math.min(recoveryDeadline,Date.now()+10000),maxPages:30,fields:['id','race_id','race_date']});
    }catch{errors.push({phase:'BUY_PRIORITY',reason:'BUY_PRIORITY_READ_INCOMPLETE'});}
    for(const date of dates){
      const remaining=recoveryDeadline-Date.now();
      if(remaining<2000)break;
      const priority=[...new Set(buyRows.filter(row=>row.race_date===date).map(row=>row.race_id).filter(Boolean))];
      try{
        // Move the starting point each scheduled cycle so unavailable official
        // pages cannot indefinitely block later BUY results in the same bucket.
        const result=await recoverRaceResearchInputs(client,{date,results_only:true,
          priority_race_ids:priority,cursor:Math.floor(started/600000),max_races:48,budgetMs:remaining});
        recovery.push(result);
      }catch{errors.push({phase:'RESULT_DETAILS',date,reason:'RESULT_RECOVERY_INCOMPLETE'});}
    }
    // Recovery failures must never prevent settlement of results already saved.
    const remaining=budget-Date.now()-2000;
    if(remaining<1000)return {ok:false,created:0,dates,recovery,recovery_errors:errors,error:'VERIFICATION_BUDGET_EXHAUSTED',duration_ms:Date.now()-started};
    const verification=await runV8VerifyForecasts(client,{dates,budgetMs:remaining,max_created:200});
    return {...verification,dates,recovery,recovery_errors:errors,duration_ms:Date.now()-started};
  }finally{if(lock)await releaseLock(client,lock);}
}