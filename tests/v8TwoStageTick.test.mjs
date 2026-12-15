// CANDIDATE checks for the two-stage tick (credit reduction stage 2/3).
// Dependency-injected only: no entity writes, no network, no workflow change.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {runTwoStageTick,captureBudget,TWO_STAGE_BUDGET} from '../base44/shared/v8TwoStageTick.js';

const fakeClock=(start=1_000_000)=>{let t=start;return {now:()=>t,advance:(ms)=>{t+=ms;}};};

test('one tick runs prepare then capture exactly once each (two steps -> one)', async()=>{
  const calls=[];
  const out=await runTwoStageTick({
    prepare:async(b)=>{calls.push(['prepare',b]);return {ok:true,reference_rows:10};},
    capture:async(b)=>{calls.push(['capture',b]);return {summary:{ok:true,result_status:'COMPLETE'},status:200};},
  });
  assert.deepEqual(calls.map((row)=>row[0]),['prepare','capture']);
  assert.equal(out.http_status,200);
  assert.equal(out.body.ok,true);
  assert.equal(out.body.result_status,'COMPLETE');
  assert.equal(out.body.phases.length,2);
});

test('prepare gets the 45s cap and capture the remaining budget inside the total deadline', async()=>{
  const clock=fakeClock();
  let prepareArgs=null,captureArgs=null;
  const out=await runTwoStageTick({
    now:clock.now,
    prepare:async(b)=>{prepareArgs=b;return {ok:true};},
    capture:async(b)=>{captureArgs=b;return {summary:{ok:true,result_status:'COMPLETE'},status:200};},
  });
  const started=1_000_000;
  assert.ok(prepareArgs.deadlineMs<=started+TWO_STAGE_BUDGET.prepareMs);
  assert.ok(prepareArgs.budgetMs<=TWO_STAGE_BUDGET.prepareMs);
  assert.equal(captureArgs.timeBudgetMs,captureBudget({deadlineMs:started+TWO_STAGE_BUDGET.totalMs,now:started}));
  assert.ok(captureArgs.timeBudgetMs<=TWO_STAGE_BUDGET.captureMaxMs);
  assert.ok(captureArgs.deadlineMs<=started+TWO_STAGE_BUDGET.totalMs-TWO_STAGE_BUDGET.saveReserveMs);
  // 公式上限300秒に対して十分な余裕が残る
  assert.ok(TWO_STAGE_BUDGET.totalMs<=180_000);
  assert.equal(out.body.budget.capture_degraded,false);
});

test('a prepare exception stays HTTP 500 (same failure visibility as the current workflow)', async()=>{
  let captured=false;
  const out=await runTwoStageTick({
    prepare:async()=>{throw new Error('READ_FAILED');},
    capture:async()=>{captured=true;return {summary:{ok:true},status:200};},
  });
  assert.equal(out.http_status,500);
  assert.equal(out.body.error,'PREPARE_THREW');
  assert.equal(out.body.capture_skipped,true);
  assert.equal(captured,false);
});

test('an unconfirmed reference table skips capture and returns 200 with ok:false (fail closed)', async()=>{
  let captured=false;
  const out=await runTwoStageTick({
    prepare:async()=>({ok:false,error:'CAPTURE_LOCKED'}),
    capture:async()=>{captured=true;return {summary:{ok:true},status:200};},
  });
  assert.equal(out.http_status,200);
  assert.equal(out.body.ok,false);
  assert.equal(out.body.capture_skipped,true);
  assert.equal(captured,false);
});

test('capture HTTP status is passed through unchanged (200 / 200 SKIPPED / 503)', async()=>{
  const run=(summary,status)=>runTwoStageTick({
    prepare:async()=>({ok:true}),capture:async()=>({summary,status}),
  });
  assert.equal((await run({ok:true,result_status:'COMPLETE',worker_completed:true,status_persisted:true},200)).http_status,200);
  assert.equal((await run({ok:true,result_status:'PARTIAL',worker_completed:true,status_persisted:true},200)).http_status,200);
  assert.equal((await run({ok:false,result_status:'FAILED'},503)).http_status,503);
});

