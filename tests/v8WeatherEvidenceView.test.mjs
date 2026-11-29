import test from 'node:test';
import assert from 'node:assert/strict';
import {weatherEvidenceView,weatherScoreText} from '../src/components/liveV8/v8WeatherEvidenceView.js';
import {normalizeVenueWeatherCondition,VENUE_WEATHER_REVISION} from '../base44/shared/v8VenueWeather.js';

const METHODS=['ESCAPE','SASHI','MAKURI','MAKURISASHI','NUKI','MEGUMARE'];
function fixture(n=40){
 const weather={wind_speed:3,wave_height:2,wind_dir:null,wind_icon_code:1,observed_at:'2026-11-30T02:30:00Z',
  source_display_time:null,reference_scope:'TARGET_RACE_REFERENCE',reference_race_number:3,source_id:'weather-1'};
 const count1=Math.floor(n/2),count3=Math.floor(n/4),count4=n-count1-count3;
 const scenarioRates=Object.fromEntries([1,2,3,4,5,6].flatMap(course=>METHODS.map(method=>{
  const key=course+'_'+method,count=key==='1_ESCAPE'?count1:key==='3_MAKURI'?count3:key==='4_MAKURISASHI'?count4:0;
  return [key,{count,denominator:n,observed_rate:count/n}];
 })));
 const delta=n>=30?-5:0,final=55+delta;
 const evidence={revision:VENUE_WEATHER_REVISION,status:n>=30?'READY':'INSUFFICIENT_SAMPLE',applied:n>=30,
  probability_calibrated:false,rate_basis:'HISTORICAL_OBSERVED_FREQUENCY',profile_content_hash:'source-hash',
  venue_code:'06',target_race_date:'2026-11-30',profile_as_of:'2026-11-30T01:00:00Z',
  period_start:'2026-09-01',period_end:'2026-11-29',sample_size:n,min_group_sample:30,
  weather_status:'READY',current_weather:weather,condition:normalizeVenueWeatherCondition(weather),
  inside:{count:count1,denominator:n,rate:count1/n},scenario_rates:scenarioRates,selected_level:'WIND_WAVE'};
 return {id:'forecast-1',race_id:'race-1',race_key:'2026-11-30_06_03',venue_code:'06',race_date:'2026-11-30',
  stage:'FINAL',generated_at:'2026-11-30T02:35:00Z',deadline:'2026-11-30T04:00:00Z',weather_evidence:evidence,
  scenarios:[{key:'1_ESCAPE',label:'1号艇 逃げ',score:final,weather_evidence:{score_before:55,score_after:final,score_adjustment:delta,
   applied:delta!==0,probability_calibrated:false,profile_content_hash:'source-hash'}}],
  comparison:{weather_changes:[{scenario_id:'1_ESCAPE',label:'1号艇 逃げ',baseline_score:63,score_before_weather:55,weather_adjustment:delta,final_score:final}]}};
}

test('race evidence separates historical percentages from the saved score breakdown',()=>{
 const forecast=fixture(),before=structuredClone(forecast),view=weatherEvidenceView(forecast);
 assert.equal(view.available,true);assert.equal(view.used,true);assert.equal(view.badge,'評価に反映');
 assert.equal(view.weather.wind_speed,3);assert.equal(view.weather.wave_height,2);assert.match(view.weather.observed_label,/11:30/);
 assert.equal(view.rows.find(row=>row.key==='inside').rate_text,'50.0%');
 assert.equal(view.rows.find(row=>row.key==='3_MAKURI').rate_text,'25.0%');
 assert.deepEqual(view.changes[0],{key:'1_ESCAPE',label:'1号艇 逃げ',baseline_score:63,score_before_weather:55,weather_adjustment:-5,final_score:50,applied:true});
 assert.deepEqual(forecast,before);
});

test('under 30 races retain numerator/denominator but hide historical percentages and scoring claims',()=>{
 const view=weatherEvidenceView(fixture(20));
 assert.equal(view.available,true);assert.equal(view.used,false);assert.equal(view.badge,'件数不足・補正保留');
 assert.equal(view.rows[0].count,10);assert.equal(view.rows[0].denominator,20);
 assert.equal(view.rows[0].rate,null);assert.equal(view.rows[0].rate_text,'件数のみ');
 assert.equal(view.changes[0].weather_adjustment,0);assert.equal(view.changes[0].final_score,55);
});

test('a cold venue profile still displays a valid saved current weather observation',()=>{
 const forecast=fixture();forecast.weather_evidence={...forecast.weather_evidence,status:'PROFILE_MISSING_OR_INVALID'};
 forecast.scenarios=[];
 const view=weatherEvidenceView(forecast);
 assert.equal(view.available,true);assert.equal(view.used,false);assert.equal(view.weather.wind_speed,3);assert.deepEqual(view.rows,[]);
 assert.match(view.reason_text,/実績をまだ確認/);
});

