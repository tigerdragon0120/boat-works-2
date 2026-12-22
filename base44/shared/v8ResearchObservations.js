import {runResearchWithOptionalWeather} from './creditSavingResearchTick.js';
// One invocation saves raw prospective inputs, then V8's independent theory trials.
// The historical feature entity/key is retained; no V7 prediction or BUY pipeline runs.
import {acquireLock,releaseLock} from './concurrencyLock.js';
import {runV7CaptureFeatures} from './v7FeatureCaptureRunner.js';
import {runV8TheoryTrials} from './v8TheoryTrialRunner.js';

const DEFAULT_RUNNERS={
  features:runV7CaptureFeatures,
  theories:runV8TheoryTrials,
};
const DAY=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'});

export async function runV8ResearchObservations(client,options={},dependencies={}){
  const started=Date.now(),day=DAY(),dryRun=options.dryRun===true;
  // Cooperative deadline: stop starting new reads/records when the budget ends.
  // An already issued SDK write is awaited, never raced or left running behind.
  const budgetMs=Math.min(90000,Math.max(1000,Number(options.budgetMs)||90000));
  const deadlineMs=started+budgetMs;
  const runners={...DEFAULT_RUNNERS,...dependencies.runners};
  const report={ok:true,complete:false,day,dry_run:dryRun,revision:'V8_RESEARCH_BATCH_2',phases:{}};
  let lock=null;
  const runPhase=async(name,phaseDeadline)=>{
    if(Date.now()>=phaseDeadline){
      report.phases[name]={ok:true,complete:false,budget_exhausted:true,skipped:'budget'};
      return;
    }
    try{
      const response=await runners[name](client,{dryRun,deadlineMs:phaseDeadline,
        ...(name==='features'?{sourceMode:'V8_INPUT_ONLY'}:{})});
      if(!(response instanceof Response))throw new Error('INVALID_RUNNER_RESPONSE');
      const data=await response.json();
      const errors=Number(data.errors||0)+Number(data.read_errors||0)+Number(data.after_cutoff_saves||0)+Number(data.late_saves||0);
      report.phases[name]={...data,ok:response.ok&&data.ok===true&&errors===0,http_status:response.status};
    }catch(error){
      report.phases[name]={ok:false,error:'RESEARCH_PHASE_FAILED',detail:String(error?.message||error).slice(0,160)};
      console.error('[V8_RESEARCH_BATCH]',name,report.phases[name].detail);
    }
  };
  try{
    lock=dryRun?null:await acquireLock(client,'V8_RESEARCH_BATCH_'+day,'v8ResearchObservations',120000);
    if(!dryRun&&!lock)return {...report,skipped:'locked'};
    await runPhase('features',Math.min(deadlineMs,Date.now()+40000));
    // Already sealed observations remain usable if this capture phase failed.
    await runPhase('theories',deadlineMs);
    report.ok=Object.values(report.phases).every(phase=>phase.ok===true);
    report.complete=report.ok&&Object.values(report.phases).every(phase=>!phase.budget_exhausted&&!phase.skipped);
    console.info('[V8_RESEARCH_BATCH]',JSON.stringify(report));
    return {...report,status:report.complete?'COMPLETE':'PARTIAL',elapsed_ms:Date.now()-started,completed_at:new Date().toISOString()};
  }finally{
    if(lock)await releaseLock(client,lock).catch(()=>{});
  }
}

// Kept injectable to verify that the HTTP entry point authorizes before touching
// service-role entities. Request input can only request a non-writing dry run.
export function createV8ResearchObservationsHandler(createClient,run=runV8ResearchObservations,weather=null){
  return async function(req){
    const client=createClient(req);let user=null;
    try{user=await client.auth.me()}catch{}
    if(!user)return Response.json({ok:false,error:'Unauthorized'},{status:401});
    if(user.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});
    const body=await req.json().catch(()=>({}));
    try{
      const dryRun=body?.dry_run===true;
      const enabled=body?.collect_weather===true&&typeof weather==='function';
      const grouped=await runResearchWithOptionalWeather({research:()=>run(client,{dryRun}),weather:()=>weather(client),enabled,dryRun});
      const result=grouped.research;
      if(enabled&&!dryRun){
        const w=grouped.weather;
        console.info('[V8_GROUPED_WEATHER]',JSON.stringify({ok:w?.ok??null,status:w?.status??null,skipped:w?.skipped??null,
          attempted:w?.attempted??null,saved:w?.saved??null,pending:w?.pending??null,reason:w?.reason||w?.error||null}));
      }
      return Response.json(enabled?{...result,weather_fallback:grouped.weather}:result,{status:result.ok?200:503});
    }catch(error){
      console.error('[V8_RESEARCH_BATCH] fatal',String(error?.message||error).slice(0,160));
      return Response.json({ok:false,error:'RESEARCH_BATCH_FAILED'},{status:503});
    }
  };
}
