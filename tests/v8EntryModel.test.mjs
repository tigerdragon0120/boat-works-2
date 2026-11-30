import test from 'node:test';
import assert from 'node:assert/strict';
import {buildEntryModel,applyEntryHypothesis,ENTRY_MODEL_REVISION} from '../base44/shared/v8EntryModel.js';
import {recentLaneSourceUrl,summarizeRecentLaneHistory} from '../base44/shared/v8RecentLaneSource.js';

const race={id:'entry-target',race_key:'2026-11-30_24_09',race_date:'2026-11-30',venue_code:'24',race_number:9,
  deadline:'2026-11-30T08:00:00Z',race_name:'予選',status:'scheduled'};
const now='2026-11-30T06:30:00Z',finalNow='2026-11-30T07:40:00Z',frame=[1,2,3,4,5,6];
const entries=()=>frame.map(boat=>({id:'entry-'+boat,race_id:race.id,race_key:race.race_key,race_date:race.race_date,
  boat_number:boat,registration_number:String(4600+boat),player_name:'試験選手'+boat,updated_date:'2026-11-29T10:00:00Z'}));
function recent(entry,courses,{inferred=false,...overrides}={}){
  const history=courses.map(course=>({course,course_inferred:inferred,finish_order:2,finish_status:null,code:null}));
  const {ok,...summary}=summarizeRecentLaneHistory(history);assert.equal(ok,true);
  return {revision:'V8_RECENT_LANE_1',source:'BOATCAST_WAKU10',status:'READY',race_id:race.id,race_key:race.race_key,
    boat_number:entry.boat_number,registration_number:entry.registration_number,source_name:entry.player_name,
    identity_status:'MATCHED_NAME_AND_ENTRY',snapshot_id:'snap-'+entry.boat_number,snapshot_key:'snapshot-a',
    row_hash:'hash-'+entry.boat_number,source_url:recentLaneSourceUrl(race),
    fetched_at:'2026-11-30T06:00:00Z',available_at:'2026-11-30T06:01:00Z',
    denominator_rule:'KNOWN_STARTS_EXCLUDING_ABSENT',history,...summary,...overrides};
}
function record(entry,actualCourse,index,overrides={}){
  const date='2026-11-'+String(index+1).padStart(2,'0');
  return {evidence_id:'evidence-'+entry.boat_number+'-'+index,race_id:'historic-'+entry.boat_number+'-'+index,
    race_key:date+'_24_05',race_date:date,venue_code:'24',registration_number:entry.registration_number,
    result_finished_at:date+'T00:00:00Z',captured_at:date+'T00:01:00Z',available_at:date+'T00:02:00Z',
    boat_number:entry.boat_number,actual_course:actualCourse,course_verified:true,course_source:'OFFICIAL_RESULT',
    finish:2,winner_boat:1,winner_course:1,winning_method:null,race_winning_method:'逃げ',...overrides};
}
function profile(entry,records){
  return {revision:'V8_FRAME_TENDENCIES_1',registration_number:entry.registration_number,source:'V8PatternEvidence',as_of:now,
    empirical_history:{revision:'V8_EMPIRICAL_RACER_HISTORY_1',source:'V8PatternEvidence',records}};
}
function forwardRecent(boats=[6]){
  const input=entries();for(const boat of boats)input[boat-1].v8_recent_lane=recent(input[boat-1],[2,2,2,2,2,2,2,2,2,boat]);return input;
}
const build=(input=entries(),overrides={})=>buildEntryModel({race,entries:input,stage:'PRE',now,...overrides});
const validOrders=model=>{for(const hypothesis of model.hypotheses){assert.equal(hypothesis.order.length,6);assert.deepEqual([...hypothesis.order].sort(),frame);}};
const saved=model=>({id:'saved-pre',race_id:race.id,race_key:race.race_key,race_date:race.race_date,stage:'PRE',record_mode:'LIVE',
  generated_at:now,created_date:'2026-11-30T06:30:00.100Z',entry_evidence:model});
function observed(input,order){return input.map(entry=>({...entry,exhibition_course:order.indexOf(entry.boat_number)+1,updated_date:'2026-11-30T07:35:00Z'}));}

