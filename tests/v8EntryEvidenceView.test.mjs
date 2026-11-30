import test from 'node:test';
import assert from 'node:assert/strict';
import {buildEntryEvidenceView} from '../src/components/liveV7/v8EntryEvidenceView.js';
const FRAME=[1,2,3,4,5,6],MOVED=[1,6,2,3,4,5];
function fixture(changes={}){
 return {revision:'V8_ENTRY_MODEL_1',status:'ESTIMATED',selected_order:MOVED,
  hypotheses:[{id:'moved',order:MOVED,weight:.75},{id:'frame',order:FRAME,weight:.25}],
  boats:[1,2,3,4,5,6].map(boat=>({boat_number:boat,registration_number:String(5000+boat),expected_course:MOVED.indexOf(boat)+1,
   sample_size:10,inward_count:boat===6?8:0,course_counts:boat===6?{1:0,2:8,3:0,4:0,5:0,6:2}:{1:10,2:0,3:0,4:0,5:0,6:0},history_scope:'SAME_FRAME'})),...changes};
}
test('shows all six boats, verified counts, selected entry, and reference candidates without probability claims',()=>{
 const raw=fixture(),before=structuredClone(raw),view=buildEntryEvidenceView(raw);
 assert.equal(view.selectedLabel,'1 → 6 → 2 → 3 → 4 → 5');
 assert.equal(view.boats.length,6);assert.equal(view.boats[5].selectedCourse,2);
 assert.equal(view.boats[5].historyLabel,'同じ枠の履歴 10走');
 assert.deepEqual(view.boats[5].courseCounts,[{course:2,count:8},{course:6,count:2}]);
 assert.equal(view.boats[5].inwardCount,8);
 assert.deepEqual(view.hypotheses.map(row=>row.selected),[true,false]);
 assert.doesNotMatch(JSON.stringify(view),/0\.75|75%|probability/);
 assert.deepEqual(raw,before);
});
test('compares saved prior entry with exhibition instead of equating boat number and course',()=>{
 const changed=buildEntryEvidenceView(fixture({status:'EXHIBITION_CONFIRMED',prior_order:FRAME,baseline_reused:true}));
 assert.equal(changed.comparison,'CHANGED');assert.equal(changed.changes.length,5);
 assert.deepEqual(changed.changes.find(row=>row.boat===6),{boat:6,from:6,to:2,label:'6号艇：6 → 2コース'});
 assert.equal(buildEntryEvidenceView(fixture({status:'EXHIBITION_CONFIRMED',prior_order:MOVED,baseline_reused:true})).comparison,'UNCHANGED');
 assert.equal(buildEntryEvidenceView(fixture({status:'EXHIBITION_CONFIRMED',prior_order:FRAME,baseline_reused:false})).comparison,'PRIOR_UNKNOWN');
});
test('missing or inconsistent histories never acquire fabricated counts or confidence',()=>{
 const raw=fixture({status:'FRAME_ORDER_FALLBACK',selected_order:FRAME});
 raw.boats[0]={boat_number:1,history_scope:'NONE'};
 raw.boats[1].course_counts[1]=2;raw.boats[1].inward_count=11;
 raw.boats[2].history_scope='OTHER_FRAME';
 const view=buildEntryEvidenceView(raw);
 assert.equal(view.fallback,true);assert.equal(view.boats[0].sampleSize,null);assert.equal(view.boats[0].inwardCount,null);
 assert.equal(view.boats[1].courseCounts.length,0);assert.equal(view.boats[1].inwardCount,null);
 assert.equal(view.boats[2].scopeLabel,'別枠の履歴');
 const duplicated=fixture();duplicated.boats.push({...duplicated.boats[0]});
 assert.equal(buildEntryEvidenceView(duplicated).boats[0].sampleSize,null);
});
test('legacy missing evidence stays absent and malformed six-boat assignments are not displayed',()=>{
 assert.equal(buildEntryEvidenceView(null),null);
 assert.equal(buildEntryEvidenceView(fixture({selected_order:[1,2,2,4,5,6]})).unavailable,true);
 const view=buildEntryEvidenceView(fixture({hypotheses:[{order:MOVED},{order:MOVED},{order:[1,2,3,4,5]}]}));
 assert.equal(view.hypotheses.length,1);
});
