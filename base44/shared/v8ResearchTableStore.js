// Append-only research versions from immutable, predeadline LIVE forecasts.
// Every available phase is retained for learning. Readers present FINAL first,
// with separate first-BUY accounting. A bounded persistent stage cursor revisits
// settled races so result corrections and later verifications are not lost.
import {readV8Rows,groupBy} from './v8Repository.js';
import {selectResearchForecast,buildResearchRow,researchCoverage,researchVersionKey,RESEARCH_TABLE_REVISION} from './v8ResearchTable.js';

const STAGES=['FINAL','PRE','DAY_BEFORE'];
const STAGE_ORDER={FINAL:3,PRE:2,DAY_BEFORE:1};
const STUB_FIELDS=['id','race_id','race_key','race_date','stage','record_mode','forecast_key','revision',
  'generated_at','created_date','deadline','input_as_of','exhibition_complete','decision'];
const VERIFICATION_FIELDS=['id','race_id','race_key','race_date','revision','source_kind','forecast_id',
  'verification_key','status','research_hit','buy_selected','buy_hit','result_id','result_trifecta',
  'result_payout','research_return','research_stake','buy_stake','buy_return','buy_tickets',
  'model_agreement','created_date','updated_date','verified_at','settled_at'];
const EXISTING_FIELDS=['id','research_key','research_version_key','coverage','built_at','created_date'];
const RACE_FIELDS=['id','race_key','race_date','venue_code','venue_name','venue','race_number','deadline','status'];
const BATCH_RACES=4;
const WRITE_RESERVE_MS=2000;
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const timestamp=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T/.test(value))return null;
  // Base44 server date fields without a zone are UTC at the storage boundary.
  const ms=Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)?value:value+'Z');return Number.isFinite(ms)?ms:null;
};
const clock=(row,keys)=>{for(const key of keys){const value=timestamp(row?.[key]);if(value!=null)return value;}return 0;};
const latestOrder=(a,b)=>clock(b,['updated_date','created_date','verified_at','settled_at','finished_at'])
  -clock(a,['updated_date','created_date','verified_at','settled_at','finished_at'])
  ||String(b?.id||'').localeCompare(String(a?.id||''));
const builtOrder=(a,b)=>clock(b,['built_at','created_date'])-clock(a,['built_at','created_date'])
  ||String(b?.id||'').localeCompare(String(a?.id||''));
const unitKey=unit=>unit.race.race_key+'|'+unit.stage;
const errorCode=error=>String(error?.message||'').startsWith('INCOMPLETE_READ:')
  ?String(error.message).slice(0,140):'READ_OR_SAVE_FAILED';

function eligible(row,race,now){
  if(!row?.id||row.race_id!==race.id||row.race_key!==race.race_key||!row.forecast_key
    ||!STAGES.includes(row.stage)||(row.record_mode!=null&&row.record_mode!=='LIVE'))return false;
  const generated=timestamp(row.generated_at),created=timestamp(row.created_date);
  const input=timestamp(row.input_as_of),deadline=timestamp(row.deadline),raceDeadline=timestamp(race.deadline);
  if([generated,created,input,deadline].some(value=>value==null))return false;
  const cutoff=raceDeadline==null?deadline:Math.min(deadline,raceDeadline);
  return input<=generated&&created>=generated&&generated<cutoff-60000&&created<cutoff-60000&&generated<=now&&created<=now;
}
const earliestForecast=(a,b)=>timestamp(a.generated_at)-timestamp(b.generated_at)
  ||timestamp(a.created_date)-timestamp(b.created_date)
  ||String(a.forecast_key).localeCompare(String(b.forecast_key))||String(a.id).localeCompare(String(b.id));

