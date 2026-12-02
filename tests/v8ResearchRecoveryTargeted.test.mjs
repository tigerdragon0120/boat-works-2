import test from 'node:test';
import assert from 'node:assert/strict';
import {recoverRaceResearchInputs,selectResearchRecoveryWork} from '../base44/shared/v8ResearchRecovery.js';
import {hasCompleteResultDetails} from '../base44/shared/v8ResultDetails.js';

const DATE='2026-12-02',NOW=Date.parse(DATE+'T11:50:00Z');
const race=(number,overrides={})=>({id:'race-'+number,race_key:DATE+'_03_'+String(number).padStart(2,'0'),
  race_date:DATE,venue_code:'03',venue_name:'江戸川',race_number:number,
  deadline:DATE+'T11:00:00Z',status:'finished',scratched_boats:[],...overrides});
const result=own=>({id:'result-'+own.id,race_id:own.id,result_status:'RESULT_FINAL',is_finished:true,
  result_trifecta:'1-2-3',payout:1000,source:'LOCAL',finished_at:DATE+'T11:03:00Z',boats:[],finish_order:[],winning_method:null});
const proof=(own,outcome)=>({id:'proof-'+own.id,race_id:own.id,race_key:own.race_key,
  result_id:outcome.id,result_trifecta:outcome.result_trifecta,source:'LOCAL',evidence_type:'LIVE',
  fetched_at:DATE+'T11:04:00Z'});
function resultHtml({finishes=[1,2,3,4,5,6],payout=1000,trifecta='1-2-3'}={}){
  return '<table><thead><tr><th>着</th><th>枠</th><th>ボートレーサー</th><th>レースタイム</th></tr></thead><tbody>'
    +finishes.map((finish,index)=>`<tr><td>${finish}</td><td>${index+1}</td><td>${4501+index} 選手 ${index+1}</td><td>1.50.0</td></tr>`).join('')
    +`</tbody></table><p>3連単 ${trifecta} ¥${payout.toLocaleString('en-US')}</p><p>決まり手 逃げ</p>`;
}
const matches=(row,query)=>Object.entries(query).every(([key,value])=>
  value&&typeof value==='object'&&Object.hasOwn(value,'$in')?value.$in.includes(row[key]):row[key]===value);
function provider(races,{proofs=true}={}){
  const outcomes=races.map(result);
  const data={Race:structuredClone(races),RaceEntry:[],RaceResult:structuredClone(outcomes),
    ResultProvenance:proofs?races.map((own,index)=>proof(own,outcomes[index])):[]};
  const calls=[];
  const entities=Object.fromEntries(Object.entries(data).map(([name,rows])=>[name,{
    async filter(query,options){calls.push({name,op:'filter',query:structuredClone(query),options});
      return {items:structuredClone(rows.filter(row=>matches(row,query))),has_more:false};},
    async get(id){calls.push({name,op:'get',id});return structuredClone(rows.find(row=>row.id===id));},
    async update(id,patch){calls.push({name,op:'update',id,patch:structuredClone(patch)});
      const row=rows.find(value=>value.id===id);assert.ok(row);Object.assign(row,structuredClone(patch));return structuredClone(row);},
    async create(input){calls.push({name,op:'create',input:structuredClone(input)});
      const row={...structuredClone(input),id:name+'-'+rows.length};rows.push(row);return structuredClone(row);},
  }]));
  return {data,calls,client:{asServiceRole:{entities}}};
}
function mockOfficial(t,handler=()=>({status:200,html:resultHtml()})){
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.ok(String(url).startsWith('https://boatrace.jp/owpc/pc/race/raceresult?'));
    requests.push(String(url));const answer=handler(new URL(url),requests.length,options);
    if(answer instanceof Error)throw answer;
    return {status:answer.status,text:async()=>answer.html||''};
  });
  return requests;
}

