// CANDIDATE C checks (credit reduction stage 5): verification first, research second,
// with the existing default scopes (3-day verification / research queue including today).
// 依存を注入した模擬のみ。実エンティティへの書込・ネットワーク・ワークフロー変更はしない。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {runVerifyResearchTick,verifyResearchSummary,persistVerifyResearchStatus,VERIFY_RESEARCH_STATUS_NAME,VERIFY_RESEARCH_BUDGET} from '../base44/shared/v8VerifyResearchTick.js';

const fakeClock=(start=1_000_000)=>{let t=start;return {now:()=>t,advance:(ms)=>{t+=ms;}};};

test('plan_only calls neither service and returns the default scopes',async()=>{
  let called=false;
  const out=await runVerifyResearchTick({
    mode:'plan_only',
    verify:async()=>{called=true;return {};},
    research:async()=>{called=true;return {};},
  });
  assert.equal(called,false);
  assert.equal(out.plan_only,true);
  assert.deepEqual(out.plan.lanes.map((row)=>row.lane),['verify','research']);
  assert.equal(out.plan.lanes[0].scope,'DEFAULT_3_DAY');
  assert.equal(out.plan.lanes[1].scope,'DEFAULT_QUEUE');
});

test('dry_run performs no read and forces no date',async()=>{
  let called=false;
  const out=await runVerifyResearchTick({
    mode:'dry_run',
    verify:async()=>{called=true;return {};},
    research:async()=>{called=true;return {};},
  });
  assert.equal(called,false);
  assert.equal(out.dry_run,true);
  assert.equal(out.would_execute[0].race_date,null);
  assert.equal(out.would_execute[1].race_date,null);
});

test('execute runs verification before research and forces no race_date',async()=>{
  const order=[];
  const args={};
  const out=await runVerifyResearchTick({
    mode:'execute',
    verify:async(a)=>{order.push('verify');args.verify=a;return {ok:true,created:3,dates:['2026-12-15','2026-12-14','2026-12-13']};},
    research:async(a)=>{order.push('research');args.research=a;return {ok:true,status:'PARTIAL',date:'2026-12-15',pending:[{race_key:'a'}]};},
  });
  assert.deepEqual(order,['verify','research']);
  // 対象日はサービス側の既定に任せる(当日・前日・前々日 / 当日を含む研究キュー)。
  assert.equal('race_date' in args.verify,false);
  assert.equal('race_date' in args.research,false);
  assert.ok(Number.isFinite(args.verify.deadline_ms));
  assert.ok(Number.isFinite(args.research.deadline_ms));
  assert.equal(out.ok,true);
  assert.equal(out.verification.created,3);
  assert.deepEqual(out.remaining.verification_dates,['2026-12-15','2026-12-14','2026-12-13']);
  assert.equal(out.remaining.research_pending,1);
  assert.equal(out.remaining.research_date,'2026-12-15');
});

test('the services receive an absolute deadline, not just a fixed budget',async()=>{
  const clock=fakeClock();
  const deadlines={};
  await runVerifyResearchTick({
    mode:'execute',
    now:clock.now,
    verify:async(a)=>{deadlines.verify=a.deadline_ms;clock.advance(30000);return {ok:true};},
    research:async(a)=>{deadlines.research=a.deadline_ms;return {ok:true};},
  });
  const started=1_000_000;
  assert.equal(deadlines.verify,started+VERIFY_RESEARCH_BUDGET.verifyMs);
  // 研究の締切は「残り時間」と「研究の上限」の早い方。総予算を超えない。
  assert.ok(deadlines.research<=started+VERIFY_RESEARCH_BUDGET.totalMs);
  assert.ok(deadlines.research<=started+30000+VERIFY_RESEARCH_BUDGET.researchMs);
  assert.ok(VERIFY_RESEARCH_BUDGET.totalMs<=200000);
});

test('a research exception never changes the verification result',async()=>{
  const out=await runVerifyResearchTick({
    mode:'execute',
    verify:async()=>({ok:true,created:5}),
    research:async()=>{throw new Error('RESEARCH_BOOM');},
  });
  assert.equal(out.ok,true);
  assert.equal(out.verification_ok,true);
  assert.equal(out.verification.created,5);
  assert.equal(out.research_ok,false);
  assert.equal(out.executed.find((row)=>row.lane==='research').error,'RESEARCH_THREW');
});

