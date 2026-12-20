import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// Focused store contract tests. I/O is an in-memory entity adapter; row building
// is a deterministic stand-in for the independently tested ResearchTable module.
const uri=source=>'data:text/javascript;base64,'+Buffer.from(source).toString('base64');
const repository=uri(
  "export async function readV8Rows(entity,query,options){return entity.read(query,options);}\n"+
  "export const jstDate=()=> '2026-11-20';export const dateValid=value=>/^\\d{4}-\\d{2}-\\d{2}$/.test(value||'');\n"+
  "export function groupBy(rows,key){const out=new Map();for(const row of rows||[]){const k=row[key];if(k==null)continue;const a=out.get(k)||[];a.push(row);out.set(k,a);}return out;}"
);
const table=uri(
  "export const RESEARCH_TABLE_REVISION='V8_RESEARCH_TABLE_3_JOINT_CONTEXT';\n"+
  "export function selectResearchForecast(rows,id,{stage}={}){return rows.filter(r=>r.race_id===id&&(!stage||r.stage===stage)).sort((a,b)=>Date.parse(b.generated_at)-Date.parse(a.generated_at))[0]||null;}\n"+
  "export function researchVersionKey({researchKey,verification,result,provenance,firstBuy}){return researchKey+'#'+RESEARCH_TABLE_REVISION+'#'+JSON.stringify([verification,result,provenance,firstBuy]);}\n"+
  "export function buildResearchRow({race,forecast,verification,result,provenance,firstBuy}){const researchKey=race.race_key+'|'+(forecast?.stage||'NONE')+'|'+(forecast?.forecast_key||'NO_FORECAST');return {research_key:researchKey,research_version_key:researchVersionKey({researchKey,verification,result,provenance,firstBuy}),race_id:race.id,race_key:race.race_key,race_date:race.race_date,venue_code:race.venue_code,race_number:race.race_number,stage:forecast?.stage||null,forecast_id:forecast?.id||null,record_mode:forecast?.record_mode||'LIVE',built_at:new Date().toISOString(),snapshot:{generated_at:forecast?.generated_at||null},coverage:{has_forecast:!!forecast,has_result:!!result},decision:forecast?.decision||null,result:result?{trifecta:result.result_trifecta,payout:result.payout}:null,provenance_id:provenance?.id||null,verification,first_buy:firstBuy?{forecast_id:firstBuy.forecast.id,hit:firstBuy.verification?.buy_hit,verification:firstBuy.verification,buy_stake:firstBuy.verification?.buy_stake,buy_return:firstBuy.verification?.buy_return,buy_tickets:firstBuy.verification?.buy_tickets}:null};}\n"+
  "export function researchCoverage(rows,races){return {expected_races:races.length,research_versions:rows.length};}"
);
let source=await readFile(new URL('../base44/shared/v8ResearchTableStore.js',import.meta.url),'utf8');
source=source.replace("from './v8Repository.js'","from '"+repository+"'");
source=source.replace("from './v8ResearchQueue.js'","from '"+new URL('../base44/shared/v8ResearchQueue.js',import.meta.url).href+"'");
source=source.replace("from './v8ResearchTable.js'","from '"+table+"'");
const lockModule=uri(await readFile(new URL('../base44/shared/concurrencyLock.js',import.meta.url),'utf8'));
source=source.replace("from './concurrencyLock.js'","from '"+lockModule+"'");
const {buildResearchRows,readResearchRows,withResearchLease}=await import(uri(source));
const placement=uri("export const PLACEMENT_PROFILE_REVISION='TEST_PLACEMENT';export const validatePlacementProfile=()=>({ok:true});export function buildPlacementProfile({rows}){return {revision:PLACEMENT_PROFILE_REVISION,status:'INSUFFICIENT',sample_key:JSON.stringify(rows),race_count:rows.length,sample_size:rows.length*6,reasons:['INSUFFICIENT']};}");
const joint=uri("export const JOINT_MODEL_ID='TEST_JOINT',JOINT_CALIBRATION_REVISION='TEST_JOINT_1';export const validateJointCalibration=()=>({ok:false});export const compareJointIncumbent=(candidate)=>candidate;export function buildJointCalibration({rows,stage,now,modelRevision}){return {revision:JOINT_CALIBRATION_REVISION,model_revision:modelRevision,stage,calibration_key:'TEST_JOINT|'+stage,status:'INSUFFICIENT',sample_key:JSON.stringify(rows),computed_at:now,available_at:now,reasons:['INSUFFICIENT']};}");
let learningSource=await readFile(new URL('../base44/shared/v8Calibration.js',import.meta.url),'utf8');
learningSource=learningSource.replace("from './v8Repository.js'","from '"+repository+"'")
  .replace("from './v8ResearchTableStore.js'","from '"+uri(source)+"'")
  .replace("from './v8ClassPlacement.js'","from '"+placement+"'")
  .replace("from './v8JointCalibration.js'","from '"+joint+"'")
  .replace("from './v8TrifectaProbability.js'","from '"+uri("export const TRIFECTA_PROBABILITY_REVISION='TEST_PROBABILITY';export const PROBABILITY_FEATURE_REVISION='TEST_FEATURE';")+"'");
