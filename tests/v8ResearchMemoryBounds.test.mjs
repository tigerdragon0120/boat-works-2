import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import * as repository from '../base44/shared/v8Repository.js';
import * as queue from '../base44/shared/v8ResearchQueue.js';
import {readResearchForecastIndex} from '../base44/shared/v8ReplayCapture.js';
import {utcMs} from '../base44/shared/v7FeatureObservation.js';
import {readForecastReferences,readForecastBody,appendForecastWithReference} from '../base44/shared/v8ForecastReadStore.js';
import {forecastProjectionRecord} from '../base44/shared/v8ForecastProjection.js';

const NOW=Date.parse('2026-12-02T12:00:00Z'),DAY='2026-12-02',REVISION='V8_FORECAST_14_COURSE_MIXTURE';
const clone=value=>structuredClone(value);
const race={id:'race-a',race_key:DAY+'_01_01',race_date:DAY,venue_code:'01',race_number:1,
  deadline:DAY+'T05:00:00Z',status:'finished',exhibition_ready:true};
const saved=(id,stage,extra={})=>({id,forecast_key:id,race_id:race.id,race_key:race.race_key,race_date:DAY,
  venue_code:'01',race_number:1,revision:REVISION,stage,record_mode:'LIVE',deadline:race.deadline,
  generated_at:DAY+'T01:00:00Z',created_date:DAY+'T01:00:00.100Z',input_as_of:DAY+'T00:59:00Z',
  exhibition_complete:stage==='FINAL',research_tickets:['1-2-3'],decision:{status:'WATCH',odds:{'1-2-3':10}},
  comparison:{baseline_id:null,changes:['not needed in the index']},
  provenance:{racer_term_evidence:'a'.repeat(8000)},boats:[{boat_number:1,national_win_rate:8,marker:'frozen boat'}],
  scenarios:[{large_payload:'b'.repeat(16000)}],probability_model:{large_payload:'c'.repeat(16000)},
  archived_marker:'preserve exact frozen source',...extra});
const matches=(row,query)=>Object.entries(query).every(([key,value])=>value&&typeof value==='object'&&'$in'in value
  ?value.$in.includes(row[key]):row[key]===value);

function provider(data,{onRead=null,pageSize=200}={}){
  data.V8ForecastReadModel??=[];
  const calls=[];
  const project=(value,fields,prefix='')=>{
    if(fields.includes(prefix)||value==null||typeof value!=='object')return value;
    if(Array.isArray(value))return value.map(row=>project(row,fields,prefix));
    return Object.fromEntries(Object.entries(value).filter(([key])=>fields.some(field=>field===(prefix?prefix+'.':'')+key||field.startsWith((prefix?prefix+'.':'')+key+'.')))
      .map(([key,item])=>[key,project(item,fields,(prefix?prefix+'.':'')+key)]));
  };
  const entities=Object.fromEntries(Object.entries(data).map(([name,rows])=>[name,{
    async filter(query,options={}){
      calls.push({name,query:clone(query),options:clone(options)});
      if(name==='V8RaceForecast'&&!options.fields)assert.ok(Array.isArray(query.id?.$in)&&query.id.$in.length===1,
        'a full forecast read must target exactly one selected archive');
      let matched=rows.filter(row=>matches(row,query));
      if(onRead)matched=await onRead(name,query,options,matched);
      const offset=Number(options.cursor||0),limit=Math.min(options.limit||200,pageSize),batch=matched.slice(offset,offset+limit);
      // The actual API selects complete named objects, not dotted sub-fields.
      const items=options.fields?batch.map(row=>project(row,options.fields)):batch;
      const more=offset+limit<matched.length;
      return {items,has_more:more,...(more?{next_cursor:String(offset+limit)}:{})};
    },
    async count(query={}){return rows.filter(row=>matches(row,query)).length;},
    async get(id){const query={id:{$in:[id]}};calls.push({name,query,options:{},method:'get'});let found=rows.filter(row=>row.id===id);if(onRead)found=await onRead(name,query,{},found);return clone(found[0]||null);},
    async bulkCreate(inputs){for(const input of inputs)rows.push({...clone(input),id:name+'-'+rows.length,created_date:new Date().toISOString()});},
    async create(input){const row={...clone(input),id:name+'-'+rows.length,created_date:new Date().toISOString()};rows.push(row);return row;},
    async update(id,patch){const row=rows.find(row=>row.id===id);assert.ok(row);Object.assign(row,clone(patch));return row;},
  }]));
  return {client:{asServiceRole:{entities}},entities,calls,data};
}

