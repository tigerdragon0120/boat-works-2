import test from 'node:test';
import assert from 'node:assert/strict';
import {createExhibitionRosterReader,rosterReadFailure} from '../base44/shared/exhibitionRosterReader.js';
import {createRunReadCache} from '../base44/shared/runReadCache.js';
const names=['race-1','race-2','race-3','race-4','race-5'];
const rows=key=>Array.from({length:6},(_,i)=>({race_key:key,id:key+'-'+i,boat_number:i+1}));
const err=(status,reason)=>Object.assign(Error('provider response must not be logged'),{http_status:status,read_failure_code:reason});
const make=(options={})=>createExhibitionRosterReader({keys:names,deadlineMs:25000,now:()=>0,...options});
const batch=query=>typeof query.race_key==='object';

test('successful broad read runs once and restores every fully read race',async()=>{
 const calls=[];
 const read=make({readRows:async(q,o)=>{calls.push({q,o});return names.flatMap(rows)}});
 for(const key of names)assert.deepEqual(await read(key),rows(key));
 assert.equal(calls.length,1);assert.deepEqual(calls[0].q,{race_key:{$in:names}});
 assert.equal(calls[0].o.budget,12000);
});

test('failed broad read is attempted once, then individually confirmed rows continue',async()=>{
 const calls=[],diag=[];
 const read=make({readRows:async(q,o)=>{calls.push({q,o});if(batch(q))throw err(503,'page_read_failed_or_timed_out');return rows(q.race_key)},onFailure:d=>diag.push(d)});
 for(const key of names)assert.deepEqual(await read(key),rows(key));
 assert.equal(calls.filter(q=>batch(q.q)).length,1);
 assert.equal(calls.length,6);assert.equal(calls[1].o.budget,8000);
 assert.deepEqual(diag,[{stage:'batch',race_key:null,http_status:503,reason:'page_read_failed_or_timed_out',retryable:true}]);
 assert.doesNotMatch(JSON.stringify(diag),/provider response/);
});

test('a 429 blocks repeated broad or individual requests in the same lane and later exhibition lanes',async()=>{
 const calls=[],diag=[],state={};
 const readRows=async(q)=>{calls.push(q);throw err(429,'retry_budget_exhausted')};
 const read=make({readRows,sharedState:state,onFailure:d=>diag.push(d)});
 await assert.rejects(read(names[0]),e=>e.http_status===429);
 for(const key of names.slice(1))await assert.rejects(read(key),e=>e.read_failure_code==='ROSTER_RATE_LIMIT_HELD');
 const later=make({readRows,sharedState:state,onFailure:d=>diag.push(d)});
 await assert.rejects(later(names[0]),e=>e.read_failure_code==='ROSTER_RATE_LIMIT_HELD');
 assert.equal(calls.length,1);assert.equal(diag.length,1);assert.equal(state.rateLimited,true);
 // A fresh five-minute tick gets an independent state.
 const fresh=make({sharedState:{},readRows:async()=>names.flatMap(rows)});
 assert.deepEqual(await fresh(names[0]),rows(names[0]));
});

test('confirmed batch rows remain usable if a missing race hits 429 on its individual read',async()=>{
 const calls=[];
 const read=make({sharedState:{},readRows:async q=>{
   calls.push(q);if(batch(q))return [ ...rows(names[0]), ...rows(names[2]) ];
   throw err(429,'retry_budget_exhausted');
 }});
 assert.deepEqual(await read(names[0]),rows(names[0]));
 await assert.rejects(read(names[1]));
 assert.deepEqual(await read(names[2]),rows(names[2]));
 await assert.rejects(read(names[3]));
 assert.equal(calls.length,2);
});

test('individual failure never becomes an empty roster; later independent races still proceed',async()=>{
 const calls=[];
 const read=make({readRows:async q=>{
   calls.push(q);if(batch(q))throw err(503,'page_read_failed_or_timed_out');
   if(q.race_key===names[0])throw err(503,'page_read_failed_or_timed_out');
   return rows(q.race_key);
 }});
 await assert.rejects(read(names[0]));
 assert.deepEqual(await read(names[1]),rows(names[1]));
 assert.equal(calls.filter(batch).length,1);
});

test('non-rate-limit authentication failure is not converted into a fallback',async()=>{
 const calls=[];
 const read=make({readRows:async q=>{calls.push(q);throw err(403,'page_read_failed_or_timed_out')}});
 await assert.rejects(read(names[0]),e=>e.http_status===403);
 assert.equal(calls.length,1);
});

test('deadline stops starting reads and individual fallback respects original budget',async()=>{
 let time=0;const calls=[];
 const read=make({now:()=>time,deadlineMs:1000,readRows:async(q,o)=>{
   calls.push({q,o});time=1000;throw err(503,'page_read_failed_or_timed_out');
 }});
 await assert.rejects(read(names[0]),e=>e.read_failure_code==='ROSTER_TIME_BUDGET');
 assert.equal(calls.length,1);assert.equal(calls[0].o.budget,1000);
});

test('empty batch may be confirmed per race; verified empty single is distinct from failure',async()=>{
 const calls=[];
 const read=make({readRows:async q=>{calls.push(q);return []}});
 assert.deepEqual(await read(names[0]),[]);
 assert.deepEqual(await read(names[0]),[]);
 assert.equal(calls.length,2);
});

test('a cache object shares only throttle state for the run, not global state',async()=>{
 const cache=createRunReadCache();
 const s1=await cache.once('exhibition-roster-throttle|2026-12-22',()=>({}));
 const read=make({sharedState:s1,readRows:async()=>{throw err(429,'retry_budget_exhausted')}});
 await assert.rejects(read(names[0]));
 const s2=await cache.once('exhibition-roster-throttle|2026-12-22',()=>({}));
 assert.equal(s2.rateLimited,true);assert.equal(s1,s2);
 const another=createRunReadCache();
 assert.deepEqual(await another.once('exhibition-roster-throttle|2026-12-22',()=>({})),{});
});

test('unknown provider errors are sanitized, never logged in diagnostics',()=>{
 const d=rosterReadFailure(Object.assign(Error('Bearer private'),{read_failure_code:'private data secret'}));
 assert.deepEqual(d,{http_status:null,reason:'ROSTER_READ_FAILED',retryable:false});
});