const {refreshV8Learning}=await import(uri(learningSource));
const DATE='2026-11-20';
const iso=ms=>new Date(ms).toISOString();
const clone=value=>structuredClone(value);

function matches(row,query){
  return Object.entries(query).every(([key,value])=>value&&typeof value==='object'&&'$in'in value
    ?value.$in.includes(row[key]):row[key]===value);
}
class Entity{
  constructor(name,rows=[],log=[]){this.name=name;this.rows=clone(rows);this.log=log;this.sequence=0;this.hook=null;}
  async read(query,options={}){
    this.log.push({operation:'read',entity:this.name,query:clone(query),options:clone(options)});
    let rows=clone(this.rows.filter(row=>matches(row,query)));
    if(this.hook)rows=await this.hook(query,options,rows);
    return options.fields?rows.map(row=>Object.fromEntries(options.fields.filter(key=>key in row).map(key=>[key,row[key]]))):rows;
  }
  async create(payload){
    const row={...clone(payload),id:this.name+'-'+(++this.sequence),created_date:iso(Date.now()+this.sequence)};
    this.rows.push(row);this.log.push({operation:'create',entity:this.name,payload:clone(payload)});
    return clone(row);
  }
  async filter(query,options={},limit){return this.read(query,typeof options==='string'?{sort:options,limit}:options);}
  async deleteMany(query){this.rows=this.rows.filter(row=>!matches(row,query));}
  async update(id,patch){
    const row=this.rows.find(row=>row.id===id);if(!row)throw new Error('NOT_FOUND');
    Object.assign(row,clone(patch));
    this.log.push({operation:'update',entity:this.name,id,patch:clone(patch)});
    return clone(row);
  }
}
function forecast(race,stage='FINAL',suffix='main',minutes=5,status='WATCH'){
  const generated=Date.parse(race.deadline)-minutes*60000;
  return {id:race.id+'-'+stage+'-'+suffix,race_id:race.id,race_key:race.race_key,race_date:DATE,
    stage,record_mode:'LIVE',forecast_key:race.race_key+'|'+stage+'|'+suffix,revision:'V8_FORECAST_TEST',
    generated_at:iso(generated),created_date:iso(generated+100),input_as_of:iso(generated-1000),
    deadline:race.deadline,exhibition_complete:stage==='FINAL',
    decision:{status,tickets:['2-3-6']},boats:[1,2,3,4,5,6].map(boat_number=>({boat_number,player_class:'A1'}))};
}
function fixture(count=1){
  const log=[],races=Array.from({length:count},(_,index)=>({
    id:'race-'+(index+1),race_key:DATE+'_03_'+String(index+1).padStart(2,'0'),race_date:DATE,
    venue_code:'03',race_number:index+1,status:'finished',deadline:iso(Date.parse(DATE+'T03:00:00Z')+index*1800000),
  }));
  const forecasts=races.map(race=>forecast(race));
  const results=races.map(race=>({
    id:'result-'+race.id,race_id:race.id,result_trifecta:'2-3-6',payout:2090,finish_order:[2,3,6,1,4,5],
    finished_at:iso(Date.parse(race.deadline)+180000),created_date:iso(Date.parse(race.deadline)+240000),
    updated_date:iso(Date.parse(race.deadline)+240000),
  }));
  const proof=results.map(result=>({id:'proof-'+result.id,race_id:result.race_id,result_id:result.id,
    evidence_type:'LIVE',fetched_at:result.created_date,created_date:result.created_date}));
  const sr={
    ProcessLock:new Entity('ProcessLock',[],log),
    EngineCalibration:new Entity('EngineCalibration',[],log),
    Race:new Entity('Race',races,log),V8RaceForecast:new Entity('V8RaceForecast',forecasts,log),
    RaceResult:new Entity('RaceResult',results,log),ResultProvenance:new Entity('ResultProvenance',proof,log),
    V8ForecastVerification:new Entity('V8ForecastVerification',[],log),
    V8RaceResearch:new Entity('V8RaceResearch',[],log),
    V8ResearchDay:new Entity('V8ResearchDay',[{id:'day',race_date:DATE,status:'PARTIAL',
      created_date:DATE+'T00:00:00Z',odds_collection:{keep:'unchanged'},recovery_cursor:17}],log),
  };
  return {sr,races,log};
}

