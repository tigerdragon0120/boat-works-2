import test from 'node:test';
import assert from 'node:assert/strict';
import {EMPIRICAL_HISTORY_REVISION} from '../base44/shared/v8EmpiricalHistory.js';
import {EMPIRICAL_SCENARIO_REVISION,buildEmpiricalEvidence,attachEmpiricalBoatEvidence,buildEmpiricalScenarios} from '../base44/shared/v8EmpiricalScenarios.js';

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
function boats() {return Array.from({length:6},(_,index)=>({boat_number:index+1,registration_number:String(4501+index),
  expected_course:index+1,observed_course:index+1,active:true,score:60}));}
function forecast(entries,extra={}) {
  const input={race,entries,boats:boats(),stage:'PRE',now:preNow,...extra};
  const evidence=buildEmpiricalEvidence(input),evaluated=attachEmpiricalBoatEvidence(input.boats,evidence);
  return {evidence,boats:evaluated,scenarios:buildEmpiricalScenarios({boats:evaluated,evidence,complete:input.complete,
    venueProfile:extra.venueProfile})};
}
const scenario=(result,key)=>result.scenarios.find(row=>row.key===key);
function baseline(evidence) {
  return {id:'saved-pre',race_id:race.id,race_key:race.race_key,race_date:race.race_date,stage:'PRE',record_mode:'LIVE',
    generated_at:preNow,created_date:'2026-11-26T01:00:00.100Z',empirical_evidence:evidence};
}

test('same second-course finishes choose a different method only when the racer own win history changes',()=>{
  const make=method=>[entry(2,history(2,2,[...repeat(win(method),8),...repeat(loss,2)]))];
  const sashi=forecast(make('差し')),makuri=forecast(make('まくり'));
  assert.ok(scenario(sashi,'2_SASHI').score>scenario(sashi,'2_MAKURI').score);
  assert.ok(scenario(makuri,'2_MAKURI').score>scenario(makuri,'2_SASHI').score);
  assert.equal(sashi.scenarios[0].key,'2_SASHI');assert.equal(makuri.scenarios[0].key,'2_MAKURI');
  assert.equal(scenario(sashi,'2_SASHI').empirical_evidence.method_rate,100);
  assert.equal(scenario(sashi,'2_SASHI').empirical_evidence.joint_method_rate,80);
  assert.equal(scenario(sashi,'2_SASHI').empirical_evidence.joint_method_sample_size,10);
  assert.equal(sashi.evidence.boats[1].course_first_rate,makuri.evidence.boats[1].course_first_rate);
  assert.equal(scenario(makuri,'2_MAKURI').label,'2号艇 まくり');
});

test('fifth-course makurizashi can be the leading scenario with observed own-course wins',()=>{
  const result=forecast([entry(5,history(5,5,[...repeat(win('まくり差し'),8),...repeat(loss,2)]))]);
  assert.equal(result.scenarios[0].key,'5_MAKURISASHI');
  assert.ok(scenario(result,'5_MAKURISASHI').score>scenario(result,'5_MAKURI').score);
  assert.ok(scenario(result,'5_MAKURISASHI').score>scenario(result,'5_SASHI').score);
  assert.equal(scenario(result,'5_MAKURISASHI').empirical_evidence.own_method_wins,8);
  assert.match(scenario(result,'5_MAKURISASHI').reason,/10走で1着8回/);
});

test('venue method mix is the reference and only an observed personal deviation moves ordering',()=>{
  const venue=preferred=>({courses:{'2':{winning_methods:{差し:preferred==='差し'?80:10,まくり:preferred==='まくり'?80:10}},
    '5':{winning_methods:{差し:5,まくり:10,まくり差し:80}}}});
  const a=forecast([],{venueProfile:venue('差し')});
  // Without personal method history the venue mix is only the baseline, so it is
  // not added again as a second inside-course bonus.
  assert.equal(scenario(a,'2_SASHI').score,scenario(a,'2_MAKURI').score);
  assert.equal(scenario(a,'2_SASHI').empirical_evidence.method_rate,null);
  assert.equal(scenario(a,'2_SASHI').empirical_evidence.method_basis,'VENUE_HISTORY');
  assert.equal(scenario(a,'2_SASHI').empirical_evidence.method_sample_size,0);
  assert.equal(scenario(a,'2_SASHI').empirical_evidence.method_share_adjustment,0);
  // A personal method record that deviates from the venue mix does move the order.
  const b=forecast([entry(2,history(2,2,repeat(win('差し'),8)))],{venueProfile:venue('まくり')});
  assert.ok(scenario(b,'2_SASHI').score>scenario(b,'2_MAKURI').score);
  assert.ok(scenario(b,'2_SASHI').empirical_evidence.method_share_adjustment>0);
  assert.ok(scenario(b,'2_MAKURI').empirical_evidence.method_share_adjustment<0);
});

