// CANDIDATE B checks (credit reduction stage 5): one tick instead of two.
// 依存を注入した模擬のみ。実エンティティへの書込・ネットワーク・ワークフロー変更はしない。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {runDailyAutoTick,autoLaneBudget,exhibitionWatchEnabled,DAILY_TICK_BUDGET,EXHIBITION_WATCH_HOURS} from '../base44/shared/dailyAutoTick.js';

const fakeClock=(start=1_000_000)=>{let t=start;return {now:()=>t,advance:(ms)=>{t+=ms;}};};
const baseDeps=(over={})=>({
  exhibition:async()=>({total:2,fetched:1}),
  autoUpdate:async()=>({steps:['live_deadlines: 1R']}),
  deadlines:async()=>({ok:true,deadline_updated:0,disruption_updated:0}),
  sleep:async()=>{},
  createCache:()=>({once:()=>{},clear:()=>{}}),
  jstHour:12,
  ...over,
});

test('watch hours run: deadlines -> exhibition -> 20s wait -> retry -> auto',async()=>{
  const calls=[];
  const out=await runDailyAutoTick(baseDeps({
    deadlines:async()=>{calls.push(['deadlines']);return {ok:true};},
    exhibition:async({budgetMs,options})=>{calls.push(['exhibition',budgetMs,options]);return {total:3,fetched:1};},
    autoUpdate:async({timeBudgetMs,options})=>{calls.push(['auto',timeBudgetMs,options]);return {steps:[]};},
    sleep:async(ms)=>{calls.push(['sleep',ms]);},
  }));
  assert.deepEqual(calls.map((row)=>row[0]),['deadlines','exhibition','sleep','exhibition','auto']);
  assert.equal(calls[2][1],20000);
  assert.equal(calls[1][1],25000);
  assert.equal(calls[3][1],25000);
  assert.equal(out.ok,true);
});

test('outside 8-22 JST only auto runs (old watch cron never fired there)',async()=>{
  for(const hour of [6,7,23,0]){
    const calls=[];
    const out=await runDailyAutoTick(baseDeps({
      jstHour:hour,
      deadlines:async()=>{calls.push('deadlines');return {ok:true};},
      exhibition:async()=>{calls.push('exhibition');return {total:1};},
      sleep:async()=>{calls.push('sleep');},
      autoUpdate:async()=>{calls.push('auto');return {};},
    }));
    assert.deepEqual(calls,['auto'],`hour ${hour}`);
    assert.equal(out.watch_enabled,false);
  }
  assert.equal(exhibitionWatchEnabled(8),true);
  assert.equal(exhibitionWatchEnabled(22),true);
  assert.equal(exhibitionWatchEnabled(23),false);
  assert.equal(EXHIBITION_WATCH_HOURS.from,8);
});

test('no exhibition target means no 20s wait and no second pass',async()=>{
  let sleeps=0,passes=0;
  const out=await runDailyAutoTick(baseDeps({
    exhibition:async()=>{passes++;return {total:0};},
    sleep:async()=>{sleeps++;},
  }));
  assert.equal(passes,1);
  assert.equal(sleeps,0);
  assert.equal(out.executed.find((row)=>row.lane==='exhibition_retry').skipped,'NO_TARGET_RACES');
});

test('each lane keeps the current arguments and the auto lane reserves the odds window',async()=>{
  const seen=[];
  const out=await runDailyAutoTick(baseDeps({
    exhibition:async({options})=>{seen.push(['exhibition',options]);return {total:1};},
    autoUpdate:async({options})=>{seen.push(['auto',options]);return {};},
  }));
  const [firstExhibition]=seen;
  assert.equal(firstExhibition[1].horizonMinutes,10);
  assert.equal(firstExhibition[1].deferForecasts,undefined);
  const autoOptions=seen.find((row)=>row[0]==='auto')[1];
  assert.equal(autoOptions.deferForecasts,true);
  assert.equal(autoOptions.horizonMinutes,20);
  assert.equal(autoOptions.oddsReserveMs,DAILY_TICK_BUDGET.oddsReserveMs);
  // 締切確認を先に済ませたので、auto 側の同じ確認は繰り返さない。
  assert.equal(autoOptions.skipDeadlines,true);
  assert.equal(out.result.deadlines_settled,true);
});