test('all three phases are stored; first LIVE BUY accounting is independent of latest FINAL',async()=>{
  const {sr,races,log}=fixture(),race=races[0];
  const first=forecast(race,'FINAL','first-buy',15,'BUY'),later=forecast(race,'FINAL','later-buy',10,'BUY');
  sr.V8RaceForecast.rows.push(first,later,forecast(race,'PRE','pre',60),forecast(race,'DAY_BEFORE','day',1440));
  const replay=forecast(race,'FINAL','replay',20,'BUY');replay.record_mode='REPLAY';sr.V8RaceForecast.rows.push(replay);
  sr.V8ForecastVerification.rows.push({id:'verify-first',race_id:race.id,race_key:race.race_key,race_date:DATE,
    source_kind:'FORECAST',forecast_id:first.id,status:'SETTLED',verification_key:'verify-first-1',
    result_trifecta:'2-3-6',result_payout:2090,buy_selected:true,buy_hit:true,
    research_stake:800,research_return:9999,buy_stake:600,buy_return:2090,buy_tickets:['2-3-6'],
    created_date:DATE+'T05:00:00Z'});
  const result=await buildResearchRows(sr,DATE);
  assert.equal(result.created,3);assert.equal(result.ok,true);
  assert.deepEqual(sr.V8RaceResearch.rows.map(row=>row.stage),['FINAL','PRE','DAY_BEFORE']);
  for(const row of sr.V8RaceResearch.rows){
    assert.equal(row.first_buy.forecast_id,first.id);
    assert.equal(row.first_buy.buy_stake,600);
    assert.equal(row.first_buy.buy_return,2090);
    assert.deepEqual(row.first_buy.buy_tickets,['2-3-6']);
  }
  assert.equal(sr.V8RaceResearch.rows[0].forecast_id,race.id+'-FINAL-main');
  const second=await buildResearchRows(sr,DATE);
  assert.equal(second.created,0);assert.equal(second.skipped,3);
  assert.equal(sr.V8RaceResearch.rows.length,3);
  assert.deepEqual(sr.V8ResearchDay.rows[0].odds_collection,{keep:'unchanged'});
  assert.equal(sr.V8ResearchDay.rows[0].recovery_cursor,17);
  assert.equal(sr.V8ResearchDay.rows[0].status,'PARTIAL');
  for(const call of log.filter(call=>call.entity==='V8ResearchDay'&&call.operation==='update')){
    assert.deepEqual(Object.keys(call.patch),['research_table_cursor']);
  }
  const projection=log.find(call=>call.entity==='V8RaceForecast'&&call.options?.fields)?.options.fields;
  assert.ok(projection.includes('decision'));assert.ok(projection.includes('input_as_of'));
});