test('targeted result-only recovery updates only the requested date/race and never reads exhibition or forecasts',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const own=race(1),other=race(2),past=race(3,{race_date:'2026-12-01',race_key:'2026-12-01_03_03'});
  const env=provider([own,other,past]),before=structuredClone(env.data),requests=mockOfficial(t);
  env.client.asServiceRole.entities.RaceEntry.filter=async()=>{throw new Error('EXHIBITION_MUST_NOT_BE_READ');};
  const out=await recoverRaceResearchInputs(env.client,{date:DATE,race_ids:[own.id],results_only:true,budgetMs:45000});
  assert.equal(out.attempted,1);assert.equal(out.pending,1);assert.equal(out.remaining_pending,0);
  assert.equal(out.result_saved,1);assert.equal(out.exhibition_saved,0);assert.equal(out.errors,0);assert.equal(requests.length,1);
  assert.ok(requests[0].includes('hd=20261202'));
  const updated=env.data.RaceResult.find(row=>row.race_id===own.id);
  assert.equal(updated.id,before.RaceResult[0].id);assert.equal(updated.details_complete,true);
  assert.equal(updated.winning_method,'逃げ');assert.ok(hasCompleteResultDetails(updated,own));
  assert.deepEqual(env.data.RaceResult.slice(1),before.RaceResult.slice(1));
  assert.deepEqual(env.data.ResultProvenance,before.ResultProvenance);assert.deepEqual(env.data.Race,before.Race);
  assert.ok(env.calls.every(call=>call.name!=='RaceEntry'));
  assert.deepEqual(env.calls.find(call=>call.name==='Race').query,{race_date:DATE,id:{$in:[own.id]}});
  for(const call of env.calls.filter(call=>['RaceResult','ResultProvenance'].includes(call.name)&&call.op==='filter'))
    assert.deepEqual(call.query.race_id,{$in:[own.id]});
});

test('an explicit empty target is a no-op while invalid targets cannot silently widen to the whole day',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});const env=provider([race(1)]);
  const requests=mockOfficial(t),empty=await recoverRaceResearchInputs(env.client,{date:DATE,race_ids:[],results_only:true});
  assert.equal(empty.attempted,0);assert.equal(empty.remaining_pending,0);assert.deepEqual(env.calls,[]);assert.deepEqual(requests,[]);
  for(const value of ['race-1',[null],[''],[' race-1']])
    await assert.rejects(recoverRaceResearchInputs(env.client,{date:DATE,race_ids:value,results_only:true}),/INVALID_RECOVERY_RACE_IDS/);
  await assert.rejects(recoverRaceResearchInputs(env.client,{date:DATE,results_only:'true'}),/INVALID_RECOVERY_MODE/);
  assert.deepEqual(env.calls,[]);
});

test('a requested race outside the selected date is reported missing without touching it',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const past=race(1,{race_date:'2026-12-01',race_key:'2026-12-01_03_01'}),env=provider([past]),before=structuredClone(env.data);
  const requests=mockOfficial(t),out=await recoverRaceResearchInputs(env.client,{date:DATE,race_ids:[past.id],results_only:true});
  assert.equal(out.attempted,0);assert.equal(out.errors,1);assert.equal(out.failures[0].reason,'TARGET_RACE_NOT_FOUND_FOR_DATE');
  assert.deepEqual(requests,[]);assert.deepEqual(env.data,before);
});

test('target ID filtering cannot hide another physical Race row for the same logical key',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const own=race(1),duplicate={...own,id:'race-duplicate'},env=provider([own,duplicate]),before=structuredClone(env.data);
  const requests=mockOfficial(t);
  await assert.rejects(recoverRaceResearchInputs(env.client,{date:DATE,race_ids:[own.id],results_only:true}),/AMBIGUOUS_RACE_KEYS/);
  assert.deepEqual(requests,[]);assert.deepEqual(env.data,before);
});

test('a source failure holds its race but does not discard another race result recovered in the same batch',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});const env=provider([race(1),race(2)]),before=structuredClone(env.data.RaceResult[0]);
  mockOfficial(t,url=>url.searchParams.get('rno')==='1'?{status:503}:{status:200,html:resultHtml()});
  const out=await recoverRaceResearchInputs(env.client,{date:DATE,race_ids:['race-1','race-2'],results_only:true});
  assert.equal(out.attempted,2);assert.equal(out.result_saved,1);assert.equal(out.errors,1);assert.equal(out.remaining_pending,1);
  assert.equal(out.failures[0].phase,'RESULT');assert.equal(out.failures[0].reason,'RESULT_SOURCE_UNAVAILABLE');
  assert.deepEqual(env.data.RaceResult[0],before);assert.equal(env.data.RaceResult[1].details_complete,true);
});

