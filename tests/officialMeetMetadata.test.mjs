import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseOfficialMeetMetadata} from '../base44/shared/officialMeetMetadata.js';

const DATE='2026-12-05',FETCHED='2026-12-05T00:00:00.000Z';
const fixture=code=>readFileSync(new URL(`./fixtures/official-meet-20261205-${code}.html`,import.meta.url),'utf8');
const options=(venueCode='02',raceDate=DATE)=>({raceDate,venueCode,
  sourceUrl:`https://boatrace.jp/owpc/pc/race/racelist?rno=1&jcd=${venueCode}&hd=${raceDate.replaceAll('-','')}`,fetchedAt:FETCHED});
const parse=(html=fixture('02'),context=options())=>parseOfficialMeetMetadata(html,context);
const fields=result=>Object.fromEntries(Object.entries(result).filter(([key])=>key!=='series_metadata_source'));
const metadataKeys=['grade','series_day','series_total_days','is_final_day','series_start_date','series_end_date'];
const wholeDayLinks=(code,date)=>Array.from({length:12},(_,index)=>
  `<th><a href="/owpc/pc/race/racelist?rno=${index+1}&amp;jcd=${code}&amp;hd=${date.replaceAll('-','')}">${index+1}R</a></th>`).join('');
function card({dates=['2026-12-03','2026-12-04','2026-12-05','2026-12-06'],labels=['初日','２日目','３日目','最終日'],
  active=2,grade='is-ippan',code='02'}={}){
  const days=dates.map((date,index)=>{
    const label=`${Number(date.slice(5,7))}月${Number(date.slice(8,10))}日<span>${labels[index]}</span>`;
    const inner=index<active?`<a class="tab2_inner" href="/owpc/pc/race/racelist?rno=12&amp;jcd=${code}&amp;hd=${date.replaceAll('-','')}">${label}</a>`
      :`<span class="tab2_inner">${label}</span>`;
    return `<li${index===active?' class="is-active2"':''}>${inner}</li>`;
  }).join('');
  return `<div class="heading2_title ${grade}"><h2 class="heading2_titleName">試験開催</h2></div>`
    +`<ul class="tab2_tabs">${days}</ul><table><thead><tr><th>レース</th>${wholeDayLinks(code,dates[active])}</tr></thead></table>`;
}

test('official fragments retain Toda 4/3, postponed Biwako 6/4 and Tokuyama G1 6/3 with source identity',()=>{
  for(const [code,expected] of [
    ['02',{grade:'一般',series_day:3,series_total_days:4,is_final_day:false,series_start_date:'2026-12-03',series_end_date:'2026-12-06'}],
    ['11',{grade:'G3',series_day:4,series_total_days:6,is_final_day:false,series_start_date:'2026-12-01',series_end_date:'2026-12-07'}],
    ['18',{grade:'G1',series_day:3,series_total_days:6,is_final_day:false,series_start_date:'2026-12-03',series_end_date:'2026-12-08'}],
  ]){
    const context=options(code),result=parse(fixture(code),context);
    assert.ok(result,code);assert.deepEqual(fields(result),expected);
    assert.deepEqual(result.series_metadata_source,{provider:'BOATRACE_OFFICIAL',revision:'BOAT_MEET_METADATA_1',
      race_date:DATE,venue_code:code,source_url:context.sourceUrl,fetched_at:FETCHED,verified_fields:metadataKeys});
  }
});

test('explicit first and final labels establish the current day without using calendar subtraction',()=>{
  const first=parse(card({active:0}),options('02','2026-12-03'));
  assert.equal(first.series_day,1);assert.equal(first.series_total_days,4);assert.equal(first.is_final_day,false);
  const last=parse(card({active:3}),options('02','2026-12-06'));
  assert.equal(last.series_day,4);assert.equal(last.series_total_days,4);assert.equal(last.is_final_day,true);
  const postponed=parse(card({code:'11',active:1,grade:'is-G3b',
    dates:['2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05','2026-12-06','2026-12-07'],
    labels:['初日','順延','２日目','３日目','４日目','５日目','最終日']}),options('11','2026-12-02'));
  assert.equal(postponed.series_total_days,6);
  assert.equal(Object.hasOwn(postponed,'series_day'),false,'a postponed date has no invented racing-day number');
  assert.equal(Object.hasOwn(postponed,'is_final_day'),false);
  assert.ok(!postponed.series_metadata_source.verified_fields.includes('series_day'));
});

test('full-width visible dates and labels and numeric entities retain their official meaning',()=>{
  const wide=value=>value.replace(/[0-9]/g,digit=>String.fromCharCode(digit.charCodeAt(0)+0xfee0));
  const html=fixture('11').replace(/>(\d+月\d+日)/g,(match,label)=>'>'+wide(label))
    .replace('順延','&#38918;&#24310;');
  const result=parse(html,options('11'));
  assert.equal(result.series_day,4);assert.equal(result.series_total_days,6);assert.equal(result.grade,'G3');
});

test('dates across New Year stay in one meeting and linked past dates must agree with the inferred year',()=>{
  const dates=['2026-12-30','2026-12-31','2027-01-01','2027-01-02'];
  const html=card({dates}),context={...options('02','2027-01-01'),fetchedAt:'2027-01-01T00:00:00+09:00'};
  const result=parse(html,context);
  assert.equal(result.series_day,3);assert.equal(result.series_total_days,4);
  assert.equal(result.series_start_date,'2026-12-30');assert.equal(result.series_end_date,'2027-01-02');
  assert.equal(parse(html.replace('hd=20261231','hd=20251231'),context),null);
});

