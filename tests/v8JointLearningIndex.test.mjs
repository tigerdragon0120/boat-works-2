import test from 'node:test';
import assert from 'node:assert/strict';
import {selectJointResearchIndex} from '../base44/shared/v8Calibration.js';
import {TRIFECTA_PROBABILITY_REVISION,PROBABILITY_FEATURE_REVISION} from '../base44/shared/v8TrifectaProbability.js';
const row={id:'r1',research_key:'rk1',race_key:'2026-12-05_01_01',race_date:'2026-12-05',stage:'FINAL',forecast_id:'f1',forecast_key:'fk1',record_mode:'LIVE',built_at:'2026-12-05T01:20:00Z',snapshot:{generated_at:'2026-12-05T01:00:00Z',forecast_created_at:'2026-12-05T01:00:01Z',deadline:'2026-12-05T01:05:00Z',input_as_of:'2026-12-05T00:59:59Z'},coverage:{has_result:true},result:{trifecta:'1-2-3'},probability:{source:'STORED',revision:TRIFECTA_PROBABILITY_REVISION,feature_revision:PROBABILITY_FEATURE_REVISION,status:'READY'}};
const now='2026-12-06T00:00:00Z';
test('stored original remains eligible, derived and replay do not become samples',()=>{
 const derived={...row,id:'r2',research_key:'rk2',forecast_id:'f2',probability:{...row.probability,source:'DERIVED_FROM_FROZEN_INPUTS'}};
 assert.deepEqual(selectJointResearchIndex([row,derived],now).map(r=>r.id),['r1']);
 assert.equal(selectJointResearchIndex([derived,{...row,record_mode:'REPLAY'}],now).length,0);
});
test('latest correction conflict, pending label, future input, and stale source are held',()=>{
 const later={...row,id:'r2',research_key:'rk2',forecast_id:'f2',result:{trifecta:'2-1-3'}};
 assert.equal(selectJointResearchIndex([row,later],now).length,0);
 assert.equal(selectJointResearchIndex([row,{...row,id:'r3',built_at:'2026-12-05T01:30:00Z',coverage:{has_result:false}}],now).length,0);
 assert.equal(selectJointResearchIndex([{...row,snapshot:{...row.snapshot,input_as_of:'2026-12-05T01:01:00Z'}}],now).length,0);
});
test('real provider top-level projection selects eligible ID without inventing probability fields',()=>{
 const projected={...row};delete projected.probability;
 const chosen=selectJointResearchIndex([projected],now,PROBABILITY_FEATURE_REVISION,new Set([row.id]));
 assert.deepEqual(chosen.map(r=>r.id),[row.id]);
 assert.equal(selectJointResearchIndex([projected],now).length,0);
 const correction={...projected,id:'r2',built_at:'2026-12-05T01:30:00Z',coverage:{has_result:false}};
 assert.equal(selectJointResearchIndex([projected,correction],now,PROBABILITY_FEATURE_REVISION,new Set([row.id])).length,0);
 const conflicting={...projected,id:'r3',research_key:'rk3',result:{trifecta:'2-1-3'}};
 assert.equal(selectJointResearchIndex([projected,conflicting],now,PROBABILITY_FEATURE_REVISION,new Set([row.id])).length,0);
});