function sameFrozenSource(full,stub,race,now){
  return eligible(full,race,now)&&full.id===stub.id
    &&['forecast_key','stage','revision','generated_at','created_date','deadline','input_as_of']
      .every(key=>full[key]===stub[key])
    &&(full.decision?.status||null)===(stub.decision?.status||null);
}
function selectVerification(rows,forecast,race,result){
  if(!forecast)return null;
  return (rows||[]).filter(row=>row.source_kind==='FORECAST'&&row.forecast_id===forecast.id
    &&(row.race_id==null||row.race_id===race.id)&&(row.race_key==null||row.race_key===race.race_key)
    &&(!row.result_id||!result?.id||row.result_id===result.id))
    .filter(row=>{
      if(!result)return true;
      if(row.result_trifecta&&result.result_trifecta&&row.result_trifecta!==result.result_trifecta)return false;
      if(finite(row.result_payout)&&finite(result.payout)&&row.result_payout!==result.payout)return false;
      if(row.status==='SETTLED'&&result.result_trifecta&&!row.result_trifecta)return false;
      return true;
    }).sort(latestOrder)[0]||null;
}
function selectProvenance(rows,result,race){
  if(!result?.id)return null;
  return (rows||[]).filter(row=>row.race_id===race.id&&row.result_id===result.id&&row.evidence_type==='LIVE')
    .sort((a,b)=>clock(b,['fetched_at','created_date'])-clock(a,['fetched_at','created_date'])
      ||latestOrder(a,b))[0]||null;
}
function latestByResearchKey(rows){
  const map=new Map();
  for(const row of [...rows].sort(builtOrder))if(row.research_key&&!map.has(row.research_key))map.set(row.research_key,row);
  return map;
}
async function readDayState(sr,date,budget){
  const rows=await readV8Rows(sr.V8ResearchDay,{race_date:date},{budget,maxPages:3,sort:'created_date',
    fields:['id','race_date','research_table_cursor','created_date']});
  return [...rows].sort((a,b)=>clock(a,['created_date'])-clock(b,['created_date'])||String(a.id).localeCompare(String(b.id)))[0]||null;
}

