// Time-causal automatic learning. Stable model identity does not include refresh time.
import {readV8Rows,jstDate,dateValid} from './v8Repository.js';
import {buildPlacementProfile,validatePlacementProfile,PLACEMENT_PROFILE_REVISION} from './v8ClassPlacement.js';
import {buildJointCalibration,validateJointCalibration,compareJointIncumbent,JOINT_MODEL_ID,JOINT_CALIBRATION_REVISION} from './v8JointCalibration.js';
import {TRIFECTA_PROBABILITY_REVISION,PROBABILITY_FEATURE_REVISION} from './v8TrifectaProbability.js';
import {withResearchLease} from './v8ResearchTableStore.js';
export const CALIBRATION_REVISION=JOINT_CALIBRATION_REVISION;
export const CALIBRATION_MODEL_ID=JOINT_MODEL_ID;
export const PLACEMENT_PROFILE_ENGINE='V8_PLACEMENT_CONTEXT';
export const MAX_LOOKBACK_DAYS=14;
export const validateCalibration=validateJointCalibration;
const list=value=>Array.isArray(value)?value:value?.items||[];
const time=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?Date.parse(value):null;
const boundaryIso=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T/.test(value))return null;
  // Base44 created_date without a zone is UTC (the repository utcMs contract).
  const n=Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)?value:value+'Z');
  return Number.isFinite(n)?new Date(n).toISOString():null;
};
const hash=value=>{let n=2166136261;for(const c of JSON.stringify(value)){n^=c.charCodeAt(0);n=Math.imul(n,16777619);}return(n>>>0).toString(16);};
const normalize=row=>({...row,built_at:boundaryIso(row.built_at),snapshot:Object.fromEntries(
  Object.entries(row.snapshot||{}).map(([k,v])=>[k,k.endsWith('_at')||k==='input_as_of'||k==='deadline'?boundaryIso(v):v]))});
const FIELDS=['id','research_key','research_version_key','race_key','race_date','venue_code','stage',
  'forecast_id','forecast_key','forecast_revision','record_mode','record_mode_source','built_at',
  'boats','coverage','snapshot','environment','result','probability','placement_baseline','revisions'];
let cache=null;

