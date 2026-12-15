// final_retry の「保存できたレース」判定。件数からの推定ではなく、
// 個別レースのFINAL行という明示的な証拠だけを解決とする。
import test from 'node:test';
import assert from 'node:assert/strict';
import {confirmFinalSaves} from '../base44/shared/finalRetryEvidence.js';

const rows=(...keys)=>keys.map((key)=>({id:'id_'+key,race_key:key,stage:'FINAL'}));

test('FINAL行が確認できたレースだけを解決する',()=>{
  const out=confirmFinalSaves({race_keys:['k1','k2'],finalRows:rows('k1','k2')});
  assert.deepEqual(out.resolved,['k1','k2']);
  assert.deepEqual(out.unresolved,[]);
  assert.equal(out.resolved_count,2);
});

test('行が無いレースは未解決のまま残す(件数で補わない)',()=>{
  const out=confirmFinalSaves({race_keys:['k1','k2','k3'],finalRows:rows('k1')});
  assert.deepEqual(out.resolved,['k1']);
  assert.deepEqual(out.unresolved,['k2','k3']);
});

test('pendingに載っているレースは、行があっても解決にしない',()=>{
  const out=confirmFinalSaves({race_keys:['k1','k2'],finalRows:rows('k1','k2'),pendingKeys:new Set(['k2'])});
  assert.deepEqual(out.resolved,['k1']);
  assert.deepEqual(out.unresolved,['k2']);
});

test('IDの無い行・FINAL以外の段階は保存の証拠にしない',()=>{
  const out=confirmFinalSaves({race_keys:['k1','k2','k3'],finalRows:[
    {race_key:'k1',stage:'FINAL'},
    {id:'id_k2',race_key:'k2',stage:'PRE'},
    {id:'id_k3',race_key:'k3',stage:'FINAL'},
  ]});
  assert.deepEqual(out.resolved,['k3']);
  assert.deepEqual(out.unresolved,['k1','k2']);
});

test('読取に失敗した(行が空の)場合は全て未解決として返す',()=>{
  const out=confirmFinalSaves({race_keys:['k1','k2'],finalRows:[]});
  assert.equal(out.resolved_count,0);
  assert.equal(out.unresolved_count,2);
  assert.deepEqual(confirmFinalSaves({}),{resolved:[],unresolved:[],resolved_count:0,unresolved_count:0});
});