const replayImports=['jstDate','dateValid','readV8Rows','groupBy','chronological','canonicalForecasts','canonicalReplayForecasts'];
const replayCode=readFileSync(new URL('../base44/shared/v8ReplayCapture.js',import.meta.url),'utf8')
  .replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'');
const replayFactory=new Function('acquireLock','releaseLock','selectV7RaceEntries','utcMs','buildReplayForecast','REPLAY_REVISION',
  ...replayImports,'readForecastReferences','readForecastBody','appendForecastWithReference',replayCode+'\nreturn runV8ReplayForecasts;');
function replayWorker(build){
  return replayFactory(async()=> 'test-lock',async()=>{},entries=>({entries}),utcMs,build,REVISION+'_REPLAY_1',
    ...replayImports.map(name=>repository[name]),readForecastReferences,readForecastBody,appendForecastWithReference);
}
const replayRecord=({race:sourceRace,stage})=>saved('pending',stage,{race_id:sourceRace.id,race_key:sourceRace.race_key,
  forecast_key:REVISION+'_REPLAY_1:'+sourceRace.race_key+':'+stage,revision:REVISION+'_REPLAY_1',record_mode:'REPLAY',
  generated_at:new Date().toISOString(),created_date:new Date().toISOString(),input_as_of:new Date().toISOString(),
  decision:{status:'REPLAY'},provenance:{result_excluded:true,reconstruction:true,input_fields_whitelisted:true}});
const replayData=forecasts=>({Race:[clone(race)],V8RaceForecast:forecasts,
  RaceEntry:Array.from({length:6},(_,i)=>({id:'entry-'+i,race_id:race.id,boat_number:i+1}))});

test('forecast paging requests whole identity fields and discards bulky objects before retaining the ledger',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const forecasts=Array.from({length:205},(_,i)=>saved('f-'+i,i%2?'PRE':'FINAL',{
    provenance:{result_excluded:true,reconstruction:true,input_fields_whitelisted:true,racer_term_evidence:'x'.repeat(8000)}}));
  const before=JSON.stringify(forecasts),env=provider({V8RaceForecast:forecasts});
  const index=await readResearchForecastIndex(env.entities.V8RaceForecast,{race_date:DAY});
  assert.equal(index.length,205);assert.equal(env.calls.length,2);
  assert.ok(env.calls.every(call=>call.options.fields&&!call.options.fields.includes('boats')&&!call.options.fields.includes('probability_model')));
  assert.deepEqual(index[0].decision,{status:'WATCH'});
  assert.deepEqual(index[0].comparison,{baseline_id:null});
  assert.deepEqual(index[0].provenance,{result_excluded:true,reconstruction:true,input_fields_whitelisted:true});
  assert.equal(Object.hasOwn(index[0],'scenarios'),false);
  assert.ok(JSON.stringify(index).length<before.length/20,'the retained index must not carry large nested source evidence');
  assert.equal(JSON.stringify(forecasts),before);
});

test('a day with complete stages makes no full forecast or race-entry read',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const env=provider(replayData([saved('pre','PRE'),saved('final','FINAL')]));
  const run=replayWorker(()=>{throw new Error('no reconstruction expected');});
  const result=await run(env.client,{date:DAY});
  assert.equal(result.pending,0);assert.equal(result.created,0);
  assert.equal(env.calls.filter(call=>call.name==='V8RaceForecast'&&!call.options.fields).length,0);
  assert.equal(env.calls.filter(call=>call.name==='RaceEntry').length,0);
});

test('missing FINAL hydrates only the original earliest live DAY_BEFORE archive with its frozen fields',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const previous=(id,hour,revision=REVISION)=>saved(id,'DAY_BEFORE',{revision,generated_at:`2026-12-01T${hour}:00:00Z`,
    created_date:`2026-12-01T${hour}:00:00.100Z`,input_as_of:`2026-12-01T${hour}:00:00Z`});
  const first=previous('old-first','01','V8_FORECAST_11_COURSE_FIRST'),later=previous('new-later','02');
  const forecasts=[first,later,saved('today-pre','PRE')],before=JSON.stringify(forecasts),env=provider(replayData(forecasts));
  const seen=[];
  const run=replayWorker(args=>{
    seen.push(args);assert.equal(args.stage,'FINAL');assert.equal(args.baseline.id,first.id);assert.equal(args.archived.id,first.id);
    assert.deepEqual(args.baseline.boats,first.boats);assert.equal(args.baseline.archived_marker,first.archived_marker);
    return {ok:true,record:replayRecord(args)};
  });
  const result=await run(env.client,{date:DAY});
  assert.equal(result.created,1);assert.equal(result.final,1);assert.equal(result.pending_remaining,0);assert.equal(seen.length,1);
  const full=env.calls.filter(call=>call.name==='V8RaceForecast'&&!call.options.fields);
  assert.equal(full.length,1);assert.deepEqual(full[0].query.id.$in,[first.id]);
  assert.equal(JSON.stringify(forecasts.slice(0,3)),before);
});