test('deadline confirmation failure lets the auto lane confirm it again',async()=>{
  let autoOptions=null;
  const out=await runDailyAutoTick(baseDeps({
    deadlines:async()=>({ok:false,reason:'SCHEDULE_TIME_BUDGET'}),
    autoUpdate:async({options})=>{autoOptions=options;return {};},
  }));
  assert.equal(autoOptions.skipDeadlines,false);
  assert.equal(out.result.deadlines_settled,false);
});

test('one read cache, one fetched set and the FINAL bookkeeping are shared by every lane',async()=>{
  const cache={once:()=>{},clear:()=>{}};
  let created=0;
  const seen=[];
  await runDailyAutoTick(baseDeps({
    createCache:()=>{created++;return cache;},
    exhibition:async({options})=>{
      seen.push(options);
      if(seen.length===1) options.fetched.add('2026-12-15_01_1');
      return {total:1,fetched:1};
    },
    autoUpdate:async({options})=>{seen.push(options);return {};},
  }));
  assert.equal(created,1);
  assert.equal(seen.length,3);
  assert.ok(seen.every((options)=>options.cache===cache));
  assert.ok(seen.every((options)=>options.fetched instanceof Set));
  assert.ok(seen.every((options)=>options.pendingFinal instanceof Set));
  assert.ok(seen.every((options)=>options.finalSaved instanceof Set));
  assert.equal(seen[1].fetched.has('2026-12-15_01_1'),true);
});

test('a FINAL that could not be saved is retried inside the same tick',async()=>{
  let retryArgs=null;
  const out=await runDailyAutoTick(baseDeps({
    exhibition:async({options})=>{
      options.pendingFinal.add('2026-12-15_01_1');
      return {total:1,fetched:1,urgent_finals:0};
    },
    retryFinals:async(args)=>{retryArgs=args;return {ok:true,saved:1,race_keys:['2026-12-15_01_1']};},
  }));
  assert.deepEqual(retryArgs.race_keys,['2026-12-15_01_1']);
  assert.ok(retryArgs.budgetMs>0&&retryArgs.budgetMs<=DAILY_TICK_BUDGET.finalRetryMs);
  assert.equal(out.result.final_retry_saved,1);
  assert.equal(out.result.unresolved_finals,0);
});

test('a still-unsaved FINAL is reported as unresolved, never as saved',async()=>{
  const out=await runDailyAutoTick(baseDeps({
    exhibition:async({options})=>{options.pendingFinal.add('k1');return {total:1};},
    retryFinals:async()=>({ok:false,saved:0,race_keys:[]}),
  }));
  assert.equal(out.result.final_retry_saved,0);
  assert.equal(out.result.unresolved_finals,1);
  assert.equal(out.pending_finals,1);
});

test('without a FINAL retry dependency the tick records the pending count instead of pretending',async()=>{
  const out=await runDailyAutoTick(baseDeps({
    exhibition:async({options})=>{options.pendingFinal.add('k1');return {total:1};},
    retryFinals:null,
  }));
  assert.equal(out.executed.find((row)=>row.lane==='final_retry').skipped,'NO_DEP');
  assert.equal(out.unresolved_finals,1);
});

test('a throwing lane does not stop the others (deadline work is not lost)',async()=>{
  const calls=[];
  const out=await runDailyAutoTick(baseDeps({
    exhibition:async()=>{calls.push('exhibition');throw new Error('OFFICIAL_DOWN');},
    autoUpdate:async()=>{calls.push('auto');return {steps:[]};},
    sleep:async()=>{calls.push('sleep');},
  }));
  assert.deepEqual(calls,['exhibition','sleep','exhibition','auto']);
  assert.equal(out.ok,false);
  assert.equal(out.executed.find((row)=>row.lane==='exhibition_immediate').error,'LANE_THREW');
});

