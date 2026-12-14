// 節間コンディション評価の保存・再利用。
// 事前計算は開催日単位の一括読取だけで行い、予想時は保存済み評価を1回読む。
import {readV8Rows,jstDate} from './v8Repository.js';
import {acquireLock,releaseLock} from './concurrencyLock.js';
import {MEET_CONDITION_REVISION,buildMeetConditionProfiles} from './v9MeetCondition.js';

const venueKey=value=>String(value??'').padStart(2,'0');

const shiftDate=(date,days)=>{
  const base=new Date(date+'T00:00:00Z');
  base.setUTCDate(base.getUTCDate()+days);
  return base.toISOString().slice(0,10);
};

// 開催は複数日にまたがるため、当日だけでなく同一開催のここ数日分を一度に読む。
// 結果・出走表はIDを50件ずつに区切って読み、大きな$inクエリを作らない。
export async function loadMeetConditionInputs(sr,{raceDate,venueCodes=null,lookbackDays=2,budget=Date.now()+25000}={}){
  const today=await readV8Rows(sr.Race,{race_date:raceDate},
    {budget,maxPages:4,fields:['id','venue_code','race_number','race_date','series_start_date']});
  const codes=venueCodes&&venueCodes.length?venueCodes.map(venueKey).filter(Boolean):[...new Set(today.map(row=>venueKey(row.venue_code)))];
  if(!codes.length)return {races:[],results:[],entries:[]};
  const start=shiftDate(raceDate,-Math.max(0,Math.min(6,lookbackDays)));
  const races=await readV8Rows(sr.Race,{venue_code:{$in:codes},race_date:{$gte:start,$lte:raceDate}},{budget,maxPages:12});
  if(!races.length)return {races:[],results:[],entries:[]};
  const ids=races.map(row=>row.id),results=[],entries=[];
  for(let index=0;index<ids.length;index+=50){
    const chunk=ids.slice(index,index+50);
    const [chunkResults,chunkEntries]=await Promise.all([
      readV8Rows(sr.RaceResult,{race_id:{$in:chunk}},{budget,maxPages:4}),
      readV8Rows(sr.RaceEntry,{race_id:{$in:chunk}},{budget,maxPages:4}),
    ]);
    results.push(...chunkResults);
    entries.push(...chunkEntries);
  }
  return {races,results,entries};
}

async function saveProfiles(sr,profiles,{budget}){
  if(!profiles.length)return {created:0,updated:0};
  const keys=[...new Set(profiles.map(row=>row.condition_key))];
  const existing=await readV8Rows(sr.V9MeetCondition,{condition_key:{$in:keys}},
    {budget,maxPages:4,fields:['id','condition_key','as_of','revision']});
  const byKey=new Map(existing.map(row=>[row.condition_key,row]));
  const creates=[],updates=[];
  for(const profile of profiles){
    const current=byKey.get(profile.condition_key);
    if(!current)creates.push(profile);
    else if((Date.parse(current.as_of)||0)<(Date.parse(profile.as_of)||0))updates.push({id:current.id,...profile});
  }
  for(let index=0;index<creates.length;index+=50)await sr.V9MeetCondition.bulkCreate(creates.slice(index,index+50));
  for(let index=0;index<updates.length;index+=50)await sr.V9MeetCondition.bulkUpdate(updates.slice(index,index+50));
  return {created:creates.length,updated:updates.length};
}

// 有効性の比較結果を既存の校正ストアへ1日1行で残す(同じ条件は上書き)。
async function saveValidation(sr,validation,{raceDate,asOf,coverage,budget}){
  const calibrationKey='V9_MEET_CONDITION|'+raceDate;
  const existing=await readV8Rows(sr.EngineCalibration,{calibration_key:calibrationKey},
    {budget,maxPages:1,fields:['id','calibration_key','computed_at']});
  const record={
    engine:'V9_MEET_CONDITION',calibration_key:calibrationKey,revision:MEET_CONDITION_REVISION,
    model_id:'V9_MEET_CONDITION',model_revision:MEET_CONDITION_REVISION,stage:'MEET',
    version:MEET_CONDITION_REVISION,status:validation.verdict,
    reasons:[
      '評価レース数 '+validation.races_evaluated+' / 必要 '+validation.min_races,
      '補正あり相関 '+(validation.adjusted.correlation??'算出不能'),
      '補正なし相関 '+(validation.raw.correlation??'算出不能'),
      '改善幅 '+(validation.improvement??'算出不能'),
    ],
    parameter:{env_min_samples:coverage.env_min_samples,env_bands:coverage.env_bands,
      max_adjust:0.75,applied:validation.verdict==='VALIDATED'},
    metrics:validation,sample_count:validation.races_evaluated,
    observed_days:1,computed_at:asOf,available_at:asOf,
    selection:{race_date:raceDate,venues:coverage.venues||[],racers:coverage.racers},
  };
  if(existing.length===1)await sr.EngineCalibration.update(existing[0].id,record);
  else if(!existing.length)await sr.EngineCalibration.create(record);
  return {calibration_key:calibrationKey,status:record.status};
}

export async function buildAndSaveMeetConditions(client,{raceDate=jstDate(),venueCodes=null,asOf=new Date().toISOString(),budget=Date.now()+45000}={}){
  const sr=client.asServiceRole.entities;
  const lock=await acquireLock(client,'V9_MEET_CONDITION','v9MeetCondition',90000);
  if(!lock)return {ok:false,skipped:'locked',race_date:raceDate};
  try{
    const inputs=await loadMeetConditionInputs(sr,{raceDate,venueCodes,budget:Math.min(budget,Date.now()+20000)});
    const result=buildMeetConditionProfiles({...inputs,raceDate,asOf});
    const saved=await saveProfiles(sr,result.profiles,{budget:Math.min(budget,Date.now()+15000)});
    const calibration=await saveValidation(sr,result.validation,{raceDate,asOf,coverage:result.coverage,
      budget:Math.min(budget,Date.now()+8000)});
    return {ok:true,race_date:raceDate,as_of:asOf,revision:MEET_CONDITION_REVISION,
      saved,validation:result.validation,calibration,coverage:result.coverage};
  }finally{
    await releaseLock(client,lock).catch(()=>{});
  }
}

// 予想時の参照: 開催×場の保存済み評価を1回だけ読み、as_ofが予想時刻以前の行だけ返す。
export async function loadMeetConditionMap(sr,{raceDate,venueCode,asOf=new Date().toISOString(),budget=Date.now()+8000}={}){
  const asOfMs=Date.parse(asOf);
  const rows=await readV8Rows(sr.V9MeetCondition,{race_date:raceDate,venue_code:venueKey(venueCode)},
    {budget,maxPages:2,fields:['id','condition_key','registration_number','revision','as_of','status',
      'condition_score','confidence','raw','adjusted','motor_trend','start_stability']});
  const map=new Map();
  for(const row of rows){
    if(row.revision!==MEET_CONDITION_REVISION)continue;
    const availableAt=Date.parse(row.as_of);
    if(!Number.isFinite(availableAt)||availableAt>asOfMs)continue;
    const current=map.get(row.registration_number);
    if(!current||(Date.parse(current.as_of)||0)<availableAt)map.set(row.registration_number,row);
  }
  return map;
}