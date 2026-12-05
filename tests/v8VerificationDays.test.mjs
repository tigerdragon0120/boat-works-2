import test from 'node:test';
import assert from 'node:assert/strict';
import {combineVerificationDays,validateVerificationDay} from '../src/components/liveV8/v8VerificationDays.js';
const make=date=>({ok:true,mode:'verification',race_date:date,races:[{id:date,race_date:date}],forecasts:[],replay_forecasts:[],replay_verifications:[],race_progress:[],buy_forecasts:[],verifications:[],buy_verifications:[],external:[],theories:[],ambiguous_race_keys:[],errors:[]});
test('partial range does not invent missing dates and combines only loaded days',()=>{
 const a='2026-12-06',b='2026-12-05',c='2026-12-04';
 assert.equal(combineVerificationDays({},[a,b,c]),null);
 assert.deepEqual(combineVerificationDays({[b]:make(b)},[a,b,c]).races.map(x=>x.id),[b]);
 assert.deepEqual(combineVerificationDays({[b]:make(b),[a]:make(a)},[a,b,c]).races.map(x=>x.id),[a,b]);
});
test('rejects wrong-date or incomplete response rather than reporting zero',()=>{
 const a='2026-12-06',b='2026-12-05';
 assert.throws(()=>validateVerificationDay(make(b),a));
 assert.throws(()=>validateVerificationDay({...make(a),complete:false},a));
 assert.throws(()=>validateVerificationDay({...make(a),races:[{race_date:b}]},a));
 assert.throws(()=>validateVerificationDay({...make(a),forecasts:null},a));
});