test('top-level ok mirrors summary.ok, not the HTTP status (monitoring parity)', async()=>{
  // SKIPPED/locked は現行でも HTTP 200 だが ok:false。ここを true に丸めない。
  const skipped=await runTwoStageTick({
    prepare:async()=>({ok:true}),
    capture:async()=>({summary:{ok:false,result_status:'SKIPPED',skipped:'locked',worker_completed:false,status_persisted:false},status:200}),
  });
  assert.equal(skipped.http_status,200);
  assert.equal(skipped.body.ok,false);
  assert.equal(skipped.body.result_status,'SKIPPED');

  // status_persisted:false の PARTIAL も現行どおり ok:false のまま返す。
  const partial=await runTwoStageTick({
    prepare:async()=>({ok:true}),
    capture:async()=>({summary:{ok:false,result_status:'PARTIAL',error:'LIVE_STATUS_SAVE_FAILED',next_retry_policy:'NEXT_SCHEDULED_RUN'},status:200}),
  });
  assert.equal(partial.body.ok,false);
  assert.equal(partial.body.next_retry_policy,'NEXT_SCHEDULED_RUN');
});

test('a throwing capture keeps the current HTTP 500 and next-run retry', async()=>{
  const out=await runTwoStageTick({
    prepare:async()=>({ok:true}),
    capture:async()=>{throw new Error('BOOM');},
  });
  assert.equal(out.http_status,500);
  assert.equal(out.body.error,'CAPTURE_THREW');
  assert.equal(out.body.next_retry_policy,'NEXT_SCHEDULED_RUN');
});

test('invalid dependencies are rejected without side effects', async()=>{
  const out=await runTwoStageTick({prepare:null,capture:null});
  assert.equal(out.http_status,500);
  assert.equal(out.body.error,'INVALID_DEPS');
});

test('an exhausted budget still delegates to capture so TIME_BUDGET is classified once', async()=>{
  const clock=fakeClock();
  let captureArgs=null;
  const out=await runTwoStageTick({
    now:clock.now,
    prepare:async()=>{clock.advance(TWO_STAGE_BUDGET.totalMs);return {ok:true};},
    capture:async(b)=>{captureArgs=b;return {summary:{ok:false,result_status:'PARTIAL',partial:true,worker_completed:true,status_persisted:true},status:200};},
  });
  assert.equal(captureArgs.timeBudgetMs,0);
  assert.equal(out.body.budget.capture_degraded,true);
  assert.equal(out.body.result_status,'PARTIAL');
  assert.equal(out.http_status,200);
});

test('the switched workflow is the only reference and no date/window logic is reimplemented', async()=>{
  const dir='base44/workflows';
  const referencing=[];
  for(const file of await readdir(dir)){
    const text=await readFile(`${dir}/${file}`,'utf8');
    if(text.includes('v8TwoStageTick'))referencing.push(file);
    // B/Cの統合候補は未切替のまま(開催前の検証が終わるまで参照しない)。
    assert.equal(text.includes('auto_tick'),false,`${file} must not use the B candidate yet`);
    assert.equal(text.includes('v8VerifyResearch'),false,`${file} must not use the C candidate yet`);
  }
  // Aは切替済み(定期3回 completed・0.2 credit)。参照はこの1本だけ。
  assert.deepEqual(referencing,['V8 Two Stage Forecasts.jsonc']);
  const entry=await readFile('base44/functions/v8TwoStageTick/entry.ts','utf8');
  assert.ok(entry.includes("generation_origin:'SCHEDULED_HTTP'"));
  assert.equal(entry.includes('CAPTURE_HTTP'),false);
  assert.ok(entry.includes('liveResponseStatus'));
  const shared=await readFile('base44/shared/v8TwoStageTick.js','utf8');
  assert.equal(shared.includes('jstDate'),false);
  assert.equal(shared.includes('FORECAST_CAPTURE_CUTOFF'),false);
});