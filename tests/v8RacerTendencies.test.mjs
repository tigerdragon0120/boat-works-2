import test from 'node:test';
import assert from 'node:assert/strict';
import {buildRacerFrameTendencies,loadRacerFrameTendencies,emptyFrameTendencies,frameWindow,validatedEmpiricalRacerHistory} from '../base44/shared/v8RacerTendencies.js';
import {selectCaptureBaseline} from '../base44/shared/v8LiveCapture.js';
import {FORECAST_REVISION} from '../base44/shared/v8ForecastEngine.js';

const AS_OF='2026-11-26T00:00:00Z';
function evidence(id='a',method='逃げ',order=[1,2,3,4,5,6]){
  return {id,race_id:'race-'+id,race_key:'2026-11-25_24_'+(id==='a'?'01':'02'),race_date:'2026-11-25',venue_code:'24',race_number:id==='a'?1:2,
    result_trifecta:order.slice(0,3).join('-'),winner_boat:order[0],winner_register:String(4500+order[0]),winning_method:method,
    result_finished_at:'2026-11-25T08:00:00Z',captured_at:'2026-11-25T08:01:00Z',created_date:'2026-11-25T08:01:01.000000',
    source:{result_id:'result-'+id,provenance:'RACE_RESULT_AND_RACER_HISTORY',official_result_checked:true},
    boat_results:Array.from({length:6},(_,i)=>({boat_number:i+1,registration_number:String(4501+i),finish:order.indexOf(i+1)+1,
      entry_known:true,reported_course:6-i,course_verified:false,winning_method:i+1===order[0]?method:null}))};
}

function courseEvidence(id='a', method='差し', order=[6,1,2,3,4,5], courses=[1,3,4,5,6,2], raceNumber=1) {
  const row=evidence(id,method,order);
  row.race_number=raceNumber;row.race_key='2026-11-25_24_'+String(raceNumber).padStart(2,'0');
  row.source={...row.source,provenance:'OFFICIAL_RESULT_AND_OBSERVED_WEATHER',course_provenance:'OFFICIAL_RESULT',evidence_revision:'V8_EVIDENCE_3_WEATHER'};
  row.winner_course=courses[row.winner_boat-1];
  row.boat_results=row.boat_results.map(boat=>({...boat,actual_course:courses[boat.boat_number-1],course_verified:true,course_source:'OFFICIAL_RESULT'}));
  return row;
}

test('boat-number records use confirmed result counts and distinct known-method denominators',()=>{
  const rows=[evidence(),evidence('b','まくり',[3,1,2,4,5,6])],before=structuredClone(rows);
  const {profiles,summary}=buildRacerFrameTendencies({rows,asOf:AS_OF});
  const first=profiles.get('4501'),frame=first.frames['1'];
  assert.equal(summary.accepted_races,2);assert.equal(first.evidence_count,2);
  assert.equal(frame.sample_size,2);assert.equal(frame.first_rate,50);assert.equal(frame.top2_rate,100);
  assert.equal(frame.known_method_wins,1);assert.equal(frame.winning_methods['逃げ'],1);
  assert.equal(frame.opponent_wins_by_method['まくり'],1);assert.equal(frame.method_known_races,2);
  assert.equal(first.frames['6'].sample_size,0);assert.equal(first.frames['6'].first_rate,null);
  assert.equal(first.used_for_scoring,false);assert.equal(first.coverage,'APP_COLLECTED_ONLY');
  assert.deepEqual(rows,before);assert.equal(first.latest_source_at,'2026-11-25T08:01:01.000Z');
});

test('an unknown winning method is not a zero observation of a particular tactic',()=>{
  const row=evidence('a',null),{profiles}=buildRacerFrameTendencies({rows:[row],asOf:AS_OF});
  const frame=profiles.get('4501').frames['1'];
  assert.equal(frame.first_count,1);assert.equal(frame.known_method_wins,0);assert.equal(frame.method_known_races,0);
});

test('partial finishing order, changed identity, conflict, and invalid times are excluded',()=>{
  for(const mutate of [
    row=>{row.boat_results[5].finish=null;},row=>{row.boat_results[5].registration_number='4501';},
    row=>{row.result_trifecta='2-1-3';},row=>{row.winner_register='4999';},
    row=>{row.captured_at='2026-11-25T07:59:00Z';},row=>{row.source.result_id=null;},
  ]){
    const row=evidence();mutate(row);
    const result=buildRacerFrameTendencies({rows:[row],asOf:AS_OF});
    assert.equal(result.profiles.size,0);assert.equal(result.summary.rejected_races,1);
  }
});

