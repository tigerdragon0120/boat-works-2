import test from 'node:test';
import assert from 'node:assert/strict';
import {readSourceAccess,saveSourceAccess,emptySourceAccess} from '../base44/shared/sourceAccessGate.js';
test('a failed or malformed gate read never creates a research day',async()=>{
 for(const filter of [async()=>{throw Error('reader unavailable');},async()=>({items:[]}),async()=>({items:[{id:'wrong',race_date:'2026-12-19'}]})]){
  let writes=0;
  const sr={V8ResearchDay:{filter,create:async()=>{writes++;return {id:'duplicate'};},update:async()=>{writes++;}}};
  const access=await readSourceAccess(sr,'2026-12-20');
  assert.equal(access.day,null);assert.equal(await saveSourceAccess(sr,access.day,access.map,'2026-12-20'),false);assert.equal(writes,0);
 }
});
test('the gate reads only the access projection and updates the confirmed identity',async()=>{
 let updated=0;
 const sr={V8ResearchDay:{filter:async(q,opts)=>{
  assert.deepEqual(q,{race_date:'2026-12-20'});assert.deepEqual(opts.fields,['id','race_date','source_access']);
  return {items:[{id:'day',race_date:'2026-12-20',source_access:emptySourceAccess()}]};
 },update:async(id,patch)=>{assert.equal(id,'day');assert.deepEqual(Object.keys(patch),['source_access']);updated++;return {id};}}};
 const access=await readSourceAccess(sr,'2026-12-20');
 assert.equal(await saveSourceAccess(sr,access.day,access.map,'2026-12-20'),true);assert.equal(updated,1);
});