test('official payout conflicts and incomplete boat details never overwrite the stored summary',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});const env=provider([race(1),race(2)]),before=structuredClone(env.data);
  mockOfficial(t,url=>({status:200,html:url.searchParams.get('rno')==='1'?resultHtml({payout:1500}):resultHtml({finishes:[1,2,3]})}));
  const out=await recoverRaceResearchInputs(env.client,{date:DATE,results_only:true});
  assert.equal(out.result_saved,0);assert.equal(out.errors,2);assert.equal(out.remaining_pending,2);
  assert.deepEqual(out.failures.map(row=>row.reason),['OFFICIAL_RESULT_CONFLICT','OFFICIAL_RESULT_DETAILS_INCOMPLETE']);
  assert.deepEqual(env.data,before);assert.ok(env.calls.every(call=>call.op!=='update'&&call.op!=='create'));
});

test('explicit F is retained as an observed nonfinish, never fabricated as sixth place',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});const own=race(1),env=provider([own]);
  mockOfficial(t,()=>({status:200,html:resultHtml({finishes:[1,2,3,4,5,'F']})}));
  const out=await recoverRaceResearchInputs(env.client,{date:DATE,race_ids:[own.id],results_only:true});
  assert.equal(out.result_saved,1);assert.equal(out.errors,0);
  const updated=env.data.RaceResult[0],six=updated.boats.find(row=>row.boat_number===6);
  assert.equal(six.result_status,'F');assert.equal(six.f_flag,'F');assert.equal(six.finish_order,undefined);
  assert.ok(hasCompleteResultDetails(updated,own));assert.deepEqual(updated.finish_order,[1,2,3,4,5]);
});

test('a matching LOCAL summary cannot hide another conflicting final result in the cached race ledger',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});const own=race(1),env=provider([own]);
  env.data.RaceResult.push({...env.data.RaceResult[0],id:'conflicting-txt',source:'TXT',result_trifecta:'2-1-3',payout:1500});
  const before=structuredClone(env.data);mockOfficial(t);
  const out=await recoverRaceResearchInputs(env.client,{date:DATE,race_ids:[own.id],results_only:true});
  assert.equal(out.result_saved,0);assert.equal(out.errors,1);assert.equal(out.remaining_pending,1);
  assert.equal(out.failures[0].reason,'OFFICIAL_RESULT_CONFLICT');assert.deepEqual(env.data,before);
  assert.ok(env.calls.every(call=>!['get','update','create'].includes(call.op)));
});

test('the freshly reread LOCAL identity is still checked after the cached summary matches',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});const own=race(1),env=provider([own]),before=structuredClone(env.data);
  env.client.asServiceRole.entities.RaceResult.get=async id=>{
    env.calls.push({name:'RaceResult',op:'get',id});
    return {...env.data.RaceResult[0],result_trifecta:'2-1-3',payout:1500};
  };
  mockOfficial(t);
  const out=await recoverRaceResearchInputs(env.client,{date:DATE,race_ids:[own.id],results_only:true});
  assert.equal(out.result_saved,0);assert.equal(out.errors,1);assert.equal(out.failures[0].reason,'OFFICIAL_RESULT_CONFLICT');
  assert.ok(env.calls.some(call=>call.op==='get'));assert.ok(env.calls.every(call=>call.op!=='update'&&call.op!=='create'));
  assert.deepEqual(env.data,before);
});

test('six-race batches retain an honest remaining count across a 39-race targeted backlog',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});const races=Array.from({length:39},(_,index)=>race(index+1)),env=provider(races);
  const requests=mockOfficial(t),ids=races.map(row=>row.id);
  const first=await recoverRaceResearchInputs(env.client,{date:DATE,race_ids:ids,results_only:true,max_races:6,budgetMs:45000});
  assert.equal(first.pending,39);assert.equal(first.attempted,6);assert.equal(first.result_saved,6);assert.equal(first.remaining_pending,33);
  assert.equal(first.errors,0);assert.equal(first.budget_exhausted,false);assert.equal(requests.length,6);
  const second=await recoverRaceResearchInputs(env.client,{date:DATE,race_ids:ids,results_only:true,max_races:6,budgetMs:45000});
  assert.equal(second.pending,33);assert.equal(second.attempted,6);assert.equal(second.remaining_pending,27);
  assert.equal(env.data.RaceResult.filter(row=>row.details_complete).length,12);
  assert.equal(new Set(requests).size,12);assert.equal(env.data.ResultProvenance.length,39);
});