test('duplicate race evidence is held; evidence captured after the cutoff cannot influence counts',()=>{
  const row=evidence(),duplicate={...structuredClone(row),id:'duplicate'};
  assert.equal(buildRacerFrameTendencies({rows:[row,duplicate],asOf:AS_OF}).profiles.size,0);
  duplicate.created_date='2026-11-26T01:00:00Z';duplicate.captured_at='2026-11-26T01:00:00Z';
  assert.equal(buildRacerFrameTendencies({rows:[row,duplicate],asOf:AS_OF}).profiles.get('4501').evidence_count,1);
  assert.equal(buildRacerFrameTendencies({rows:[duplicate],asOf:AS_OF}).profiles.size,0);
});

test('the 30-day window and no-data records preserve null rates and never infer course',()=>{
  assert.deepEqual(frameWindow(AS_OF),{window_start:'2026-10-28',window_end:'2026-11-26'});
  const row=evidence();row.race_date='2026-10-27';row.race_key='2026-10-27_24_01';
  assert.equal(buildRacerFrameTendencies({rows:[row],asOf:AS_OF}).profiles.size,0);
  assert.equal(emptyFrameTendencies({asOf:AS_OF}).frames['1'].first_rate,null);
  assert.equal(buildRacerFrameTendencies({rows:null,asOf:AS_OF}).profiles.size,0);
  const legacy=buildRacerFrameTendencies({rows:[evidence()],asOf:AS_OF}).profiles.get('4501');
  assert.equal(legacy.entry_tendencies.sample_size,0);assert.equal(legacy.courses['1'].first_rate,null);
  assert.deepEqual(legacy.empirical_history.records,[]);
});

test('complete internal ledger reads are cached without any external fetches',async()=>{
  let calls=0;const source=courseEvidence();
  source.large_unused_detail='unrelated source detail'.repeat(10000);
  const sr={V8PatternEvidence:{filter:async(_query,options)=>{
    calls++;
    assert.ok(Array.isArray(options.fields));
    assert.ok(options.fields.includes('source.provenance'));assert.ok(options.fields.includes('boat_results.entry_known'));
    assert.ok(options.fields.includes('boat_results.winning_method'));assert.equal(options.fields.includes('large_unused_detail'),false);
    assert.ok(options.fields.includes('boat_results.actual_course'));assert.ok(options.fields.includes('boat_results.course_verified'));
    assert.ok(options.fields.includes('boat_results.course_source'));assert.ok(options.fields.includes('winner_course'));
    return {items:[source],has_more:false,next_cursor:null};
  }}};
  const first=await loadRacerFrameTendencies(sr,{asOf:AS_OF});
  const next=await loadRacerFrameTendencies(sr,{asOf:'2026-11-26T00:01:00Z'});
  assert.equal(calls,1);assert.equal(first.profiles.size,6);assert.equal(next.summary.accepted_races,1);
  assert.equal(next.profiles.get('4506').entry_tendencies.inward_count,1);
  assert.deepEqual(first,buildRacerFrameTendencies({rows:[source],asOf:AS_OF}));
});

test('missing or incomplete ledgers are explicit and do not prevent the official course profile',async()=>{
  assert.equal((await loadRacerFrameTendencies({}, {asOf:AS_OF})).summary.status,'UNAVAILABLE');
  const sr={V8PatternEvidence:{filter:async()=>({items:[evidence()],has_more:true,next_cursor:null})}};
  const result=await loadRacerFrameTendencies(sr,{asOf:AS_OF});
  assert.equal(result.summary.status,'READ_FAILED');assert.equal(result.profiles.size,0);
});

test('FINAL prefers a current-model saved PRE over an old-model DAY_BEFORE and retains historical fallback',()=>{
  const old={id:'old',stage:'DAY_BEFORE',revision:'V8_FORECAST_3_SCENARIOS',generated_at:'2026-11-25T10:00:00Z'};
  const pre={id:'new-pre',stage:'PRE',revision:FORECAST_REVISION,generated_at:'2026-11-26T00:00:00Z'};
  const before=structuredClone([old,pre]);
  assert.equal(selectCaptureBaseline([old,pre]).id,pre.id);
  assert.equal(selectCaptureBaseline([old]).id,old.id);
  assert.deepEqual([old,pre],before);
});