test('no entry history discloses frame order, and racer names or course win rates do not manufacture a move',()=>{
  const input=entries();input[5].player_name='前付けが得意そうな選手';
  input[5].course_stats={'1':{starts:100,win_percent:99}};
  input[5].expected_entry_course=1; // Unproven caller-supplied expectations are not observations.
  const result=build(input);
  assert.equal(result.revision,ENTRY_MODEL_REVISION);assert.equal(result.status,'FRAME_ORDER_FALLBACK');
  assert.deepEqual(result.selected_order,frame);assert.equal(result.hypotheses.length,1);
  assert.equal(result.deep_start_distance,null);assert.equal(result.weight_kind,'UNCALIBRATED_EVIDENCE_WEIGHT');
  assert.ok(result.boats.every(row=>row.history_scope==='NONE'&&row.sample_size===0));
  assert.match(result.note,/枠なりを仮定/);
});

test('explicit same-frame observations move boat 6 inward before exhibition and assign six unique courses',()=>{
  const input=forwardRecent(),before=structuredClone(input),model=build(input),row=model.boats[5];
  assert.equal(model.status,'ESTIMATED');assert.deepEqual(model.selected_order,[1,6,2,3,4,5]);
  assert.equal(row.sample_size,10);assert.equal(row.inward_count,9);assert.equal(row.expected_course,2);
  assert.equal(row.observed_course,null);assert.equal(row.source,'BOATCAST_WAKU10');
  assert.equal(row.history_dates_available,false);assert.equal(row.course_counts['2'],9);
  assert.equal(model.hypotheses.at(-1).basis,'FRAME_ORDER_ASSUMPTION');
  const applied=applyEntryHypothesis(input,model);
  assert.equal(applied[5].expected_entry_course,2);assert.equal(applied[1].expected_entry_course,3);
  assert.ok(applied.every(row=>row.expected_entry_course_basis==='HISTORY_ESTIMATE'));
  assert.equal(new Set(applied.map(row=>row.expected_entry_course)).size,6);
  assert.deepEqual(input,before);validOrders(model);
});

test('competing front movers produce coherent alternative permutations, never duplicate assigned courses',()=>{
  const model=build(forwardRecent([5,6]));
  assert.equal(model.hypotheses.length,3);validOrders(model);
  assert.ok(model.hypotheses.some(row=>row.order.join('-')==='1-5-6-2-3-4'));
  assert.ok(model.hypotheses.some(row=>row.order.join('-')==='1-6-5-2-3-4'));
  assert.ok(model.hypotheses.some(row=>row.order.join('-')===frame.join('-')));
  assert.ok(Math.abs(model.hypotheses.reduce((sum,row)=>sum+row.weight,0)-1)<.000002);
  assert.equal(model.hypotheses.filter(row=>row.evaluated_for_forecast).length,1);
  assert.ok(model.hypotheses[0].moves.some(row=>row.target_course!==row.assigned_course));
  assert.deepEqual(build(forwardRecent([5,6])).hypotheses,model.hypotheses);
});

test('inferred courses and small samples remain disclosed evidence, not an invented front-entry forecast',()=>{
  const inferred=entries();inferred[5].v8_recent_lane=recent(inferred[5],Array(10).fill(6),{inferred:true});
  assert.equal(build(inferred).boats[5].sample_size,0);assert.deepEqual(build(inferred).selected_order,frame);
  const sparse=entries();sparse[5].v8_recent_lane=recent(sparse[5],Array(4).fill(2));
  const model=build(sparse);assert.equal(model.boats[5].sample_size,4);assert.equal(model.boats[5].reason,'SAMPLE_INSUFFICIENT');
  assert.deepEqual(model.selected_order,frame);assert.equal(model.hypotheses.length,1);
  const minority=entries();minority[5].v8_recent_lane=recent(minority[5],[2,2,2,6,6,6,6,6,6,6]);
  assert.deepEqual(build(minority).selected_order,frame);assert.equal(build(minority).hypotheses.length,2);
});

test('source identity, chronology and malformed recent rows cannot produce entry evidence',()=>{
  for(const mutate of [row=>row.registration_number='9999',row=>row.source='UNKNOWN',row=>row.row_hash='',
    row=>row.race_id='other',row=>row.available_at='2026-11-30T06:40:00Z',
    row=>row.fetched_at='2026-11-30T06:02:00Z',row=>row.history[0].course=7,
    row=>row.history[0].course_inferred=true,row=>row.sample_size=9]){
    const input=forwardRecent();mutate(input[5].v8_recent_lane);
    assert.deepEqual(build(input).selected_order,frame);assert.equal(build(input).boats[5].sample_size,0);
  }
});

