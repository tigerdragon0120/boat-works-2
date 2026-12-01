import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {buildRacerParameters} from '../base44/shared/v8RacerParameters.js';
import {applyVenueToScenarios} from '../base44/shared/v8FinalTickets.js';
import {rankScenarioTicketCandidates} from '../base44/shared/v8ScenarioTickets.js';
import {buildRaceForecast} from '../base44/shared/v8ForecastEngine.js';
import {parseOfficialVenueProfile,venueProfileSnapshotKey} from '../base44/shared/v8VenueProfileSource.js';

const race={id:'r',race_key:'2026-12-01_03_01',race_date:'2026-12-01',venue_code:'03',race_number:1,
  deadline:'2026-12-01T02:00:00Z',status:'scheduled',updated_date:'2026-11-30T12:00:00Z'};
const now='2026-12-01T01:00:00Z';

function profile(number){
  return {revision:'V8_RACER_PROFILE_1',registration_number:String(4500+number),player_name:'選手'+number,
    source:{dataset_key:'period-a',term_key:'2027_FIRST',term_start_date:'2026-05-01',term_end_date:'2026-10-31',
      available_at:'2026-11-22T00:00:00Z',source_url:'https://www.boatrace.jp/official-file',source_file:'fan2610.txt',checksum:'abc'},
    courses:Object.fromEntries(Array.from({length:6},(_,index)=>[String(index+1),{course:index+1,sample_size:15,
      first_count:4,second_count:3,third_count:2,fourth_count:2,fifth_count:2,sixth_count:2,
      first_rate:26.667,second_rate:20,third_rate:13.333,top2_rate:46.667,top3_rate:60,avg_st:.16,avg_st_rank:3,f_count:0,l_count:0}])),
    course_priors:Object.fromEntries(Array.from({length:6},(_,index)=>[String(index+1),{sample_size:28000,
      first_rate:index===0?55.108:13.756,second_rate:20,third_rate:18,top2_rate:index===0?75:34,top3_rate:index===0?93:52,avg_st:.19,avg_st_rank:3.5}]))};
}
const entries=()=>Array.from({length:6},(_,index)=>({id:'e'+index,race_id:'r',race_key:race.race_key,race_date:race.race_date,
  boat_number:index+1,registration_number:String(4501+index),player_name:'選手'+(index+1),entry_course:index+1,
  national_win_rate:6,local_win_rate:6,national_2rate:40,motor_2rate:40,avg_st:.18,section_points:6,
  updated_date:'2026-11-30T12:00:00Z',v8_racer_profile:profile(index+1)}));
const venueCourses={1:{first_rate:47.1,second_rate:20.2,third_rate:13.1,top2_rate:67.3,top3_rate:80.4},
  2:{first_rate:16.7,second_rate:22.7,third_rate:20.1,top2_rate:39.4,top3_rate:59.5},
  3:{first_rate:14.5,second_rate:19.4,third_rate:18,top2_rate:33.9,top3_rate:51.9},
  4:{first_rate:11.9,second_rate:14.9,third_rate:18.1,top2_rate:26.8,top3_rate:44.9},
  5:{first_rate:7.6,second_rate:16.2,third_rate:16,top2_rate:23.8,top3_rate:39.8},
  6:{first_rate:3.7,second_rate:8.3,third_rate:16.4,top2_rate:12,top3_rate:28.4}};

const build=venue=>buildRacerParameters({race,entries:entries(),stage:'PRE',now,venueCourses:venue});

test('the venue course rate is preferred as the prior and keeps more of the racer record',()=>{
  const withVenue=build(venueCourses).boats[1],national=build(null).boats[1];
  assert.equal(withVenue.course_prior_source,'VENUE_COURSE');
  assert.equal(national.course_prior_source,'NATIONAL_COURSE');
  // n=15, strength 5 -> w=0.75
  assert.equal(withVenue.adjusted.first_rate,Math.round((26.667*.75+16.7*.25)*1000)/1000);
  assert.equal(national.adjusted.first_rate,Math.round((26.667*.75+13.756*.25)*1000)/1000);
  assert.ok(withVenue.adjusted.first_rate>national.adjusted.first_rate);
  // The previous model keeps the national prior at strength 20 in both cases.
  assert.equal(withVenue.adjusted_previous.first_rate,national.adjusted_previous.first_rate);
  assert.equal(withVenue.adjusted_previous.first_rate,Math.round((26.667*(15/35)+13.756*(20/35))*1000)/1000);
});

test('ST and ST rank keep their previous correction in every case',()=>{
  const withVenue=build(venueCourses).boats[1],national=build(null).boats[1];
  assert.equal(withVenue.adjusted.avg_st,.177);
  assert.equal(withVenue.adjusted.avg_st,national.adjusted.avg_st);
  assert.equal(withVenue.reliability,.75);
  assert.equal(withVenue.reliability_previous,Math.round(15/35*1000)/1000);
});

test('an incomplete venue row falls back to the national course average',()=>{
  const incomplete={...venueCourses,2:{first_rate:16.7,second_rate:22.7}};
  const row=build(incomplete).boats[1];
  assert.equal(row.course_prior_source,'NATIONAL_COURSE');
  assert.equal(row.adjusted.first_rate,Math.round((26.667*.75+13.756*.25)*1000)/1000);
});

