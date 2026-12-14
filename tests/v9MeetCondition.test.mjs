import assert from 'node:assert/strict';
import test from 'node:test';
import {buildMeetConditionProfiles,meetConditionAdjustments,ENV_MIN_SAMPLES} from '../base44/shared/v9MeetCondition.js';

const RACERS=['1001','1002','1003','1004','1005','1006'];
const race=(number)=>({id:'r'+number,race_date:'2026-12-14',race_number:number,venue_code:'03',venue_name:'江戸川',
  wind_speed:3,wave_height:4,water_temp:18,air_temp:20,weather:'晴',wind_dir:'北'});
const result=(number,finishedAt)=>({race_id:'r'+number,is_finished:true,result_status:'RESULT_FINAL',finished_at:finishedAt,
  conditions:{weather:'晴',wind_speed:3,wave_height:4,wind_dir:'北'},
  boats:RACERS.map((_,index)=>({boat_number:index+1,finish_order:((index+number-1)%6)+1,
    course:index+1,st:0.15+index*0.01}))});
const entries=(number)=>RACERS.map((registration,index)=>({race_id:'r'+number,boat_number:index+1,
  registration_number:registration,racer_name:'選手'+registration,motor_number:index+1,
  exhibition_time:6.8+index*0.02,exhibition_st:0.15,entry_course:index+1,
  qualifying_rank:index+1,qualifying_point_rate:7.5-index*0.3,qualifying_scenario_score:60}));

const inputs={
  races:[race(1),race(2),race(3)],
  results:[result(1,'2026-12-14T01:00:00Z'),result(2,'2026-12-14T02:00:00Z'),result(3,'2026-12-14T03:00:00Z')],
  entries:[...entries(1),...entries(2),...entries(3)],
};

test('節間評価は評価時点より後に確定したレースを使わない',()=>{
  const {profiles}=buildMeetConditionProfiles({...inputs,raceDate:'2026-12-14',asOf:'2026-12-14T02:30:00Z'});
  assert.equal(profiles.length,6);
  for(const profile of profiles){
    assert.equal(profile.races_observed,2);
    assert.equal(profile.last_race_number,2);
    assert.equal(profile.provenance.result_ids.length,2);
    assert.equal(profile.provenance.future_excluded,true);
  }
});

test('環境値と安定板は取得できない項目を捏造しない',()=>{
  const {profiles}=buildMeetConditionProfiles({...inputs,raceDate:'2026-12-14',asOf:'2026-12-14T04:00:00Z'});
  const profile=profiles[0];
  assert.equal(profile.environment.stabilizer,null);
  assert.equal(profile.environment.shortened_course,null);
  assert.ok(profile.environment.unavailable.includes('STABILIZER'));
  assert.ok(profile.environment.unavailable.includes('SHORTENED_COURSE'));
  assert.equal(profile.provenance.no_imputation,true);
});

test('母数が足りない環境補正は行わず補正なしの値を使う',()=>{
  const early=buildMeetConditionProfiles({...inputs,raceDate:'2026-12-14',asOf:'2026-12-14T01:30:00Z'});
  const earlyProfile=early.profiles[0];
  assert.ok(earlyProfile.adjusted.band_samples<ENV_MIN_SAMPLES);
  assert.equal(earlyProfile.adjusted.applied,false);
  assert.equal(earlyProfile.adjusted.finish_delta_adj,earlyProfile.raw.finish_delta);
  const full=buildMeetConditionProfiles({...inputs,raceDate:'2026-12-14',asOf:'2026-12-14T04:00:00Z'});
  assert.equal(full.profiles[0].adjusted.applied,full.profiles[0].adjusted.band_samples>=ENV_MIN_SAMPLES);
});

test('開催が進むほど信頼度が上がる',()=>{
  const early=buildMeetConditionProfiles({...inputs,raceDate:'2026-12-14',asOf:'2026-12-14T02:30:00Z'}).profiles[0];
  const late=buildMeetConditionProfiles({...inputs,raceDate:'2026-12-14',asOf:'2026-12-14T04:00:00Z'}).profiles[0];
  assert.ok(late.confidence>early.confidence);
  assert.ok(late.races_observed>early.races_observed);
});

test('補正あり・なしの比較結果を必ず返す',()=>{
  const {validation,coverage}=buildMeetConditionProfiles({...inputs,raceDate:'2026-12-14',asOf:'2026-12-14T04:00:00Z'});
  assert.ok(validation.adjusted.races>=1);
  assert.ok(validation.raw.races>=1);
  assert.ok(['VALIDATED','REJECTED','INSUFFICIENT_SAMPLE'].includes(validation.verdict));
  assert.equal(validation.verdict,'INSUFFICIENT_SAMPLE');
  assert.equal(coverage.racers,6);
  assert.equal(coverage.env_min_samples,ENV_MIN_SAMPLES);
});

test('検証前は予想へ反映しない',()=>{
  const {profiles}=buildMeetConditionProfiles({...inputs,raceDate:'2026-12-14',asOf:'2026-12-14T04:00:00Z'});
  const map=new Map(profiles.map(profile=>[profile.registration_number,profile]));
  assert.equal(meetConditionAdjustments(inputs.entries.slice(0,6),map,{validated:false}).size,0);
  const applied=meetConditionAdjustments(inputs.entries.slice(0,6),map,{validated:true});
  assert.equal(applied.size,6);
  for(const value of applied.values())assert.ok(Math.abs(value.delta)<=0.75);
});