test('an ordinary verification failure does not starve independent research',async()=>{
  let researchCalled=false;
  const out=await runVerifyResearchTick({
    mode:'execute',
    verify:async()=>{throw new Error('VERIFY_BOOM');},
    research:async()=>{researchCalled=true;return {ok:true};},
  });
  assert.equal(researchCalled,true);
  assert.equal(out.ok,false);
  assert.equal(out.verification_ok,false);
  assert.equal(out.research_ok,true);
  assert.equal(out.research_deferred,false);
});

test('rate-limited verification defers research without an extra retry',async()=>{
  for (const verify of [
    async()=>{throw Object.assign(new Error('request rejected'),{status:429});},
    async()=>({ok:false,reasons:{SAVE_RATE_LIMIT:1}}),
    async()=>({ok:true,recovery:[{failures:[{source_http_status:429}]}]}),
    async()=>({ok:false,identity_read_failures:['INCOMPLETE_READ HTTP 429']}),
  ]) {
    let called=false;
    const out=await runVerifyResearchTick({mode:'execute',verify,research:async()=>{called=true;return {ok:true};}});
    assert.equal(called,false);
    assert.equal(out.verification_rate_limited,true);
    assert.equal(out.research_deferred,true);
    assert.equal(out.executed.find(row=>row.lane==='research').skipped,'RATE_LIMITED');
  }
});

test('a locked verification still lets research run (no wasted tick)',async()=>{
  let researchCalled=false;
  const out=await runVerifyResearchTick({
    mode:'execute',
    verify:async()=>({ok:true,skipped:'locked'}),
    research:async()=>{researchCalled=true;return {ok:true};},
  });
  assert.equal(researchCalled,true);
  assert.equal(out.ok,true);
});

test('an exhausted budget defers research without touching the verification result',async()=>{
  const clock=fakeClock();
  let researchCalled=false;
  const out=await runVerifyResearchTick({
    mode:'execute',
    now:clock.now,
    verify:async()=>{clock.advance(VERIFY_RESEARCH_BUDGET.totalMs);return {ok:true,created:2};},
    research:async()=>{researchCalled=true;return {};},
  });
  assert.equal(researchCalled,false);
  assert.equal(out.ok,true);
  assert.equal(out.verification.created,2);
  assert.equal(out.research_deferred,true);
  assert.equal(out.executed.find((row)=>row.lane==='research').skipped,'TIME_BUDGET');
});

test('invalid modes and dependencies are rejected',async()=>{
  const bad=await runVerifyResearchTick({mode:'write_everything'});
  assert.equal(bad.ok,false);
  assert.equal(bad.error,'INVALID_MODE');
  const deps=await runVerifyResearchTick({mode:'execute'});
  assert.equal(deps.error,'INVALID_DEPS');
});

test('the consolidated scheduler reuses the existing services and keeps their defaults',async()=>{
  for(const file of await readdir('base44/workflows')){
    const text=await readFile(`base44/workflows/${file}`,'utf8');
    if(text.includes('v8VerifyResearch')) {
      assert.equal(file,'V8 Forecast Verification.jsonc');
      const workflow=JSON.parse(text);
      assert.equal(workflow.definition.do.length,1);
      const task=Object.values(workflow.definition.do[0])[0];
      assert.equal(task.with.function_name,'v8VerifyResearch');
      assert.equal(task.with.args.mode,'execute');
      assert.equal(task.with.args.capture_pattern,true);
      assert.equal(workflow.trigger.config.cron_expression,'1,21,41 * * * *');
    }
  }
  const entry=await readFile('base44/functions/v8VerifyResearch/entry.ts','utf8');
  assert.ok(entry.includes('runV8VerificationService(client,{deadline_ms:args?.deadline_ms})'));
  assert.ok(entry.includes('runV8CompleteRaceResearch(client,{deadline_ms:args?.deadline_ms})'));
  // 過去日だけを選ぶ独自ロジックを持たない(当日・未登録日も既存サービスが処理する)。
  assert.equal(entry.includes('pickPastDate'),false);
  assert.equal(entry.includes('row.race_date<today'),false);
  assert.equal(entry.includes('race_date:args'),false);

  // 既存サービスの既定対象範囲は変わらない。
  const verification=await readFile('base44/shared/v8VerificationService.js','utf8');
  assert.ok(verification.includes('const dates=requested?[requested]:[today,jstDate(-1),jstDate(-2)];'));
  assert.ok(verification.includes('options.deadline_ms'));
  assert.ok(verification.includes("'V8_BUY_VERIFICATION_CYCLE'"));
  const research=await readFile('base44/shared/v8CompleteRaceResearch.js','utf8');
  assert.ok(research.includes('options.deadline_ms'));
  assert.ok(research.includes('researchBootstrapDates(recentRaces,queue,today,requested)'));
  assert.ok(research.includes('resolveResearchQueue(queue)'));
  assert.ok(research.includes('selectResearchDay(resolved.rows,today,requested)'));
  // 研究本体は共有モジュールにあり、既存関数も同じものを使う(二重保守なし)。
  assert.ok(research.includes('export async function runV8CompleteRaceResearch'));
  const legacy=await readFile('base44/functions/v8CompleteRaceResearch/entry.ts','utf8');
  assert.ok(legacy.includes("from '../../shared/v8CompleteRaceResearch.js'"));
  assert.equal(legacy.includes('recoverRaceResearchInputs'),false);
});