export async function loadLearningInputs(sr,{asOf=null,stage=null,modelRevision=TRIFECTA_PROBABILITY_REVISION}={}){
  const at=boundaryIso(asOf),now=Date.now();
  if(!at)return {placementProfile:null,calibration:null,calibrationCheck:{ok:false,reasons:['AS_OF_UNKNOWN']}};
  if(!cache||cache.sr!==sr)cache={sr,stages:new Map()};
  const cacheKey=modelRevision+':'+stage;
  let candidatesCache=cache.stages.get(cacheKey);
  if(!candidatesCache||now-candidatesCache.loaded>60000){
    const [p,c]=await Promise.all([
      sr.EngineCalibration.filter({engine:PLACEMENT_PROFILE_ENGINE},{sort:'-computed_at',limit:30}),
      sr.EngineCalibration.filter({engine:CALIBRATION_MODEL_ID,model_revision:modelRevision,feature_revision:PROBABILITY_FEATURE_REVISION,status:'VALIDATED'},{sort:'-computed_at',limit:60}),
    ]);
    const calibrations=list(c);
    let shadowCandidates=[];
    if(!calibrations.some(r=>r.stage===stage&&validateJointCalibration(r,{asOf:at,stage,modelRevision}).ok)&&['PRE','FINAL'].includes(stage)){
      const shadow=await sr.EngineCalibration.filter({engine:CALIBRATION_MODEL_ID,model_revision:modelRevision,feature_revision:PROBABILITY_FEATURE_REVISION,status:'INSUFFICIENT_DATA',stage},{sort:'-computed_at',limit:8}).catch(()=>[]);
      shadowCandidates=list(shadow);
    }
    candidatesCache={loaded:now,profiles:list(p),calibrations,shadowCandidates};
    cache.stages.set(cacheKey,candidatesCache);
  }
  // Cache candidates, not the as-of selection, to exclude future records on every call.
  const profileRecord=candidatesCache.profiles.filter(row=>row.stage===stage&&row.profile).find(row=>{
    const stored=boundaryIso(row.created_date??row.available_at);
    return stored&&time(stored)<=time(at)&&validatePlacementProfile(row.profile,{asOf:at,stage}).ok;
  });
  const candidates=candidatesCache.calibrations.filter(row=>row.stage===stage&&row.model_revision===modelRevision
    &&time(boundaryIso(row.created_date??row.available_at))!==null
    &&time(boundaryIso(row.created_date??row.available_at))<=time(at)
    &&time(row.available_at)!==null&&time(row.available_at)<=time(at));
  const calibration=candidates.find(row=>validateJointCalibration(row,{asOf:at,stage,modelRevision}).ok)
    ||candidates[0]||null;
  const shadowCandidate=!calibration?candidatesCache.shadowCandidates?.find(r=>r.stage===stage&&r.status==='INSUFFICIENT_DATA'
    &&r.reasons?.length===1&&r.reasons[0]==='OBSERVED_DAYS_BELOW_MINIMUM'&&r.parameter
    &&time(boundaryIso(r.created_date))!==null&&time(boundaryIso(r.created_date))<=time(at)
    &&time(r.available_at)!==null&&time(r.available_at)<=time(at))||null:null;
  return {placementProfile:profileRecord?.profile||null,calibration,shadowCandidate,
    calibrationCheck:validateJointCalibration(calibration,{asOf:at,stage,modelRevision})};
}
export async function loadCalibration(sr,options={}){
  const value=await loadLearningInputs(sr,options);
  return {record:value.calibration,check:value.calibrationCheck};
}
async function saveRecord(sr,payload,guard){
  guard.check(1000);
  const existing=list(await guard.call(()=>sr.EngineCalibration.filter({engine:payload.engine,calibration_key:payload.calibration_key},
    {sort:'-computed_at',limit:8}),'LEARNING_RECORD_LOOKUP'));
  const same=existing.find(row=>row.sample_key===payload.sample_key&&row.status===payload.status
    &&row.revision===payload.revision&&hash(row.reasons||[])===hash(payload.reasons||[])
    &&hash([row.selection,row.retry_conditions,row.configuration,row.train_period,row.eval_period,row.metrics])
      ===hash([payload.selection,payload.retry_conditions,payload.configuration,payload.train_period,payload.eval_period,payload.metrics]));
  if(same)return {created:false,id:same.id,status:same.status};
  guard.check(500);
  const saved=await guard.call(()=>sr.EngineCalibration.create(payload),'LEARNING_RECORD_CREATE',true);
  if(!saved?.id)throw new Error('LEARNING_SAVE_NOT_CONFIRMED');
  cache=null;
  return {created:true,id:saved.id,status:payload.status};
}
async function candidateAgainstIncumbent(sr,calibration,rows,now,guard){
  if(calibration.status!=='VALIDATED')return calibration;
  const records=list(await guard.call(()=>sr.EngineCalibration.filter({engine:CALIBRATION_MODEL_ID,calibration_key:calibration.calibration_key,status:'VALIDATED'},{sort:'-computed_at',limit:10}),'JOINT_INCUMBENT_LOOKUP'));
  const incumbent=records.find(r=>validateJointCalibration(r,{asOf:now,stage:calibration.stage,modelRevision:calibration.model_revision}).ok);
  return compareJointIncumbent(calibration,incumbent,rows,now);
}
export async function refreshV8Learning(client,{date=null,days=MAX_LOOKBACK_DAYS,budgetMs=30000,placementOnly=false}={}){
  const budget=Math.max(6000,Math.min(45000,Number(budgetMs)||30000));
  return withResearchLease(client.asServiceRole.entities,'V8_DATA_LEARNING_REFRESH',
    {budgetMs:budget,fnName:'refreshV8Learning',minWorkMs:5000},
    guard=>refreshV8LearningUnlocked(client,{date,days,guard,placementOnly}));
}
async function refreshV8LearningUnlocked(client,{date,days,guard,placementOnly}){
  const sr=client.asServiceRole.entities,started=Date.now(),now=new Date(started).toISOString();
  const end=started+guard.remaining();
  const day=dateValid(date)?date:jstDate(-1),maximum=Math.max(1,Math.min(MAX_LOOKBACK_DAYS,Number(days)||MAX_LOOKBACK_DAYS));
  const rows=[],readDays=[],deferredDays=[];
  // Read only complete days, newest first; a transport-truncated day is excluded.
  // A bounded window of completed days is an explicit training selection.
  for(let offset=0;offset<maximum;offset++){
    const d=new Date(Date.parse(day+'T00:00:00Z')-offset*86400000).toISOString().slice(0,10);
    if(Date.now()>end-8000){deferredDays.push(d);break;}
    try{
      const batch=await readV8Rows(sr.V8RaceResearch,{race_date:d,'revisions.research_table':'V8_RESEARCH_TABLE_3_JOINT_CONTEXT'},
        {budget:Math.min(end-6500,Date.now()+10000),maxPages:12,fields:FIELDS});
      rows.push(...batch.map(normalize));readDays.push(d);
    }catch{deferredDays.push(d);break;}
  }
  if(!readDays.length)return {ok:false,date:day,status:'DEFERRED',reason:'NO_COMPLETE_RESEARCH_DAY_READ',
    retry:'NEXT_SCHEDULED_REFRESH',deferred_days:deferredDays,duration_ms:Date.now()-started};
  // Latest version wins even when the newest correction is incomplete. Do not
  // let a rejected newest row resurrect its older (now stale) finished label.
  const latest=new Map();
  for(const row of [...rows].filter(r=>time(r.built_at)!==null&&time(r.built_at)<=started)
    .sort((a,b)=>time(a.built_at)-time(b.built_at)))latest.set(row.research_key,row);
  const labels=new Map();
  for(const row of latest.values()){
    const own=labels.get(row.race_key)||new Set();
    own.add(row.coverage?.has_result===true?row.result?.trifecta||'UNKNOWN':'PENDING');labels.set(row.race_key,own);
  }
  const conflicts=new Set([...labels].filter(([,values])=>values.size>1).map(([key])=>key));
  const trainingRows=[...latest.values()].filter(row=>!conflicts.has(row.race_key));
  const profiles=[],calibrations=[];
  try{for(const stage of ['FINAL','PRE','DAY_BEFORE']){
    guard.check(2500);
    const stageRows=trainingRows.filter(row=>row.stage===stage);
    const profile={...buildPlacementProfile({rows:stageRows,asOf:now}),stage};
    guard.check(1500);
    const saved=await saveRecord(sr,{engine:PLACEMENT_PROFILE_ENGINE,
      calibration_key:[PLACEMENT_PROFILE_ENGINE,PLACEMENT_PROFILE_REVISION,stage].join('|'),
      revision:profile.revision,stage,status:profile.status,sample_key:profile.sample_key,
      sample_count:profile.race_count||0,computed_at:now,available_at:now,lookback_days:readDays.length,
      profile,reasons:profile.reasons||[]},guard);
    profiles.push({stage,status:profile.status,races:profile.race_count,boat_samples:profile.sample_size,
      profile_id:profile.profile_id,saved:saved.created,reasons:profile.reasons,rejections:profile.rejections});
    if(stage==='DAY_BEFORE'||placementOnly)continue;
    guard.check(3000);
    const calibration=await candidateAgainstIncumbent(sr,buildJointCalibration({rows:stageRows,now,stage,modelRevision:TRIFECTA_PROBABILITY_REVISION}),stageRows,now,guard);
    guard.check(1500);
    const stored=await saveRecord(sr,{engine:CALIBRATION_MODEL_ID,...calibration,lookback_days:readDays.length,
      sample_count:(calibration.train_period?.count||0)+(calibration.eval_period?.count||0)},guard);
    calibrations.push({stage,status:calibration.status,version:calibration.version,reasons:calibration.reasons,
      train:calibration.train_period,eval:calibration.eval_period,metrics:calibration.metrics,
      retry_conditions:calibration.retry_conditions,selection:calibration.selection,saved:stored.created});
  }}catch(error){
    return {ok:false,status:'DEFERRED',date:day,reason:error?.research_deferred?error.message:'LEARNING_SAVE_OR_FIT_FAILED',
      retry:'NEXT_SCHEDULED_REFRESH',partial:true,read_days:readDays,deferred_days:deferredDays,
      profile:profiles.find(p=>p.stage==='FINAL')||null,profiles,
      calibration:calibrations.find(c=>c.stage==='FINAL')||null,calibrations,
      confirmed_created:profiles.filter(p=>p.saved).length+calibrations.filter(c=>c.saved).length,
      duration_ms:Date.now()-started};
  }
  return {ok:true,date:day,rows:rows.length,latest_rows:trainingRows.length,label_conflict_races:conflicts.size,read_days:readDays,deferred_days:deferredDays,
    profile:profiles.find(p=>p.stage==='FINAL'),profiles,calibration:calibrations.find(c=>c.stage==='FINAL'),
    calibrations,duration_ms:Date.now()-started};
}