test('verified app history supplies actual-course transitions when recent snapshots are absent',()=>{
  const input=entries(),entry=input[5];entry.v8_frame_tendencies=profile(entry,Array.from({length:10},(_,i)=>record(entry,2,i)));
  const model=build(input),row=model.boats[5];assert.deepEqual(model.selected_order,[1,6,2,3,4,5]);
  assert.equal(row.source,'V8PatternEvidence');assert.equal(row.sample_size,10);assert.equal(row.source_ids.length,10);
  assert.equal(row.history_scope,'SAME_FRAME');assert.equal(row.history_dates_available,true);
});

test('potentially overlapping recent and app histories are never pooled',()=>{
  const input=forwardRecent(),entry=input[5];entry.v8_frame_tendencies=profile(entry,Array.from({length:20},(_,i)=>record(entry,3,i)));
  const model=build(input),row=model.boats[5];assert.equal(row.sample_size,10);assert.equal(row.source,'BOATCAST_WAKU10');
  assert.equal(row.course_counts['3'],0);assert.deepEqual(model.selected_order,[1,6,2,3,4,5]);
  entry.v8_recent_lane=recent(entry,[2,2]);const app=build(input).boats[5];
  assert.equal(app.sample_size,20);assert.equal(app.source,'V8PatternEvidence');assert.equal(app.expected_course,3);
});

test('other-frame history requires actual inward moves and receives lower weight',()=>{
  const input=entries(),entry=input[5];
  entry.v8_frame_tendencies=profile(entry,Array.from({length:20},(_,i)=>record(entry,i<18?2:5,i,{boat_number:5})));
  const model=build(input),row=model.boats[5];assert.deepEqual(model.selected_order,[1,6,2,3,4,5]);
  assert.equal(row.history_scope,'OTHER_FRAME');assert.equal(row.evidence_weight,.5);assert.equal(row.inward_count,18);
  assert.equal(row.front_move_course_counts['5'],0);assert.equal(row.course_counts['5'],2);
  entry.v8_frame_tendencies=profile(entry,Array.from({length:20},(_,i)=>record(entry,5,i,{boat_number:5})));
  assert.deepEqual(build(input).selected_order,frame);assert.equal(build(input).boats[5].inward_count,0);
  entry.v8_frame_tendencies=profile(entry,Array.from({length:20},(_,i)=>record(entry,1,i,{boat_number:1,finish:1,winning_method:'逃げ'})));
  assert.deepEqual(build(input).selected_order,frame);
});

test('future, current-race and malformed history do not cross the as-of boundary; a completed earlier race can',()=>{
  const input=entries(),entry=input[5],records=Array.from({length:4},(_,i)=>record(entry,2,i));
  records.push(record(entry,2,4,{race_id:race.id,race_key:race.race_key,race_date:race.race_date,
    result_finished_at:'2026-11-30T05:00:00Z',captured_at:'2026-11-30T05:01:00Z',available_at:'2026-11-30T05:02:00Z'}));
  records.push(record(entry,2,5,{available_at:'2026-11-30T07:00:00Z'}));
  records.push(record(entry,2,6,{course_verified:false}));
  records.push(record(entry,2,7,{registration_number:'9999'}));
  entry.v8_frame_tendencies=profile(entry,records);let model=build(input);
  assert.equal(model.boats[5].sample_size,4);assert.deepEqual(model.selected_order,frame);
  records.push(record(entry,2,8,{race_id:'earlier-today',race_key:'2026-11-30_24_01',race_date:race.race_date,
    result_finished_at:'2026-11-30T01:00:00Z',captured_at:'2026-11-30T01:01:00Z',available_at:'2026-11-30T01:02:00Z'}));
  model=build(input);assert.equal(model.boats[5].sample_size,5);assert.deepEqual(model.selected_order,[1,6,2,3,4,5]);
});

test('ambiguous duplicate past races cannot inflate front-movement counts',()=>{
  const input=entries(),entry=input[5],records=Array.from({length:6},(_,i)=>record(entry,2,i));
  records.push({...records[0],evidence_id:'duplicate-a'},{...records[1],evidence_id:'duplicate-b'});
  entry.v8_frame_tendencies=profile(entry,records);
  const model=build(input);assert.equal(model.boats[5].sample_size,4);assert.deepEqual(model.selected_order,frame);
});

