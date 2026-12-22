import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { runCombinedLiveTick, combinedForecastBudget, COMBINED_LIVE_BUDGET } from '../base44/shared/v8CombinedLiveTick.js';
import { runTwoStageTick } from '../base44/shared/v8TwoStageTick.js';

const success = (marker) => ({http_status:200,body:{ok:true,marker}});
const fake = () => {
  let t=0;
  return {now:()=>t, advance:ms=>{t+=ms}};
};

test('plan is default and invokes neither worker',async()=>{
  const out=await runCombinedLiveTick({collect:()=>assert.fail(),forecast:()=>assert.fail()});
  assert.equal(out.body.plan_only,true);
  assert.equal(out.body.changes_schedule,false);
  assert.equal(out.body.execution_requires,'execute:true');
});

test('normal 64s collection preserves full collection and 175s forecast budget, serially',async()=>{
  const c=fake(), order=[];
  const out=await runCombinedLiveTick({execute:true,now:c.now,
    collect:async(b)=>{
      assert.equal(b.budgetMs,195000); assert.equal(b.statusBudgetMs,12000);
      order.push('collection'); c.advance(64000); order.push('status_saved');
      return success('collected');
    },
    forecast:async({budget,deadlineMs})=>{
      assert.deepEqual(order,['collection','status_saved']);
      assert.equal(budget.totalMs,175000); assert.equal(budget.prepareMs,45000);
      assert.equal(deadlineMs,270000);
      order.push('forecast'); c.advance(27000); return success('forecasted');
    },
  });
  assert.equal(out.body.ok,true); assert.equal(out.body.elapsed_ms,91000);
  assert.equal(out.body.collection.marker,'collected'); assert.equal(out.body.forecast.marker,'forecasted');
});

test('at the nominal worst collector duration the remaining prepare window retains real capture and save time',async()=>{
  const c=fake();
  const out=await runCombinedLiveTick({execute:true,now:c.now,
    collect:async()=>{c.advance(195000); return success('collected');},
    forecast:({budget})=>runTwoStageTick({budget,now:c.now,
      prepare:async({budgetMs})=>{assert.equal(budgetMs,35000); c.advance(budgetMs); return {ok:true};},
      capture:async({timeBudgetMs,deadlineMs})=>{
        assert.equal(timeBudgetMs,15000); c.advance(timeBudgetMs);
        assert.equal(c.now(),deadlineMs);
        return {summary:{ok:true,status_persisted:true},status:200};
      },
    }),
  });
  assert.equal(out.body.ok,true);
  assert.equal(out.body.forecast.budget.capture_ms,15000);
  assert.equal(out.body.remaining_ms,25000);
});

test('insufficient remaining budget is explicit deferral, not success or a zero-budget call',async()=>{
  const c=fake();
  const out=await runCombinedLiveTick({execute:true,now:c.now,
    collect:async()=>{c.advance(210001);return success('collected');},
    forecast:()=>assert.fail('no forecast started'),
  });
  assert.equal(out.body.ok,false); assert.equal(out.body.collection.ok,true);
  assert.equal(out.body.forecast.reason,'INSUFFICIENT_BUDGET');
  assert.equal(out.body.forecast.capture_skipped,true);
  assert.equal(out.body.next_retry_policy,'NEXT_SCHEDULED_RUN');
});

test('auth and handler time are counted from the request start',async()=>{
  const c=fake(); c.advance(12000);
  const out=await runCombinedLiveTick({execute:true,now:c.now,started:0,
    collect:async()=>{c.advance(190000);return success('collected');},
    forecast:async({budget})=>{assert.equal(budget.totalMs,68000);assert.equal(budget.prepareMs,28000);return success('forecasted');},
  });
  assert.equal(out.body.collection_elapsed_ms,202000);
});

test('collector exception cannot starve saved-input forecast, but overall result remains failed',async()=>{
  const out=await runCombinedLiveTick({execute:true,collect:async()=>{throw Error('secret');},forecast:async()=>success('forecasted')});
  assert.equal(out.http_status,500); assert.equal(out.body.ok,false);
  assert.equal(out.body.collection.error,'COLLECTION_THREW'); assert.equal(out.body.forecast.ok,true);
  assert.doesNotMatch(JSON.stringify(out),/secret/);
});