// Joint-only learning reads a compact index across complete historical dates, then
// retrieves immutable stored distributions for the selected physical races only.
// No derived/replayed distribution can become training input.
// Base44 field projection reliably returns whole top-level fields. Nested
// field filters work, but nested field projections may silently omit objects.
const JOINT_INDEX_FIELDS=['id','research_key','research_version_key','race_key','race_date','stage','forecast_id','forecast_key','forecast_revision','record_mode','built_at','snapshot','coverage','result'];
const JOINT_MODEL_FIELDS=[...JOINT_INDEX_FIELDS,'probability'];
const jointSource=(p,feature)=>p?.source==='STORED'&&p.revision===TRIFECTA_PROBABILITY_REVISION&&p.feature_revision===feature&&p.status==='READY';
export function selectJointResearchIndex(input,now,feature=PROBABILITY_FEATURE_REVISION,eligibleIds=null){
  const latest=new Map(),ambiguous=new Set();
  for(const row of input.map(normalize)){
    const t=time(row.built_at);if(!row.research_key||!row.race_key||!row.id||t===null||t>time(now))continue;
    const old=latest.get(row.research_key),before=time(old?.built_at);
    if(old&&t===before&&row.id!==old.id){ambiguous.add(row.race_key);continue;}
    if(!old||t>before)latest.set(row.research_key,row);
  }
  const labels=new Map(),chosen=new Map();
  for(const row of latest.values()){
    const key=row.race_key,label=row.coverage?.has_result===true?row.result?.trifecta||'UNKNOWN':'PENDING';
    const set=labels.get(key)||new Set();set.add(label);labels.set(key,set);
    const p=row.probability,clocks=row.snapshot||{};
    if(!/^([1-6])-([1-6])-([1-6])$/.test(label)||new Set(label.split('-')).size!==3||
      row.record_mode==='REPLAY'||(eligibleIds?!eligibleIds.has(row.id):!jointSource(p,feature))||!row.forecast_id||!row.forecast_key)continue;
    const generated=time(clocks.generated_at),created=time(clocks.forecast_created_at),deadline=time(clocks.deadline),at=time(clocks.input_as_of);
    if([generated,created,deadline,at].some(x=>x===null)||at>generated||generated>=deadline||created>deadline||created<generated)continue;
    const prev=chosen.get(key),previous=time(prev?.snapshot?.generated_at);
    if(!prev||generated<previous||(generated===previous&&String(row.forecast_id).localeCompare(String(prev.forecast_id))<0))chosen.set(key,row);
  }
  return [...chosen.values()].filter(row=>!ambiguous.has(row.race_key)&&labels.get(row.race_key)?.size===1);
}