test('settled existing rows are rebuilt when verification or official result/provenance changes',async()=>{
  const {sr,races}=fixture(),race=races[0];
  await buildResearchRows(sr,DATE);
  sr.V8ForecastVerification.rows.push({id:'new-verification',race_id:race.id,race_key:race.race_key,
    source_kind:'FORECAST',forecast_id:sr.V8RaceForecast.rows[0].id,status:'SETTLED',verification_key:'v2',
    result_trifecta:'2-3-6',result_payout:2090,research_hit:true,created_date:DATE+'T04:00:00Z'});
  assert.equal((await buildResearchRows(sr,DATE)).created,1);
  const corrected={...clone(sr.RaceResult.rows[0]),id:'new-result',result_trifecta:'3-2-6',payout:5000,
    created_date:DATE+'T06:00:00Z',updated_date:DATE+'T06:00:00Z'};
  sr.RaceResult.rows.unshift(corrected);
  sr.ResultProvenance.rows.push({id:'wrong-newest-proof',race_id:race.id,result_id:'wrong',
    evidence_type:'LIVE',fetched_at:DATE+'T09:00:00Z',created_date:DATE+'T09:00:00Z'},
  {id:'right-correction-proof',race_id:race.id,result_id:corrected.id,
    evidence_type:'LIVE',fetched_at:DATE+'T06:01:00Z',created_date:DATE+'T06:01:00Z'});
  assert.equal((await buildResearchRows(sr,DATE)).created,1);
  const newest=sr.V8RaceResearch.rows.at(-1);
  assert.equal(newest.result.trifecta,'3-2-6');
  assert.equal(newest.provenance_id,'right-correction-proof');
  assert.equal(newest.verification,null,'a stale hit cannot be joined to a corrected official result');
  assert.equal((await buildResearchRows(sr,DATE)).created,0);
});

test('old research implementation versions are not permanently skipped just because they had a result',async()=>{
  const {sr,races}=fixture(),race=races[0],f=sr.V8RaceForecast.rows[0];
  sr.V8RaceResearch.rows.push({id:'old-research',race_id:race.id,race_date:DATE,race_key:race.race_key,
    research_key:race.race_key+'|FINAL|'+f.forecast_key,research_version_key:'OLD_IMPLEMENTATION',
    coverage:{has_result:true},built_at:DATE+'T07:00:00Z'});
  const result=await buildResearchRows(sr,DATE);
  assert.equal(result.created,1);
  assert.notEqual(sr.V8RaceResearch.rows.at(-1).research_version_key,'OLD_IMPLEMENTATION');
});

test('the full forecast body must still match its projected predeadline source',async()=>{
  const {sr}=fixture();
  sr.V8RaceForecast.hook=(query,options,rows)=>{
    if(!options.fields)for(const row of rows)row.created_date=iso(Date.parse(row.deadline)+1);
    return rows;
  };
  const result=await buildResearchRows(sr,DATE);
  assert.equal(result.created,0);assert.equal(result.ok,false);
  assert.equal(result.failed_units,1);
  assert.ok(sr.V8ResearchDay.rows[0].research_table_cursor.failed_units.some(row=>row.reason==='FROZEN_FORECAST_UNUSABLE'));
});

test('every race without an eligible forecast gets a placeholder and readers keep FINAL priority',async()=>{
  const {sr,races}=fixture(2);
  sr.V8RaceForecast.rows=sr.V8RaceForecast.rows.filter(row=>row.race_id===races[0].id);
  sr.V8RaceForecast.rows.push(forecast(races[0],'PRE','pre',60));
  assert.equal((await buildResearchRows(sr,DATE)).created,3);
  const placeholder=sr.V8RaceResearch.rows.find(row=>row.race_key===races[1].race_key);
  assert.equal(placeholder.coverage.has_forecast,false);
  const pre=sr.V8RaceResearch.rows.find(row=>row.stage==='PRE');pre.built_at='2027-01-01T00:00:00Z';
  const read=await readResearchRows(sr,DATE);
  assert.equal(read.rows.length,2);
  assert.equal(read.rows[0].stage,'FINAL');
  assert.equal(read.rows[1].has_forecast,false);
});

