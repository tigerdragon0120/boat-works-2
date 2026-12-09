import test from 'node:test';
import assert from 'node:assert/strict';
import {buildV9HistoricalRows} from '../base44/shared/v9HistoricalResearch.js';
import {buildV9Distribution} from '../base44/shared/v9AdaptiveEngine.js';
const boats=Array.from({length:6},(_,i)=>({boat_number:i+1,active:true,expected_course:i+1,observed_course:i+1,national_win_rate:6,motor_2rate:32}));
const f={id:'f',race_id:'r',race_key:'2026-12-09_01_01',race_date:'2026-12-09',stage:'FINAL',boats,exhibition_complete:true,generated_at:'2026-12-09T01:00:00Z',created_date:'2026-12-09T01:00:01Z',input_as_of:'2026-12-09T00:59:00Z',deadline:'2026-12-09T01:05:00Z'};
const actual=buildV9Distribution({boats,stage:'FINAL',exhibitionComplete:true}).combinations[5].ticket;
const v={forecast_id:'f',source_kind:'FORECAST',race_id:f.race_id,race_key:f.race_key,race_date:f.race_date,stage:f.stage,status:'SETTLED',result_trifecta:actual,result_payout:12000};
test('settlement preserves point counts, observed payout, retrospective designation',()=>{const [r]=buildV9HistoricalRows([f],[v]);assert.equal(r.mode,'RETROSPECTIVE');assert.equal(r.status,'SETTLED');assert.equal(r.actual_rank,6);assert.equal(r.payout_band,'10000_29999');assert.deepEqual(r.plans[0],{count:4,hit:false,stake:400,returned:0});assert.deepEqual(r.plans[1],{count:6,hit:true,stake:600,returned:12000});});
test('reject replay, cutoff and future source data',()=>{for(const change of [{record_mode:'REPLAY'},{created_date:f.deadline},{input_as_of:f.deadline},{exhibition_complete:false}])assert.deepEqual(buildV9HistoricalRows([{...f,...change}],[v]),[]);});
test('exclude refund, pending, conflicting settlement, insufficient inputs',()=>{assert.equal(buildV9HistoricalRows([f],[])[0].status,'RESULT_PENDING');assert.equal(buildV9HistoricalRows([f],[v,v])[0].status,'RESULT_CONFLICT');assert.equal(buildV9HistoricalRows([f],[{...v,status:'EXCLUDED_REFUND'}])[0].status,'EXCLUDED_REFUND');assert.equal(buildV9HistoricalRows([{...f,boats:[]}],[v])[0].status,'INPUT_MISSING');});
test('latest record per race and stage does not use superseded result',()=>{assert.equal(buildV9HistoricalRows([f,{...f,id:'new',generated_at:'2026-12-09T01:01:00Z',created_date:'2026-12-09T01:01:01Z'}],[v])[0].status,'RESULT_PENDING');});
test('V9 live uses frozen ranking, not a recomputed or result-selected list',()=>{
  const rank=buildV9Distribution({boats,stage:'FINAL',exhibitionComplete:true}).combinations.slice(0,24).map(r=>r.ticket);
  const live={...f,revision:'V9_FORECAST_1_ADAPTIVE',provenance:{v9:{revision:'V9_ADAPTIVE_RESEARCH_1',ranked24:rank}}};
  const miss=buildV9Distribution({boats,stage:'FINAL',exhibitionComplete:true}).combinations[30].ticket;
  const [r]=buildV9HistoricalRows([live],[{...v,result_trifecta:miss}]);assert.equal(r.mode,'LIVE');assert.equal(r.status,'SETTLED');assert.ok(r.plans.every(p=>!p.hit));assert.equal(r.actual_rank,null);
});
