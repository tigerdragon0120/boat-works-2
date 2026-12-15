// CANDIDATE B checks (credit reduction stage 5): one tick instead of two.
// 依存を注入した模擬のみ。実エンティティへの書込・ネットワーク・ワークフロー変更はしない。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {runDailyAutoTick,autoLaneBudget,exhibitionWatchEnabled,DAILY_TICK_BUDGET,EXHIBITION_WATCH_HOURS,ODDS_LANE_START_WORST_MS} from '../base44/shared/dailyAutoTick.js';
import {currentOddsSlot,ODDS_SLOTS} from '../base44/shared/v8OddsCollection.js';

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
  // 8+25+18+20+25+15+80=191秒。公式上限300秒に対して余裕がある。
  assert.ok(DAILY_TICK_BUDGET.totalMs<=200000);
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
  assert.deepEqual(out.plan.lanes.map((row)=>row.lane),['deadlines','exhibition_immediate','odds','exhibition_retry','final_retry','auto']);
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
  assert.ok(candidate.includes('oddsReserveMs: oddsSettled ? 0 : cfg.oddsReserveMs'));
  // オッズは20秒待機の前に独立して取得する。
  assert.ok(candidate.includes("lane: 'odds'"));
  assert.ok(entry.includes('finalSaved:options.finalSaved,pendingFinal:options.pendingFinal'));
  // 候補側でJST日跨ぎ・中止判定・締切窓を再実装していない。
  const shared=await readFile('base44/shared/dailyAutoTick.js','utf8');
  for(const forbidden of ['jstDate','forecastCaptureOpen','cancel','deadline -']){
    assert.equal(shared.includes(forbidden),false,`candidate must not reimplement ${forbidden}`);
  }
});

// --- 締切前オッズの前倒しと、既存statusへ引き継ぐ項目の検証 ---
test('オッズは20秒待機の前に取得し、取得数値とcollection_qualityを結果へ引き継ぐ',async()=>{
  const calls=[];
  const quality={run:{attempts:3},races:5};
  const out=await runDailyAutoTick(baseDeps({
    deadlines:async()=>{calls.push(['deadlines']);return {ok:true,checked:12,deadline_updated:1,disruption_updated:0};},
    exhibition:async()=>{calls.push(['exhibition']);return {total:2};},
    odds:async({budgetMs})=>{calls.push(['odds',budgetMs]);
      return {saved:3,reused:1,incomplete:0,http_requests:3,request_attempts:3,snapshot_writes:3,ready_keys:['k1'],collection_quality:quality};},
    sleep:async()=>{calls.push(['sleep']);},
    autoUpdate:async({options})=>{calls.push(['auto',options]);return {steps:['live_odds: 統合tickで取得済み 3R']};},
    retryFinals:null,
  }));
  // 待機(20秒)より前にオッズが走る。取得期限が待機で遅れない。
  assert.deepEqual(calls.map((row)=>row[0]),['deadlines','exhibition','odds','sleep','exhibition','auto']);
  assert.equal(calls[2][1],DAILY_TICK_BUDGET.oddsMs);
  const autoOptions=calls.find((row)=>row[0]==='auto')[1];
  // 取得済みのオッズをauto側で繰り返さず、その枠を展示へ回す。
  assert.equal(autoOptions.skipOdds,true);
  assert.equal(autoOptions.oddsReserveMs,0);
  assert.deepEqual(autoOptions.oddsSummary.ready_keys,['k1']);
  // 既存statusが読む項目(job_summary)へそのまま引き継ぐ。
  assert.equal(out.result.collection_quality,quality);
  assert.equal(out.result.http_requests,3);
  assert.equal(out.result.request_attempts,3);
  assert.equal(out.result.snapshot_writes,3);
  assert.equal(out.result.lanes.find((row)=>row.lane==='odds').status,'SUCCESS');
  assert.equal(out.result.lane_status.odds,'SUCCESS');
  assert.equal(out.result.deadlines.deadline_updated,1);
  assert.ok(out.result.elapsed_ms>=0);
});