test('an officially observed method is retained even outside the usual course candidate list',()=>{
  const result=forecast([entry(2,history(2,2,repeat(win('まくり差し'),8)))]);
  assert.equal(scenario(result,'2_MAKURISASHI').empirical_evidence.own_method_wins,8);
  assert.equal(result.scenarios[0].key,'2_MAKURISASHI');
  const without=forecast([]);
  assert.equal(scenario(without,'2_MAKURISASHI'),undefined);
});

test('a stronger third-course winning record can outrank an inside boat with a higher general quality score',()=>{
  const input=boats();input[0].score=65;input[2].score=55;
  const rows=[entry(1,history(1,1,[win('逃げ'),...repeat({finish:4,method:'差し'},9)])),
    entry(3,history(3,3,[...repeat(win('まくり差し'),9),loss]))];
  const result=forecast(rows,{boats:input});
  assert.ok(input[0].score>input[2].score);
  assert.equal(result.scenarios[0].key,'3_MAKURISASHI');
  assert.ok(scenario(result,'3_MAKURISASHI').score>scenario(result,'1_ESCAPE').score);
  assert.equal(result.evidence.boats[0].course_first_rate,10);
  assert.equal(result.evidence.boats[2].course_first_rate,90);
});

test('unknown winning methods do not inflate method denominators or label another boat win as own',()=>{
  const rows=[entry(2,history(2,2,[win('差し'),...repeat(win(null),8),loss]))];
  const result=forecast(rows),e=scenario(result,'2_SASHI').empirical_evidence;
  assert.equal(e.course_sample_size,10);assert.equal(e.own_method_wins,1);assert.equal(e.own_known_method_wins,1);
  assert.equal(e.method_rate,100);assert.equal(e.joint_method_sample_size,2);assert.equal(e.joint_method_rate,50);
  const unknown=forecast([entry(2,history(2,2,repeat(win(null),10)))]);
  for(const row of unknown.scenarios.filter(row=>row.leader===2)) {
    assert.equal(row.empirical_evidence.method_rate,null);assert.equal(row.empirical_evidence.joint_method_rate,null);
    assert.equal(row.empirical_evidence.method_basis,'UNAVAILABLE');
  }
});

test('method history follows actual course after entry changes rather than the present boat number',()=>{
  const input=boats();input[4].expected_course=2;input[1].expected_course=5;
  const rows=[entry(5,[...history(5,2,[...repeat(win('差し'),8),...repeat(loss,2)]),
    ...history(5,5,repeat(win('まくり差し'),10),12)])];
  const result=forecast(rows,{boats:input}),data=result.evidence.boats[4];
  assert.equal(data.course,2);assert.equal(data.course_sample_size,10);
  assert.equal(data.selected_course_stats.winning_methods['差し'],8);
  assert.equal(data.selected_course_stats.winning_methods['まくり差し'],0);
  assert.ok(scenario(result,'5_SASHI').score>scenario(result,'5_MAKURI').score);
  assert.equal(scenario(result,'5_SASHI').empirical_evidence.course,2);
});

test('future, target-race, and invalid-course sources cannot change the current forecast',()=>{
  const valid=history(2,2,[...repeat(win('差し'),8),...repeat(loss,2)]),extra=history(2,2,repeat(win('まくり'),3),12);
  extra[0].available_at='2026-11-26T02:00:00Z';
  extra[1].race_id=race.id;extra[1].race_key=race.race_key;extra[1].race_date=race.race_date;
  extra[1].result_finished_at='2026-11-26T00:00:00Z';extra[1].captured_at='2026-11-26T00:01:00Z';extra[1].available_at='2026-11-26T00:02:00Z';
  extra[2].course_verified=false;
  const a=forecast([entry(2,valid)]),b=forecast([entry(2,[...valid,...extra])]);
  assert.deepEqual(a.scenarios,b.scenarios);assert.equal(a.evidence.source_key,b.evidence.source_key);
  assert.equal(b.evidence.boats[1].course_sample_size,10);
});