/** max_rows bounds new versions; only research_table_cursor is updated in day state. */
export async function buildResearchRows(sr,date,options={}){
  const started=Date.now(),deadline=started+Math.max(5000,Math.min(40000,Number(options.budgetMs)||25000));
  const readBudget=deadline-WRITE_RESERVE_MS;
  const maxRows=Math.max(1,Math.min(120,Math.floor(Number(options.max_rows)||40)));
  const dryRun=options.dry_run===true;
  const summary={ok:true,date,races:0,selected:0,created:0,skipped:0,no_forecast:0,errors:0,
    remaining:0,scanned_units:0,total_units:0,cursor_saved:false,already:0,already_with_result:0,
    rejected_forecasts:0,failed_units:0,dry_run:dryRun};
  let races,state;
  try{
    [races,state]=await Promise.all([
      readV8Rows(sr.Race,{race_date:date},{budget:readBudget,maxPages:8,fields:RACE_FIELDS}),
      readDayState(sr,date,readBudget),
    ]);
  }catch(error){return {...summary,ok:false,error:'RESEARCH_INITIAL_READ_FAILED',detail:errorCode(error),duration_ms:Date.now()-started};}
  races=[...races].filter(race=>race?.id&&race.race_key)
    .sort((a,b)=>String(a.race_key).localeCompare(String(b.race_key))||String(a.id).localeCompare(String(b.id)));
  const uniqueRaces=new Map();
  for(const race of races)if(!uniqueRaces.has(race.race_key))uniqueRaces.set(race.race_key,race);
  races=[...uniqueRaces.values()];
  summary.races=races.length;
  if(!races.length)return {...summary,duration_ms:Date.now()-started};
  const units=races.flatMap(race=>STAGES.map(stage=>({race,stage})));
  summary.total_units=units.length;
  const previous=state?.research_table_cursor?.revision===RESEARCH_TABLE_REVISION?state.research_table_cursor:{};
  let index=units.findIndex(unit=>unit.race.race_key===previous.next_race_key&&unit.stage===previous.next_stage);
  if(index<0)index=0;
  let cycles=Number.isInteger(previous.cycles)?previous.cycles:0,visited=0;
  let batchSize=Math.max(1,Math.min(BATCH_RACES,Number(previous.batch_races)||BATCH_RACES));
  const visitedKeys=new Set();
  const failures=new Map((Array.isArray(previous.failed_units)?previous.failed_units:[])
    .filter(item=>item?.key&&units.some(unit=>unitKey(unit)===item.key)).map(item=>[item.key,item]));
  const seenKeys=new Map();
  if(!state&&!dryRun){
    try{
      state=await sr.V8ResearchDay.create({race_date:date,status:'PENDING',
        research_table_cursor:{revision:RESEARCH_TABLE_REVISION,next_race_key:units[index].race.race_key,
          next_stage:units[index].stage,cycles,failed_units:[]}});
      if(!state?.id)throw new Error('STATE_CREATE_UNCONFIRMED');
    }catch{return {...summary,ok:false,error:'RESEARCH_CURSOR_UNAVAILABLE',duration_ms:Date.now()-started};}
  }
  const advance=()=>{
    visitedKeys.add(unitKey(units[index]));
    index=(index+1)%units.length;visited++;summary.scanned_units=visited;
    if(index===0)cycles++;
  };
  const fail=(unit,reason)=>{
    const key=unitKey(unit),prior=failures.get(key),attempts=(Number(prior?.attempts)||0)+1;
    failures.set(key,{key,race_key:unit.race.race_key,stage:unit.stage,reason,attempts,
      next_retry_at:new Date(Date.now()+Math.min(300000,15000*Math.pow(2,Math.min(attempts-1,4)))).toISOString()});
    summary.errors++;summary.ok=false;
  };
  const due=unit=>{const at=timestamp(failures.get(unitKey(unit))?.next_retry_at);return at==null||at<=Date.now();};
  while(visited<units.length&&Date.now()<readBudget&&(summary.created+(summary.dry_run_count||0))<maxRows){
    if(!due(units[index])){advance();continue;}
    const batchStartVisited=visited;
    const batchUnits=[],batchRaces=new Map();
    for(let offset=0;offset<units.length-visited;offset++){
      const unit=units[(index+offset)%units.length];
      if(!batchRaces.has(unit.race.id)&&batchRaces.size>=batchSize)break;
      batchRaces.set(unit.race.id,unit.race);batchUnits.push(unit);
    }
    const ids=[...batchRaces.keys()];
    let stubs,results,proof,verifications,existing;
    try{
      [stubs,results,proof,verifications,existing]=await Promise.all([
        readV8Rows(sr.V8RaceForecast,{race_id:{$in:ids}},{budget:readBudget,maxPages:16,fields:STUB_FIELDS}),
        readV8Rows(sr.RaceResult,{race_id:{$in:ids}},{budget:readBudget,maxPages:8}),
        readV8Rows(sr.ResultProvenance,{race_id:{$in:ids},evidence_type:'LIVE'},{budget:readBudget,maxPages:12}),
        readV8Rows(sr.V8ForecastVerification,{race_id:{$in:ids}},{budget:readBudget,maxPages:20,fields:VERIFICATION_FIELDS}),
        readV8Rows(sr.V8RaceResearch,{race_id:{$in:ids}},{budget:readBudget,maxPages:20,fields:EXISTING_FIELDS}),
      ]);
    }catch(error){
      for(const unit of batchUnits){if(due(unit))fail(unit,errorCode(error));advance();}
      if(Date.now()>=readBudget)batchSize=Math.max(1,Math.floor(batchSize/2));
      if(Date.now()>=readBudget)break;
      continue;
    }
    for(const row of existing)if(row.research_key)seenKeys.set(row.research_key,row.coverage?.has_result===true);
    const existingByKey=latestByResearchKey(existing),stubsByRace=groupBy(stubs,'race_id');
    const resultsByRace=groupBy(results,'race_id'),proofByRace=groupBy(proof,'race_id');
    const verificationByForecast=groupBy(verifications,'forecast_id');
    const context=new Map();
    for(const race of batchRaces.values()){
      const all=stubsByRace.get(race.id)||[],valid=all.filter(row=>eligible(row,race,Date.now()));
      summary.rejected_forecasts+=all.length-valid.length;
      const result=[...(resultsByRace.get(race.id)||[])].sort(latestOrder)[0]||null;
      const firstBuy=[...valid].filter(row=>row.stage==='FINAL'&&row.decision?.status==='BUY').sort(earliestForecast)[0]||null;
      context.set(race.id,{valid,result,provenance:selectProvenance(proofByRace.get(race.id),result,race),firstBuy});
    }
    const plans=new Map(),bodyIds=new Set();
    for(const unit of batchUnits){
      if(!due(unit))continue;
      const item=context.get(unit.race.id);
      const forecast=selectResearchForecast(item.valid.filter(row=>row.stage===unit.stage),unit.race.id,{stage:unit.stage});
      if(!forecast&&!(unit.stage==='FINAL'&&item.valid.length===0))continue;
      plans.set(unitKey(unit),{...item,forecast,unit});
      if(forecast)bodyIds.add(forecast.id);
      if(item.firstBuy)bodyIds.add(item.firstBuy.id);
    }
    let full=[];
    try{
      if(bodyIds.size)full=await readV8Rows(sr.V8RaceForecast,{id:{$in:[...bodyIds]}},{budget:readBudget,maxPages:8});
    }catch(error){
      for(const unit of batchUnits){if(due(unit))fail(unit,errorCode(error));advance();}
      if(Date.now()>=readBudget)batchSize=Math.max(1,Math.floor(batchSize/2));
      if(Date.now()>=readBudget)break;
      continue;
    }
    const fullById=groupBy(full,'id');
    for(const unit of batchUnits){
      if(Date.now()>=deadline-WRITE_RESERVE_MS||(summary.created+(summary.dry_run_count||0))>=maxRows)break;
      if(!due(unit)){advance();continue;}
      const plan=plans.get(unitKey(unit));
      if(!plan){failures.delete(unitKey(unit));advance();continue;}
      try{
        let forecast=null,firstBuy=null;
        if(plan.forecast){
          const matches=fullById.get(plan.forecast.id)||[];
          if(matches.length!==1||!sameFrozenSource(matches[0],plan.forecast,unit.race,Date.now()))throw new Error('FROZEN_FORECAST_UNUSABLE');
          forecast=matches[0];
        }
        if(plan.firstBuy){
          const matches=fullById.get(plan.firstBuy.id)||[];
          if(matches.length!==1||!sameFrozenSource(matches[0],plan.firstBuy,unit.race,Date.now())
            ||matches[0].decision?.status!=='BUY')throw new Error('FIRST_BUY_SOURCE_UNUSABLE');
          firstBuy={forecast:matches[0],
            verification:selectVerification(verificationByForecast.get(matches[0].id),matches[0],unit.race,plan.result)};
        }
        const verification=forecast?selectVerification(verificationByForecast.get(forecast.id),forecast,unit.race,plan.result):null;
        const row=buildResearchRow({race:unit.race,forecast,verification,result:plan.result,provenance:plan.provenance,firstBuy});
        if(!row?.research_key||!row?.research_version_key)throw new Error('RESEARCH_ROW_INVALID');
        const expected=researchVersionKey({researchKey:row.research_key,verification,result:plan.result,provenance:plan.provenance,firstBuy});
        if(row.research_version_key!==expected)throw new Error('RESEARCH_VERSION_MISMATCH');
        summary.selected++;
        if(!forecast)summary.no_forecast++;
        if(existingByKey.get(row.research_key)?.research_version_key===row.research_version_key){
          summary.skipped++;failures.delete(unitKey(unit));advance();continue;
        }
        if(dryRun){
          if(!summary.preview)summary.preview=[];
          if(summary.preview.length<3)summary.preview.push(row);
          summary.dry_run_count=(summary.dry_run_count||0)+1;
        }else{
          const saved=await sr.V8RaceResearch.create(row);
          if(!saved?.id)throw new Error('RESEARCH_SAVE_UNCONFIRMED');
          summary.created++;existingByKey.set(row.research_key,{...row,id:saved.id});
        }
        failures.delete(unitKey(unit));advance();
      }catch(error){
        const reason=['FROZEN_FORECAST_UNUSABLE','FIRST_BUY_SOURCE_UNUSABLE','RESEARCH_ROW_INVALID',
          'RESEARCH_VERSION_MISMATCH','RESEARCH_SAVE_UNCONFIRMED'].includes(error?.message)?error.message:'RESEARCH_WRITE_FAILED';
        fail(unit,reason);advance();
      }
    }
    // A costly successful read may leave no time for a single write. Advancing
    // and shrinking the next batch prevents that same first batch starving the
    // remainder of the day indefinitely.
    if(visited===batchStartVisited&&Date.now()>=readBudget){
      for(const unit of batchUnits){if(due(unit))fail(unit,'BATCH_READ_EXHAUSTED_BUDGET');advance();}
      batchSize=Math.max(1,Math.floor(batchSize/2));
    }
  }
  summary.already=seenKeys.size;summary.already_with_result=[...seenKeys.values()].filter(Boolean).length;
  summary.failed_units=failures.size;
  summary.remaining=new Set([...units.filter(unit=>!visitedKeys.has(unitKey(unit))).map(unitKey),...failures.keys()]).size;
  if(failures.size)summary.ok=false;
  summary.sweep_complete=visited>=units.length;
  const cursor={revision:RESEARCH_TABLE_REVISION,next_race_key:units[index].race.race_key,next_stage:units[index].stage,
    cycles,batch_races:batchSize,updated_at:new Date().toISOString(),failed_units:[...failures.values()]};
  summary.cursor={next_race_key:cursor.next_race_key,next_stage:cursor.next_stage,cycles};
  if(!dryRun){
    try{
      // Do not overwrite odds/recovery fields another collector changed.
      const saved=await sr.V8ResearchDay.update(state.id,{research_table_cursor:cursor});
      if(!saved?.id)throw new Error('CURSOR_SAVE_UNCONFIRMED');
      summary.cursor_saved=true;
    }catch{summary.ok=false;summary.errors++;summary.error='RESEARCH_CURSOR_SAVE_FAILED';}
  }
  return {...summary,duration_ms:Date.now()-started,completed_at:new Date().toISOString()};
}

