import test from 'node:test';
import assert from 'node:assert/strict';
import {buildRaceForecast} from '../base44/shared/v8ForecastEngine.js';
import {recentLaneSourceUrl,summarizeRecentLaneHistory} from '../base44/shared/v8RecentLaneSource.js';

const frame=[1,2,3,4,5,6],preNow='2026-11-30T06:30:00Z',finalNow='2026-11-30T07:40:00Z';
const race={id:'entry-integration',race_key:'2026-11-30_24_09',race_date:'2026-11-30',venue_code:'24',race_number:9,
  deadline:'2026-11-30T08:00:00Z',race_name:'予選',status:'scheduled',updated_date:'2026-11-29T09:00:00Z',is_womens:false};
function profile(boat){
  const results={1:[60,10,10,5,5,10],2:[40,20,20,6,7,7],3:[5,25,20,20,15,15]};
  const fields=['first_count','second_count','third_count','fourth_count','fifth_count','sixth_count'];
  return {revision:'V8_RACER_PROFILE_1',registration_number:String(4600+boat),player_name:'選手'+boat,
    source:{dataset_key:'period-a',term_key:'2027_FIRST',term_start_date:'2026-05-01',term_end_date:'2026-10-31',
      available_at:'2026-11-22T00:00:00Z',source_url:'https://www.boatrace.jp/official-file',source_file:'fan2610.txt',checksum:'abc'},
    courses:Object.fromEntries(frame.map(course=>[String(course),{course,sample_size:100,
      ...Object.fromEntries(fields.map((field,index)=>[field,(results[course]||[10,20,20,20,15,15])[index]])),
      avg_st:.16,avg_st_rank:3,f_count:0,l_count:0}])),
    course_priors:Object.fromEntries(frame.map(course=>[String(course),{sample_size:1000,
      first_rate:10,second_rate:20,third_rate:20,top2_rate:30,top3_rate:50,avg_st:.19,avg_st_rank:3.5}]))};
}
function entries(){return frame.map(boat=>({id:'e'+boat,race_id:race.id,race_key:race.race_key,race_date:race.race_date,
  boat_number:boat,registration_number:String(4600+boat),player_name:'選手'+boat,national_win_rate:6,
  national_2rate:40,local_win_rate:6,avg_st:.17,motor_2rate:40,section_finishes:'3-3-3',
  updated_date:'2026-11-29T09:00:00Z',v8_racer_profile:profile(boat)}));}
function recent(entry,target=2,extra={}){
  const history=Array.from({length:10},(_,index)=>({course:index<9?target:entry.boat_number,
    course_inferred:false,finish_order:2,finish_status:null,code:null}));
  const {ok,...summary}=summarizeRecentLaneHistory(history);assert.equal(ok,true);
  return {revision:'V8_RECENT_LANE_1',source:'BOATCAST_WAKU10',status:'READY',race_id:race.id,race_key:race.race_key,
    boat_number:entry.boat_number,registration_number:entry.registration_number,source_name:entry.player_name,
    identity_status:'MATCHED_NAME_AND_ENTRY',snapshot_id:'snap-'+entry.boat_number,snapshot_key:'snapshot-a',row_hash:'hash-'+target,
    source_url:recentLaneSourceUrl(race),fetched_at:'2026-11-30T06:00:00Z',available_at:'2026-11-30T06:01:00Z',
    denominator_rule:'KNOWN_STARTS_EXCLUDING_ABSENT',history,...summary,...extra};
}
const withMove=()=>{const input=entries();input[5].v8_recent_lane=recent(input[5]);return input;};
function forecast(input=withMove(),extra={}){
  const out=buildRaceForecast({race,entries:input,stage:'PRE',now:preNow,...extra});assert.equal(out.ok,true,out.reason);return out.record;
}
const baseline=()=>({...forecast(),id:'frozen-pre',created_date:'2026-11-30T06:30:00.100Z'});
function exhibition(input=withMove(),order=[1,2,6,3,4,5]){
  return input.map(entry=>({...entry,exhibition_course:order.indexOf(entry.boat_number)+1,exhibition_time:6.8,
    exhibition_st:.15,updated_date:'2026-11-30T07:35:00Z'}));
}
function deepFreeze(value){if(value&&typeof value==='object'){for(const child of Object.values(value))deepFreeze(child);Object.freeze(value);}return value;}