test('collection status write failure is preserved, forecast still runs',async()=>{
  const out=await runCombinedLiveTick({execute:true,
    collect:async()=>({http_status:503,body:{ok:false,status_saved:false}}),
    forecast:async()=>success('forecasted'),
  });
  assert.equal(out.http_status,503); assert.equal(out.body.collection.status_saved,false); assert.equal(out.body.forecast.ok,true);
});

test('prepare failure skips capture and never changes collection outcome',async()=>{
  const out=await runCombinedLiveTick({execute:true,collect:async()=>success('collected'),
    forecast:({budget})=>runTwoStageTick({budget,prepare:async()=>({ok:false,status:'DEFERRED'}),capture:()=>assert.fail()}),
  });
  assert.equal(out.body.ok,false); assert.equal(out.body.collection.ok,true); assert.equal(out.body.forecast.capture_skipped,true);
});

test('forecast throw keeps collector result and records failure',async()=>{
  const out=await runCombinedLiveTick({execute:true,collect:async()=>success('collected'),forecast:async()=>{throw Error('secret');}});
  assert.equal(out.http_status,500); assert.equal(out.body.collection.ok,true); assert.equal(out.body.forecast.error,'FORECAST_THREW');
});

test('await all collection writes: no concurrent or detached forecast launch',async()=>{
  let release;
  const writing=new Promise(resolve=>{release=resolve;});
  let started=false;
  const pending=runCombinedLiveTick({execute:true,collect:async()=>{await writing;return success('confirmed');},
    forecast:async()=>{started=true;return success('forecasted');}});
  await Promise.resolve(); assert.equal(started,false);
  release();
  const out=await pending; assert.equal(started,true); assert.equal(out.body.ok,true);
});

test('budget boundaries preserve normal prepare or reserve minimum capture and save',()=>{
  assert.equal(combinedForecastBudget(59999),null);
  assert.deepEqual(combinedForecastBudget(60000),{totalMs:60000,prepareMs:20000,captureMaxMs:100000,minCaptureMs:15000,saveReserveMs:25000});
  assert.equal(combinedForecastBudget(190000).totalMs,175000);
  assert.equal(COMBINED_LIVE_BUDGET.totalMs,270000);
});

