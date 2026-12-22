import test from 'node:test';
import assert from 'node:assert/strict';
import {weatherFallbackHours,runResearchWithOptionalWeather,runOptionalPattern} from '../base44/shared/creditSavingResearchTick.js';
import {createV8ResearchObservationsHandler} from '../base44/shared/v8ResearchObservations.js';
const t=iso=>()=>Date.parse(iso);
test('weather hours exactly match prior JST 8–21 and dry runs never call weather',async()=>{
  for(const [iso,want] of [['2026-12-21T22:59:00Z',false],['2026-12-21T23:00:00Z',true],['2026-12-22T12:59:00Z',true],['2026-12-22T13:00:00Z',false]]) assert.equal(weatherFallbackHours(t(iso)()),want);
  let calls=0;
  for(const opt of [{enabled:false},{enabled:true,dryRun:true},{enabled:true,now:t('2026-12-22T13:00:00Z')}]) {
    await runResearchWithOptionalWeather({research:async()=>({ok:true}),weather:async()=>{calls++;},now:t('2026-12-22T01:00:00Z'),...opt});
  }
  assert.equal(calls,0);
});
test('weather starts without waiting for research and failure does not overwrite research',async()=>{
  let resolveResearch,weatherStarted=false;
  const p=runResearchWithOptionalWeather({enabled:true,now:t('2026-12-22T01:00:00Z'),research:()=>new Promise(r=>{resolveResearch=r;}),weather:async()=>{weatherStarted=true;throw Error('weather fail')}});
  await new Promise(r=>setImmediate(r));
  assert.equal(weatherStarted,true);resolveResearch({ok:true,created:2});
  const out=await p;assert.equal(out.research.created,2);assert.equal(out.weather.ok,false);
});
test('grouped weather preserves its genuine status and collection counts',async()=>{
  const out=await runResearchWithOptionalWeather({enabled:true,now:t('2026-12-22T01:00:00Z'),research:async()=>({ok:true}),weather:async()=>Response.json({ok:true,saved:3,status:'PARTIAL'})});
  assert.deepEqual(out.weather,{ok:true,saved:3,status:'PARTIAL',http_status:200});
});
test('pattern only on explicit execute, not on rate limit or insufficient time',async()=>{
  let calls=0;const pattern=async()=>{calls++;return {ok:true,created:2}};
  for(const opt of [{enabled:false},{mode:'dry_run'},{mode:'plan_only'},{verification:{verification_rate_limited:true}},{deadlineMs:29000}])await runOptionalPattern({enabled:true,mode:'execute',deadlineMs:100000,now:()=>0,pattern,...opt});
  assert.equal(calls,0);
  const result=await runOptionalPattern({enabled:true,mode:'execute',deadlineMs:50000,now:()=>0,pattern:async options=>{assert.deepEqual(options,{budgetMs:40000,maxRaces:60,maxFetches:12,deferConfirmedExclusions:true});return {ok:true,pending:9,created:2}}});
  assert.equal(result.created,2);assert.equal(result.pending,9);
});
test('pattern exceptions and locks are separate, do not mark success',async()=>{
  const base={enabled:true,mode:'execute',deadlineMs:100000,now:()=>0};
  assert.equal((await runOptionalPattern({...base,pattern:async()=>{throw Error('bad')}})).ok,false);
  assert.equal((await runOptionalPattern({...base,pattern:async()=>({ok:true,skipped_reason:'locked'})})).skipped,'locked');
});
test('no anonymous or nonadmin can activate weather and no dry run writes',async()=>{
  let called=0;
  for (const user of [null,{role:'user'},{role:'admin'}]){
    const handler=createV8ResearchObservationsHandler(()=>({auth:{me:async()=>user}}),async()=>({ok:true}),async()=>{called++;return Response.json({ok:true})});
    await handler(new Request('https://test.invalid',{method:'POST',body:JSON.stringify({collect_weather:true,dry_run:true})}));
  }
  assert.equal(called,0);
});
test('billing wiring: collector and prediction keep their exact 5-minute schedules; research remains 10-minute; one step per group',async()=>{
 const read=async name=>JSON.parse(await (await import('node:fs/promises')).readFile('base44/workflows/'+name+'.jsonc','utf8'));
 const collection=await read('Daily Auto Update'), forecast=await read('V8 Two Stage Forecasts');
 assert.equal(collection.trigger.config.cron_expression,'*/5 6-23 * * *');
 assert.equal(forecast.trigger.config.cron_expression,'3,8,13,18,23,28,33,38,43,48,53,58 6-23 * * *');
 const research=await read('V7 Feature Capture'),verify=await read('V8 Forecast Verification'),learn=await read('V9 Learning Refresh');
 assert.equal(research.trigger.config.cron_expression,'5,15,25,35,45,55 6-23 * * *');
 assert.equal(research.definition.do.length,1);
 assert.equal(research.definition.do[0].capture_v8_research.with.args.collect_weather,true);
 assert.equal(verify.trigger.config.cron_expression,'1,31 * * * *');
 assert.equal(verify.definition.do.length,1);
 assert.equal(verify.definition.do[0].verify_research.with.args.capture_pattern,true);
 assert.equal(learn.trigger.config.cron_expression,'21 3 * * *');
});
