import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPatternLabView,patternCourseRate,patternMetrics,patternRateText,patternRepairMessage} from '../src/components/liveV7/v8PatternLabView.js';

const OPTIONS={periodStart:'2026-11-01',periodEnd:'2026-11-30',asOf:'2026-11-30T20:00:00Z',detail:'WIND_WAVE'};
function evidence(index,changes={}){
 const date='2026-11-'+String(10+Math.floor(index/12)).padStart(2,'0'),race=1+index%12;
 const course=changes.winner_course??1,boat=changes.winner_boat??course;
 const order=[boat,...[1,2,3,4,5,6].filter(n=>n!==boat)].slice(0,3);
 const courses=[1,2,3,4,5,6];[courses[boat-1],courses[course-1]]=[courses[course-1],courses[boat-1]];
 return {id:'evidence-'+index,evidence_key:'evidence-'+index,race_id:'race-'+index,race_key:date+'_06_'+String(race).padStart(2,'0'),
  race_date:date,venue_code:'06',race_number:race,model:'OPEN',created_date:date+'T12:00:01Z',captured_at:date+'T12:00:00Z',
  result_finished_at:date+'T11:00:00Z',result_trifecta:order.join('-'),winner_boat:boat,winner_course:course,winning_method:'逃げ',
  data_quality:'COMPLETE',weather_quality:'COMPLETE',weather_kind:'RESULT_ACTUAL',weather_source_scope:'RESULT_PAGE_OWN_RACE',
  weather_observed_at:date+'T11:30:00Z',wind_icon_code:1,wind_speed:3,wave_height:2,
  source:{result_id:'result-'+index,course_provenance:'OFFICIAL_RESULT',official_result_checked:true},
  boat_results:[1,2,3,4,5,6].map(n=>({boat_number:n,actual_course:courses[n-1],course_verified:true,entry_known:true,
   registration_number:String(5000+n),finish:order.indexOf(n)+1||null})),missing:[],...changes};
}

test('conditional scenarios share all eligible same-weather races as denominator',()=>{
 const rows=Array.from({length:40},(_,i)=>evidence(i,i<20?{winner_boat:2,winner_course:1}:i<28?{winner_course:3,winning_method:'まくり'}
  :i<32?{winner_course:4,winning_method:'まくり差し'}:{winner_course:3,winning_method:'抜き'}));
 const before=structuredClone(rows),view=buildPatternLabView(rows,OPTIONS),group=view.patterns[0];
 assert.equal(view.raceCount,40);assert.equal(view.weatherCount,40);assert.equal(view.eligibleCount,40);
 assert.equal(group.sampleSize,40);assert.equal(group.rates.display_rates,true);
 assert.equal(group.rates.inside.rate,.5);assert.equal(group.rates.scenarios['1_ESCAPE'].rate,.5);
 assert.equal(group.rates.scenarios['3_MAKURI'].rate,.2);assert.equal(group.rates.scenarios['3_MAKURI'].denominator,40);
 assert.equal(group.rates.scenarios['4_MAKURISASHI'].rate,.1);
 assert.equal(patternRateText(group.rates.scenarios['3_MAKURI'],true),'20.0%');
 assert.deepEqual(rows,before);
});

test('small condition samples show counts and never present unstable percentages',()=>{
 const group=buildPatternLabView([evidence(1)],OPTIONS).patterns[0];
 assert.equal(group.rates.display_rates,false);assert.equal(patternRateText(group.rates.inside,false),'件数のみ');
 assert.equal(group.rates.inside.count,1);assert.equal(group.rates.inside.denominator,1);
 assert.equal(patternRateText(null,true),'—');
});

test('all actual courses and all six official methods are reachable with unchanged denominators',()=>{
 const rows=Array.from({length:40},(_,i)=>evidence(i,i<12?{winner_boat:6,winner_course:1}
  :i<16?{winner_course:1,winning_method:'抜き'}:i<24?{winner_course:2,winning_method:'差し'}
  :i<28?{winner_course:2,winning_method:'まくり'}:i<36?{winner_course:5,winning_method:'まくり差し'}
  :{winner_course:6,winning_method:'恵まれ'}));
 const {rates}=buildPatternLabView(rows,OPTIONS).patterns[0],overview=patternMetrics(rates);
 assert.deepEqual(overview.map(row=>row.course),[1,2,3,4,5,6]);
 assert.equal(overview[0].rate.count,16);assert.equal(rates.scenarios['1_ESCAPE'].count,12);
 assert.equal(overview[5].rate.count,4); // Boat 6 winning from course 1 never becomes course 6.
 assert.equal(overview.reduce((sum,row)=>sum+row.rate.count,0),40);
 const methods=[1,2,3,4,5,6].flatMap(course=>patternMetrics(rates,String(course)));
 assert.equal(methods.length,36);assert.equal(new Set(methods.map(row=>row.key)).size,36);
 assert.ok(methods.every(row=>row.rate.denominator===40));
 assert.equal(methods.find(row=>row.key==='2_SASHI').rate.rate,.2);
 assert.equal(methods.find(row=>row.key==='2_MAKURI').rate.rate,.1);
 assert.equal(methods.find(row=>row.key==='5_MAKURISASHI').rate.rate,.2);
 assert.equal(patternRateText(patternCourseRate(rates,2),true),'30.0%');
});