test('old snapshots and another race never acquire current weather data retroactively',()=>{
 assert.equal(weatherEvidenceView({}).reason,'NOT_SAVED');
 assert.equal(weatherEvidenceView(fixture(),{id:'another-race'}).reason,'IDENTITY_MISMATCH');
 const other=fixture();other.weather_evidence.venue_code='24';
 assert.equal(weatherEvidenceView(other).reason,'IDENTITY_MISMATCH');
});

test('future, stale, and post-deadline observations withhold the weather evidence',()=>{
 for(const observed of ['2026-11-30T02:36:00Z','2026-11-30T01:00:00Z','2026-11-30T04:00:00Z']){
  const forecast=fixture();forecast.weather_evidence.current_weather.observed_at=observed;
  assert.equal(weatherEvidenceView(forecast).reason,'INVALID_SAVED_WEATHER');
 }
});

test('corrupt denominators, percentages, and condition labels never produce an applied badge',()=>{
 const mutations=[
  f=>{f.weather_evidence.scenario_rates['3_MAKURI'].denominator=10;},
  f=>{f.weather_evidence.scenario_rates['3_MAKURI'].observed_rate=1;},
  f=>{f.weather_evidence.inside.count=22;},
  f=>{f.weather_evidence.current_weather.wind_icon_code=6;},
  f=>{f.weather_evidence.period_end='2026-11-30';},
  f=>{f.weather_evidence.profile_as_of='2026-11-30T02:36:00Z';},
  f=>{f.weather_evidence.probability_calibrated=true;},
 ];
 for(const mutate of mutations){const forecast=fixture();mutate(forecast);const view=weatherEvidenceView(forecast);assert.equal(view.available,false);assert.equal(view.used,false);}
});

test('score rows come from the saved scenario; conflicting comparison numbers cannot fabricate a baseline',()=>{
 const forecast=fixture();forecast.comparison.weather_changes[0].final_score=90;
 const view=weatherEvidenceView(forecast);
 assert.equal(view.changes[0].baseline_score,null);assert.equal(view.changes[0].final_score,50);
 forecast.scenarios[0].weather_evidence.score_adjustment=-9;
 assert.equal(weatherEvidenceView(forecast).changes.length,0);assert.equal(weatherEvidenceView(forecast).used,false);
});

test('reference weather and wave fallback remain explicit in the saved explanation',()=>{
 const forecast=fixture(),e=forecast.weather_evidence;
 e.current_weather.reference_scope='RECENT_RACE_REFERENCE';e.current_weather.reference_race_number=2;
 e.current_weather.source_display_time='2026-11-30T02:20:00Z';e.selected_level='WIND';e.backoff_reason='EXACT_WAVE_SAMPLE_INSUFFICIENT';
 const view=weatherEvidenceView(forecast);
 assert.match(view.reference_note,/2R/);assert.match(view.reference_note,/抑え/);assert.match(view.backoff,/波高まで同じ/);
 e.current_weather.source_display_time=null;assert.equal(weatherEvidenceView(forecast).available,false);
});

test('pre-stage, incomplete exhibition and replay statuses state what is still needed',()=>{
 for(const [status,pattern] of [['AWAITING_CURRENT_WEATHER',/展示後/],['AWAITING_COMPLETE_EXHIBITION',/進入・ST・タイム/],['REPLAY_EXCLUDED',/事後補完/]]){
  const forecast=fixture();forecast.weather_evidence.status=status;forecast.weather_evidence.applied=false;
  forecast.scenarios=[];const view=weatherEvidenceView(forecast);
  assert.equal(view.used,false);assert.match(view.reason_text,pattern);
 }
});

test('history and model revisions have separate explanations',()=>{
 const forecast=fixture();forecast.weather_evidence.history_changed=true;forecast.comparison.model_revision_changed=true;
 const view=weatherEvidenceView(forecast);
 assert.match(view.history_note,/資料の追加/);assert.equal(view.model_changed,true);
 forecast.weather_evidence.history_changed=false;forecast.weather_evidence.newer_profile_available=true;
 assert.match(weatherEvidenceView(forecast).history_note,/同じ資料/);
});

test('score formatting uses signed points without a percentage suffix',()=>{
 assert.equal(weatherScoreText(63),'63');assert.equal(weatherScoreText(-5,{signed:true}),'-5');
 assert.equal(weatherScoreText(2.3,{signed:true}),'+2.3');assert.equal(weatherScoreText(null),'—');
});