test('PRE entry estimation changes course evidence and scenario methods while tickets retain the actual boat numbers',()=>{
  const before=forecast(entries()),after=forecast(),six=after.boats[5];
  assert.deepEqual(after.entry_evidence.selected_order,[1,6,2,3,4,5]);
  assert.equal(six.expected_course,2);assert.equal(six.expected_course_basis,'HISTORY_ESTIMATE');assert.equal(six.observed_course,null);
  assert.equal(before.racer_evidence.boats[5].selected_course,6);assert.equal(after.racer_evidence.boats[5].selected_course,2);
  assert.equal(after.racer_evidence.boats[5].raw.first_rate,40);
  assert.equal(after.racer_evidence.boats[1].selected_course,3);assert.equal(after.racer_evidence.boats[1].raw.first_rate,5);
  assert.equal(after.empirical_evidence.boats[5].course,2);
  const sixSashi=after.scenarios.find(row=>row.key==='6_SASHI');assert.ok(sixSashi);
  assert.match(sixSashi.reason,/6号艇・想定2コース/);assert.ok(sixSashi.tickets.every(ticket=>ticket.startsWith('6-')));
  assert.ok(after.scenarios.some(row=>row.key==='6_MAKURI'));
  assert.ok(!after.scenarios.some(row=>row.key==='6_MAKURISASHI'));
  for(const scenario of after.scenarios)for(const ticket of scenario.tickets){
    assert.equal(Number(ticket[0]),scenario.leader);assert.equal(new Set(ticket.split('-')).size,3);
  }
  assert.notDeepEqual(after.research_ticket_rankings,before.research_ticket_rankings);
});

test('partially supplied old expectations cannot prevent the new model from constructing one coherent entry',()=>{
  const input=withMove();input[5].expected_entry_course=2;
  const after=forecast(input);assert.deepEqual(after.entry_evidence.selected_order,[1,6,2,3,4,5]);
  assert.equal(new Set(after.boats.map(row=>row.expected_course)).size,6);
});

test('complete FINAL uses observed courses for parameters and scenarios but freezes PRE expectations and snapshots',()=>{
  const saved=baseline(),input=exhibition();input[5].v8_recent_lane=recent(input[5],1,{snapshot_id:'later-snapshot',row_hash:'later-hash'});
  const savedText=JSON.stringify(saved),inputText=JSON.stringify(input);
  const after=forecast(deepFreeze(input),{stage:'FINAL',now:finalNow,baseline:deepFreeze(saved)});
  assert.equal(after.exhibition_complete,true);assert.equal(after.entry_evidence.baseline_reused,true);
  assert.deepEqual(after.entry_evidence.prior_order,[1,6,2,3,4,5]);
  assert.deepEqual(after.entry_evidence.selected_order,[1,2,6,3,4,5]);
  assert.equal(after.boats[5].expected_course,2);assert.equal(after.boats[5].observed_course,3);
  assert.equal(after.racer_evidence.boats[5].selected_course,3);assert.equal(after.racer_evidence.boats[5].raw.first_rate,5);
  assert.equal(after.empirical_evidence.boats[5].course,3);
  assert.equal(after.entry_evidence.boats[5].source_ids[0],'snap-6');
  assert.equal(after.recent_lane_evidence.boats[5].snapshot_id,'snap-6');
  assert.ok(after.scenarios.some(row=>row.key==='6_MAKURISASHI'));
  assert.ok(after.scenarios.filter(row=>row.leader===6).every(row=>row.tickets.every(ticket=>ticket.startsWith('6-'))));
  assert.equal(after.comparison.entry_changed,true);
  assert.equal(JSON.stringify(saved),savedText);assert.equal(JSON.stringify(input),inputText);
  assert.notEqual(after.forecast_key,saved.forecast_key);
});

