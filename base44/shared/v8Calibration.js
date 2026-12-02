// Time-causal automatic learning. Stable model identity does not include refresh time.
import {readV8Rows,jstDate,dateValid} from './v8Repository.js';
import {buildPlacementProfile,validatePlacementProfile,PLACEMENT_PROFILE_REVISION} from './v8ClassPlacement.js';
import {buildJointCalibration,validateJointCalibration,JOINT_MODEL_ID,JOINT_CALIBRATION_REVISION} from './v8JointCalibration.js';
import {TRIFECTA_PROBABILITY_REVISION} from './v8TrifectaProbability.js';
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
  if(!cache||cache.sr!==sr||cache.modelRevision!==modelRevision||now-cache.loaded>60000){
    const [p,c]=await Promise.all([
      sr.EngineCalibration.filter({engine:PLACEMENT_PROFILE_ENGINE},{sort:'-computed_at',limit:30}),
      sr.EngineCalibration.filter({engine:CALIBRATION_MODEL_ID,model_revision:modelRevision},{sort:'-computed_at',limit:60}),
    ]);
    cache={sr,modelRevision,loaded:now,profiles:list(p),calibrations:list(c)};
  }
  // Cache candidates, not the as-of selection, to exclude future records on every call.
  const profileRecord=cache.profiles.filter(row=>row.stage===stage&&row.profile).find(row=>{
    const stored=boundaryIso(row.created_date??row.available_at);
    return stored&&time(stored)<=time(at)&&validatePlacementProfile(row.profile,{asOf:at,stage}).ok;
  });
  const candidates=cache.calibrations.filter(row=>row.stage===stage&&row.model_revision===modelRevision
    &&time(boundaryIso(row.created_date??row.available_at))!==null
    &&time(boundaryIso(row.created_date??row.available_at))<=time(at)
    &&time(row.available_at)!==null&&time(row.available_at)<=time(at));
  const calibration=candidates.find(row=>validateJointCalibration(row,{asOf:at,stage,modelRevision}).ok)
    ||candidates[0]||null;
  return {placementProfile:profileRecord?.profile||null,calibration,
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
export async function refreshV8Learning(client,{date=null,days=MAX_LOOKBACK_DAYS,budgetMs=30000}={}){
  const budget=Math.max(6000,Math.min(45000,Number(budgetMs)||30000));
  return withResearchLease(client.asServiceRole.entities,'V8_DATA_LEARNING_REFRESH',
    {budgetMs:budget,fnName:'refreshV8Learning',minWorkMs:5000},
    guard=>refreshV8LearningUnlocked(client,{date,days,guard}));
}
async function refreshV8LearningUnlocked(client,{date,days,guard}){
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
    if(stage==='DAY_BEFORE')continue;
    guard.check(3000);
    const calibration=buildJointCalibration({rows:stageRows,now,stage,modelRevision:TRIFECTA_PROBABILITY_REVISION});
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