test('missing PRE keeps the earliest live FINAL archive and first BUY identity without preferring a newer model',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const first=saved('first-buy','FINAL',{revision:'V8_FORECAST_11_COURSE_FIRST',decision:{status:'BUY',tickets:['1-2-3']}});
  const later=saved('later-final','FINAL',{generated_at:DAY+'T02:00:00Z',created_date:DAY+'T02:00:00.100Z'});
  const env=provider(replayData([first,later]));
  const index=await readResearchForecastIndex(env.entities.V8RaceForecast,{race_date:DAY});
  assert.equal(repository.firstBuyForecasts(index)[0].id,repository.firstBuyForecasts([first,later])[0].id);
  const run=replayWorker(args=>{
    assert.equal(args.stage,'PRE');assert.equal(args.baseline,null);assert.equal(args.archived.id,first.id);
    assert.deepEqual(args.archived.decision.tickets,['1-2-3']);return {ok:true,record:replayRecord(args)};
  });
  const result=await run(env.client,{date:DAY});assert.equal(result.created,1);assert.equal(result.pre,1);
  assert.deepEqual(env.calls.find(call=>call.name==='V8RaceForecast'&&!call.options.fields).query.id.$in,[first.id]);
});

test('a selected archive that changes after the index read is held instead of rebuilding from different input',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const env=provider(replayData([saved('pre','PRE')]),{onRead:(name,query,options,rows)=>
    name==='V8RaceForecast'&&!options.fields?rows.map(row=>({...row,generated_at:DAY+'T02:00:00Z'})):rows});
  const run=replayWorker(()=>{throw new Error('changed archive must not be used');});
  const result=await run(env.client,{date:DAY});
  assert.equal(result.created,0);assert.equal(result.reasons.REPLAY_ARCHIVE_CHANGED_OR_MISSING,1);
  assert.equal(env.data.V8RaceForecast.length,1);
});

test('a new replay PRE remains a full baseline for its FINAL while the retained day ledger stays an index',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const env=provider(replayData([])),stages=[];
  const run=replayWorker(args=>{
    stages.push(args.stage);
    if(args.stage==='PRE')assert.equal(args.baseline,null);
    else {assert.equal(args.baseline.stage,'PRE');assert.ok(args.baseline.boats.length);assert.equal(args.archived.id,args.baseline.id);}
    return {ok:true,record:replayRecord(args)};
  });
  const result=await run(env.client,{date:DAY});
  assert.deepEqual(stages,['PRE','FINAL']);assert.equal(result.created,2);assert.equal(result.pending_remaining,0);
  assert.equal(env.calls.filter(call=>call.name==='V8RaceForecast'&&!call.options.fields).length,0);
});

const entrySource=readFileSync(new URL('../base44/functions/v8CompleteRaceResearch/entry.ts',import.meta.url),'utf8')
  .split('export default async function')[0].replace(/^import .*;\r?\n/gm,'');
const entryCode=stripTypeScriptTypes(entrySource).replace(/^export /gm,'');
const entryImports=['jstDate','dateValid','readV8Rows','buildRaceProgress'];
const queueImports=['selectResearchDay','researchDayComplete','researchWindowDates','researchBootstrapDates'];
const entryFactory=new Function('acquireLock','releaseLock',...entryImports,...queueImports,
  'recoverRaceResearchInputs','runV8ReplayForecasts','readResearchForecastIndex','runV8VerifyForecasts','SETTLEMENT_REVISION',
  'buildResearchRows','refreshV8Learning','MAX_LOOKBACK_DAYS',entryCode+'\nreturn runV8CompleteRaceResearch;');