test('missing methods cannot produce an apparently complete course win frequency',()=>{
 const {rates}=buildPatternLabView([evidence(1)],OPTIONS).patterns[0];
 const incomplete=structuredClone(rates);delete incomplete.scenarios['2_SASHI'];
 assert.equal(patternCourseRate(incomplete,2),null);
 assert.equal(patternMetrics(incomplete,2).find(row=>row.key==='2_SASHI').rate,null);
 assert.equal(patternCourseRate(rates,7),null);
 assert.equal(patternRateText(patternCourseRate(rates,2),rates.display_rates),'件数のみ');
});

test('calm 0m needs no direction and is not treated as missing weather',()=>{
 const view=buildPatternLabView([evidence(1,{wind_speed:0,wind_icon_code:null,wind_dir:null})],OPTIONS);
 assert.equal(view.weatherCount,1);assert.equal(view.eligibleCount,1);assert.match(view.patterns[0].label,/無風/);
});

test('wind-only and wind-wave totals stay separate with an explicit missing-wave count',()=>{
 const records=[evidence(1),evidence(2,{wave_height:null})];
 const wave=buildPatternLabView(records,OPTIONS),wind=buildPatternLabView(records,{...OPTIONS,detail:'WIND'});
 assert.equal(wave.weatherCount,2);assert.equal(wave.eligibleCount,2);
 assert.equal(wave.patterns[0].sampleSize,1);assert.equal(wind.patterns[0].sampleSize,2);
 assert.equal(wave.missing.find(row=>row.key==='WAVE').count,1);
 const noWave=buildPatternLabView([evidence(2,{wave_height:null})],OPTIONS);
 assert.match(noWave.emptyMessage,/風向・風速/);assert.equal(noWave.patterns.length,0);
});

test('weather linkage can be complete before course and method data are ready',()=>{
 const row=evidence(1,{winner_course:null,winning_method:null});
 row.source.course_provenance='NOT_VERIFIED';row.boat_results=row.boat_results.map(boat=>({...boat,course_verified:false,actual_course:null}));
 const view=buildPatternLabView([row],OPTIONS);
 assert.equal(view.raceCount,1);assert.equal(view.weatherCount,1);assert.equal(view.eligibleCount,0);
 assert.equal(view.missing.find(row=>row.key==='COURSE').count,1);assert.equal(view.missing.find(row=>row.key==='METHOD').count,1);
 assert.match(view.emptyMessage,/実進入コースと決まり手/);
});

test('legacy unlinked weather gets a concrete missing explanation rather than a zero-win rate',()=>{
 const view=buildPatternLabView([evidence(1,{weather_kind:null,weather_source_scope:null,weather_quality:'MISSING'})],OPTIONS);
 assert.equal(view.raceCount,1);assert.equal(view.weatherCount,0);assert.equal(view.eligibleCount,0);
 assert.equal(view.patterns.length,0);assert.equal(view.missing.find(row=>row.key==='WEATHER').count,1);
 assert.match(view.emptyMessage,/風向・風速との照合/);
});

test('same-race repaired revisions count once and use the repaired weather',()=>{
 const old=evidence(1,{weather_kind:null,weather_quality:'MISSING'}),fixed=evidence(1,{id:'fixed',captured_at:'2026-11-10T12:02:00Z',created_date:'2026-11-10T12:02:01Z'});
 const view=buildPatternLabView([old,fixed],OPTIONS);
 assert.equal(view.raceCount,1);assert.equal(view.weatherCount,1);assert.equal(view.patterns[0].sampleSize,1);
});

test('venue, model, and period filters never mix unrelated observations',()=>{
 const records=[evidence(1),evidence(2,{model:'WOMENS'}),evidence(3,{venue_code:'08',race_key:'2026-11-10_08_04'})];
 const view=buildPatternLabView(records,{...OPTIONS,venue:'06',model:'OPEN'});
 assert.equal(view.raceCount,1);assert.equal(view.patterns.length,1);assert.match(view.patterns[0].label,/浜名湖/);
 assert.equal(buildPatternLabView(records,{...OPTIONS,periodStart:'2026-11-11'}).raceCount,0);
});

