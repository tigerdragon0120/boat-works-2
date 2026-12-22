import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { inlineResearchDue, inlineResearchSummary, runWithInlineResearch } from '../base44/shared/v8InlineResearchTick.js';
import { runResearchWithOptionalWeather } from '../base44/shared/creditSavingResearchTick.js';
import { runCombinedLiveTick } from '../base44/shared/v8CombinedLiveTick.js';

const at = text => Date.parse('2026-12-22T'+text+'+09:00');
const primaryOk = () => ({body:{ok:true,status_saved:true,step:'auto_tick',urgent_finals:3},http_status:200});
const grouped = () => ({research:{ok:true,complete:true,day:'2026-12-22',phases:{
 features:{ok:true,created:6,candidates:6},theories:{ok:true,created:6,candidates:6}}},
 weather:{ok:true,complete:true,status:'COMPLETE',saved:3,pending:0}});

test('same JST schedule: 108 research slots among the 216 five-minute collector starts',()=>{
  let total=0;for(let h=0;h<24;h++)for(let m=0;m<60;m+=5){
    const date=at(String(h).padStart(2,'0')+':'+String(m).padStart(2,'0')+':00');
    const expected=h>=6&&h<=23&&m%10===5;
    assert.equal(inlineResearchDue(date),expected);
    if(expected)total++;
  }
  assert.equal(total,108);
  assert.equal(inlineResearchDue(at('06:06:33')),true);
  assert.equal(inlineResearchDue(at('23:59:59')),true);
  assert.equal(inlineResearchDue(at('00:05:00')),false);
  assert.equal(inlineResearchDue(NaN),false);
});

test('disabled or non-slot never reads research and preserves primary', async()=>{
  for(const [enabled,started] of [[false,at('12:05:00')],[true,at('12:00:00')],[true,at('05:55:00')]]){
    const out=await runWithInlineResearch({primary:async()=>primaryOk(),research:()=>assert.fail(),enabled,started});
    assert.equal(out.body.ok,true);
    assert.equal(out.body.status_saved,true);
    assert.equal(out.http_status,200);
    if(!enabled)assert.deepEqual(out,primaryOk());
    else assert.equal(out.body.research_followup.skipped,'NON_RESEARCH_SLOT');
  }
});

test('research starts without waiting for collection; completion stays distinct and counters retained',async()=>{
  let resolvePrimary;let researchStarted=false,statusSaved=false;
  const events=[];
  const p=runWithInlineResearch({enabled:true,started:at('12:05:00'),
    primary:async()=>{events.push('primary');await new Promise(r=>{resolvePrimary=r;});statusSaved=true;events.push('status');return primaryOk();},
    research:async()=>{researchStarted=true;events.push('research');return grouped();},
  });
  await new Promise(r=>setImmediate(r));
  assert.equal(researchStarted,true);assert.equal(statusSaved,false);
  resolvePrimary();const out=await p;
  assert.equal(out.body.urgent_finals,3);assert.equal(out.body.status_saved,true);
  assert.equal(out.body.research_followup.features_created,6);
  assert.equal(out.body.research_followup.theories_created,6);
  assert.equal(out.body.research_followup.weather_saved,3);
  assert.deepEqual(events,['primary','research','status']);
});

test('collection status is saved immediately when research remains in-flight, and response awaits all writes',async()=>{
  let release;let saved=false,finished=false;
  const p=runWithInlineResearch({enabled:true,started:at('12:15:00'),
    primary:async()=>{saved=true;return primaryOk();},
    research:()=>new Promise(r=>release=r),
  }).then(out=>{finished=true;return out;});
  await new Promise(r=>setImmediate(r));
  assert.equal(saved,true);assert.equal(finished,false);
  release(grouped());const out=await p;
  assert.equal(out.http_status,200);assert.equal(out.body.research_followup.ok,true);
});

test('research exception and lock skip cannot change primary success',async()=>{
  for(const research of [async()=>{throw Error('private');},async()=>({research:{ok:true,complete:false,skipped:'locked'},weather:{skipped:'locked'}})]){
    const out=await runWithInlineResearch({enabled:true,started:at('12:25:00'),primary:async()=>primaryOk(),research});
    assert.equal(out.body.ok,true);assert.equal(out.http_status,200);
    assert.equal(out.body.research_followup.ok,false);
    assert.doesNotMatch(JSON.stringify(out),/private/);
  }
  assert.equal(inlineResearchSummary({research:{ok:true,complete:false,skipped:'locked'}}).status,'DEFERRED');
});

test('failed primary does not erase completed research and retains original HTTP status',async()=>{
  const out=await runWithInlineResearch({enabled:true,started:at('12:35:00'),
    primary:async()=>({body:{ok:false,status_saved:false,critical:true},http_status:503}),
    research:async()=>grouped(),
  });
  assert.equal(out.http_status,503);assert.equal(out.body.ok,false);
  assert.equal(out.body.research_followup.ok,true);
});

test('primary throws only after research completes, no detached writes',async()=>{
  let release;let saved=false,rejected=false;
  const p=runWithInlineResearch({enabled:true,started:at('12:45:00'),
    primary:async()=>{throw Error('collector failure');},
    research:async()=>{await new Promise(r=>release=r);saved=true;return grouped();},
  }).catch(e=>{rejected=true;assert.match(e.message,/collector failure/);});
  await new Promise(r=>setImmediate(r));
  assert.equal(rejected,false);release();await p;assert.equal(saved,true);assert.equal(rejected,true);
});