test('FINAL observes the whole exhibition order while preserving the original pre-race entry and evidence',()=>{
  const before=build(forwardRecent()),baseline=saved(before),baselineCopy=structuredClone(baseline);
  const actual=[1,2,6,3,4,5],input=observed(forwardRecent(),actual);
  input[5].v8_recent_lane=recent(input[5],Array(10).fill(1),{snapshot_id:'new-snapshot'});
  const model=build(input,{stage:'FINAL',now:finalNow,exhibitionComplete:true,baseline});
  assert.equal(model.status,'EXHIBITION_CONFIRMED');assert.equal(model.baseline_reused,true);
  assert.deepEqual(model.selected_order,actual);assert.deepEqual(model.prior_order,before.selected_order);
  assert.equal(model.boats[5].expected_course,2);assert.equal(model.boats[5].observed_course,3);
  assert.equal(model.boats[5].selected_course,3);assert.equal(model.boats[5].source_ids[0],'snap-6');
  assert.equal(model.hypotheses.length,1);assert.equal(model.hypotheses[0].weight,1);
  const adapted=applyEntryHypothesis(input,model);assert.equal(adapted[5].expected_entry_course,2);
  assert.equal(adapted[5].exhibition_course,3);assert.deepEqual(baseline,baselineCopy);
});

test('malformed or future baseline evidence is not relabelled as frozen pre-race input',()=>{
  for(const mutate of [b=>b.created_date='2026-11-30T07:50:00Z',b=>b.entry_evidence.as_of='2026-11-30T07:00:00Z',
    b=>b.entry_evidence.boats[5].sample_size=100,b=>b.entry_evidence.boats[5].source_available_at='2026-11-30T07:00:00Z',
    b=>b.race_key='2026-11-29_24_09',b=>b.record_mode='REPLAY']){
    const baseline=saved(build(forwardRecent()));mutate(baseline);
    const model=build(entries(),{stage:'FINAL',now:finalNow,baseline});
    assert.equal(model.baseline_reused,false);assert.deepEqual(model.prior_order,frame);
  }
});

test('fixed-entry programs retain frame order, with complete contradictory observations explicitly disclosed',()=>{
  const fixed={...race,race_name:'進入固定戦隊'};
  const prior=build(forwardRecent(),{race:fixed});assert.equal(prior.status,'FIXED_ENTRY');assert.deepEqual(prior.selected_order,frame);
  assert.equal(prior.hypotheses.length,1);assert.equal(prior.hypotheses[0].basis,'FIXED_ENTRY');
  const actual=[1,6,2,3,4,5],model=build(observed(forwardRecent(),actual),{race:fixed,stage:'FINAL',now:finalNow,exhibitionComplete:true});
  assert.deepEqual(model.selected_order,actual);assert.equal(model.fixed_entry_conflict,true);
  assert.deepEqual(model.prior_order,frame);
});

test('partial, duplicate or future exhibition input cannot override a pre-race order',()=>{
  const input=observed(forwardRecent(),[1,2,6,3,4,5]);
  input[5].exhibition_course=2;
  let model=build(input,{stage:'FINAL',now:finalNow,exhibitionComplete:true});
  assert.equal(model.status,'ESTIMATED');assert.ok(model.boats.every(row=>row.observed_course===null));
  input[5].exhibition_course=3;delete input[2].exhibition_course;
  model=build(input,{stage:'FINAL',now:finalNow,exhibitionComplete:true});assert.equal(model.status,'ESTIMATED');
  model=build(observed(forwardRecent(),[1,2,6,3,4,5]),{stage:'FINAL',now:finalNow,exhibitionComplete:false});
  assert.equal(model.status,'ESTIMATED');
  model=build(observed(forwardRecent(),[1,2,6,3,4,5]),{race:{...race,exhibition_committed_at:'2026-11-30T07:45:00Z'},stage:'FINAL',now:finalNow,exhibitionComplete:true});
  assert.equal(model.status,'ESTIMATED');
});

test('replay ignores current history and entry identity errors yield a disclosed frame-order fallback',()=>{
  assert.deepEqual(build(forwardRecent(),{replay:true}).selected_order,frame);
  assert.ok(build(forwardRecent(),{replay:true}).boats.every(row=>row.reason==='REPLAY_CURRENT_SOURCE_EXCLUDED'));
  const input=forwardRecent();input[5].registration_number=input[4].registration_number;
  const invalid=build(input);assert.deepEqual(invalid.selected_order,frame);
  assert.ok(invalid.boats.every(row=>row.reason==='ENTRY_IDENTITY_OR_TIME_INVALID'));
  assert.deepEqual(buildEntryModel({race,entries:null,now}).selected_order,frame);
  assert.deepEqual(buildEntryModel({race,entries:{},now}).selected_order,frame);
  assert.deepEqual(applyEntryHypothesis(entries(),{order:[1,1,2,3,4,5]}),entries());
});