test('オッズが失敗・保留のときは成功に見せず、auto側の取得枠を残す',async()=>{
  let autoOptions=null;
  const out=await runDailyAutoTick(baseDeps({
    deadlines:async()=>({ok:false,reason:'SCHEDULE_TIME_BUDGET'}),
    odds:async()=>({saved:0,ready_keys:[],deferred:true,partial:true,reason:'ODDS_COLLECTION_LEASE_UNAVAILABLE'}),
    autoUpdate:async({options})=>{autoOptions=options;return {ok:true,steps:[]};},
    retryFinals:null,
  }));
  const lanes=Object.fromEntries(out.executed.map((row)=>[row.lane,row]));
  assert.equal(lanes.deadlines.status,'PARTIAL');
  assert.equal(lanes.deadlines.ok,false);
  assert.equal(lanes.odds.status,'DEFERRED');
  assert.equal(lanes.odds.ok,false);
  assert.equal(out.result.lanes_deferred,1);
  assert.equal(out.result.deferred,true);
  assert.equal(out.result.partial,true);
  assert.equal(out.result.deadlines.ok,false);
  assert.equal(out.result.deadlines.reason,'SCHEDULE_TIME_BUDGET');
  // 取得できていないので、auto側の従来動作(枠を確保して取得)へ戻す。
  assert.equal(autoOptions.skipOdds,false);
  assert.equal(autoOptions.oddsReserveMs,DAILY_TICK_BUDGET.oddsReserveMs);
});

test('final_retry は確認できたレースだけを解決し、不明は未解決に残す',async()=>{
  const out=await runDailyAutoTick(baseDeps({
    exhibition:async({options})=>{options.pendingFinal.add('k1');options.pendingFinal.add('k2');return {total:1};},
    retryFinals:async()=>({ok:true,saved:2,race_keys:['k1'],confirmed:1,unresolved:1}),
  }));
  // 生成側の件数(2)ではなく、確認できた1件だけを解決として数える。
  assert.equal(out.result.final_retry_saved,2);
  assert.equal(out.result.final_retry_confirmed,1);
  assert.equal(out.result.unresolved_finals,1);
  assert.equal(out.result.final_retry_unresolved,1);
  assert.equal(out.result.lanes.find((row)=>row.lane==='final_retry').confirmed,1);
});

test('オッズ取得は待機の前に始まり、EARLY/T10/LATEの窓を待機で外さない',async()=>{
  const deadline=Date.parse('2026-12-16T09:00:00Z');
  const race={race_key:'2026-12-16_01_1',deadline:new Date(deadline).toISOString(),status:'before'};
  // 窓が開いた直後・閉じる直前に実行が来ても、オッズ開始までの最大経過(締切確認+展示1回目)で
  // 取得不能(null)にならない。窓は重なる(EARLYとT10は11〜10分)ため、窓名ではなく取得可否で見る。
  for(const slot of ODDS_SLOTS){
    const atOpen=deadline-slot.open_ms+1000;
    assert.notEqual(currentOddsSlot(race,atOpen).slot,null,`${slot.name} open edge`);
    assert.notEqual(currentOddsSlot(race,atOpen+ODDS_LANE_START_WORST_MS).slot,null,`${slot.name} open edge + lane start`);
  }
  // EARLY/T10は閉じる直前でも、レーン開始後は次の窓で取得できる。
  for(const slot of ODDS_SLOTS.slice(0,2)){
    const beforeClose=deadline-slot.close_ms-1000;
    assert.equal(currentOddsSlot(race,beforeClose).slot,slot.name);
    assert.notEqual(currentOddsSlot(race,beforeClose+ODDS_LANE_START_WORST_MS).slot,null,`${slot.name} close edge`);
  }
  // 締切直前のレース: 待機(20秒)+2回目+FINAL再試行の後ろ(93秒後)では取得期限を過ぎる。
  const lastChance=deadline-110000;
  assert.equal(currentOddsSlot(race,lastChance).slot,'LATE');
  assert.equal(currentOddsSlot(race,lastChance+93000).slot,null);
  assert.equal(currentOddsSlot(race,lastChance+ODDS_LANE_START_WORST_MS).slot,'LATE');
  // オッズ開始位置は締切確認と展示1回目の上限だけで決まる。
  assert.equal(ODDS_LANE_START_WORST_MS,DAILY_TICK_BUDGET.deadlinesMs+DAILY_TICK_BUDGET.immediateMs);
});