test('a one-row write budget resumes by stage and reaches later races',async()=>{
  const {sr,races}=fixture(3);
  for(let i=0;i<3;i++){
    const result=await buildResearchRows(sr,DATE,{max_rows:1});
    assert.equal(result.created,1);
    assert.equal(result.cursor_saved,true);
  }
  assert.deepEqual(sr.V8RaceResearch.rows.map(row=>row.race_id),races.map(race=>race.id));
  assert.equal((await buildResearchRows(sr,DATE,{max_rows:1})).created,0);
});

test('a read budget failure advances the durable cursor and does not starve later batches',async()=>{
  const originalNow=Date.now;
  let now=Date.parse('2026-12-02T01:00:00Z');
  Date.now=()=>now;
  try{
    const {sr,races}=fixture(6);let failed=false;
    sr.V8RaceForecast.hook=(query,options,rows)=>{
      if(!failed&&options.fields&&query.race_id?.$in.includes(races[0].id)){
        failed=true;now+=4000;throw new Error('INCOMPLETE_READ:retry_budget_exhausted');
      }
      return rows;
    };
    const first=await buildResearchRows(sr,DATE,{budgetMs:5000,max_rows:1});
    assert.equal(first.created,0);assert.equal(first.cursor_saved,true);
    assert.equal(first.cursor.next_race_key,races[4].race_key);
    assert.equal(sr.V8ResearchDay.rows[0].research_table_cursor.batch_races,2);
    now+=60000;
    const second=await buildResearchRows(sr,DATE,{budgetMs:5000,max_rows:1});
    assert.equal(second.created,1);
    assert.equal(sr.V8RaceResearch.rows[0].race_id,races[4].id);
  }finally{Date.now=originalNow;}
});

test('dry-run does not write rows or create/update cursor state',async()=>{
  const {sr,log}=fixture();
  sr.V8ResearchDay.rows=[];
  const result=await buildResearchRows(sr,DATE,{dry_run:true});
  assert.equal(result.dry_run_count,1);
  assert.equal(result.created,0);
  assert.equal(sr.V8RaceResearch.rows.length,0);
  assert.equal(sr.V8ResearchDay.rows.length,0);
  assert.equal(log.filter(call=>['create','update'].includes(call.operation)).length,0);
});

test('latest FINAL WATCH still exposes the first BUY hit through the separate accounting record',async()=>{
  const {sr,races}=fixture(),race=races[0],buy=forecast(race,'FINAL','buy',15,'BUY');
  sr.V8RaceForecast.rows.push(buy);
  sr.V8ForecastVerification.rows.push({id:'verify-buy',race_id:race.id,race_key:race.race_key,
    source_kind:'FORECAST',forecast_id:buy.id,status:'SETTLED',result_trifecta:'2-3-6',result_payout:2090,
    buy_hit:true,buy_stake:600,buy_return:2090,buy_tickets:['2-3-6'],created_date:DATE+'T06:00:00Z'});
  await buildResearchRows(sr,DATE);
  const read=await readResearchRows(sr,DATE);
  assert.equal(read.rows.length,1);
  assert.equal(read.rows[0].decision_status,'WATCH');
  assert.equal(read.rows[0].first_buy.forecast_id,buy.id);
  assert.equal(read.rows[0].buy_hit,true);
});

const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};

