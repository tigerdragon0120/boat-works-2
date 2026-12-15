// final_retry の「保存できたレース」判定。件数からの推定ではなく、現行V9 LIVE正本の
// FINAL行という明示的な証拠だけを解決とする(REPLAY・旧版・展示入力不一致・締切後は不可)。
import test from 'node:test';
import assert from 'node:assert/strict';
import {confirmFinalSaves} from '../base44/shared/finalRetryEvidence.js';

const NOW=Date.parse('2026-12-15T23:10:00Z'); // 2026-12-16 08:10 JST
const REV='V9_FORECAST_1_ADAPTIVE';
const KEY='2026-12-16_01_1';
const race=(over={})=>({id:'race-1',race_key:KEY,deadline:'2026-12-16T09:00:00+09:00',
  exhibition_input_key:'EX-1',final_refresh_required:false,...over});
const final=(over={})=>({id:'fin-1',race_id:'race-1',race_key:KEY,race_date:'2026-12-16',stage:'FINAL',
  revision:REV,record_mode:'LIVE',deadline:'2026-12-16T09:00:00+09:00',
  generated_at:'2026-12-16T08:00:00+09:00',created_date:'2026-12-16T08:00:04+09:00',
  exhibition_complete:true,research_tickets:['1-2-3'],
  provenance:{exhibition_input_key:'EX-1'},...over});
const run=(over={})=>confirmFinalSaves({race_keys:[KEY],finalRows:[final()],races:[race()],revision:REV,now:NOW,...over});

test('現行V9 LIVE正本のFINAL行(締切前保存・展示入力一致)だけを解決する',()=>{
  const out=run();
  assert.deepEqual(out.resolved,[KEY]);
  assert.deepEqual(out.unresolved,[]);
  assert.equal(out.resolved_count,1);
  assert.equal(out.unresolved_count,0);
});

test('REPLAY・旧版・締切後のFINALは解決にしない',()=>{
  for(const [label,row,reason] of [
    ['REPLAY',final({record_mode:'REPLAY'}),'NOT_ELIGIBLE_LIVE'],
    ['旧版',final({revision:'V8_FORECAST_16_HIT_FIRST_12'}),'NOT_CURRENT_REVISION'],
    ['締切後',final({generated_at:'2026-12-16T08:59:30+09:00',created_date:'2026-12-16T08:59:40+09:00'}),'NOT_ELIGIBLE_LIVE'],
    ['展示未完了',final({exhibition_complete:false}),'FINAL_INCOMPLETE'],
    ['券なし',final({research_tickets:[]}),'FINAL_INCOMPLETE'],
  ]){
    const out=run({finalRows:[row]});
    assert.deepEqual(out.resolved,[],label);
    assert.equal(out.reasons[KEY],reason,label);
  }
});

test('stage欠損・レースID不一致・展示入力不一致は解決にしない',()=>{
  for(const [label,row,reason] of [
    ['stage欠損',final({stage:undefined}),'STAGE_NOT_FINAL'],
    ['PRE',final({stage:'PRE'}),'STAGE_NOT_FINAL'],
    ['ID不一致',final({race_id:'race-9'}),'RACE_ID_MISMATCH'],
    ['入力不一致',final({provenance:{exhibition_input_key:'EX-OLD'}}),'EXHIBITION_INPUT_MISMATCH'],
    ['入力未記録',final({provenance:null}),'EXHIBITION_INPUT_MISMATCH'],
  ]){
    const out=run({finalRows:[row]});
    assert.deepEqual(out.resolved,[],label);
    assert.equal(out.reasons[KEY],reason,label);
  }
});

test('現在のレースを読めない・再生成要求中・pendingのレースは未解決として残す',()=>{
  assert.equal(run({races:[]}).reasons[KEY],'RACE_UNREAD');
  assert.equal(run({races:[race({final_refresh_required:true})]}).reasons[KEY],'REFRESH_REQUIRED');
  assert.equal(run({races:[race({exhibition_input_key:null})]}).reasons[KEY],'EXHIBITION_INPUT_MISMATCH');
  const pending=run({pendingKeys:new Set([KEY])});
  assert.deepEqual(pending.resolved,[]);
  assert.equal(pending.reasons[KEY],'PENDING');
  // 正本の版が渡されていない場合は確認できない。
  assert.equal(run({revision:null}).reasons[KEY],'REVISION_UNKNOWN');
});

test('行が無いレースは未解決(件数で補わない)。複数行は1行でも正本なら解決する',()=>{
  const missing=run({finalRows:[]});
  assert.deepEqual(missing.unresolved,[KEY]);
  assert.equal(missing.reasons[KEY],'FINAL_ROW_MISSING');
  const mixed=run({finalRows:[final({record_mode:'REPLAY'}),final({id:'fin-2'})]});
  assert.deepEqual(mixed.resolved,[KEY]);
  // 空の入力は解決も未解決も作らない。
  assert.deepEqual(confirmFinalSaves({}),{resolved:[],unresolved:[],reasons:{},resolved_count:0,unresolved_count:0});
});