test('FINAL compares with an appended PRE that first captured the shared WAKU10 source',()=>{
  const old={id:'before-source',stage:'DAY_BEFORE',revision:FORECAST_REVISION,generated_at:'2026-11-25T10:00:00Z',
    provenance:{recent_lane_snapshot_id:null}};
  const pre={id:'with-source',stage:'PRE',revision:FORECAST_REVISION,generated_at:'2026-11-26T00:00:00Z',
    provenance:{recent_lane_snapshot_id:'shared-snapshot'}};
  const before=structuredClone([old,pre]);
  assert.equal(selectCaptureBaseline([old,pre]).id,pre.id);
  assert.deepEqual([old,pre],before);
});

function compatibleV6Baseline(stage='PRE',id='v6-pre',at='2026-11-26T00:00:00Z'){
  const tickets=['1-2-3','1-2-4','1-3-2','1-3-4','1-4-2','1-4-3'];
  return {id,stage,revision:'V8_FORECAST_6_FINAL_SELECTION',record_mode:'LIVE',generated_at:at,
    provenance:{recent_lane_snapshot_id:'saved-waku10',venue_snapshot_id:'saved-venue'},
    final_selection:{revision:'V8_FINAL_SELECTION_1',policy_revision:'V8_RULE_BUY_1',stage,status:'WATCH',
      tickets,ticket_count:tickets.length,head_boats:[1],ranked_tickets:tickets.map((ticket,index)=>({ticket,rank:index+1,score:70-index}))}};
}

test('a valid rich V6 policy-1 PRE outranks an older legacy DAY_BEFORE after a forecast revision change',()=>{
  const old={id:'v3-day',stage:'DAY_BEFORE',revision:'V8_FORECAST_3_SCENARIOS',generated_at:'2026-11-25T10:00:00Z'};
  const previous=compatibleV6Baseline(),rows=[old,previous],before=structuredClone(rows);
  assert.equal(selectCaptureBaseline(rows).id,previous.id);
  assert.equal(selectCaptureBaseline([...rows].reverse()).id,previous.id);
  assert.deepEqual(rows,before);
  const current={id:'v7-pre',stage:'PRE',revision:FORECAST_REVISION,generated_at:'2026-11-26T00:01:00Z'};
  assert.equal(selectCaptureBaseline([...rows,current]).id,current.id);
});

test('compatible previous baselines preserve source richness, stage priority and latest enriched snapshots',()=>{
  const first=compatibleV6Baseline(),later=compatibleV6Baseline('PRE','v6-later','2026-11-26T00:02:00Z');
  const day=compatibleV6Baseline('DAY_BEFORE','v6-day','2026-11-25T10:00:00Z');
  assert.equal(selectCaptureBaseline([later,first]).id,later.id);
  assert.equal(selectCaptureBaseline([later,first,day]).id,day.id);
  const venueOnlyDay=structuredClone(day);delete venueOnlyDay.provenance.recent_lane_snapshot_id;
  assert.equal(selectCaptureBaseline([venueOnlyDay,first]).id,first.id);
});

test('missing or invalid previous selection metadata is not promoted over the historical fallback',()=>{
  const old={id:'v3-day',stage:'DAY_BEFORE',revision:'V8_FORECAST_3_SCENARIOS',generated_at:'2026-11-25T10:00:00Z'};
  for(const change of [row=>delete row.final_selection,row=>row.final_selection.revision='UNKNOWN',
    row=>row.final_selection.policy_revision='V8_RULE_BUY_2',row=>row.final_selection.head_boats=[3],
    row=>row.final_selection.ticket_count=7,row=>row.final_selection.tickets[1]=row.final_selection.tickets[0],
    row=>row.final_selection.ranked_tickets[0].ticket='3-1-2',row=>row.record_mode='REPLAY']){
    const previous=compatibleV6Baseline();change(previous);const rows=[old,previous],before=structuredClone(rows);
    assert.equal(selectCaptureBaseline(rows).id,old.id);assert.deepEqual(rows,before);
  }
});

test('explicit V3 repair preserves one racer sample and never rewrites earlier-asOf evidence',()=>{
 const old=evidence(),next={...structuredClone(old),id:'repair',captured_at:'2026-11-25T09:00:00Z',created_date:'2026-11-25T09:00:01Z',source:{...old.source,provenance:'OFFICIAL_RESULT_AND_OBSERVED_WEATHER',evidence_revision:'V8_EVIDENCE_3_WEATHER',supersedes_evidence_ids:[old.id]}};
 const after=buildRacerFrameTendencies({rows:[old,next],asOf:AS_OF});assert.equal(after.summary.accepted_races,1);assert.deepEqual(after.profiles.get('4501').source_ids,['repair']);
 const before=buildRacerFrameTendencies({rows:[old,next],asOf:'2026-11-25T08:30:00Z'});assert.deepEqual(before.profiles.get('4501').source_ids,[old.id]);
 const partial={...next,source:{...next.source,official_result_checked:false}};assert.deepEqual(buildRacerFrameTendencies({rows:[old,partial],asOf:AS_OF}).profiles.get('4501').source_ids,[old.id]);
 for(const changed of [{...next,result_trifecta:'1-3-2'},{...next,winning_method:'差し'},{...next,source:{...next.source,supersedes_evidence_ids:[]}}])assert.equal(buildRacerFrameTendencies({rows:[old,changed],asOf:AS_OF}).profiles.size,0);
});