test('candidate is explicitly gated, reuses current workers and leaves every workflow uncut',async()=>{
  const entry=await readFile('base44/functions/runDailyAutoUpdate/entry.ts','utf8');
  assert.match(entry,/step === 'combined_tick' && \(body\?\.execute !== true \|\| body\?\.plan_only === true\)/);
  assert.match(entry,/const runCollector = \(budgetMs\?:number\) => runDailyAutoTick\(/);
  assert.match(entry,/return finishCollection\('auto_tick',collected,/);
  assert.match(entry,/forecast:\(\{budget\}:any\)=>runTwoStageTick\(/);
  assert.match(entry,/generation_origin:'SCHEDULED_HTTP'/);
  assert.match(entry,/return \{summary,status:liveResponseStatus\(summary\)\}/);
  for(const name of await readdir('base44/workflows')){
    const source=await readFile('base44/workflows/'+name,'utf8');
    assert.doesNotMatch(source,/combined_tick/);
  }
  const daily=JSON.parse(await readFile('base44/workflows/Daily Auto Update.jsonc','utf8'));
  const forecast=JSON.parse(await readFile('base44/workflows/V8 Two Stage Forecasts.jsonc','utf8'));
  assert.equal(daily.definition.do[0].auto_update.with.args.step,'auto_tick');
  assert.equal(forecast.definition.do[0].two_stage_tick.with.function_name,'v8TwoStageTick');
  assert.equal(daily.trigger.config.cron_expression,'*/5 6-23 * * *');
  assert.equal(forecast.trigger.config.cron_expression,'3,8,13,18,23,28,33,38,43,48,53,58 6-23 * * *');
});

async function bindHandler(overrides={}){
  const source=await readFile('base44/functions/runDailyAutoUpdate/entry.ts','utf8');
  const start=source.indexOf('export default async function(req: Request)');
  const deps={
    createClientFromRequest:()=>({auth:{me:async()=>({role:'admin'})},asServiceRole:{entities:{}}}),
    getTodayJST:()=> '2026-12-22',getTomorrowJST:()=> '2026-12-23',nowJSTTime:()=> '12:00',
    runCombinedLiveTick,runTwoStageTick,runDailyAutoTick:()=>assert.fail('unexpected collection'),
    updateAutoUpdateStatus:()=>assert.fail('unexpected status write'),
    prepareForecastReferences:()=>assert.fail('unexpected prepare'),
    runV8LiveGeneration:()=>assert.fail('unexpected forecast'),
    liveResponseStatus:()=>200,sleep:()=>assert.fail('unexpected sleep'),createRunReadCache:()=>({}),...overrides,
  };
  return new Function(...Object.keys(deps),stripTypeScriptTypes(source.slice(start))
    .replace('export default async function','return async function'))(...Object.values(deps));
}
const request=(args)=>new Request('https://app.invalid/collector',{method:'POST',body:JSON.stringify(args)});

test('real handler rejects nonadmin and plan-only cannot write even with execute:true',async()=>{
  const user=await bindHandler({createClientFromRequest:()=>({auth:{me:async()=>({role:'user'})}})});
  assert.equal((await user(request({step:'combined_tick',execute:true}))).status,403);
  const run=await bindHandler();
  for(const args of [{step:'combined_tick'},{step:'combined_tick',execute:'true'},{step:'combined_tick',execute:true,plan_only:true}]){
    const res=await run(request(args)); assert.equal(res.status,200);
    const body=await res.json(); assert.equal(body.plan_only,true);
  }
});

test('real handler preserves original collector status then calls prepare and scheduled generation once',async()=>{
  const order=[];
  const run=await bindHandler({
    runDailyAutoTick:async({budget,planOnly})=>{
      assert.equal(budget.totalMs,195000); assert.equal(planOnly,false);
      order.push('collect');return {result:{ok:true,urgent_finals:2},budget:{used_ms:64000}};
    },
    updateAutoUpdateStatus:async(_c,today,tomorrow,step,result,deadline)=>{
      assert.equal(step,'auto_tick'); assert.equal(result.urgent_finals,2); assert.ok(Number.isFinite(deadline));
      order.push('status');return {saved:true};
    },
    prepareForecastReferences:async(_c,b)=>{assert.ok(b.budgetMs<=45000);order.push('prepare');return {ok:true};},
    runV8LiveGeneration:async(_c,b)=>{assert.equal(b.generation_origin,'SCHEDULED_HTTP');order.push('forecast');return {ok:true,status_persisted:true};},
  });
  const res=await run(request({step:'combined_tick',execute:true}));
  const out=await res.json();assert.equal(res.status,200);
  assert.equal(out.ok,true); assert.equal(out.collection.status_saved,true);assert.equal(out.forecast.ok,true);
  assert.deepEqual(order,['collect','status','prepare','forecast']);
});

test('real handler legacy auto_tick still only collects and writes its established status',async()=>{
  const order=[];
  const run=await bindHandler({
    runDailyAutoTick:async({budget})=>{assert.equal(budget,undefined);order.push('collect');return {result:{ok:true},budget:{used_ms:10}};},
    updateAutoUpdateStatus:async(...args)=>{assert.equal(args.length,5);assert.equal(args[3],'auto_tick');order.push('status');return {saved:true};},
  });
  const res=await run(request({step:'auto_tick'}));
  const out=await res.json();
  assert.equal(out.ok,true);assert.equal(out.step,'auto_tick');assert.deepEqual(order,['collect','status']);
});

test('combined status retry budget stops an extra 429 retry before another call',async()=>{
  const source=await readFile('base44/functions/runDailyAutoUpdate/entry.ts','utf8');
  const start=source.indexOf('async function updateAutoUpdateStatus('),end=source.indexOf('\n}',start)+2;
  const update=new Function('sleep',stripTypeScriptTypes(source.slice(start,end))+'\nreturn updateAutoUpdateStatus;')(()=>assert.fail('no wait allowed'));
  let reads=0;
  const c={asServiceRole:{entities:{AutoUpdateStatus:{filter:async()=>{reads++;throw Object.assign(Error('429'),{status:429});},create:()=>assert.fail()}}}};
  const out=await update(c,'2026-12-22','2026-12-23','auto_tick',{ok:true},Date.now()+1000);
  assert.deepEqual(out,{saved:false});assert.equal(reads,1);
});
