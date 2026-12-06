import test from 'node:test';
import assert from 'node:assert/strict';
import {headDistribution,headRecord,headSummary,pairedHeads,withoutFormRank} from '../src/components/liveV8/v8HeadAnalysis.js';
const tickets=['1-2-3','1-3-2','1-2-4','1-4-2','1-3-4','1-4-3'];
const f={id:'forecast-1',race_id:'race-001',race_key:'2026-12-05_01_01',race_date:'2026-12-05',stage:'FINAL',decision:{status:'BUY',tickets},final_selection:{revision:'V8_FINAL_SELECTION_1',status:'BUY',stage:'FINAL',tickets,ticket_count:6,ranked_tickets:tickets.map((ticket,i)=>({ticket,rank:i+1}))},probability_model:{status:'READY',revision:'V8_TRIFECTA_PROB_4_JOINT',head_basis:'COURSE_RATE_ANCHOR_AND_NON_COURSE_RESIDUAL',head_temperature:7,calibration:'UNCALIBRATED',probability_calibrated:false,head:[{boat_number:1,probability:.5},{boat_number:2,probability:.3},{boat_number:3,probability:.2}]},provenance:{meet_form_key:'form-1'},boats:[{boat_number:1,meet_form:{score_adjustment:7}},{boat_number:2,observed_course:3,meet_form:{score_adjustment:0}},{boat_number:3,meet_form:{score_adjustment:0}}]};
const receipt={source_kind:'FORECAST',forecast_id:f.id,race_id:f.race_id,race_key:f.race_key,race_date:f.race_date,stage:'FINAL',status:'SETTLED',result_trifecta:'2-1-3',final_selection_result:{revision:'V8_FINAL_SELECTION_VERIFICATION_1',source_revision:f.final_selection.revision,source_forecast_id:f.id,status:'SETTLED',tickets,ticket_count:6,unit_stake:100,hit:false,hit_rank:null,stake:600,return:0,buy_selected:true,decision_status:'BUY'}};
test('head rank is independent of ticket selection and never equates exhibition course with boat number',()=>{
 const r=headRecord(f,receipt);assert.equal(r.rank,2);assert.equal(r.covered,false);assert.equal(r.facts.course,3);
 const s=headSummary([r]);assert.equal(s.missTop2,1);assert.equal(s.covered,0);assert.equal(s.top2,1);
 assert.equal(s.rankCounts[0].expected,.5);assert.equal(s.rankCounts[1].n,1);
});
test('unmatched, refund, replay and invalid distributions are excluded',()=>{
 assert.equal(headRecord(f,{...receipt,race_key:'bad'}),null);
 assert.equal(headRecord(f,{...receipt,status:'EXCLUDED_REFUND'}),null);
 assert.equal(headRecord({...f,record_mode:'REPLAY'},receipt),null);
 assert.equal(headDistribution({...f,probability_model:{...f.probability_model,head:[{boat_number:1,probability:1}]}}),null);
 assert.equal(headRecord({...f,final_selection:null},receipt).covered,null);
});
test('form sensitivity uses known saved formula only and refuses missing inputs or calibrated heads',()=>{
 const h=headDistribution(f);assert.equal(withoutFormRank(f,h,2).rank,1);
 assert.equal(withoutFormRank({...f,boats:[]},h,2),null);
 assert.equal(withoutFormRank({...f,probability_model:{...f.probability_model,probability_calibrated:true}},h,2),null);
});
test('paired head analysis requires the same matched race and outcome',()=>{
 const pre={...f,id:'pre-1',stage:'PRE'},a={...receipt,forecast_id:pre.id,stage:'PRE'};
 const row={pre,preResult:a,final:f,finalResult:receipt};
 assert.deepEqual(pairedHeads([row,{...row,finalResult:{...receipt,result_trifecta:'1-2-3'}}]),{n:1,before:0,after:0,improved:0,worsened:0});
});