test('a mismatched source, selected date, current race links or invalid observation time rejects the context',()=>{
  const html=fixture('02'),base=options();
  for(const context of [
    {...base,sourceUrl:base.sourceUrl.replace('boatrace.jp','example.com')},
    {...base,sourceUrl:base.sourceUrl.replace('boatrace.jp','boatrace.jp.example.com')},
    {...base,sourceUrl:base.sourceUrl.replace('https:','http:')},
    {...base,sourceUrl:base.sourceUrl.replace('/racelist?','/beforeinfo?')},
    {...base,sourceUrl:base.sourceUrl+'&jcd=02'},
    {...base,sourceUrl:base.sourceUrl+'&extra=1'},
    {...base,sourceUrl:base.sourceUrl+'#other'},
    {...base,sourceUrl:base.sourceUrl.replace('jcd=02','jcd=03')},
    {...base,sourceUrl:base.sourceUrl.replace('hd=20261205','hd=20261204')},
    {...base,raceDate:'2026-02-30'},
    {...base,fetchedAt:'invalid'},
    {...base,fetchedAt:'2026-02-30T00:00:00Z'},
    {...base,fetchedAt:'2026-12-05T25:00:00Z'},
    {...base,fetchedAt:'2026-12-05T00:00:00'},
  ])assert.equal(parse(html,context),null,JSON.stringify(context));
  for(const altered of [
    html.replace('12月5日<span>３日目','12月4日<span>３日目'),
    html.replace('rno=1&amp;jcd=02&amp;hd=20261205','rno=1&amp;jcd=03&amp;hd=20261205'),
    html.replace('rno=1&amp;jcd=02&amp;hd=20261205','rno=1&amp;jcd=02&amp;hd=20261204'),
    html.replace('class="is-active2"','class="inactive"'),
    html.replace('<li><a','<li class="is-active2"><a'),
    html.replace(/<th><a[^>]*>1R<\/a><\/th>/,'')
  ])assert.equal(parse(altered),null);
  const www={...base,sourceUrl:base.sourceUrl.replace('https://boatrace.jp/','https://www.boatrace.jp/')};
  assert.ok(parse(html,www),'both exact official host names are accepted');
});

test('grade comes from an explicit meeting marker, including ordinary meetings, not the event title',()=>{
  for(const [marker,grade] of [['is-SGa','SG'],['is-SGb','SG'],['is-PG1','PG1'],['is-G1b','G1'],
    ['is-G2b','G2'],['is-G3a','G3'],['is-G3b','G3'],['is-ippan','一般']]){
    const result=parse(card({grade:marker}));assert.equal(result.grade,grade,marker);
  }
  const ordinary=parse(card().replace('試験開催','SG・G1選手を目指す大会'));
  assert.equal(ordinary.grade,'一般');
  for(const marker of ['', 'is-unknown','is-G1x','is-G1b is-G3b']){
    const result=parse(card({grade:marker}));
    assert.equal(Object.hasOwn(result,'grade'),false,marker);
    assert.ok(!result.series_metadata_source.verified_fields.includes('grade'));
    assert.equal(result.series_day,3);
  }
});

test('the official Masters Championship G1a marker identifies PG1 separately from the G1b marker',()=>{
  // Official PG1 classification: https://boatrace.jp/owpc/pc/site/news/2025/07/44240/
  // Heading observed in: https://boatrace.jp/owpc/pc/race/racelist?rno=1&jcd=17&hd=20260426
  // Keep the observed heading exact; surrounding identity and schedule markup is synthetic.
  const observedHeading='<div class="heading2_title is-G1a "><h2 class="heading2_titleName">第２７回マスターズチャンピオン</h2></div>';
  const html=card({code:'17',active:5,dates:['2026-04-21','2026-04-22','2026-04-23','2026-04-24','2026-04-25','2026-04-26'],
    labels:['初日','２日目','３日目','４日目','５日目','最終日']})
    .replace(/<div class="heading2_title[^>]*>[\s\S]*?<\/div>/,observedHeading);
  const result=parse(html,options('17','2026-04-26'));
  assert.equal(result.grade,'PG1');
  assert.ok(result.series_metadata_source.verified_fields.includes('grade'));
  assert.equal(parse(fixture('18'),options('18')).grade,'G1');
});

test('missing or nonconsecutive day labels do not fabricate a total or inherit unverified fields',()=>{
  for(const labels of [ ['初日','','３日目','最終日'],['初日','４日目','３日目','最終日'],
    ['初日','中止','３日目','最終日'],['初日','２日目','３日目',''] ]){
    const result=parse(card({labels}));
    assert.equal(result.series_day,3);assert.equal(result.grade,'一般');
    assert.equal(Object.hasOwn(result,'series_total_days'),false);
    assert.ok(!result.series_metadata_source.verified_fields.includes('series_total_days'));
    assert.ok(Object.values(result).every(value=>value!==null));
  }
  const finalWithoutSequence=parse(card({active:3,labels:['初日','','３日目','最終日']}),options('02','2026-12-06'));
  assert.equal(finalWithoutSequence.is_final_day,true);
  assert.equal(Object.hasOwn(finalWithoutSequence,'series_day'),false);
  assert.equal(Object.hasOwn(finalWithoutSequence,'series_total_days'),false);
  const noGradeOrLabels=parse(card({grade:'',labels:['','','','']}));
  assert.equal(noGradeOrLabels,null);
});

test('ambiguous, duplicate or inert schedule markup cannot establish the meeting context',()=>{
  const html=card();
  for(const altered of [ '',null,`<!--${html}-->`,`<script>${html}</script>`,`<template>${html}</template>`,
    html+html,html.replace('12月4日<span>２日目','12月3日<span>２日目'),
    html.replace('12月4日<span>２日目','13月4日<span>２日目'),html.replace('</li>',''),
    'x'.repeat(512*1024+1) ])assert.equal(parse(altered),null);
});