test('autoUpdate receives only the budget left inside the total deadline',async()=>{
  const clock=fakeClock();
  let autoMs=null;
  await runDailyAutoTick(baseDeps({
    now:clock.now,
    exhibition:async()=>{clock.advance(40000);return {total:2};},
    sleep:async()=>{clock.advance(20000);},
    autoUpdate:async({timeBudgetMs})=>{autoMs=timeBudgetMs;return {};},
  }));
  assert.equal(autoMs,autoLaneBudget({usedMs:100000}));
  assert.ok(autoMs<=DAILY_TICK_BUDGET.autoMs);
  // 8+25+20+25+15+80=173秒。公式上限300秒に対して余裕がある。
  assert.ok(DAILY_TICK_BUDGET.totalMs<=180000);
});

test('an exhausted budget skips the maintenance lane instead of overrunning',async()=>{
  const clock=fakeClock();
  let autoCalled=false;
  const out=await runDailyAutoTick(baseDeps({
    now:clock.now,
    exhibition:async()=>{clock.advance(DAILY_TICK_BUDGET.totalMs);return {total:1};},
    sleep:async()=>{},
    autoUpdate:async()=>{autoCalled=true;return {};},
  }));
  assert.equal(autoCalled,false);
  assert.equal(out.result.auto_deferred,true);
  assert.equal(out.executed.find((row)=>row.lane==='auto').skipped,'TIME_BUDGET');
});

test('plan_only calls no service at all and returns the lane plan',async()=>{
  let called=false;
  const out=await runDailyAutoTick({
    planOnly:true,
    jstHour:12,
    deadlines:async()=>{called=true;return {};},
    exhibition:async()=>{called=true;return {};},
    autoUpdate:async()=>{called=true;return {};},
    sleep:async()=>{called=true;},
  });
  assert.equal(called,false);
  assert.equal(out.plan_only,true);
  assert.deepEqual(out.plan.lanes.map((row)=>row.lane),['deadlines','exhibition_immediate','exhibition_retry','final_retry','auto']);
  const night=await runDailyAutoTick({planOnly:true,jstHour:23,autoUpdate:async()=>{}});
  assert.deepEqual(night.plan.lanes.map((row)=>row.lane),['final_retry','auto']);
});

test('missing dependencies are rejected without running anything',async()=>{
  const out=await runDailyAutoTick({jstHour:12,exhibition:null,autoUpdate:null});
  assert.equal(out.ok,false);
  assert.equal(out.error,'INVALID_DEPS');
  // 展示レーンを動かさない時間帯は auto だけで足りる。
  const night=await runDailyAutoTick({jstHour:23,autoUpdate:async()=>({})});
  assert.equal(night.ok,true);
});

test('the candidate stays isolated and the current paths are unchanged',async()=>{
  for(const file of await readdir('base44/workflows')){
    const text=await readFile(`base44/workflows/${file}`,'utf8');
    assert.equal(text.includes('auto_tick'),false,`${file} must not use the candidate yet`);
    assert.equal(text.includes('v8VerifyResearch'),false,`${file} must not use the candidate yet`);
  }
  const entry=await readFile('base44/functions/runDailyAutoUpdate/entry.ts','utf8');
  assert.ok(entry.includes("case 'auto_tick':"));
  // 現行の既定経路は従来どおり(引数・順序・予算)。
  assert.ok(entry.includes('result = await autoUpdate(base44, today, tomorrow, TIME_BUDGET, logs, errors, warnings);'));
  assert.ok(entry.includes("case 'exhibition_watch':"));
  assert.ok(entry.includes('for (let pass = 0; pass < 2; pass++)'));
  assert.ok(entry.includes('{liveOnly:true,horizonMinutes:10}'));
  // 統合候補だけが締切先行・オッズ枠確保・未保存FINAL再試行を持つ。
  const candidate=await readFile('base44/shared/dailyAutoTick.js','utf8');
  assert.ok(candidate.includes('skipDeadlines: deadlinesSettled'));
  assert.ok(candidate.includes('oddsReserveMs: cfg.oddsReserveMs'));
  assert.ok(entry.includes('finalSaved:options.finalSaved,pendingFinal:options.pendingFinal'));
  // 候補側でJST日跨ぎ・中止判定・締切窓を再実装していない。
  const shared=await readFile('base44/shared/dailyAutoTick.js','utf8');
  for(const forbidden of ['jstDate','forecastCaptureOpen','cancel','deadline -']){
    assert.equal(shared.includes(forbidden),false,`candidate must not reimplement ${forbidden}`);
  }
});