test('same-day builds are serialized across all callers and release the lease on success',async()=>{
  const {sr}=fixture(),entered=deferred(),resume=deferred();
  sr.Race.hook=async(query,options,rows)=>{entered.resolve();await resume.promise;return rows;};
  const first=buildResearchRows(sr,DATE);
  await entered.promise;
  const second=await buildResearchRows(sr,DATE);
  assert.equal(second.status,'DEFERRED');assert.equal(second.reason,'RESEARCH_LOCKED');
  assert.equal(sr.V8RaceResearch.rows.length,0);
  resume.resolve();assert.equal((await first).created,1);
  assert.equal(sr.ProcessLock.rows.filter(row=>row.status==='active').length,0);
});

test('a preexisting worker lease and a confirmed acquisition race both defer before work',async()=>{
  const {sr}=fixture();let ran=false;
  sr.ProcessLock.rows.push({id:'other',lock_key:'existing',status:'active',expires_at:iso(Date.now()+120000)});
  const existing=await withResearchLease(sr,'existing',{budgetMs:10000,fnName:'test'},async()=>{ran=true;return {ok:true};});
  assert.equal(existing.status,'DEFERRED');assert.equal(ran,false);
  const originalCreate=sr.ProcessLock.create.bind(sr.ProcessLock);
  sr.ProcessLock.create=async payload=>{
    const own=await originalCreate(payload);
    sr.ProcessLock.rows.push({...own,id:'racing-other'});return own;
  };
  const conflict=await withResearchLease(sr,'race',{budgetMs:10000,fnName:'test'},async()=>{ran=true;return {ok:true};});
  assert.equal(conflict.reason,'CONCURRENT_LEASE_DETECTED');assert.equal(ran,false);
  assert.equal(sr.ProcessLock.rows.find(row=>row.id==='racing-other').status,'active');
});

test('a write timeout keeps its remote lease until expiry and prevents the next writer',async()=>{
  const {sr}=fixture(),pending=deferred();
  const result=await withResearchLease(sr,'uncertain',{budgetMs:900,fnName:'test',minWorkMs:0},
    guard=>guard.call(()=>pending.promise,'LATE_WRITE',true));
  assert.equal(result.status,'DEFERRED');assert.equal(result.uncertain_write,true);
  assert.equal(result.lease_release,'EXPIRY_AFTER_UNCONFIRMED_WRITE');
  assert.equal(sr.ProcessLock.rows[0].status,'active');
  const next=await withResearchLease(sr,'uncertain',{budgetMs:10000,fnName:'test'},async()=>({ok:true}));
  assert.equal(next.reason,'RESEARCH_LOCKED');
  pending.resolve({id:'late-write'});
});

test('a read timeout or ordinary failure releases only its own lease',async()=>{
  const {sr}=fixture(),pending=deferred();
  const result=await withResearchLease(sr,'read-timeout',{budgetMs:900,fnName:'test',minWorkMs:0},
    guard=>guard.call(()=>pending.promise,'READ_ONLY'));
  assert.equal(result.reason,'READ_ONLY_TIMEOUT');
  assert.equal(sr.ProcessLock.rows[0].status,'released');pending.resolve([]);
  const failed=await withResearchLease(sr,'error',{budgetMs:10000,fnName:'test'},async()=>{throw new Error('test');});
  assert.equal(failed.status,'DEFERRED');assert.equal(sr.ProcessLock.rows.at(-1).status,'released');
});

test('learning refresh is globally serialized even for different dates, and deduplicates retries',async()=>{
  const {sr}=fixture(),entered=deferred(),resume=deferred(),client={asServiceRole:{entities:sr}};
  sr.V8RaceResearch.hook=async(query,options,rows)=>{entered.resolve();await resume.promise;return rows;};
  const first=refreshV8Learning(client,{date:DATE,days:1});await entered.promise;
  const second=await refreshV8Learning(client,{date:'2026-11-19',days:1});
  assert.equal(second.status,'DEFERRED');assert.equal(second.reason,'RESEARCH_LOCKED');
  resume.resolve();const done=await first;
  assert.equal(done.ok,true);assert.equal(sr.EngineCalibration.rows.length,5);
  assert.equal(sr.ProcessLock.rows[0].status,'released');
  const retry=await refreshV8Learning(client,{date:DATE,days:1});
  assert.equal(retry.ok,true);assert.equal(sr.EngineCalibration.rows.length,5);
});