test('a short time budget preserves completed writes and reports the unattempted remainder',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});const env=provider([race(1),race(2),race(3)]);
  mockOfficial(t,()=>{t.mock.timers.tick(44001);return {status:200,html:resultHtml()};});
  const out=await recoverRaceResearchInputs(env.client,{date:DATE,results_only:true,max_races:6,budgetMs:45000});
  assert.equal(out.attempted,1);assert.equal(out.result_saved,1);assert.equal(out.remaining_pending,2);
  assert.equal(out.budget_exhausted,true);assert.equal(out.errors,0);
  assert.equal(env.data.RaceResult.filter(row=>row.details_complete).length,1);
});

test('new LIVE proof is saved once and completed targets do not refetch or create duplicates',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});const own=race(1),env=provider([own],{proofs:false}),requests=mockOfficial(t);
  const first=await recoverRaceResearchInputs(env.client,{date:DATE,race_ids:[own.id],results_only:true});
  assert.equal(first.result_saved,1);assert.equal(first.remaining_pending,0);assert.equal(env.data.ResultProvenance.length,1);
  const saved=env.data.ResultProvenance[0];assert.equal(saved.evidence_type,'LIVE');assert.equal(saved.result_id,env.data.RaceResult[0].id);
  const second=await recoverRaceResearchInputs(env.client,{date:DATE,race_ids:[own.id],results_only:true});
  assert.equal(second.attempted,0);assert.equal(second.remaining_pending,0);assert.equal(requests.length,1);
  assert.equal(env.data.ResultProvenance.length,1);assert.equal(env.data.RaceResult.length,1);
});

test('priority races stay ahead of ordinary recovery even when a cursor is carried forward',()=>{
  const races=[race(1),race(2),race(3),race(4)],maps={entriesByRace:new Map(),resultsByRace:new Map(),proofByRace:new Map()};
  const out=selectResearchRecoveryWork({races,...maps,now:NOW,cursor:3,maxRaces:2,resultsOnly:true,priorityRaceIds:['race-2','race-4']});
  assert.deepEqual(new Set(out.work.map(item=>item.race.id)),new Set(['race-2','race-4']));
  assert.ok(out.work.every(item=>item.exhibition===false&&item.result===true));
  const normal=selectResearchRecoveryWork({races,...maps,now:NOW,cursor:3,maxRaces:2,resultsOnly:true});
  assert.deepEqual(normal.work.map(item=>item.race.id),['race-4','race-1']);
});

test('closed race and five-minute result publication gate are retained in results-only mode',()=>{
  const races=[race(1,{deadline:DATE+'T11:51:00Z'}),race(2,{deadline:DATE+'T11:49:00Z'}),race(3,{status:'cancelled'}),race(4)];
  const out=selectResearchRecoveryWork({races,entriesByRace:new Map(),resultsByRace:new Map(),proofByRace:new Map(),now:NOW,resultsOnly:true});
  assert.deepEqual(out.work.map(item=>item.race.id),['race-4']);
});

test('default recovery still attempts exhibition and independently recovers results when entry rows are missing',async t=>{
  t.mock.timers.enable({apis:['Date'],now:NOW});const env=provider([race(1)]);mockOfficial(t);
  const out=await recoverRaceResearchInputs(env.client,{date:DATE});
  assert.equal(out.results_only,false);assert.equal(out.result_saved,1);assert.equal(out.errors,1);
  assert.equal(out.failures[0].phase,'EXHIBITION');assert.equal(out.failures[0].reason,'ENTRY_ROWS_MISSING_OR_AMBIGUOUS');
  assert.ok(env.calls.some(call=>call.name==='RaceEntry'));assert.equal(out.remaining_pending,1);
});