test('official wind codes are not silently merged with a relative direction label',()=>{
 const view=buildPatternLabView([evidence(1),evidence(2,{wind_dir:'追い風',wind_icon_code:null})],OPTIONS);
 assert.equal(view.patterns.length,2);
 assert.ok(view.patterns.some(group=>group.directionNote?.includes('変換は未確認')));
});

test('conflicting results and future availability never become weather success counts',()=>{
 const first=evidence(1),conflict=evidence(1,{id:'other',result_trifecta:'2-1-3',winner_boat:2,winner_course:2,winning_method:'差し'});
 const view=buildPatternLabView([first,conflict],OPTIONS);
 assert.equal(view.eligibleCount,0);assert.equal(view.missing.find(row=>row.key==='CONFLICT').count,1);
 const future=buildPatternLabView([evidence(1,{created_date:'2026-12-02T12:00:00Z'})],OPTIONS);
 assert.equal(future.weatherCount,0);assert.equal(future.eligibleCount,0);
});

test('player actual-course and boat-number views remain distinct after entry changes',()=>{
 const record=evidence(1,{winner_boat:2,winner_course:1});
 const course=buildPatternLabView([record],OPTIONS),boat=buildPatternLabView([record],{...OPTIONS,playerBasis:'BOAT'});
 assert.equal(course.players.find(row=>row.registration==='5002').lane,1);
 assert.equal(boat.players.find(row=>row.registration==='5002').lane,2);
 assert.equal(course.players.find(row=>row.registration==='5002').w,1);
 const unknown=structuredClone(record);unknown.boat_results=unknown.boat_results.map(row=>({...row,course_verified:false,actual_course:null}));
 assert.equal(buildPatternLabView([unknown],OPTIONS).players.length,0);
 assert.equal(buildPatternLabView([unknown],{...OPTIONS,playerBasis:'BOAT'}).players.length,6);
});

const repairReport=changes=>({ok:true,dates:['2026-11-30','2026-11-29'],attempted:4,created:4,weather_saved:3,
 skipped:0,pending:0,next_cursor:0,fetches:2,reasons:{},errors:[],duration_ms:1500,...changes});

test('repair reporting accepts the collector errors array and reports saved and pending counts',()=>{
 const complete=patternRepairMessage(repairReport());
 assert.match(complete,/新しい実績 4件、気象 3件を保存/);
 assert.match(complete,/残り 0件/);
 assert.doesNotMatch(complete,/処理エラー|次の収集処理/);
 const pending=patternRepairMessage(repairReport({pending:8}));
 assert.match(pending,/残り 8件/);assert.match(pending,/次の収集処理/);
});

test('repair reporting recognizes the actual skipped_reason lock response',()=>{
 const locked=patternRepairMessage(repairReport({attempted:0,created:0,weather_saved:0,fetches:0,skipped_reason:'locked'}));
 assert.match(locked,/進行中/);assert.doesNotMatch(locked,/件を保存/);
});

test('partially failed repair reports preserve saved counts and count race and cursor errors',()=>{
 const partial=patternRepairMessage(repairReport({ok:false,pending:8,errors:[
  {race_key:'2026-11-30_06_01',reason:'PATTERN_SAVE_NOT_CONFIRMED'},
  {phase:'CURSOR',reason:'PATTERN_CURSOR_SAVE_NOT_CONFIRMED'}
 ]}));
 assert.match(partial,/新しい実績 4件、気象 3件を保存/);
 assert.match(partial,/残り 8件/);assert.match(partial,/処理エラー 2件/);
});

test('failed or malformed repair responses never become successful save messages',()=>{
 assert.throws(()=>patternRepairMessage({ok:false,error:'SOURCE_INCOMPLETE'}),/SOURCE_INCOMPLETE/);
 assert.throws(()=>patternRepairMessage({ok:true,complete:false,status:'PARTIAL',retryable:true,error:'INCOMPLETE_READ:read_budget_exhausted',created:0,weather_saved:0}),/INCOMPLETE_READ/);
 assert.throws(()=>patternRepairMessage({ok:true}),/件数を確認/);
 assert.throws(()=>patternRepairMessage(repairReport({errors:1})),/件数を確認/);
 assert.throws(()=>patternRepairMessage(repairReport({errors:[null]})),/件数を確認/);
 assert.throws(()=>patternRepairMessage(repairReport({pending:-1})),/件数を確認/);
 assert.throws(()=>patternRepairMessage(repairReport({ok:false})),/結果を確認/);
 assert.throws(()=>patternRepairMessage(repairReport({errors:[{reason:'ERROR'}]})),/結果を確認/);
});
