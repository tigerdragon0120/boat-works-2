import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyResult,aggregate,pointComparison,analysisRows,pairedExhibition} from '../src/components/liveV8/v8MissAnalysis.js';
const tickets=['1-2-3','1-2-4','1-3-2','1-3-4','1-4-2','1-4-3','2-1-3','2-1-4','2-3-1','2-3-4','2-4-1','2-4-3'];
test('exclusive result categories',()=>{
 assert.equal(classifyResult(tickets,'1-2-3'),'hit');
 assert.equal(classifyResult(tickets,'1-2-6'),'third');
 assert.equal(classifyResult(tickets,'1-5-6'),'second');
 assert.equal(classifyResult(tickets,'3-2-1'),'first');
 assert.equal(classifyResult(tickets,'1-1-2'),null);
});
const f={id:'forecast-1',race_id:'race-1',race_key:'2026-12-05_01_01',race_date:'2026-12-05',stage:'FINAL',decision:{status:'BUY',tickets},final_selection:{revision:'V8_FINAL_SELECTION_1',status:'BUY',stage:'FINAL',tickets,ticket_count:12,ranked_tickets:tickets.map((ticket,i)=>({ticket,rank:i+1}))}};
const receipt={forecast_id:f.id,race_id:f.race_id,race_key:f.race_key,race_date:f.race_date,status:'SETTLED',result_trifecta:'1-2-6',result_payout:2000,final_selection_result:{revision:'V8_FINAL_SELECTION_VERIFICATION_1',source_revision:f.final_selection.revision,source_forecast_id:f.id,status:'SETTLED',tickets,ticket_count:12,unit_stake:100,hit:false,hit_rank:null,stake:1200,return:0,buy_selected:true,decision_status:'BUY'}};
test('only valid saved settled cohort contributes to analysis',()=>{
 const rows=analysisRows([f,f],new Map([[f.id,receipt]]),true);
 assert.equal(rows.length,1);assert.equal(rows[0].category,'third');
 assert.equal(aggregate(rows).third,1);
 assert.equal(analysisRows([f],new Map([[f.id,{...receipt,race_key:'bad'}]]),true).length,0);
 assert.equal(analysisRows([f],new Map([[f.id,{...receipt,status:'EXCLUDED_REFUND'}]]),true).length,0);
 assert.equal(analysisRows([{...f,record_mode:'REPLAY'}],new Map([[f.id,receipt]]),true).length,0);
});
test('same 12-point cohort, saved ordering, valid payout only',()=>{
 const rows=[{tickets,actual:tickets[0],payout:1000},{tickets,actual:tickets[9],payout:2000},{tickets,actual:'3-1-2',payout:6000},{tickets:tickets.slice(0,6),actual:tickets[0],payout:1000},{tickets,actual:tickets[0],payout:null}];
 assert.deepEqual(pointComparison(rows).map(x=>[x.points,x.n,x.hits,x.stake,x.returns]),[[6,3,1,1800,1000],[8,3,1,2400,1000],[10,3,2,3000,3000],[12,3,2,3600,3000]]);
});
test('paired exhibition excludes replay and unmatched results',()=>{
 const a={status:'SETTLED',result_trifecta:'1-2-3',research_tickets:tickets.slice(0,8),research_stake:800,research_hit:false},b={...a,research_hit:true};
 const row={pre:{stage:'PRE'},final:{stage:'FINAL'},preResult:a,finalResult:b};
 assert.deepEqual(pairedExhibition([row,{...row,pre:{record_mode:'REPLAY'}},{...row,finalResult:{...b,result_trifecta:'2-1-3'}}]),{n:1,pre:0,final:1,improved:1,worsened:0});
});