test('outside the reference weather window is intentional; incomplete weather or inputs stay partial',()=>{
  const early=grouped();early.weather={skipped:'OUTSIDE_WINDOW'};
  assert.equal(inlineResearchSummary(early).status,'COMPLETE');
  const partial=grouped();partial.weather.complete=false;partial.weather.pending=4;partial.weather.status='PARTIAL';
  assert.equal(inlineResearchSummary(partial).status,'PARTIAL');assert.equal(inlineResearchSummary(partial).weather_pending,4);
  partial.research.complete=false;assert.equal(inlineResearchSummary(partial).research_complete,false);
});

async function bindHandler(overrides={}){
  const source=await readFile('base44/functions/runDailyAutoUpdate/entry.ts','utf8');
  const start=source.indexOf('export default async function(req: Request)');
  const deps={
    createClientFromRequest:()=>({auth:{me:async()=>({role:'admin'})},asServiceRole:{entities:{}}}),
    getTodayJST:()=> '2026-12-22',getTomorrowJST:()=> '2026-12-23',nowJSTTime:()=> '12:05',
    runWithInlineResearch,runResearchWithOptionalWeather,runCombinedLiveTick,
    runV8ResearchObservations:()=>assert.fail('unexpected research'),
    runV7CollectWeather:()=>assert.fail('unexpected weather'),
    runDailyAutoTick:()=>assert.fail('unexpected collection'),
    updateAutoUpdateStatus:()=>assert.fail('unexpected status'),
    sleep:()=>assert.fail(),createRunReadCache:()=>({}),...overrides,
  };
  return new Function(...Object.keys(deps),stripTypeScriptTypes(source.slice(start))
    .replace('export default async function','return async function'))(...Object.values(deps));
}
const request=args=>new Request('https://test.invalid/collector',{method:'POST',body:JSON.stringify(args)});

test('real handler opt-in invokes same research and weather runners with original status exactly once',async t=>{
  t.mock.timers.enable({apis:['Date'],now:at('12:05:01')});
  const events=[];
  const run=await bindHandler({
    runDailyAutoTick:async()=>{events.push('collection');return {result:{ok:true},budget:{used_ms:123}};},
    updateAutoUpdateStatus:async(...args)=>{assert.equal(args[3],'auto_tick');events.push('status');return {saved:true};},
    runV8ResearchObservations:async()=>{events.push('research');return grouped().research;},
    runV7CollectWeather:async()=>{events.push('weather');return Response.json(grouped().weather);},
  });
  const response=await run(request({step:'auto_tick',collect_research:true}));
  const body=await response.json();
  assert.equal(response.status,200);assert.equal(body.ok,true);
  assert.equal(body.research_followup.features_created,6);
  assert.equal(body.research_followup.weather_saved,3);
  assert.deepEqual(events.slice().sort(),['collection','research','status','weather']);
});

test('real handler plan-only never writes research even when flag true; nonadmin forbidden',async t=>{
  t.mock.timers.enable({apis:['Date'],now:at('12:05:01')});
  const run=await bindHandler({runDailyAutoTick:async({planOnly})=>{assert.equal(planOnly,true);return {plan:{lanes:[]}};}});
  const out=await (await run(request({step:'auto_tick',collect_research:true,plan_only:true}))).json();
  assert.equal(out.plan_only,true);
  const combined=await (await run(request({step:'combined_tick',collect_research:true}))).json();
  assert.equal(combined.plan_only,true);
  const blocked=await bindHandler({createClientFromRequest:()=>({auth:{me:async()=>({role:'user'})}})});
  assert.equal((await blocked(request({step:'auto_tick',collect_research:true}))).status,403);
});

test('real handler legacy collector stays unchanged when flag is absent',async t=>{
  t.mock.timers.enable({apis:['Date'],now:at('12:05:01')});
  let status=0;
  const run=await bindHandler({runDailyAutoTick:async()=>({result:{ok:true},budget:{}}),updateAutoUpdateStatus:async()=>{status++;return {saved:true};}});
  const response=await run(request({step:'auto_tick'}));const out=await response.json();
  assert.equal(out.ok,true);assert.equal(status,1);assert.equal(out.research_followup,undefined);
});

test('live wiring enables exactly one inline research lane on collector without changing either five-minute cadence',async()=>{
  const read=async name=>JSON.parse(await readFile('base44/workflows/'+name+'.jsonc','utf8'));
  const daily=await read('Daily Auto Update'),forecast=await read('V8 Two Stage Forecasts'),standalone=await read('V7 Feature Capture');
  assert.equal(daily.trigger.config.cron_expression,'*/5 6-23 * * *');
  assert.equal(daily.definition.do.length,1);
  assert.deepEqual(daily.definition.do[0].auto_update.with.args,{step:'auto_tick',collect_research:true});
  assert.equal(forecast.trigger.config.cron_expression,'3,8,13,18,23,28,33,38,43,48,53,58 6-23 * * *');
  assert.equal(forecast.definition.do[0].two_stage_tick.with.function_name,'v8TwoStageTick');
  // The standalone definition is deliberately retained for rollback.
  assert.equal(standalone.trigger.config.cron_expression,'5,15,25,35,45,55 6-23 * * *');
  assert.equal(standalone.definition.do[0].capture_v8_research.with.function_name,'v8ResearchObservations');
});
