import test from 'node:test';
import assert from 'node:assert/strict';
import {describeVenueMeet,normalizeMeetGrade,formatMeetRaceNumbers} from '../src/lib/venueMeetInfo.js';

const date='2026-12-05',venue='19';
const row=(number,extra={})=>({race_date:date,venue_code:venue,race_number:number,race_name:'一般 1800m',...extra});
const source=(fields,extra={})=>({provider:'BOATRACE_OFFICIAL',revision:'BOAT_MEET_METADATA_1',race_date:date,venue_code:venue,
  source_url:'https://boatrace.jp/owpc/pc/race/racelist',fetched_at:date+'T00:00:00Z',verified_fields:fields,...extra});
const view=rows=>describeVenueMeet(rows,{date});

test('SG, PG1, G1, G2, G3 and explicit general grades normalize without inventing missing grades',()=>{
  for(const [input,expected] of [['SG','SG'],['PG1','PG1'],['ＰＧⅠ','PG1'],['G1','G1'],['ＧⅡ','G2'],['GIII','G3'],['GENERAL','一般'],['一般','一般']]){
    assert.equal(normalizeMeetGrade(input),expected);
    assert.equal(view([row(1,{grade:input})]).grade,expected);
  }
  for(const input of ['',null,undefined,'UNKNOWN','開催中'])assert.equal(normalizeMeetGrade(input),null);
  assert.equal(view([row(1)]).gradeLabel,'グレード未取得');
  assert.equal(view([row(1,{grade:'G1'}),row(2,{grade:'G3'})]).gradeLabel,'グレード確認中');
});

test('only field-level official provenance for this date and venue outranks conflicting legacy values',()=>{
  const general=row(1,{grade:'GENERAL',series_day:2,series_total_days:6});
  const official=row(2,{grade:'G1',series_day:3,series_total_days:6,series_metadata_source:source(['grade','series_day','series_total_days'])});
  const result=view([general,official]);
  assert.equal(result.grade,'G1');assert.equal(result.scheduleLabel,'6日間・3日目');
  for(const invalid of [{provider:'OTHER'},{race_date:'2026-12-04'},{venue_code:'02'},{verified_fields:[]}]){
    assert.equal(view([general,{...official,series_metadata_source:source(['grade'],invalid)}]).grade,null);
  }
  assert.equal(view([general,{...official,series_metadata_source:'BOATRACE_OFFICIAL'}]).grade,null);
  const partial={...official,series_metadata_source:source(['series_day'])};
  assert.equal(view([general,partial]).grade,null);
  assert.equal(view([general,partial]).scheduleLabel,'6日間・3日目');
  assert.equal(view([official,row(3,{grade:'G3',series_metadata_source:source(['grade'])})]).grade,null);
});

test('partial day and duration are retained, unknowns stay unknown, and final day is explicit',()=>{
  assert.equal(view([row(1,{series_day:3,series_total_days:6})]).scheduleLabel,'6日間・3日目');
  assert.equal(view([row(1,{series_day:3})]).scheduleLabel,'3日目');
  assert.equal(view([row(1,{series_total_days:6})]).scheduleLabel,'6日間');
  assert.equal(view([row(1)]).scheduleLabel,'日程未取得');
  assert.equal(view([row(1,{series_day:6,series_total_days:6})]).isFinalDay,true);
  assert.equal(view([row(1,{is_final_day:true})]).isFinalDay,true);
  assert.equal(view([row(1,{series_day:0,series_total_days:0})]).scheduleLabel,'日程未取得');
  assert.equal(view([row(1,{series_day:7,series_total_days:6})]).scheduleLabel,'日程確認中');
  const conflict=view([row(1,{series_day:2,series_total_days:6}),row(2,{series_day:3,series_total_days:6})]);
  assert.equal(conflict.scheduleLabel,'6日間');assert.equal(conflict.conflicts.day,true);
});

test('verified fields resolve old final-day flags without combining contradictory day metadata',()=>{
  const officialDays=source(['series_day','series_total_days']);
  assert.equal(view([row(1,{series_day:6,series_total_days:6,is_final_day:false,series_metadata_source:officialDays})]).isFinalDay,true);
  assert.equal(view([row(1,{series_day:3,series_total_days:6,is_final_day:true,series_metadata_source:officialDays})]).isFinalDay,false);
  const final=view([row(1,{series_day:3,series_total_days:6,is_final_day:true,series_metadata_source:source(['is_final_day'])})]);
  assert.equal(final.isFinalDay,true);assert.equal(final.scheduleLabel,'日程確認中');
  const equal=view([row(1,{series_day:6,series_total_days:6,is_final_day:false})]);
  assert.equal(equal.isFinalDay,false);assert.equal(equal.conflicts.final,true);
});

test('today’s named semifinals and final use all observed round numbers, including Shimonoseki 11R',()=>{
  const semi=view([row(10,{race_name:'準優勝戦 1800m'}),row(11,{race_name:'準優勝戦'}),row(12,{race_name:'準優勝戦'})]);
  assert.deepEqual(semi.phases,[{label:'準優勝戦',numbers:[10,11,12],races:'10–12R'}]);
  const final=view([row(11,{race_name:'優勝戦 1800m'}),row(12)]);
  assert.deepEqual(final.phases,[{label:'優勝戦',numbers:[11],races:'11R'}]);
  const both=view([row(12,{race_name:'優勝戦'}),row(9,{race_name:'準優勝戦'})]);
  assert.deepEqual(both.phases.map(item=>item.label),['準優勝戦','優勝戦']);
  assert.equal(formatMeetRaceNumbers([12,9,11,10,9]),'9–12R');
  assert.equal(formatMeetRaceNumbers([9,11,12]),'9・11–12R');
});

test('phase never comes from a series title or estimated day, and an actual race name wins over stale type',()=>{
  const rows=[row(1,{series_name:'準優進出バトル 優勝戦争',series_day:5,series_total_days:6}),
    row(12,{race_name:'一般 1800m',race_type:'優勝戦',is_final_day:true})];
  assert.deepEqual(view(rows).phases,[]);
  assert.deepEqual(view([row(11,{race_name:'',race_type:'優勝戦'})]).phases.map(item=>item.races),['11R']);
  assert.deepEqual(view([row(10,{race_name:'準優進出戦'})]).phases,[]);
});

test('yesterday, invalid rounds and superseded race rows cannot create today’s phase',()=>{
  const rows=[row(11,{race_date:'2026-12-04',race_name:'優勝戦'}),row(0,{race_name:'優勝戦'}),row(13,{race_name:'準優勝戦'}),
    row(12,{race_name:'優勝戦',updated_date:date+'T00:00:00Z'}),row(12,{race_name:'一般',updated_date:date+'T00:01:00Z'})];
  assert.deepEqual(view(rows).phases,[]);
  assert.deepEqual(view([row(11,{race_name:'優勝戦'}),row(11,{race_name:'準優勝戦'})]).phases,[]);
});
