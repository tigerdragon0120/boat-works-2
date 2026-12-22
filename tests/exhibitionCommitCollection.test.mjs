import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {readV8Rows} from '../base44/shared/v8Repository.js';
import {createExhibitionRosterReader} from '../base44/shared/exhibitionRosterReader.js';
import {forecastCaptureOpen} from '../base44/shared/v8CaptureWindow.js';
import {recordForecastMisses} from '../base44/shared/v8ForecastMiss.js';
import {confirmedFetchKey,refetchDecision} from '../base44/shared/exhibitionRefetchGate.js';
import {selectLiveInputRaces,isSavedExhibitionComplete} from '../base44/shared/liveInputPriority.js';
import {buildCommittedExhibitionKey} from '../base44/shared/exhibitionInputKey.js';
import {readSourceAccess,saveSourceAccess,isProviderBlocked,noteProviderResult} from '../base44/shared/sourceAccessGate.js';

const source=readFileSync(new URL('../base44/functions/runDailyAutoUpdate/entry.ts',import.meta.url),'utf8');
const start=source.indexOf('async function fetchAndSaveExhibition('),end=source.indexOf('\n}',start)+2;
const NOW=Date.parse('2026-11-27T00:00:00Z'),OLD=new Date(NOW-3600000).toISOString();
function setup(t,{failedBoat=null,failedRace=false,sourceMissing=false,minutesToDeadline=10}={}){
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const race={id:'race-1',race_key:'2026-11-27_14_02',race_date:'2026-11-27',venue_code:'14',race_number:2,
    status:'scheduled',deadline:new Date(NOW+minutesToDeadline*60000).toISOString(),exhibition_ready:true,original_exhibition:{status:'AVAILABLE'}};
  const entries=Array.from({length:6},(_,i)=>({id:'entry-'+(i+1),race_id:race.id,race_key:race.race_key,boat_number:i+1,
    registration_number:String(4001+i),player_name:'選手'+i,exhibition_time:6.7,exhibition_st:.1,exhibition_st_raw:.1,
    exhibition_course:i+1,updated_date:OLD}));
  race.exhibition_input_key=buildCommittedExhibitionKey(race,entries);
  race.exhibition_committed_at=OLD;
  race.exhibition_collection={provider:'BOATRACE',captured_at:OLD,input_key:race.exhibition_input_key};
  const prior={key:race.exhibition_input_key,at:race.exhibition_committed_at,collection:structuredClone(race.exhibition_collection)};
  const incoming=entries.map(({boat_number,player_name,exhibition_time,exhibition_course})=>({
    boat_number,player_name,exhibition_time,exhibition_course,exhibition_st:boat_number===1?.08:boat_number===2?.09:.1,
  }));
  if(sourceMissing)delete incoming[1].exhibition_st;
  const entryWrites=[],raceWrites=[],errors=[];
  const entities={Race:{filter:async()=>[structuredClone(race)],update:async(id,doc)=>{
    raceWrites.push(structuredClone(doc));if(failedRace)throw new Error('race write failed');
    Object.assign(race,doc);return {id,...doc};
  }},RaceEntry:{filter:async()=>({items:structuredClone(entries),has_more:false,next_cursor:null}),update:async(id,doc)=>{
    entryWrites.push(id);if(id==='entry-'+failedBoat)throw new Error('write failed');
    const row=entries.find(entry=>entry.id===id);Object.assign(row,doc,{updated_date:new Date().toISOString()});return structuredClone(row);
  }}};
  const dependencies={readV8Rows,createExhibitionRosterReader,forecastCaptureOpen,recordForecastMisses,confirmedFetchKey,refetchDecision,selectLiveInputRaces,isSavedExhibitionComplete,buildCommittedExhibitionKey,
    readSourceAccess,saveSourceAccess,isProviderBlocked,noteProviderResult,
    uniqueRacesByKey:rows=>rows,VENUE_MAP:{'14':'鳴門'},
    fetchExhibitionSource:async()=>({ok:true,complete:!sourceMissing,primary_http_status:200,
      data:{entries:structuredClone(incoming),scratched_boats:[],active_boat_count:6,real_exhibition_count:6},
      source:{provider:'BOATRACE',url:'official-beforeinfo',urls:['official-beforeinfo'],captured_at:new Date(NOW).toISOString()}}),
    fetchOriginalExhibition:async({race})=>({snapshot:race.original_exhibition}),
    withRateLimitRetry:async fn=>fn(),sleep:async()=>{},runV8LiveGeneration:()=>assert.fail('deferred collection')};
  const run=new Function(...Object.keys(dependencies),stripTypeScriptTypes(source.slice(start,end))+'\nreturn fetchAndSaveExhibition;')(...Object.values(dependencies));
  return {race,entries,prior,incoming,entryWrites,raceWrites,errors,
    run:()=>run({asServiceRole:{entities}},race.race_date,30000,[],errors,{liveOnly:true,deferForecasts:true})};
}