export async function readResearchRows(sr,date,options={}){
  const budget=Date.now()+Math.min(30000,Number(options.budgetMs)||25000);
  const [races,rows]=await Promise.all([
    readV8Rows(sr.Race,{race_date:date},{budget,maxPages:8,fields:RACE_FIELDS}),
    readV8Rows(sr.V8RaceResearch,{race_date:date},{budget,maxPages:40}),
  ]);
  const latest=latestByResearchKey(rows),representatives=new Map();
  const ordered=[...latest.values()].sort((a,b)=>(STAGE_ORDER[b.stage]||0)-(STAGE_ORDER[a.stage]||0)
    ||(timestamp(b.snapshot?.generated_at)||0)-(timestamp(a.snapshot?.generated_at)||0)||builtOrder(a,b));
  for(const row of ordered)if(row.race_key&&!representatives.has(row.race_key))representatives.set(row.race_key,row);
  const values=[...representatives.values()].sort((a,b)=>String(a.race_key).localeCompare(String(b.race_key)));
  const compact=values.map(row=>({
    race_key:row.race_key,venue_code:row.venue_code,race_number:row.race_number,stage:row.stage,
    record_mode:row.record_mode||null,record_mode_source:row.record_mode_source||null,
    has_forecast:row.coverage?.has_forecast!==false,
    grades:(row.boats||[]).map(boat=>boat.grade||null),
    placement_order:(row.boats||[]).map(boat=>({boat:boat.boat_number,order:boat.placement_order,strength:boat.strength})),
    grade_adjustment:(row.boats||[]).map(boat=>({boat:boat.boat_number,points:boat.grade_adjustment??null,basis:boat.grade_adjustment_basis||null})),
    relative:row.placement?.relative||null,environment:row.environment||null,
    head:row.probability?.head?.slice(0,3)||[],head_basis:row.probability?.head_basis||null,
    conditional_basis:row.probability?.conditional_basis||null,top_probability:row.probability?.top||null,
    calibration:row.probability?.calibration||null,
    decision_status:row.decision?.status||null,tickets:row.decision?.tickets||[],
    decision_reason:row.decision?.reasons?.[0]||null,buy_policy:row.decision?.buy_policy||null,
    expected_value_status:row.decision?.expected_value_status||null,
    result_trifecta:row.result?.trifecta||null,result_payout:row.result?.payout??null,
    research_hit:row.verification?.research_hit??null,first_buy:row.first_buy||null,
    buy_hit:row.first_buy?.hit??null,
    representative_buy_hit:row.verification?.buy_hit??null,missing:row.missing||[],
  }));
  return {ok:true,date,coverage:researchCoverage(rows,races),rows:compact};
}