test('the complete research worker computes identical finished coverage using projected status records',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  // A corrected deadline also requires saved venue and race number to survive
  // index projection; otherwise coverage would incorrectly reject these rows.
  const pre=saved('pre','PRE',{deadline:DAY+'T05:01:00Z'});
  const final=saved('final','FINAL',{deadline:pre.deadline,comparison:{baseline_id:pre.id,changes:['large']}});
  const verifications=[pre,final].map(row=>({id:'verified-'+row.id,revision:'V8_SETTLEMENT_2',source_kind:'FORECAST',
    forecast_id:row.id,verification_key:'settled:'+row.id,status:'SETTLED',race_id:race.id,race_key:race.race_key,race_date:DAY,
    scenario_results:{large_payload:'x'.repeat(20000)},final_selection_result:{large_payload:'y'.repeat(20000)}}));
  const results=[{id:'result',race_id:race.id,is_finished:true,result_status:'RESULT_FINAL',boats:[{large:'z'.repeat(10000)}]}];
  const expected=repository.buildRaceProgress({races:[race],forecasts:[pre,final],verifications,results});
  const env=provider({Race:[clone(race)],V8RaceForecast:[pre,final],V8ForecastVerification:verifications,RaceResult:results,
    V8ResearchDay:[{id:'day',race_date:DAY,status:'RUNNING',attempt_count:3,recovery_cursor:5,replay_cursor:6,last_summary:{large:'x'.repeat(20000)}}]});
  const run=entryFactory(async()=> 'test-lock',async()=>{},...entryImports.map(name=>repository[name]),
    ...queueImports.map(name=>queue[name]),async()=>({next_cursor:7}),async()=>({created:0,next_cursor:8}),
    readResearchForecastIndex,async()=>({created:0,errors:0}),'V8_SETTLEMENT_2',async()=>({created:0}),async()=>({ok:true}),14);
  const result=await run(env.client,{race_date:DAY});
  assert.equal(result.ok,true);assert.equal(result.status,'COMPLETE');assert.deepEqual(result.coverage,expected.coverage);
  assert.equal(result.coverage.verified_races,1);assert.equal(env.data.V8ResearchDay[0].recovery_cursor,7);
  assert.ok(env.calls.filter(call=>call.name==='V8RaceForecast').every(call=>call.options.fields));
  assert.ok(env.calls.filter(call=>call.name==='V8ForecastVerification').every(call=>call.options.fields.includes('status')
    &&!call.options.fields.includes('scenario_results')&&!call.options.fields.includes('final_selection_result')));
  assert.ok(env.calls.filter(call=>call.name==='RaceResult').every(call=>!call.options.fields.includes('boats')));
  assert.ok(env.calls.filter(call=>call.name==='V8ResearchDay').every(call=>!call.options.fields.includes('last_summary')));
});

test('a complete read model avoids archive filtering and tolerates equivalent SDK timestamp encodings',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const source=saved('precision-source','PRE',{created_date:DAY+'T01:00:00.632000'});
  const receipt=forecastProjectionRecord({...source,created_date:DAY+'T01:00:00.632033Z'});
  const env=provider({V8RaceForecast:[source],V8ForecastReadModel:[{...receipt,id:'view'}]});
  const rows=await readForecastReferences(env.entities,[DAY]);
  assert.equal(rows.length,1);assert.equal(rows[0].id,source.id);
  assert.equal(env.calls.some(call=>call.name==='V8RaceForecast'),false);
  assert.equal(rows[0].boats,undefined);assert.equal(rows[0].racer_evidence,undefined);
  const body=await readForecastBody(env.entities,rows[0]);
  assert.equal(utcMs(body.created_date),utcMs(source.created_date));
  assert.deepEqual(body.boats,source.boats);
});

test('repair adds only missing derived references and never changes frozen forecasts or LIVE/REPLAY provenance',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const live=saved('live','PRE'),replay=saved('replay','FINAL',{record_mode:'REPLAY',decision:{status:'REPLAY'},
    provenance:{result_excluded:true,reconstruction:true,input_fields_whitelisted:true}});
  const originals=clone([live,replay]);
  const env=provider({V8RaceForecast:[live,replay],V8ForecastReadModel:[]});
  const rows=await readForecastReferences(env.entities,[DAY],{repair:true});
  assert.equal(rows.length,2);assert.equal(env.data.V8ForecastReadModel.length,2);
  assert.deepEqual(env.data.V8RaceForecast,originals);
  assert.equal(rows[0].record_mode,'LIVE');assert.equal(rows[1].record_mode,'REPLAY');
  assert.equal(rows[1].provenance.reconstruction,true);
  const count=env.calls.length;
  await readForecastReferences(env.entities,[DAY],{repair:true});
  assert.equal(env.data.V8ForecastReadModel.length,2);
  assert.ok(env.calls.slice(count).every(call=>call.name==='V8ForecastReadModel'));
});