test('missing or conflicting exhibition courses preserve the expected course model and hold BUY',()=>{
  for(const modify of [input=>delete input[2].exhibition_course,input=>input[5].exhibition_course=2,input=>input[5].exhibition_time=null]){
    const input=exhibition();modify(input);
    const out=forecast(input,{stage:'FINAL',now:finalNow,baseline:baseline()});
    assert.equal(out.exhibition_complete,false);assert.equal(out.quality,'PARTIAL');
    assert.equal(out.racer_evidence.boats[5].selected_course,2);assert.equal(out.empirical_evidence.boats[5].course,2);
    assert.deepEqual(out.entry_evidence.selected_order,[1,6,2,3,4,5]);
    assert.equal(out.entry_evidence.boats[5].observed_course,null);assert.notEqual(out.decision.status,'BUY');
    assert.ok(out.missing.includes('EXHIBITION_INCOMPLETE_OR_CONFLICTED'));
  }
});

test('the source identity changes PRE keys while a later calculation time leaves the saved logical key stable',()=>{
  const input=withMove(),original=forecast(input),later=forecast(input,{now:'2026-11-30T06:35:00Z'});
  assert.equal(later.entry_key,original.entry_key);assert.equal(later.forecast_key,original.forecast_key);
  assert.notEqual(later.generated_at,original.generated_at);
  assert.notEqual(original.forecast_key,forecast(entries()).forecast_key);
  input[5].v8_recent_lane=recent(input[5],3,{snapshot_id:'new-course-snapshot',row_hash:'new-course-hash'});
  const changed=forecast(input);assert.notEqual(changed.entry_key,original.entry_key);assert.notEqual(changed.forecast_key,original.forecast_key);
  assert.equal(changed.boats[5].expected_course,3);assert.equal(original.boats[5].expected_course,2);
  const final=exhibition();const saved=baseline();
  const firstFinal=forecast(final,{stage:'FINAL',now:finalNow,baseline:saved});
  final[5].exhibition_st=.2;
  const changedFinal=forecast(final,{stage:'FINAL',now:finalNow,baseline:saved});
  assert.notEqual(changedFinal.forecast_key,firstFinal.forecast_key);
});

test('DAY_BEFORE can estimate entry from already-available observations without consuming exhibition data',()=>{
  const input=withMove();input[5].v8_recent_lane=recent(input[5],2,{fetched_at:'2026-11-29T08:00:00Z',available_at:'2026-11-29T08:01:00Z'});
  const model=forecast(input,{stage:'DAY_BEFORE',now:'2026-11-29T10:00:00Z'});
  assert.equal(model.boats[5].expected_course,2);assert.equal(model.boats[5].observed_course,null);
  assert.equal(model.racer_evidence.boats[5].selected_course,2);assert.equal(model.provenance.exhibition_used,false);
  assert.notEqual(model.decision.status,'BUY');
});

test('fixed programs never infer pre-entry changes and retain an audit flag for a contradictory complete observation',()=>{
  const fixed={...race,race_name:'進入固定戦隊'},prior=forecast(withMove(),{race:fixed});
  assert.equal(prior.entry_evidence.status,'FIXED_ENTRY');assert.deepEqual(prior.entry_evidence.selected_order,frame);
  assert.equal(prior.boats[5].expected_course,6);assert.equal(prior.boats[5].expected_course_basis,'FIXED_ENTRY');
  const saved={...prior,id:'fixed-pre',created_date:'2026-11-30T06:30:00.100Z'};
  const actual=forecast(exhibition(),{race:fixed,stage:'FINAL',now:finalNow,baseline:saved});
  assert.equal(actual.entry_evidence.fixed_entry_conflict,true);assert.equal(actual.boats[5].expected_course,6);
  assert.equal(actual.boats[5].observed_course,3);assert.equal(actual.racer_evidence.boats[5].selected_course,3);
});