// --- collectLiveOddsObservations の実戻り値(件数)での判定 ---
test('オッズが件数で失敗・不完全を返したら成功にせず、auto側の残件再取得へ戻す',async()=>{
  let autoOptions=null;
  const lane1={saved:2,reused:0,incomplete:1,failed:1,deferred:0,http_requests:4,request_attempts:4,
    snapshot_writes:2,ready_keys:['k1'],collection_quality:{stage:'LANE1'}};
  const lane2={saved:1,reused:1,incomplete:0,failed:0,deferred:0,http_requests:2,request_attempts:2,
    snapshot_writes:1,ready_keys:['k2'],collection_quality:{stage:'LANE2'}};
  const out=await runDailyAutoTick(baseDeps({
    odds:async()=>lane1,
    autoUpdate:async({options})=>{autoOptions=options;return {ok:true,odds_summary:lane2,steps:[]};},
    retryFinals:null,
  }));
  const lane=out.executed.find((row)=>row.lane==='odds');
  assert.equal(lane.status,'PARTIAL');
  assert.equal(lane.ok,false);
  assert.equal(out.result.lane_status.odds,'PARTIAL');
  assert.equal(out.result.lanes_partial,1);
  assert.equal(out.result.ok,false);
  // 残件再取得のため、auto側のオッズ取得枠と実行を残す。
  assert.equal(autoOptions.skipOdds,false);
  assert.equal(autoOptions.oddsReserveMs,DAILY_TICK_BUDGET.oddsReserveMs);
  // 実取得数は両レーンを合算し、残件は最後の件数、品質は最後のレーンを採用する。
  assert.equal(out.result.odds.saved,3);
  assert.equal(out.result.odds.reused,1);
  assert.equal(out.result.odds.http_requests,6);
  assert.equal(out.result.odds.request_attempts,6);
  assert.equal(out.result.odds.snapshot_writes,3);
  assert.equal(out.result.odds.incomplete,1);
  assert.equal(out.result.odds.failed,1);
  assert.equal(out.result.odds.lanes,2);
  assert.deepEqual(out.result.odds.ready_keys,['k1','k2']);
  assert.deepEqual(out.result.collection_quality,{stage:'LANE2'});
  assert.equal(out.result.http_requests,6);
});

test('オッズの0件は未取得(null)と区別し、取得していない時間帯はnullのまま返す',async()=>{
  const zero={saved:0,reused:0,incomplete:0,failed:0,deferred:0,http_requests:0,request_attempts:0,
    snapshot_writes:0,ready_keys:[],collection_quality:{stage:'ZERO'}};
  const out=await runDailyAutoTick(baseDeps({
    odds:async()=>zero,
    autoUpdate:async()=>({ok:true,steps:[]}),
    retryFinals:null,
  }));
  assert.equal(out.executed.find((row)=>row.lane==='odds').status,'SUCCESS');
  assert.equal(out.result.odds.saved,0);
  assert.equal(out.result.odds.lanes,1);
  assert.deepEqual(out.result.collection_quality,{stage:'ZERO'});
  assert.equal(out.result.ok,true);
  // 23時はオッズのレーンを動かさない。0件と混同せずnullで返す。
  const night=await runDailyAutoTick(baseDeps({jstHour:23,autoUpdate:async()=>({ok:true}),retryFinals:null}));
  assert.equal(night.result.odds,null);
  assert.equal(night.result.http_requests,null);
  assert.equal(night.result.collection_quality,null);
});

test('未解決FINALとautoの時間切れはresult.okへ反映する',async()=>{
  const clock=fakeClock();
  const exhausted=await runDailyAutoTick(baseDeps({
    now:clock.now,
    exhibition:async()=>{clock.advance(DAILY_TICK_BUDGET.totalMs);return {total:1};},
    sleep:async()=>{},autoUpdate:async()=>({}),
  }));
  assert.equal(exhausted.result.auto_deferred,true);
  assert.equal(exhausted.result.ok,false);
  const unresolved=await runDailyAutoTick(baseDeps({
    exhibition:async({options})=>{options.pendingFinal.add('k1');return {total:1};},
    retryFinals:async()=>({ok:false,saved:0,race_keys:[]}),
  }));
  assert.equal(unresolved.result.unresolved_finals,1);
  assert.equal(unresolved.result.ok,false);
  // 解決できたレースだけなら成功のまま。
  const solved=await runDailyAutoTick(baseDeps({
    exhibition:async({options})=>{options.pendingFinal.add('k1');return {total:1};},
    retryFinals:async()=>({ok:true,saved:1,race_keys:['k1'],confirmed:1,unresolved:0}),
  }));
  assert.equal(solved.result.unresolved_finals,0);
  assert.equal(solved.result.ok,true);
});