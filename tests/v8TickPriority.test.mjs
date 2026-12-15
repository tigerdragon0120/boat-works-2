// CANDIDATE checks for the single-tick priority planner (credit reduction stage 3, B).
// Pure planning: no writes, no network, no workflow change.
import test from 'node:test';
import assert from 'node:assert/strict';
import {planSingleTick,tickItemKey,NEAR_DEADLINE_MS} from '../base44/shared/v8TickPriority.js';

const NOW=Date.parse('2026-12-15T05:00:00Z'); // JST 14:00
const mins=(n)=>new Date(NOW+n*60000).toISOString();
const race=(over={})=>({race_key:'2026-12-15_01_01',venue_code:'01',race_number:1,deadline:mins(30),status:'scheduled',exhibition_ready:false,...over});

test('deadline-near exhibition/odds run before normal collection',()=>{
  const plan=planSingleTick({now:NOW,races:[
    race({race_key:'2026-12-15_01_01',deadline:mins(5),exhibition_ready:false}),
    race({race_key:'2026-12-15_01_02',deadline:mins(300),program_ready:false,weather_ready:false,next_day_program_ready:false}),
  ],budgetMs:60000});
  const stages=plan.executed.map((row)=>row.stage);
  assert.equal(stages[0],'EXHIBITION');
  assert.equal(stages[1],'ODDS');
  assert.ok(stages.indexOf('PROGRAM')>stages.indexOf('ODDS'));
  assert.equal(plan.lanes.CRITICAL,2);
});

test('FINAL capture is the first priority when the save window is open',()=>{
  const plan=planSingleTick({now:NOW,races:[race({deadline:mins(5),exhibition_ready:true})],budgetMs:60000});
  assert.equal(plan.executed[0].stage,'FINAL_CAPTURE');
  assert.equal(plan.executed[0].priority,0);
  assert.ok(plan.executed[0].key.includes('|STORED_INPUTS|FINAL_CAPTURE|final'));
});

test('a saved FINAL and a captured exhibition are not requested again (idempotent keys)',()=>{
  const plan=planSingleTick({now:NOW,races:[
    race({race_key:'2026-12-15_01_01',deadline:mins(5),exhibition_ready:true}),
    race({race_key:'2026-12-15_01_02',deadline:mins(5),exhibition_ready:true}),
  ],saved:{final:['2026-12-15_01_01']},budgetMs:60000});
  const finalItems=plan.executed.filter((row)=>row.stage==='FINAL_CAPTURE').map((row)=>row.race_key);
  assert.deepEqual(finalItems,['2026-12-15_01_02']);
  assert.equal(plan.executed.filter((row)=>row.stage==='EXHIBITION').length,0);
});

test('the same race listed twice does not duplicate work',()=>{
  const one=race({race_key:'2026-12-15_01_03',deadline:mins(5)});
  const plan=planSingleTick({now:NOW,races:[one,{...one}],budgetMs:60000});
  const keys=plan.executed.map((row)=>row.key);
  assert.equal(new Set(keys).size,keys.length);
});

test('cancelled races are excluded, not counted as missing',()=>{
  const plan=planSingleTick({now:NOW,races:[race({status:'cancelled',deadline:mins(5)})],budgetMs:60000});
  assert.equal(plan.executed.length,0);
  assert.deepEqual(plan.skipped_cancelled,[{race_key:'2026-12-15_01_01',reason:'CANCELLED'}]);
});

test('a blocked provider is recorded with a retry time, not treated as missing',()=>{
  const plan=planSingleTick({now:NOW,races:[race({deadline:mins(5)})],budgetMs:60000,
    providers:{BOATCAST:{blocked_until:new Date(NOW+120000).toISOString()}}});
  assert.equal(plan.executed.length,0);
  assert.equal(plan.blocked.length,2);
  assert.ok(plan.blocked.every((row)=>row.reason==='PROVIDER_BLOCKED'&&row.retry_after));
});

test('a short budget defers normal collection first and keeps saved work',()=>{
  const plan=planSingleTick({now:NOW,races:[
    race({race_key:'2026-12-15_01_01',deadline:mins(5)}),
    race({race_key:'2026-12-15_01_02',deadline:mins(300),program_ready:false,weather_ready:false}),
  ],queue:[{key:'2026-12-14_02_05|BOATRACE|RESULT|result',stage:'RESULT'}],budgetMs:5000});
  assert.equal(plan.executed[0].stage,'EXHIBITION');
  assert.ok(plan.deferred.every((row)=>row.deferred_reason==='TIME_BUDGET'));
  assert.ok(plan.deferred.some((row)=>row.stage==='ODDS'));
  assert.ok(plan.deferred.some((row)=>row.lane==='BACKGROUND'));
  // 未完の持ち越しは捨てない
  assert.equal(plan.carry_over.length,1);
});

test('the next-day program keeps its reserve late in the day',()=>{
  const evening=Date.parse('2026-12-15T12:30:00Z'); // JST 21:30
  const plan=planSingleTick({now:evening,races:[
    race({race_key:'2026-12-15_01_01',deadline:new Date(evening+300*60000).toISOString(),program_ready:false,next_day_program_ready:false}),
  ],budgetMs:5000,nextDayReserveMs:6000});
  assert.equal(plan.budget.next_day_reserve_ms,6000);
  assert.equal(plan.budget.background_budget_ms,0);
  assert.ok(plan.executed.some((row)=>row.stage==='NEXT_DAY'));
  assert.ok(plan.deferred.some((row)=>row.stage==='PROGRAM'));
});

test('a finished result does not consume the pre-deadline lane',()=>{
  const plan=planSingleTick({now:NOW,races:[race({deadline:mins(-30),result_finished:true})],budgetMs:60000});
  const result=plan.executed.find((row)=>row.stage==='RESULT');
  assert.equal(result.lane,'NEAR');
  assert.equal(plan.lanes.CRITICAL,0);
});

test('no work is invented when readiness is unknown',()=>{
  const plan=planSingleTick({now:NOW,races:[race({deadline:mins(300)})],budgetMs:60000});
  const stages=plan.executed.map((row)=>row.stage);
  assert.equal(stages.includes('PROGRAM'),false);
  assert.equal(stages.includes('WEATHER'),false);
  assert.equal(stages.includes('NEXT_DAY'),false);
});

test('keys encode race, source, stage and collection window',()=>{
  assert.equal(tickItemKey({race_key:'a',source:'BOATCAST',stage:'ODDS',window:'2026-12-15T05:30'}),'a|BOATCAST|ODDS|2026-12-15T05:30');
  assert.equal(tickItemKey({race_key:'a',source:'BOATCAST',stage:'ODDS'}),null);
  assert.equal(NEAR_DEADLINE_MS,600000);
});