test('verified actual-course outcomes and inward moves remain distinct from boat-number results',()=>{
  const rows=[courseEvidence(),courseEvidence('b','逃げ',[1,6,2,3,4,5],[1,3,4,5,6,2],2),
    courseEvidence('c',null,[6,1,2,3,4,5],[1,3,4,5,6,2],3)],before=structuredClone(rows);
  const {profiles,summary}=buildRacerFrameTendencies({rows,asOf:AS_OF});
  const racer=profiles.get('4506'),course=racer.courses['2'];
  assert.equal(summary.verified_course_races,3);assert.equal(summary.unverified_course_races,0);
  assert.equal(racer.frames['6'].sample_size,3);assert.equal(racer.frames['2'].sample_size,0);
  assert.equal(course.sample_size,3);assert.equal(course.first_count,2);assert.equal(course.first_rate,66.667);
  assert.equal(course.method_known_races,2);assert.equal(course.known_method_wins,1);
  assert.equal(course.winning_methods['差し'],1);assert.equal(course.winning_methods['逃げ'],0);
  assert.equal(course.opponent_wins_by_method['逃げ'],1);
  assert.equal(course.method_joint_rates['差し'],50);assert.equal(course.winning_method_shares['差し'],100);
  assert.equal(course.unknown_method_races,1);assert.equal(course.unknown_method_wins,1);
  assert.equal(course.avg_st,null);assert.equal(course.avg_st_sample_size,0);
  assert.equal(racer.entry_tendencies.sample_size,3);assert.equal(racer.entry_tendencies.inward_count,3);
  assert.equal(racer.entry_tendencies.by_frame['6'].course_counts['2'],3);
  assert.equal(racer.entry_tendencies.by_frame['2'].sample_size,0);
  assert.equal(racer.empirical_history.records[1].winning_method,null);
  assert.equal(racer.empirical_history.records[1].race_winning_method,'逃げ');
  assert.deepEqual(rows,before);
});

test('actual courses require a complete official permutation, without discarding valid frame outcomes',()=>{
  for(const mutate of [
    row=>{row.boat_results[5].actual_course=1;},row=>{row.boat_results[4].actual_course=null;},
    row=>{row.boat_results[5].course_verified=false;},row=>{row.boat_results[5].course_source='EXHIBITION';},
    row=>{row.source.course_provenance='NOT_VERIFIED';},row=>{row.winner_course=5;},
  ]) {
    const row=courseEvidence();mutate(row);
    const {profiles,summary}=buildRacerFrameTendencies({rows:[row],asOf:AS_OF});
    assert.equal(summary.accepted_races,1);assert.equal(summary.unverified_course_races,1);
    assert.equal(profiles.get('4506').frames['6'].first_count,1);
    assert.equal(profiles.get('4506').entry_tendencies.sample_size,0);
  }
});

test('empirical history excludes current target and future availability and accepts earlier same-day races',()=>{
  const rows=[courseEvidence(),courseEvidence('b','まくり',[3,1,2,4,5,6],[1,2,3,4,5,6],2)];
  const profile=buildRacerFrameTendencies({rows,asOf:AS_OF}).profiles.get('4506');
  const race={id:'race-b',race_key:'2026-11-25_24_02',race_date:'2026-11-25',deadline:'2026-11-25T08:30:00Z'};
  const selected=validatedEmpiricalRacerHistory(profile,{registrationNumber:'4506',race,asOf:'2026-11-25T08:20:00Z'});
  assert.equal(selected.status,'READY');assert.equal(selected.records.length,1);assert.deepEqual(selected.source_ids,['a']);
  assert.equal(selected.summary.excluded_target_count,1);assert.equal(selected.entry_tendencies.inward_count,1);
  const early=validatedEmpiricalRacerHistory(profile,{registrationNumber:'4506',race,asOf:'2026-11-25T08:00:30Z'});
  assert.equal(early.status,'NO_DATA');assert.equal(early.summary.excluded_future_count,1);
  assert.equal(validatedEmpiricalRacerHistory(profile,{registrationNumber:'9999',race,asOf:AS_OF}).status,'NO_DATA');
  const postRace=structuredClone(profile);postRace.empirical_history.records[0].available_at='2026-11-25T08:29:01Z';
  assert.equal(validatedEmpiricalRacerHistory(postRace,{registrationNumber:'4506',race,asOf:AS_OF}).records.length,0);
});