export async function refreshV8JointLearning(client,{date=null,days=7,budgetMs=40000,stage=null}={}){
  const budget=Math.max(10000,Math.min(45000,Number(budgetMs)||40000));
  const target=stage==='PRE'||stage==='FINAL'?stage:(new Date(Date.now()+9*3600000).getUTCHours()%2===0?'FINAL':'PRE');
  return withResearchLease(client.asServiceRole.entities,'V8_DATA_LEARNING_REFRESH',
    {budgetMs:budget,fnName:'refreshV8JointLearning',minWorkMs:8000},async guard=>{
      const sr=client.asServiceRole.entities,started=Date.now(),now=new Date(started).toISOString();
      const day=dateValid(date)&&date<=jstDate(-1)?date:jstDate(-1),end=started+guard.remaining();
      const dates=Array.from({length:Math.max(5,Math.min(14,Math.floor(Number(days)||7)))},(_,i)=>new Date(Date.parse(day+'T00:00:00Z')-i*86400000).toISOString().slice(0,10));
      let phase='INDEX',indexCount=0,eligibleCount=0,selectedCount=0,hydratedCount=0;
      try{
      // Small independent days avoid a single oversized multi-day cursor.
      const index=[],eligible=[];
      const readDeadline=Math.min(end-12000,Date.now()+20000);
      for(let i=0;i<dates.length;i+=2){
        const parts=await Promise.all(dates.slice(i,i+2).map(async d=>{
          const filter={race_date:d,stage:target,'revisions.research_table':'V8_RESEARCH_TABLE_3_JOINT_CONTEXT'};
          const [a,b]=await Promise.all([
            readV8Rows(sr.V8RaceResearch,filter,{budget:readDeadline,maxPages:12,fields:JOINT_INDEX_FIELDS}),
            readV8Rows(sr.V8RaceResearch,{...filter,'probability.source':'STORED','probability.revision':TRIFECTA_PROBABILITY_REVISION,'probability.feature_revision':PROBABILITY_FEATURE_REVISION,'probability.status':'READY'},
              {budget:readDeadline,maxPages:8,fields:['id']})
          ]);
          return [a,b];
        }));
        for(const [a,b] of parts){index.push(...a);eligible.push(...b);}
        indexCount=index.length;eligibleCount=eligible.length;
      }
      phase='SELECT';
      const eligibleIds=new Set(eligible.map(r=>r.id));
      const selected=selectJointResearchIndex(index,now,PROBABILITY_FEATURE_REVISION,eligibleIds);selectedCount=selected.length;
      if(eligible.length&&!index.some(r=>eligibleIds.has(r.id)))throw new Error('JOINT_INDEX_MISMATCH');
      // A missing top-level projection must not be reported as no training data.
      if(index.some(r=>!r.snapshot||!r.coverage||!r.research_key))throw new Error('JOINT_INDEX_PROJECTION_INCOMPLETE');
      phase='HYDRATE';
      const full=[];
      const chunks=[];for(let i=0;i<selected.length;i+=40)chunks.push(selected.slice(i,i+40));
      for(let i=0;i<chunks.length;i+=3){
        guard.check(6500);
        await Promise.all(chunks.slice(i,i+3).map(async chunk=>{
        const ids=chunk.map(r=>r.id);
        const batch=await readV8Rows(sr.V8RaceResearch,{id:{$in:ids},stage:target},
          {budget:Math.min(end-5500,Date.now()+9000),maxPages:3,fields:JOINT_MODEL_FIELDS});
        const byId=new Map(batch.map(row=>[row.id,row]));
        if(byId.size!==ids.length||ids.some(id=>!byId.has(id)))throw new Error('JOINT_SOURCE_INCOMPLETE');
        for(const r of chunk){
          const row=normalize(byId.get(r.id));
          if(row.research_key!==r.research_key||row.forecast_id!==r.forecast_id||row.race_key!==r.race_key||row.result?.trifecta!==r.result?.trifecta||row.built_at!==r.built_at||!jointSource(row.probability,PROBABILITY_FEATURE_REVISION))throw new Error('JOINT_SOURCE_CHANGED');
          // Retain only learning fields, not the provider's detailed scenario evidence.
          const p=row.probability;row.probability={source:p.source,revision:p.revision,stage:p.stage,status:p.status,feature_revision:p.feature_revision,head_temperature:p.head_temperature,role_temperature:p.role_temperature,probability_calibrated:p.probability_calibrated,calibration:p.calibration,calibration_model:p.calibration_model,head:p.head?.map(h=>({boat_number:h.boat_number,probability:h.probability})),combinations:p.combinations?.map(c=>({ticket:c.ticket,probability:c.probability})),base_head:p.base_head?.map(h=>({boat_number:h.boat_number,probability:h.probability})),base_combinations:p.base_combinations?.map(c=>({ticket:c.ticket,probability:c.probability}))};
          full.push(row);hydratedCount=full.length;
        }
        }));
      }
      phase='FIT';
      guard.check(4000);
      const calibration=await candidateAgainstIncumbent(sr,buildJointCalibration({rows:full,now,stage:target,modelRevision:TRIFECTA_PROBABILITY_REVISION}),full,now,guard);
      // The saved learning receipt describes EVERY queried date, including
      // zero eligible samples. A completed computation is not model adoption.
      const counts=new Map((calibration.selection?.daily_counts||[]).map(row=>[row.race_date,row]));
      calibration.selection={...calibration.selection,target_day:day,read_days:[...dates],
        daily_counts:[...dates].reverse().map(d=>({
          race_date:d,selected:selected.filter(row=>row.race_date===d).length,
          accepted:counts.get(d)?.accepted||0,train:counts.get(d)?.train||0,
          evaluation:counts.get(d)?.evaluation||0,
        }))};
      phase='SAVE';
      guard.check(1500);
      const saved=await saveRecord(sr,{engine:CALIBRATION_MODEL_ID,...calibration,lookback_days:dates.length,
        sample_count:(calibration.train_period?.count||0)+(calibration.eval_period?.count||0)},guard);
      return {ok:true,stage:target,date:day,read_days:dates,index_rows:index.length,selected_rows:selected.length,
        status:calibration.status,eligible_index_rows:eligible.length,selection:calibration.selection,train:calibration.train_period,eval:calibration.eval_period,
        reasons:calibration.reasons,metrics:calibration.metrics,saved:saved.created,record_id:saved.id};
      }catch(error){
        const raw=String(error?.message||'');
        const reason=/^INCOMPLETE_READ:[a-z_]+$/.test(raw)||/^JOINT_[A-Z_]+$/.test(raw)||error?.research_deferred===true?raw:'JOINT_WORK_FAILED';
        const diagnostic={phase,index_rows:indexCount,eligible_rows:eligibleCount,selected_rows:selectedCount,hydrated_rows:hydratedCount,http_status:Number.isInteger(error?.http_status)?error.http_status:null};
        return {ok:false,status:'DEFERRED',reason,stage:target,date:day,diagnostic,retry:'NEXT_RUN'};
      }
    });
}