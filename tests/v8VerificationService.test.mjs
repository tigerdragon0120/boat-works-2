import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {jstDate,dateValid} from '../base44/shared/v8Repository.js';

const source=readFileSync(new URL('../base44/shared/v8VerificationService.js',import.meta.url),'utf8')
  .replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'');
const factory=new Function('acquireLock','releaseLock','jstDate','dateValid','readV8Rows','recoverRaceResearchInputs','runV8VerifyForecasts','operationalReadClient',source+'\nreturn runV8VerificationService;');
const NOW=Date.parse('2026-12-02T12:00:00Z');
function setup({read,recover,verify,lock='lock'}={}){
  const calls=[],client={asServiceRole:{entities:{V8RaceForecast:{}}}};
  const run=factory(async()=>lock,async id=>calls.push({type:'release',id}),jstDate,dateValid,
    async(...args)=>{calls.push({type:'read',query:args[1],options:args[2]});return read?read(...args):[{id:'f-today',race_id:'today-buy',race_date:'2026-12-02'},{id:'f-yesterday',race_id:'yesterday-buy',race_date:'2026-12-01'}];},
    async(c,options)=>{calls.push({type:'recover',options});return recover?recover(c,options):{date:options.date,result_saved:1,remaining_pending:0,errors:0};},
    async(c,options)=>{calls.push({type:'verify',options});return verify?verify(c,options):{ok:true,created:3,remaining_sources:0};},
    // 実装側の読取クライアント変換(テストでは素通し)。
    (client)=>client);
  return {run,client,calls};
}
test('today BUY result details are recovered before settlement, independent of the historical queue',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const env=setup(),out=await env.run(env.client);
  const recoveries=env.calls.filter(x=>x.type==='recover');
  assert.deepEqual(recoveries.map(x=>x.options.date),['2026-12-02','2026-12-01','2026-11-30']);
  assert.deepEqual(recoveries[0].options.priority_race_ids,['today-buy']);
  assert.deepEqual(recoveries[1].options.priority_race_ids,['yesterday-buy']);
  assert.ok(recoveries.every(x=>x.options.results_only===true));
  assert.equal(env.calls.at(-2).type,'verify');assert.equal(env.calls.at(-1).type,'release');
  assert.equal(out.created,3);
});
test('a result recovery error does not discard settlement of already complete results',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const env=setup({recover:async()=>{throw new Error('source temporarily unavailable');}});
  const out=await env.run(env.client,{race_date:'2026-12-02'});
  assert.equal(out.created,3);assert.equal(out.recovery_errors[0].reason,'RESULT_RECOVERY_INCOMPLETE');
  assert.equal(env.calls.filter(x=>x.type==='verify').length,1);
});
test('recovery has a fixed time allowance and leaves time for verification writes',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const env=setup({recover:async(c,options)=>{t.mock.timers.tick(options.budgetMs);return {date:options.date,result_saved:4};}});
  const out=await env.run(env.client);
  assert.equal(env.calls.filter(x=>x.type==='recover').length,1);
  assert.equal(env.calls.find(x=>x.type==='verify').options.budgetMs,53000);
  assert.equal(out.created,3);
});
test('invalid dates and overlapping cycles do not write or recover results',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const env=setup({lock:null});
  assert.equal((await env.run(env.client)).skipped,'locked');assert.equal(env.calls.length,0);
  await assert.rejects(()=>env.run(env.client,{race_date:'2026-12-03'}),/INVALID_VERIFICATION_DATE/);
});
test('an absolute deadline is honoured before settlement starts',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const env=setup();
  // 統合tickから渡される絶対時刻。固定80秒ではなく、早い方で打ち切る。
  const out=await env.run(env.client,{deadline_ms:NOW+500});
  assert.equal(out.ok,false);
  assert.equal(out.error,'VERIFICATION_BUDGET_EXHAUSTED');
  assert.equal(env.calls.some(call=>call.type==='verify'),false);
  // 既定(指定なし)は従来どおり3日分を照合する。
  const normal=await env.run(env.client);
  assert.deepEqual(normal.dates,[jstDate(),jstDate(-1),jstDate(-2)]);
});