test('append-only repairs enrich unknown courses, never alter known courses, and retain an earlier complete source',()=>{
  const old=evidence(),repair=courseEvidence('repair','逃げ',[1,2,3,4,5,6],[1,3,4,5,6,2]);
  repair.race_id=old.race_id;repair.captured_at='2026-11-25T09:00:00Z';repair.created_date='2026-11-25T09:00:01Z';
  repair.source.supersedes_evidence_ids=[old.id];
  const rows=[old,repair],after=buildRacerFrameTendencies({rows,asOf:AS_OF}).profiles.get('4506');
  assert.equal(after.entry_tendencies.inward_count,1);assert.deepEqual(after.entry_tendencies.source_ids,['repair']);
  assert.equal(buildRacerFrameTendencies({rows,asOf:'2026-11-25T08:30:00Z'}).profiles.get('4506').entry_tendencies.sample_size,0);
  const conflicting=structuredClone(repair),known=courseEvidence('a','逃げ',[1,2,3,4,5,6],[1,2,3,4,5,6]);
  assert.equal(buildRacerFrameTendencies({rows:[known,conflicting],asOf:AS_OF}).profiles.size,0);
  const incomplete=structuredClone(repair);
  incomplete.boat_results.forEach(boat=>{boat.actual_course=null;boat.course_verified=false;boat.course_source='UNVERIFIED_HISTORY';});
  incomplete.winner_course=null;incomplete.source.course_provenance='NOT_VERIFIED';
  const retained=buildRacerFrameTendencies({rows:[known,incomplete],asOf:AS_OF}).profiles.get('4506');
  assert.deepEqual(retained.source_ids,['repair']);assert.deepEqual(retained.entry_tendencies.source_ids,['a']);
  assert.equal(retained.courses['6'].sample_size,1);
});

test('source chronology uses updated availability and refuses invalid dates or delayed updates',()=>{
  const updated=courseEvidence();updated.updated_date='2026-11-26T01:00:00Z';
  assert.equal(buildRacerFrameTendencies({rows:[updated],asOf:AS_OF}).profiles.size,0);
  for(const mutate of [
    row=>{row.updated_date='2026-11-25T07:00:00Z';},row=>{row.updated_date='invalid';},
    row=>{row.result_finished_at='2026-11-23T08:00:00Z';},
    row=>{row.venue_code='25';row.race_key='2026-11-25_25_01';},
  ]) {
    const row=courseEvidence();mutate(row);
    assert.equal(buildRacerFrameTendencies({rows:[row],asOf:AS_OF}).profiles.size,0);
  }
});

test('empirical boundary rejects tampered identities, course source, duplicate races, methods, and chronology',()=>{
  const profile=buildRacerFrameTendencies({rows:[courseEvidence()],asOf:AS_OF}).profiles.get('4501');
  const race={id:'future',race_key:'2026-11-26_24_01',race_date:'2026-11-26',deadline:'2026-11-26T08:30:00Z'};
  const args={registrationNumber:'4501',race,asOf:AS_OF};
  for(const mutate of [
    record=>{record.registration_number='9999';},record=>{record.course_verified=false;},
    record=>{record.course_source='HISTORY';},record=>{record.actual_course=0;},
    record=>{record.winning_method='差し';},record=>{record.race_winning_method='直まくり';},
    record=>{record.finish=1;},record=>{record.captured_at='2026-11-25T07:59:00Z';},
  ]) {
    const bad=structuredClone(profile);mutate(bad.empirical_history.records[0]);
    assert.equal(validatedEmpiricalRacerHistory(bad,args).records.length,0);
  }
  const duplicate=structuredClone(profile);duplicate.empirical_history.records.push(structuredClone(duplicate.empirical_history.records[0]));
  assert.equal(validatedEmpiricalRacerHistory(duplicate,args).summary.duplicate_races,1);
  const tampered=structuredClone(profile);tampered.courses['1'].first_count=9999;tampered.entry_tendencies.inward_count=9999;
  const result=validatedEmpiricalRacerHistory(tampered,args);
  assert.equal(result.courses['1'].first_count,0);assert.equal(result.entry_tendencies.inward_count,0);
});
