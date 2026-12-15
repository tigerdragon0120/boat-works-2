// CANDIDATE B checks (credit reduction stage 4): the single tick calls the existing
// services with the current arguments, order and budgets. Dependency-injected only:
// no entity writes, no network, no workflow change.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {runDailyAutoTick,autoLaneBudget,DAILY_TICK_BUDGET} from '../base44/shared/dailyAutoTick.js';

const fakeClock=(start=1_000_000)=>{let t=start;return {now:()=>t,advance:(ms)=>{t+=ms;}};};

test('lanes run in the current order: immediate exhibition, 20s wait, retry, then autoUpdate',async()=>{
  const calls=[];
  const out=await runDailyAutoTick({
    exhibition:async({budgetMs,options})=>{calls.push(['exhibition',budgetMs,options]);return {fetched:1};},
    autoUpdate:async({timeBudgetMs})=>{calls.push(['auto',timeBudgetMs]);return {steps:['live_deadlines: 1R']};},
    sleep:async(ms)=>{calls.push(['sleep',ms]);},
    createCache:()=>({once:()=>{}}),
  });
  assert.deepEqual(calls.map((row)=>row[0]),['exhibition','sleep','exhibition','auto']);
  assert.equal(calls[1][1],20000);
  assert.equal(calls[0][1],25000);
  assert.equal(calls[2][1],25000);
  assert.equal(out.ok,true);
});

test('each lane keeps the current arguments (horizon 10 without deferForecasts, auto horizon 20)',async()=>{
  const options=[];
  await runDailyAutoTick({
    exhibition:async({options:o})=>{options.push(o);return {};},
    autoUpdate:async({options:o})=>{options.push(o);return {};},
    sleep:async()=>{},
    createCache:()=>({once:()=>{}}),
  });
  assert.equal(options[0].horizonMinutes,10);
  assert.equal(options[0].deferForecasts,undefined);
  assert.equal(options[1].horizonMinutes,10);
  assert.equal(options[1].deferForecasts,undefined);
  assert.equal(options[2].deferForecasts,true);
  assert.equal(options[2].horizonMinutes,20);
});

test('one read cache and one fetched-key set are shared by every lane',async()=>{
  const cache={once:()=>{}};
  let created=0;
  const seen=[];
  await runDailyAutoTick({
    createCache:()=>{created++;return cache;},
    exhibition:async({options})=>{
      seen.push(options);
      // 1回目で保存を確認したレースを記録する(呼出側の責務)。
      if(seen.length===1) options.fetched.add('2026-12-15_01_1');
      return {fetched:1,already_fetched:seen.length===2?1:0};
    },
    autoUpdate:async({options})=>{seen.push(options);return {};},
    sleep:async()=>{},
  });
  assert.equal(created,1);
  assert.equal(seen.length,3);
  assert.ok(seen.every((options)=>options.cache===cache));
  assert.ok(seen.every((options)=>options.fetched instanceof Set));
  // 2回目以降は1回目の取得結果を見られる(未取得・失敗は入っていないので再試行される)。
  assert.equal(seen[1].fetched.has('2026-12-15_01_1'),true);
  assert.equal(seen[2].fetched.has('2026-12-15_01_1'),true);
});

test('only already-saved fetches are skipped and the count is reported',async()=>{
  const out=await runDailyAutoTick({
    exhibition:async()=>({fetched:2,already_fetched:1}),
    autoUpdate:async()=>({}),
    sleep:async()=>{},
    createCache:()=>({once:()=>{}}),
  });
  assert.equal(out.shared_fetch_skipped,2);
});

test('urgent FINALs from both exhibition passes are summed',async()=>{
  let pass=0;
  const out=await runDailyAutoTick({
    exhibition:async()=>({urgent_finals:pass++===0?1:2}),
    autoUpdate:async()=>({}),
    sleep:async()=>{},
    createCache:()=>({once:()=>{}}),
  });
  assert.equal(out.urgent_finals,3);
  assert.equal(out.result.urgent_finals,3);
});

