import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {preferredV8Forecast,preferredV8ForecastRows,v8ForecastGeneration} from '../base44/shared/v8ForecastPreference.js';

const V11='V8_FORECAST_11_COURSE_FIRST',V13='V8_FORECAST_13_CONTEXT_JOINT',V14='V8_FORECAST_14_COURSE_MIXTURE';
const forecast=(id,revision,minute=0,extra={})=>({id,revision,race_id:'r1',race_key:'2026-12-02_13_09',stage:'FINAL',record_mode:'LIVE',
  generated_at:new Date(Date.parse('2026-12-02T05:00:00Z')+minute*60000).toISOString(),...extra});
const permutations=rows=>rows.length?rows.flatMap((row,index)=>permutations(rows.filter((_,i)=>i!==index)).map(rest=>[row,...rest])):[[]];

test('V14 remains the displayed model when an old producer appends a later V11',()=>{
  const current=Object.freeze(forecast('current',V14,21)),stale=Object.freeze(forecast('stale',V11,30));
  const rows=Object.freeze([stale,current]);
  assert.equal(preferredV8Forecast(rows),current);
  assert.deepEqual(rows,[stale,current]);
});
test('selection is independent of input order and later inputs still replace within a generation',()=>{
  const first=forecast('new-first',V14,20),next=forecast('new-next',V14,25),stale=forecast('old-latest',V11,30);
  for(const rows of permutations([first,next,stale]))assert.equal(preferredV8Forecast(rows).id,'new-next');
  const tie=forecast('new-tie',V14,25,{created_date:'2026-12-02T05:25:01Z'});
  assert.equal(preferredV8Forecast([next,tie]).id,'new-tie');
});
test('generations are never inferred from unknown numbers, prefixes or other engines',()=>{
  for(const revision of ['V8_FORECAST_999_FAKE','V8_FORECAST_14','V8_FORECAST_14_COURSE_MIXTURE_BAD','V7_FORECAST_999',null,undefined])assert.equal(v8ForecastGeneration(revision),null);
  const current=forecast('known',V13,21),unknown=forecast('unknown','V8_FORECAST_999_FAKE',30),other=forecast('other','V7_FORECAST_999',40);
  for(const rows of permutations([current,unknown,other]))assert.equal(preferredV8Forecast(rows).id,'known');
});
test('unknown-only and legacy records retain chronological fallback',()=>{
  const early=forecast('early','EXTERNAL_900',10),late=forecast('late','EXTERNAL_1',20),legacy=forecast('legacy',null,30);
  assert.equal(preferredV8Forecast([late,early]).id,'late');
  assert.equal(preferredV8Forecast([legacy,early,late]).id,'legacy');
});
test('race, stage and live/replay groups remain independent',()=>{
  const rows=[forecast('main',V14,20),forecast('old',V11,30),
    forecast('other-race',V11,25,{race_id:'r2',race_key:'2026-12-02_13_10'}),
    forecast('pre',V11,15,{stage:'PRE'}),
    forecast('replay',V14+'_REPLAY_1',40,{record_mode:'REPLAY'}),
    forecast('replay-old',V11+'_REPLAY_1',45,{record_mode:'REPLAY'})];
  assert.deepEqual(new Set(preferredV8ForecastRows(rows).map(row=>row.id)),new Set(['main','other-race','pre','replay']));
  assert.equal(v8ForecastGeneration(V14+'_REPLAY_1'),14);
});
test('timestamps without an offset use UTC and stable IDs resolve equal saved times',()=>{
  const a=forecast('a',V14,10,{generated_at:'2026-12-02T05:10:00.123000'});
  const b=forecast('b',V14,10,{generated_at:'2026-12-02T05:10:00.123Z'});
  assert.equal(preferredV8Forecast([a,b]).id,'b');
  assert.equal(preferredV8Forecast([b,a]).id,'b');
});
test('actual client stage selection uses model precedence while generic external/history selection remains chronological',()=>{
  const source=readFileSync(new URL('../src/components/liveV8/v8Client.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'');
  const client=new Function('preferredV8ForecastRows',source+'\nreturn {latestStage,latestRows};')(preferredV8ForecastRows);
  const current=forecast('current',V14,21),stale=forecast('stale',V11,30);
  assert.equal(client.latestStage([current,stale],'FINAL').id,'current');
  assert.equal(client.latestRows([current,stale],row=>row.race_key)[0].id,'stale');
});