// --- 実行サマリ(ログ用) ---
test('実行サマリは日付・真偽・件数・理由・所要時間だけを持つ',async()=>{
  const summary=verifyResearchSummary({
    verification:{dates:['2026-12-16','2026-12-15','2026-12-14'],error:null},
    verification_ok:true,
    research:{ok:false,date:'2026-11-26',pending:[{race_key:'2026-11-26_01_1'},{race_key:'2026-11-26_01_2'}],
      error:'INCOMPLETE_READ:retry_budget_exhausted'},
    research_ok:false,duration_ms:24181,
  });
  assert.deepEqual(summary.dates,['2026-12-16','2026-12-15','2026-12-14']);
  assert.equal(summary.verification_ok,true);
  assert.equal(summary.research_ok,false);
  assert.equal(summary.date,'2026-11-26');
  assert.equal(summary.pending,2);
  assert.equal(summary.reason,'INCOMPLETE_READ:retry_budget_exhausted');
  assert.equal(summary.duration_ms,24181);
  // 個人情報・認証・巨大データを載せない(キーは固定)。
  assert.deepEqual(Object.keys(summary).sort(),
    ['date','dates','defer_reason','duration_ms','pending','reason','research_deferred','research_ok','tick','verification_ok','verification_rate_limited']);
  // 保留(deferred)はfalseではなくnullとして区別する。
  const deferred=verifyResearchSummary({verification:{dates:['2026-12-16']},verification_ok:true,
    research:null,research_ok:null,duration_ms:5});
  assert.equal(deferred.research_ok,null);
  assert.equal(deferred.date,null);
  assert.equal(deferred.pending,null);
  assert.equal(deferred.reason,null);
  // 関数側がサマリを1行で出し、plan_only/dry_runでは出さない。
  const entry=await readFile('base44/functions/v8VerifyResearch/entry.ts','utf8');
  assert.ok(entry.includes("console.info('[VERIFY_RESEARCH_TICK]',JSON.stringify(verifyResearchSummary(out)))"));
  assert.ok(entry.includes("if(mode==='execute')"));
});

test('integrated execution maintains only one named admin receipt, never rewrites other job statuses',async()=>{
  const rows=[], captured=[];
  const entity={filter:async(query,sort,limit)=>{assert.deepEqual(query,{name:VERIFY_RESEARCH_STATUS_NAME});assert.equal(limit,2);return rows.slice();},
    create:async doc=>{captured.push(doc);rows.push({...doc,id:'receipt'});return rows[0];},
    update:async(id,doc)=>{assert.equal(id,'receipt');captured.push(doc);rows[0]={...doc,id};return rows[0];}};
  const out=await runVerifyResearchTick({mode:'execute',verify:async()=>({ok:true,created:3,dates:['2026-12-20'],remaining_sources:0}),research:async()=>({ok:true,date:'2026-12-20',status:'PARTIAL',pending:[{}]})});
  const first=await persistVerifyResearchStatus(entity,out,{startedAt:'2026-12-20T01:00:00Z'});
  const second=await persistVerifyResearchStatus(entity,out,{startedAt:'2026-12-20T01:10:00Z'});
  assert.equal(first.status_persisted,true);assert.equal(second.status_persisted,true);assert.equal(rows.length,1);
  assert.deepEqual(captured[1].job_summary.lanes.map(x=>x.lane),['verify','research']);
  assert.equal(captured[1].job_summary.verification_created,3);assert.equal(captured[1].job_summary.pending,1);
  const blocked=await persistVerifyResearchStatus(entity,{...out,verification_rate_limited:true},{startedAt:'2026-12-20T01:20:00Z'});
  assert.equal(blocked.reason,'RATE_LIMITED');assert.equal(captured.length,2);
  const bad=await persistVerifyResearchStatus({...entity,filter:async()=>{throw Error('read failed');}},out,{startedAt:'2026-12-20T01:20:00Z'});
  assert.equal(bad.status_persisted,false);assert.equal(captured.length,2);
});