test('a complete source commits the saved six-boat key in one Race write while unchanged entry timestamps remain old',async t=>{
  const state=setup(t),result=await state.run();
  assert.deepEqual(state.entryWrites,['entry-1','entry-2']);assert.equal(state.raceWrites.length,1);
  assert.equal(state.raceWrites[0].exhibition_input_key,buildCommittedExhibitionKey(state.race,state.entries));
  assert.equal(state.raceWrites[0].exhibition_committed_at,new Date(NOW).toISOString());
  assert.equal(state.raceWrites[0].exhibition_collection.input_key,state.raceWrites[0].exhibition_input_key);
  assert.equal(state.raceWrites[0].exhibition_collection.captured_at,new Date(NOW).toISOString());
  assert.notEqual(state.race.exhibition_input_key,state.prior.key);
  assert.equal(state.entries[5].updated_date,OLD);assert.deepEqual(result.ready_keys,[state.race.race_key]);
});

test('one failed entry correction preserves the old commit marker even though all six saved boats still have exhibition values',async t=>{
  const state=setup(t,{failedBoat:2}),result=await state.run();
  assert.equal(state.entries[0].exhibition_st,.08);assert.equal(state.entries[1].exhibition_st,.1);
  assert.equal(isSavedExhibitionComplete(state.entries),true);
  assert.equal(state.race.exhibition_input_key,state.prior.key);assert.equal(state.race.exhibition_committed_at,state.prior.at);
  assert.deepEqual(state.race.exhibition_collection,state.prior.collection);
  assert.equal(state.raceWrites.some(row=>'exhibition_input_key'in row||'exhibition_committed_at'in row||'exhibition_collection'in row),false);
  assert.deepEqual(result.ready_keys,[]);assert.equal(state.errors.length,1);
});

test('a missing source ST cannot be filled from stored data to publish a new complete-source marker',async t=>{
  const state=setup(t,{sourceMissing:true}),result=await state.run();
  assert.equal(state.entries[0].exhibition_st,.08);assert.equal(state.entries[1].exhibition_st,.1);
  assert.equal(isSavedExhibitionComplete(state.entries),true);
  assert.equal(state.race.exhibition_input_key,state.prior.key);assert.equal(state.race.exhibition_committed_at,state.prior.at);
  assert.deepEqual(state.race.exhibition_collection,state.prior.collection);
  assert.equal(state.raceWrites.some(row=>'exhibition_input_key'in row||'exhibition_committed_at'in row||'exhibition_collection'in row),false);
  assert.deepEqual(result.ready_keys,[]);
});

test('a failed Race write preserves the committed source and does not forward fully saved entries',async t=>{
  const state=setup(t,{failedRace:true}),result=await state.run();
  assert.deepEqual(state.entryWrites,['entry-1','entry-2']);
  assert.equal(isSavedExhibitionComplete(state.entries),true);
  assert.equal(state.raceWrites.length,1);
  assert.equal(state.race.exhibition_input_key,state.prior.key);
  assert.equal(state.race.exhibition_committed_at,state.prior.at);
  assert.deepEqual(state.race.exhibition_collection,state.prior.collection);
  assert.deepEqual(result.ready_keys,[]);
  assert.equal(state.errors.length,1);assert.match(state.errors[0],/race write failed/);
});

test('READY inputs with no commit are collected and committed before the final refresh window',async t=>{
  const state=setup(t,{minutesToDeadline:30});
  delete state.race.exhibition_input_key;
  delete state.race.exhibition_committed_at;
  for(const entry of state.incoming)entry.exhibition_st=.1;
  const result=await state.run();
  assert.deepEqual(state.entryWrites,[]);
  assert.equal(state.race.exhibition_input_key,buildCommittedExhibitionKey(state.race,state.entries));
  assert.equal(state.race.exhibition_committed_at,new Date(NOW).toISOString());
  assert.deepEqual(result.ready_keys,[state.race.race_key]);
});

test('a future-dated commit is repaired before the final refresh window',async t=>{
  const state=setup(t,{minutesToDeadline:30});
  state.race.exhibition_committed_at=new Date(NOW+60000).toISOString();
  const result=await state.run();
  assert.equal(state.race.exhibition_committed_at,new Date(NOW).toISOString());
  assert.deepEqual(result.ready_keys,[state.race.race_key]);
});

test('READY inputs with an established commit retain the regular refresh schedule',async t=>{
  const state=setup(t,{minutesToDeadline:30}),result=await state.run();
  assert.deepEqual(state.entryWrites,[]);assert.deepEqual(state.raceWrites,[]);
  assert.equal(state.race.exhibition_input_key,state.prior.key);
  assert.deepEqual(result.ready_keys,[]);
});