test('already-used WAKU10 finishing evidence is not applied a second time through app history',()=>{
  const input=boats();
  input[1].recent_lane_scoring={used_features:['RECENT_FINISH_FREQUENCY']};
  input[1].racer_parameters={sample_size:40,raw:{first_rate:30},adjusted:{first_rate:20,second_rate:25,third_rate:15}};
  const good=[entry(2,history(2,2,[...repeat(win('差し'),8),...repeat(loss,2)]))];
  const bad=[entry(2,history(2,2,[win('差し'),...repeat(loss,9)]))];
  const a=forecast(good,{boats:input}),b=forecast(bad,{boats:input});
  const first=a.evidence.boats[1],second=b.evidence.boats[1];
  assert.equal(first.recent_finish_source,'WAKU10');assert.equal(first.recent_weight,0);
  assert.equal(first.head_score,second.head_score);assert.equal(first.course_first_rate,20);
  assert.ok(Object.values(first.role_adjustments).every(value=>value===0));
  assert.equal(first.official_course_first_rate,30);assert.equal(first.official_course_adjusted_first_rate,20);
  assert.equal(first.recent_course_first_rate,80);assert.equal(second.recent_course_first_rate,10);
  assert.equal(scenario(a,'2_SASHI').empirical_evidence.own_method_wins,8);
  assert.equal(scenario(b,'2_SASHI').empirical_evidence.own_method_wins,1);
  const without=structuredClone(input);delete without[1].recent_lane_scoring;
  assert.ok(forecast(good,{boats:without}).evidence.boats[1].head_score>forecast(bad,{boats:without}).evidence.boats[1].head_score);
});

test('FINAL freezes the saved PRE racer history and selects the newly exhibited course from that history',()=>{
  const priorRecords=[...history(2,2,repeat(win('差し'),8)),...history(2,3,repeat(win('まくり差し'),8),12)];
  const pre=forecast([entry(2,priorRecords)]),saved=baseline(pre.evidence),before=structuredClone(saved);
  const changedEntries=[entry(2,history(2,3,repeat(win('まくり'),10)))],current=boats();
  current[1].observed_course=3;current[2].observed_course=2;
  const result=forecast(changedEntries,{boats:current,stage:'FINAL',now:finalNow,complete:true,baseline:saved});
  assert.equal(result.evidence.boats[1].source_basis,'BASELINE_SNAPSHOT');
  assert.equal(result.evidence.boats[1].course,3);assert.equal(result.evidence.boats[1].course_sample_size,8);
  assert.equal(result.evidence.boats[1].selected_course_stats.winning_methods['まくり差し'],8);
  assert.equal(result.evidence.boats[1].selected_course_stats.winning_methods['まくり'],0);
  assert.equal(result.evidence.source_key,pre.evidence.source_key);assert.equal(result.evidence.history_changed,false);
  assert.ok(scenario(result,'2_MAKURISASHI').score>scenario(result,'2_MAKURI').score);
  assert.deepEqual(saved,before);
});

test('unrelated or future baselines cannot replace current empirical evidence',()=>{
  const before=forecast([entry(2,history(2,2,repeat(win('差し'),8)))]),base=baseline(before.evidence);
  const current=[entry(2,history(2,2,repeat(win('まくり'),8)))];
  for(const mutate of [
    value=>{value.race_id='different';},value=>{value.race_key='2026-11-26_24_06';},
    value=>{value.created_date='2026-11-26T04:50:00Z';},value=>{value.generated_at='2026-11-26T04:50:00Z';},
    value=>{value.stage='FINAL';},value=>{value.record_mode='REPLAY';},
    value=>{value.created_date='2026-11-26T00:59:00Z';},value=>{value.stage='DAY_BEFORE';},
  ]) {
    const wrong=structuredClone(base);mutate(wrong);
    const result=forecast(current,{stage:'FINAL',now:finalNow,complete:true,baseline:wrong});
    assert.equal(result.evidence.boats[1].source_basis,'CURRENT_SNAPSHOT');
    assert.equal(result.evidence.boats[1].selected_course_stats.winning_methods['まくり'],8);
  }
});

test('an empty saved PRE can gain newly observed history only with an explicit history-change record',()=>{
  const pre=forecast([]),result=forecast([entry(5,history(5,5,repeat(win('まくり差し'),8)))],
    {stage:'FINAL',now:finalNow,complete:true,baseline:baseline(pre.evidence)});
  assert.equal(result.evidence.boats[4].source_basis,'CURRENT_SNAPSHOT');
  assert.equal(result.evidence.history_changed,true);assert.notEqual(result.evidence.source_key,pre.evidence.source_key);
});

test('REPLAY excludes present-day racer histories and retains explicit uncalibrated semantics',()=>{
  const rows=[entry(5,history(5,5,repeat(win('まくり差し'),10)))],before=structuredClone(rows);
  const result=forecast(rows,{replay:true,stage:'FINAL',now:finalNow,complete:true});
  assert.equal(result.evidence.status,'UNAVAILABLE');assert.equal(result.evidence.revision,EMPIRICAL_SCENARIO_REVISION);
  assert.ok(result.evidence.boats.every(row=>row.source_ids.length===0));
  assert.equal(result.evidence.probability_calibrated,false);
  assert.ok(result.scenarios.every(row=>row.empirical_evidence.method_rate===null));
  assert.deepEqual(rows,before);
});