test('a throwing lane does not stop the others (deadline work is not lost)',async()=>{
  const calls=[];
  const out=await runDailyAutoTick({
    exhibition:async()=>{calls.push('exhibition');throw new Error('OFFICIAL_DOWN');},
    autoUpdate:async()=>{calls.push('auto');return {steps:[]};},
    sleep:async()=>{},
    createCache:()=>({once:()=>{}}),
  });
  assert.deepEqual(calls,['exhibition','exhibition','auto']);
  assert.equal(out.ok,false);
  assert.equal(out.executed[0].error,'LANE_THREW');
  assert.equal(out.executed[2].ok,true);
});

test('autoUpdate receives only the budget left inside the total deadline',async()=>{
  const clock=fakeClock();
  let autoMs=null;
  await runDailyAutoTick({
    now:clock.now,
    exhibition:async()=>{clock.advance(40000);return {};},
    autoUpdate:async({timeBudgetMs})=>{autoMs=timeBudgetMs;return {};},
    sleep:async()=>{clock.advance(20000);},
    createCache:()=>({once:()=>{}}),
  });
  assert.equal(autoMs,autoLaneBudget({usedMs:100000}));
  assert.ok(autoMs<=DAILY_TICK_BUDGET.autoMs);
  // 25+20+25+80=150秒。公式上限300秒に対して余裕がある。
  assert.ok(DAILY_TICK_BUDGET.totalMs<=180000);
});

test('an exhausted budget skips the maintenance lane instead of overrunning',async()=>{
  const clock=fakeClock();
  let autoCalled=false;
  const out=await runDailyAutoTick({
    now:clock.now,
    exhibition:async()=>{clock.advance(DAILY_TICK_BUDGET.totalMs);return {};},
    autoUpdate:async()=>{autoCalled=true;return {};},
    sleep:async()=>{},
    createCache:()=>({once:()=>{}}),
  });
  assert.equal(autoCalled,false);
  assert.equal(out.result.auto_deferred,true);
  assert.equal(out.executed.find((row)=>row.lane==='auto').skipped,'TIME_BUDGET');
});

test('plan_only calls no service at all and returns the lane plan',async()=>{
  let called=false;
  const out=await runDailyAutoTick({
    planOnly:true,
    exhibition:async()=>{called=true;return {};},
    autoUpdate:async()=>{called=true;return {};},
    sleep:async()=>{called=true;},
  });
  assert.equal(called,false);
  assert.equal(out.plan_only,true);
  assert.deepEqual(out.plan.lanes.map((row)=>row.lane),['exhibition_immediate','exhibition_retry','auto']);
});

test('missing dependencies are rejected without running anything',async()=>{
  const out=await runDailyAutoTick({exhibition:null,autoUpdate:null});
  assert.equal(out.ok,false);
  assert.equal(out.error,'INVALID_DEPS');
});

test('the candidate stays isolated and reuses the existing implementation',async()=>{
  for(const file of await readdir('base44/workflows')){
    const text=await readFile(`base44/workflows/${file}`,'utf8');
    assert.equal(text.includes('auto_tick'),false,`${file} must not use the candidate yet`);
    assert.equal(text.includes('v8VerifyResearch'),false,`${file} must not use the candidate yet`);
  }
  const entry=await readFile('base44/functions/runDailyAutoUpdate/entry.ts','utf8');
  // 既定経路は従来どおり(引数・順序・予算)で、候補は明示モードからのみ。
  assert.ok(entry.includes("case 'auto_tick':"));
  assert.ok(entry.includes('result = await autoUpdate(base44, today, tomorrow, TIME_BUDGET, logs, errors, warnings);'));
  assert.ok(entry.includes('{liveOnly:true,deferForecasts:true,cache:runCache,horizonMinutes:20,fetched:options.fetched}'));
  // 候補側でJST日跨ぎ・中止判定・締切窓を再実装していない。
  const shared=await readFile('base44/shared/dailyAutoTick.js','utf8');
  for(const forbidden of ['jstDate','forecastCaptureOpen','cancel','deadline -']){
    assert.equal(shared.includes(forbidden),false,`candidate must not reimplement ${forbidden}`);
  }
});