import test from 'node:test';
import assert from 'node:assert/strict';
import {EMPIRICAL_HISTORY_REVISION} from '../base44/shared/v8EmpiricalHistory.js';
import {EMPIRICAL_SCENARIO_REVISION,buildEmpiricalEvidence,attachEmpiricalBoatEvidence,buildEmpiricalScenarios} from '../base44/shared/v8EmpiricalScenarios.js';
import {rankScenarioTicketCandidates} from '../base44/shared/v8ScenarioTickets.js';

const race={id:'today',race_key:'2026-11-26_24_05',race_date:'2026-11-26',venue_code:'24',race_number:5,
  deadline:'2026-11-26T05:00:00Z',status:'scheduled'};
const preNow='2026-11-26T01:00:00Z',finalNow='2026-11-26T04:40:00Z';
const repeat=(value,n)=>Array.from({length:n},()=>value);
const win=method=>({finish:1,method});
const loss={finish:3,method:'逃げ'};

function history(boat,course,outcomes,offset=0) {
  return outcomes.map((outcome,index)=>{
    const serial=index+offset,date='2026-11-'+String(25-Math.floor(serial/12)).padStart(2,'0'),number=serial%12+1;
    const raceMethod=outcome.method??null,winner=outcome.finish===1?boat:boat===1?2:1;
    return {evidence_id:`e-${boat}-${course}-${serial}`,race_id:`r-${boat}-${course}-${serial}`,
      race_key:date+'_24_'+String(number).padStart(2,'0'),race_date:date,venue_code:'24',
      registration_number:String(4500+boat),result_finished_at:date+'T08:00:00Z',captured_at:date+'T08:01:00Z',available_at:date+'T08:01:01Z',
      boat_number:boat,actual_course:course,course_verified:true,course_source:'OFFICIAL_RESULT',finish:outcome.finish,
      winner_boat:winner,winner_course:outcome.finish===1?course:course===1?2:1,
      winning_method:outcome.finish===1?raceMethod:null,race_winning_method:raceMethod};
  });
}
function entry(boat,records=[]) {
  return {boat_number:boat,registration_number:String(4500+boat),
    v8_frame_tendencies:{registration_number:String(4500+boat),source:'V8PatternEvidence',as_of:preNow,
      empirical_history:{revision:EMPIRICAL_HISTORY_REVISION,source:'V8PatternEvidence',records}}};
}
function boats(expected={},observed={}) {
  return Array.from({length:6},(_,index)=>{
    const boat=index+1,expectedCourse=expected[boat]??boat;
    return {boat_number:boat,registration_number:String(4501+index),expected_course:expectedCourse,
      observed_course:observed[boat]??expectedCourse,active:true,score:60};
  });
}
function forecast(entries,extra={}) {
  const input={race,entries,boats:boats(),stage:'PRE',now:preNow,...extra};
  const evidence=buildEmpiricalEvidence(input),evaluated=attachEmpiricalBoatEvidence(input.boats,evidence);
  return {evidence,boats:evaluated,scenarios:buildEmpiricalScenarios({boats:evaluated,evidence,complete:input.complete,
    venueProfile:extra.venueProfile})};
}
const scenario=(result,key)=>result.scenarios.find(row=>row.key===key);

test('a 逃げ win from course 1 never becomes a 逃げ candidate for a boat starting course 4',()=>{
  // The same racer: six wins escaping from course 1, four wins by まくり from
  // course 4. Today it starts course 4, so only the course-4 record applies.
  const result=forecast([entry(4,[...history(4,1,repeat(win('逃げ'),6)),
    ...history(4,4,repeat(win('まくり'),4),12)])]);
  const row=result.evidence.boats.find(item=>item.boat_number===4);
  assert.equal(row.recent_form.winning_methods_by_course['1'].ESCAPE,6);
  assert.equal(row.recent_form.winning_methods_by_course['4'].ESCAPE,0);
  assert.equal(row.recent_form.winning_methods_by_course['4'].MAKURI,4);
  assert.equal(scenario(result,'4_ESCAPE'),undefined);
  assert.ok(scenario(result,'4_MAKURI'));
  // The course-1 boat still escapes.
  assert.ok(scenario(result,'1_ESCAPE'));
  assert.equal(result.scenarios.filter(item=>item.method==='ESCAPE').length,1);
});

test('a boat that takes course 1 by 前付け escapes regardless of its boat number',()=>{
  const result=forecast([entry(4,history(4,1,repeat(win('逃げ'),8)))],
    {boats:boats({1:4,4:1})});
  assert.ok(scenario(result,'4_ESCAPE'));
  assert.equal(scenario(result,'4_ESCAPE').label,'4号艇 逃げ');
  assert.equal(scenario(result,'1_ESCAPE'),undefined);
});

test('the confirmed exhibition entry decides the escape, not the earlier expectation',()=>{
  const result=forecast([entry(1,history(1,1,repeat(win('逃げ'),8)))],
    {boats:boats({}, {1:3,3:1}),stage:'FINAL',now:finalNow,complete:true});
  assert.equal(scenario(result,'1_ESCAPE'),undefined);
  assert.ok(scenario(result,'3_ESCAPE'));
});

test('an escape scenario from another course yields no trifecta candidates',()=>{
  const evaluated=forecast([entry(4,history(4,1,repeat(win('逃げ'),8)))]).boats;
  const invalid={key:'4_ESCAPE',leader:4,method:'ESCAPE',score:60,beneficiaries:[],
    empirical_evidence:{revision:EMPIRICAL_SCENARIO_REVISION,course:4}};
  assert.deepEqual(rankScenarioTicketCandidates({scenario:invalid,boats:evaluated,stage:'PRE'}),[]);
  const valid={key:'1_ESCAPE',leader:1,method:'ESCAPE',score:60,beneficiaries:[],
    empirical_evidence:{revision:EMPIRICAL_SCENARIO_REVISION,course:1}};
  assert.ok(rankScenarioTicketCandidates({scenario:valid,boats:evaluated,stage:'PRE'}).length>0);
});