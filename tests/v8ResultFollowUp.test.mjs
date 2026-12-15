// CANDIDATE checks for the post-result follow-up planner (credit reduction stage 3, C).
// Pure planning: no writes, no network, no workflow change.
import test from 'node:test';
import assert from 'node:assert/strict';
import {planResultFollowUp,followUpKey,SAME_DAY_TARGET_MS} from '../base44/shared/v8ResultFollowUp.js';

const NOW=Date.parse('2026-12-15T05:00:00Z');
const past=(min=60)=>new Date(NOW-min*60000).toISOString();
const race=(over={})=>({id:'r1',race_key:'2026-12-15_01_01',deadline:past(60),status:'finished',...over});
const result=(over={})=>({race_id:'r1',is_finished:true,result_status:'confirmed',confirmed_at:past(1),...over});
const finalForecast=(over={})=>({race_id:'r1',stage:'FINAL',record_mode:'LIVE',...over});

test('races before the deadline are never touched',()=>{
  const plan=planResultFollowUp({now:NOW,races:[race({deadline:new Date(NOW+60000).toISOString()})],results:[result()],forecasts:[finalForecast()]});
  assert.equal(plan.run.length,0);
  assert.equal(plan.excluded.pre_deadline,1);
});

test('an unconfirmed result is not a follow-up yet',()=>{
  const plan=planResultFollowUp({now:NOW,races:[race()],results:[{race_id:'r1',is_finished:false,result_status:'pending'}],forecasts:[finalForecast()]});
  assert.equal(plan.run.length,0);
  assert.equal(plan.excluded.not_finished,1);
});

test('cancelled races are excluded',()=>{
  const plan=planResultFollowUp({now:NOW,races:[race({status:'cancelled'})],results:[result()],forecasts:[finalForecast()]});
  assert.equal(plan.run.length,0);
  assert.equal(plan.excluded.cancelled,1);
});

test('an unverified LIVE FINAL becomes a same-day item within the 10-minute target',()=>{
  const plan=planResultFollowUp({now:NOW,races:[race()],results:[result()],forecasts:[finalForecast()],researchRows:[{race_id:'r1'}]});
  assert.equal(plan.counts.same_day,1);
  assert.equal(plan.run[0].kind,'VERIFICATION');
  assert.equal(plan.run[0].within_target,true);
  assert.equal(plan.same_day_target.target_ms,SAME_DAY_TARGET_MS);
  assert.equal(plan.same_day_target.within_target,1);
});

test('REPLAY research never enters the same-day lane',()=>{
  const plan=planResultFollowUp({now:NOW,races:[race()],results:[result()],
    forecasts:[finalForecast({record_mode:'REPLAY'})],researchRows:[{race_id:'r1'}]});
  assert.equal(plan.counts.same_day,0);
  assert.equal(plan.counts.replay_nightly,1);
  assert.ok(plan.run.every((row)=>row.kind==='REPLAY_VERIFICATION'));
  assert.equal(plan.replay_separated,true);
});

test('already verified and already researched races produce no work (idempotent keys)',()=>{
  const plan=planResultFollowUp({now:NOW,races:[race()],results:[result()],forecasts:[finalForecast()],
    verifications:[{race_id:'r1',source_kind:'FORECAST'}],researchRows:[{race_id:'r1'}]});
  assert.equal(plan.run.length,0);
  assert.equal(followUpKey({race_key:'2026-12-15_01_01',kind:'VERIFICATION'}),'2026-12-15_01_01|VERIFICATION|V8_RESULT_FOLLOWUP_1');
});

test('a BUY that is not settled becomes a same-day detail item',()=>{
  const plan=planResultFollowUp({now:NOW,races:[race()],results:[result()],
    forecasts:[finalForecast({decision:{judgment:'BUY'},settlement:{}})],verifications:[{race_id:'r1',source_kind:'FORECAST'}],researchRows:[{race_id:'r1'}]});
  assert.deepEqual(plan.run.map((row)=>row.kind),['BUY_DETAIL']);
  assert.equal(plan.run[0].priority,1);
});

test('a short budget defers work instead of dropping it',()=>{
  const plan=planResultFollowUp({now:NOW,races:[race()],results:[result()],forecasts:[finalForecast()],researchRows:[{race_id:'r1'}],budgetMs:1000});
  assert.equal(plan.counts.runnable,0);
  assert.equal(plan.counts.deferred,1);
  assert.equal(plan.counts.same_day_deferred,1);
  assert.equal(plan.deferred[0].deferred_reason,'TIME_BUDGET');
});