test('the venue course rate is not blended again after entering the prior',()=>{
  const boats=entries().map(row=>({boat_number:row.boat_number,active:true,expected_course:row.entry_course,score:50,
    racer_parameters:{course_prior_source:'VENUE_COURSE'}}));
  const scenario=(source)=>({key:'2_MAKURI',label:'2号艇 まくり',leader:2,method:'MAKURI',score:31.092,current_model_score:31.642,
    beneficiaries:[1,3,4],empirical_evidence:{revision:'V8_EMPIRICAL_SCENARIOS_1',course_prior_source:source}});
  const evidence=()=>({profile:{snapshot_id:'v1',courses:venueCourses},used:false});
  const deduped=applyVenueToScenarios({scenarios:[scenario('VENUE_COURSE')],boats,venueEvidence:evidence(),stage:'PRE'})[0];
  const applied=applyVenueToScenarios({scenarios:[scenario('NATIONAL_COURSE')],boats,venueEvidence:evidence(),stage:'PRE'})[0];
  assert.equal(deduped.venue_evidence.deduped,true);
  assert.equal(deduped.score,31.092);
  assert.equal(deduped.score_without_venue,31.092);
  assert.equal(applied.venue_evidence.deduped,false);
  assert.notEqual(applied.score,applied.score_without_venue);
  // The previous model keeps its earlier venue blend either way.
  assert.equal(deduped.current_model_score,applied.current_model_score);
});

const karatsu={id:'race-x',race_key:'2026-11-26_23_05',race_date:'2026-11-26',venue_code:'23',venue_name:'唐津',race_number:5,
  deadline:'2026-11-26T05:00:00Z',status:'scheduled',updated_date:'2026-11-25T12:00:00Z'};
const html=await readFile(new URL('./fixtures/official_venue_20261126_23.html',import.meta.url),'utf8');
const parsed=await parseOfficialVenueProfile(html,{venueCode:'23',fetchedAt:'2026-11-26T00:20:00Z'});
const venueProfile=()=>({...structuredClone(parsed.profile),snapshot_id:'venue-saved',
  snapshot_key:venueProfileSnapshotKey('23','2026-10-31'),available_at:'2026-11-26T00:21:00Z'});
const karatsuEntries=()=>Array.from({length:6},(_,index)=>({id:'k'+index,race_id:karatsu.id,race_key:karatsu.race_key,
  race_date:karatsu.race_date,boat_number:index+1,registration_number:String(4501+index),player_name:'選手'+(index+1),
  entry_course:index+1,national_win_rate:6,local_win_rate:6,national_2rate:40,motor_2rate:40,avg_st:.18,section_points:6,
  updated_date:'2026-11-25T12:00:00Z',v8_racer_profile:profile(index+1)}));

test('a saved venue profile becomes the course prior and is applied only once',()=>{
  const preNow='2026-11-26T01:00:00Z';
  const withVenue=buildRaceForecast({race:karatsu,entries:karatsuEntries(),stage:'PRE',now:preNow,venueProfile:venueProfile()}).record;
  const without=buildRaceForecast({race:karatsu,entries:karatsuEntries(),stage:'PRE',now:preNow}).record;
  assert.equal(withVenue.racer_evidence.boats[0].course_prior_source,'VENUE_COURSE');
  assert.equal(without.racer_evidence.boats[0].course_prior_source,'NATIONAL_COURSE');
  assert.ok(withVenue.scenarios.every(row=>row.venue_evidence.deduped===true));
  assert.ok(withVenue.scenarios.every(row=>row.score===row.score_without_venue));
  assert.equal(withVenue.provenance.venue_used,true);
  // The comparison record's previous model keeps the earlier correction.
  const previous=record=>Object.fromEntries(record.empirical_evidence.boats.map(row=>[row.boat_number,row.current_model_head_score]));
  assert.deepEqual(previous(withVenue),previous(without));
});

test('ticket role scores do not blend the venue 2nd/3rd rate a second time',()=>{
  const boats=entries().map(row=>({boat_number:row.boat_number,active:true,expected_course:row.entry_course,score:50,
    racer_parameters:{second_finish_score:20,third_finish_score:18,role_finish_used:true,course_prior_source:'VENUE_COURSE'}}));
  const scenario={key:'2_MAKURI',label:'2号艇 まくり',leader:2,method:'MAKURI',score:31.092,beneficiaries:[1,3],
    empirical_evidence:{revision:'V8_EMPIRICAL_SCENARIOS_1',course_prior_source:'VENUE_COURSE'}};
  const rows=rankScenarioTicketCandidates({scenario,boats,stage:'PRE',venueProfile:{courses:venueCourses}});
  assert.ok(rows.length>0);
  assert.ok(rows.every(row=>row.components.second_venue_rate_weight===0&&row.components.third_venue_rate_weight===0));
  assert.ok(rows.every(row=>row.components.role_basis==='FOLLOWER_ROLE_QUALITY'));
});