test('learning reports confirmed partial writes when remaining fit budget is exhausted',async()=>{
  const originalNow=Date.now;let now=Date.parse('2026-12-02T01:00:00Z');Date.now=()=>now;
  try{
    const {sr}=fixture(),client={asServiceRole:{entities:sr}};
    const originalCreate=sr.EngineCalibration.create.bind(sr.EngineCalibration);
    sr.EngineCalibration.create=async payload=>{const row=await originalCreate(payload);now+=27000;return row;};
    const result=await refreshV8Learning(client,{date:DATE,days:1,budgetMs:30000});
    assert.equal(result.status,'DEFERRED');assert.equal(result.reason,'PROCESSING_BUDGET_EXHAUSTED');
    assert.equal(result.partial,true);assert.equal(result.confirmed_created,1);
    assert.equal(sr.EngineCalibration.rows.length,1);assert.equal(sr.ProcessLock.rows[0].status,'released');
  }finally{Date.now=originalNow;}
});

test('research lease accepts complete cursor response, refuses incomplete response',async()=>{
 const {sr}=fixture(),original=sr.ProcessLock.filter.bind(sr.ProcessLock);
 sr.ProcessLock.filter=async(q,o)=>({items:await original(q,o),has_more:false,next_cursor:null});
 const result=await withResearchLease(sr,'cursor',{budgetMs:10000,fnName:'test'},async()=>({ok:true}));
 assert.equal(result.ok,true);assert.equal(sr.ProcessLock.rows.at(-1).status,'released');
 sr.ProcessLock.filter=async()=>({items:[],has_more:true,next_cursor:'more'});
 const held=await withResearchLease(sr,'incomplete',{budgetMs:10000,fnName:'test'},async()=>{throw Error('must not run');});
 assert.equal(held.reason,'LOCK_READ_INCOMPLETE');assert.equal(sr.ProcessLock.rows.length,1);
});

test('research lock retries a read-only 429 without duplicating the lease',async()=>{
 const {sr}=fixture(),original=sr.ProcessLock.filter.bind(sr.ProcessLock);let attempts=0;
 sr.ProcessLock.filter=async(q,o)=>{attempts++;if(attempts===1){const error=Error('rate limited');error.response={status:429,headers:{'retry-after':'0'}};throw error;}return original(q,o);};
 const result=await withResearchLease(sr,'rate-limit',{budgetMs:10000,fnName:'test'},async()=>({ok:true}));
 assert.equal(result.ok,true);assert.equal(attempts,3);assert.equal(sr.ProcessLock.rows.length,1);
 assert.equal(sr.ProcessLock.rows[0].status,'released');
});
test('research lock respects long retry-after and never acquires',async()=>{
 const {sr}=fixture();let attempts=0;
 sr.ProcessLock.filter=async()=>{attempts++;const error=Error('rate limited');error.response={status:429,headers:{'retry-after':'60'}};throw error;};
 const result=await withResearchLease(sr,'long-rate-limit',{budgetMs:10000,fnName:'test'},async()=>{throw Error('must not run');});
 assert.equal(result.ok,false);assert.equal(result.diagnostic.http_status,429);assert.equal(attempts,1);assert.equal(sr.ProcessLock.rows.length,0);
});

test('historical completed day records a post-completion sweep separately from result coverage',async()=>{
 const {sr}=fixture();
 const day=sr.V8ResearchDay.rows[0];day.status='COMPLETE';day.completed_at=iso(Date.now()-1000);
 const result=await buildResearchRows(sr,DATE,{max_rows:120});
 assert.equal(result.cursor_saved,true);
 const cursor=day.research_table_cursor;
 assert.equal(cursor.final_sweep_for,day.completed_at);
 assert.equal(cursor.finalized_for,day.completed_at);
 assert.equal(cursor.failed_units.length,0);
});
