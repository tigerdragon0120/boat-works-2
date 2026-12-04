import test from 'node:test';
import assert from 'node:assert/strict';
import {isQualifyingRace,parseMeetFinishes,buildQualifyingMeetView} from '../src/components/race/qualifyingMeetView.js';

const race={id:'r1',race_key:'2026-12-05_02_01',race_type:'予選',race_name:'予選 1800m'};
const entry=(n,finishes,extra={})=>({race_id:race.id,boat_number:n,player_name:`選手${n}`,registration_number:String(4700+n),
  motor_number:20+n,section_finishes:finishes,...extra});

test('qualifying labels enable the panel; semifinal and final labels override a stale qualifying mode',()=>{
  assert.equal(isQualifyingRace(race),true);
  assert.equal(isQualifyingRace({prediction_logic_mode:'QUALIFYING'}),true);
  assert.equal(isQualifyingRace({race_type:'一般',race_name:'予選特賞'}),true);
  for(const race_type of ['準優勝戦','優勝戦','一般戦','選抜戦']){
    assert.equal(buildQualifyingMeetView({race_type,prediction_logic_mode:'QUALIFYING'}),null);
  }
  assert.equal(buildQualifyingMeetView({race_phase:'FINAL',race_name:'予選'}),null);
  assert.equal(buildQualifyingMeetView({}),null);
});

test('missing official rates are never substituted from section points, including first-day empty data',()=>{
  const view=buildQualifyingMeetView(race,[entry(1,'4-2-1',{section_points:7.6})]);
  assert.equal(view.rows[0].points,7.6);
  assert.equal(view.rows[0].rate,null);
  assert.equal(view.rows[0].rank,null);
  assert.equal(view.hasOfficial,false);
  assert.deepEqual(view.rows[1].finishes,[]);
  assert.equal(view.rows[1].points,null);
  assert.equal(view.rows[1].emptyLabel,'今節成績待ち');
  const first=buildQualifyingMeetView({...race,series_day:1},null);
  assert.equal(first.rows.length,6);
  assert.equal(first.rows[0].emptyLabel,'初日・成績待ち');
  assert.deepEqual(first.highlights,[]);
});

test('attention is capped at two with three observed starts; incidents, absences, and tiny samples are excluded',()=>{
  const entries=[entry(1,'1-2-3'),entry(2,'1-2'),entry(3,'F-1-2-3'),entry(4,'3-2-2',{is_absent:true}),entry(5,'1-3-5'),entry(6,'2-2-2')];
  const view=buildQualifyingMeetView(race,entries);
  assert.deepEqual(view.highlights.map(r=>r.n),[1,6]);
  assert.equal(view.rows.filter(r=>r.attention).length,2);
  assert.equal(view.rows[0].reason,'3走中3走が3着以内・1勝');
  for(const i of [1,2,3,4])assert.equal(view.rows[i].attention,null);
  assert.equal(view.rows[3].scratch,true);
  assert.deepEqual(buildQualifyingMeetView({...race,scratched_boats:[1,6]},entries).highlights.map(r=>r.n),[5]);
});

test('actual qualifying rank is displayed independently from form and is not inferred from finish order',()=>{
  const entries=[entry(1,'1',{qualifying_rank:'2',qualifying_point_rate:'9.50',section_points:10}),
    entry(2,'1-1-1',{series_rank:12,point_rate:8.1}),entry(3,'2-2',{qualifying_rank:0,qualifying_point_rate:''})];
  const view=buildQualifyingMeetView(race,entries);
  assert.equal(view.rows[0].attention,'予選上位');
  assert.equal(view.rows[0].reason,'予選順位 2位');
  assert.equal(view.rows[0].rate,9.5);
  assert.equal(view.rows[1].rank,12);
  assert.equal(view.rows[1].rate,8.1);
  assert.equal(view.rows[2].rank,null);
  assert.equal(view.rows[2].rate,null);
  assert.equal(view.hasOfficial,true);
});

test('forecast reference count requires matching race, boat, registration, and motor',()=>{
  const current=entry(1,'1-2-3'),meet={registration_number:'4701',motor_number:'21',runs:3};
  const forecast={race_id:race.id,race_key:race.race_key,boats:[{...current,meet_form:meet}]};
  const row=f=>buildQualifyingMeetView(race,[current],f).rows[0];
  assert.equal(row(forecast).forecastRuns,3);
  assert.equal(row({...forecast,race_id:'other'}).forecastRuns,null);
  assert.equal(row({...forecast,race_key:'other'}).forecastRuns,null);
  assert.equal(row({...forecast,record_mode:'REPLAY'}).forecastRuns,null);
  assert.equal(row({...forecast,boats:[{...forecast.boats[0],registration_number:'9999'}]}).forecastRuns,null);
  assert.equal(row({...forecast,boats:[{...forecast.boats[0],meet_form:{...meet,motor_number:'99'}}]}).forecastRuns,null);
  assert.equal(row({...forecast,boats:[{...forecast.boats[0],meet_form:{...meet,registration_number:'9999'}}]}).forecastRuns,null);
  assert.deepEqual(row({...forecast,boats:[{...forecast.boats[0],registration_number:'9999'}]}).finishes,['1','2','3']);
});

test('entries from another race and conflicting registrations cannot supply form or attention',()=>{
  const entries=[entry(1,'1-1-1',{race_id:'other'}),entry(2,'1-1-1'),entry(2,'6-6-6',{registration_number:'9999'})];
  const view=buildQualifyingMeetView(race,entries);
  assert.deepEqual(view.rows[0].finishes,[]);
  assert.deepEqual(view.rows[1].finishes,[]);
  assert.equal(view.rows[1].emptyLabel,'選手情報が一致しません');
  assert.deepEqual(view.highlights,[]);
  const absentForecast={race_id:race.id,boats:[{boat_number:3,registration_number:'4703',player_name:'予想の選手',active:false}]};
  assert.equal(buildQualifyingMeetView(race,[],absentForecast).rows[2].scratch,true);
});

test('finish parsing preserves accident symbols and rejects ambiguous or malformed histories',()=>{
  assert.deepEqual(parseMeetFinishes('１-２-F-L1-妨-欠'),['1','2','F','L1','妨','欠']);
  assert.deepEqual(parseMeetFinishes([1,2,'S1',3]),['1','2','S1','3']);
  for(const value of [null,'—','11-2-3','1-未知-3','1st-2nd',{}])assert.deepEqual(parseMeetFinishes(value),[]);
});

test('display derivation leaves entries and the selected forecast unchanged',()=>{
  const entries=[entry(1,'4-2-1',{section_points:7.6}),entry(2,'3-6-3'),entry(3,'5-3-2')];
  const forecast={race_id:race.id,boats:[{...entries[0]}]};
  const before=JSON.stringify({race,entries,forecast});
  const view=buildQualifyingMeetView(race,entries,forecast);
  assert.deepEqual(view.highlights.map(r=>r.n),[1,3]);
  assert.equal(JSON.stringify({race,entries,forecast}),before);
});
