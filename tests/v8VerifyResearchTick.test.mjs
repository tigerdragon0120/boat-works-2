// CANDIDATE C checks (credit reduction stage 4): same-day verification first, research
// only for past dates, and a research failure never takes the same-day verification down.
// Dependency-injected only: no entity writes, no network, no workflow change.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {runVerifyResearchTick,VERIFY_RESEARCH_BUDGET} from '../base44/shared/v8VerifyResearchTick.js';

const fakeClock=(start=1_000_000)=>{let t=start;return {now:()=>t,advance:(ms)=>{t+=ms;}};};

test('plan_only calls neither service nor the queue read',async()=>{
  let called=false;
  const out=await runVerifyResearchTick({
    mode:'plan_only',
    verify:async()=>{called=true;return {};},
    research:async()=>{called=true;return {};},
    pickPastDate:async()=>{called=true;return '2026-12-14';},
  });
  assert.equal(called,false);
  assert.equal(out.plan_only,true);
  assert.deepEqual(out.plan.lanes.map((row)=>row.lane),['verify_same_day','research_past']);
});

test('dry_run reads the queue but writes nothing',async()=>{
  let verifyCalled=false,researchCalled=false;
  const out=await runVerifyResearchTick({
    mode:'dry_run',
    raceDate:'2026-12-15',
    verify:async()=>{verifyCalled=true;return {};},
    research:async()=>{researchCalled=true;return {};},
    pickPastDate:async()=>'2026-12-13',
  });
  assert.equal(verifyCalled,false);
  assert.equal(researchCalled,false);
  assert.equal(out.dry_run,true);
  assert.equal(out.would_execute[1].race_date,'2026-12-13');
});

test('execute runs the same-day verification before the past-date research',async()=>{
  const order=[];
  const args={};
  const out=await runVerifyResearchTick({
    mode:'execute',
    raceDate:'2026-12-15',
    verify:async(a)=>{order.push('verify');args.verify=a;return {ok:true,created:3};},
    research:async(a)=>{order.push('research');args.research=a;return {ok:true,status:'PARTIAL'};},
    pickPastDate:async()=>'2026-12-14',
  });
  assert.deepEqual(order,['verify','research']);
  assert.equal(args.verify.race_date,'2026-12-15');
  assert.equal(args.verify.budgetMs,VERIFY_RESEARCH_BUDGET.verifyMs);
  // 研究は過去日だけを受け取る(当日のLIVE検証には触れない)。
  assert.equal(args.research.race_date,'2026-12-14');
  assert.equal(args.research.budgetMs,VERIFY_RESEARCH_BUDGET.researchMs);
  assert.equal(out.ok,true);
  assert.equal(out.verification.created,3);
});

test('a research exception never changes the same-day verification result',async()=>{
  const out=await runVerifyResearchTick({
    mode:'execute',
    raceDate:'2026-12-15',
    verify:async()=>({ok:true,created:5}),
    research:async()=>{throw new Error('RESEARCH_BOOM');},
    pickPastDate:async()=>'2026-12-14',
  });
  assert.equal(out.ok,true);
  assert.equal(out.verification_ok,true);
  assert.equal(out.verification.created,5);
  assert.equal(out.research_ok,false);
  assert.equal(out.executed.find((row)=>row.lane==='research_past').error,'RESEARCH_THREW');
});

test('a failed verification skips research and reports the failure',async()=>{
  let researchCalled=false;
  const out=await runVerifyResearchTick({
    mode:'execute',
    verify:async()=>{throw new Error('VERIFY_BOOM');},
    research:async()=>{researchCalled=true;return {};},
    pickPastDate:async()=>'2026-12-14',
  });
  assert.equal(researchCalled,false);
  assert.equal(out.ok,false);
  assert.equal(out.executed.find((row)=>row.lane==='research_past').skipped,'VERIFY_FAILED');
});

test('a locked verification still lets research run (no wasted tick)',async()=>{
  let researchCalled=false;
  const out=await runVerifyResearchTick({
    mode:'execute',
    verify:async()=>({ok:true,skipped:'locked'}),
    research:async()=>{researchCalled=true;return {ok:true};},
    pickPastDate:async()=>'2026-12-14',
  });
  assert.equal(researchCalled,true);
  assert.equal(out.ok,true);
});

test('no pending past date skips research without touching the verification result',async()=>{
  const out=await runVerifyResearchTick({
    mode:'execute',
    verify:async()=>({ok:true,created:1}),
    research:async()=>{throw new Error('SHOULD_NOT_RUN');},
    pickPastDate:async()=>null,
  });
  assert.equal(out.ok,true);
  assert.equal(out.research,null);
  assert.equal(out.executed.find((row)=>row.lane==='research_past').skipped,'NO_PENDING_PAST_DATE');
});

test('an exhausted budget defers research to the next tick',async()=>{
  const clock=fakeClock();
  let researchCalled=false;
  const out=await runVerifyResearchTick({
    mode:'execute',
    now:clock.now,
    verify:async()=>{clock.advance(VERIFY_RESEARCH_BUDGET.totalMs);return {ok:true};},
    research:async()=>{researchCalled=true;return {};},
    pickPastDate:async()=>'2026-12-14',
  });
  assert.equal(researchCalled,false);
  assert.equal(out.executed.find((row)=>row.lane==='research_past').skipped,'TIME_BUDGET');
  // 80+90+余裕=185秒。公式上限300秒内。
  assert.ok(VERIFY_RESEARCH_BUDGET.totalMs<=200000);
});

test('invalid modes and dependencies are rejected',async()=>{
  const bad=await runVerifyResearchTick({mode:'write_everything'});
  assert.equal(bad.ok,false);
  assert.equal(bad.error,'INVALID_MODE');
  const deps=await runVerifyResearchTick({mode:'execute'});
  assert.equal(deps.error,'INVALID_DEPS');
});

test('the candidate reuses the existing services and stays unwired',async()=>{
  for(const file of await readdir('base44/workflows')){
    const text=await readFile(`base44/workflows/${file}`,'utf8');
    assert.equal(text.includes('v8VerifyResearch'),false,`${file} must not use the candidate yet`);
  }
  const entry=await readFile('base44/functions/v8VerifyResearch/entry.ts','utf8');
  assert.ok(entry.includes('runV8VerificationService'));
  assert.ok(entry.includes('runV8CompleteRaceResearch'));
  // 当日を研究レーンへ渡さない(REPLAY・過去補完の分離)。
  assert.ok(entry.includes("row.race_date<today"));
  // 研究本体は共有モジュールにあり、既存関数も同じものを使う(二重保守なし)。
  const shared=await readFile('base44/shared/v8CompleteRaceResearch.js','utf8');
  assert.ok(shared.includes('export async function runV8CompleteRaceResearch'));
  const legacy=await readFile('base44/functions/v8CompleteRaceResearch/entry.ts','utf8');
  assert.ok(legacy.includes("from '../../shared/v8CompleteRaceResearch.js'"));
  assert.equal(legacy.includes('recoverRaceResearchInputs'),false);
});