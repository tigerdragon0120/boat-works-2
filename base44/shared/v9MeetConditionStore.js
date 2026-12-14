// 節間コンディション評価の保存・再利用。
// 事前計算は開催日単位の一括読取だけで行い、予想時は保存済み評価を1回読む。
import {readV8Rows,jstDate} from './v8Repository.js';
import {acquireLock,releaseLock} from './concurrencyLock.js';
import {MEET_CONDITION_REVISION,buildMeetConditionProfiles} from './v9MeetCondition.js';
import {environmentCoverage,planEnvironmentBackfill,ENV_REVISION} from './v9Environment.js';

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
  const ids=races.map(row=>row.id),results=[],entries=[],observations=[];
  for(let index=0;index<ids.length;index+=50){
    const chunk=ids.slice(index,index+50);
    // 取得済みの気象観測(実測値)を同じ開催のレースに紐づける。読めない場は空で進める。
    const [chunkResults,chunkEntries,chunkObservations]=await Promise.all([
      readV8Rows(sr.RaceResult,{race_id:{$in:chunk}},{budget,maxPages:4}),
      readV8Rows(sr.RaceEntry,{race_id:{$in:chunk}},{budget,maxPages:4}),
      readV8Rows(sr.V7WeatherObservation,{race_id:{$in:chunk}},{budget,maxPages:4}).catch(()=>[]),
    ]);
    results.push(...chunkResults);
    entries.push(...chunkEntries);
    observations.push(...chunkObservations);
  }
  const observationsByRace=new Map();
  for(const row of observations){
    if(!row?.race_id)continue;
    const list=observationsByRace.get(row.race_id)||[];
    list.push(row);
    observationsByRace.set(row.race_id,list);
  }
  return {races,results,entries,observations,observationsByRace};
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
    // 検証を通過した日が続いたときだけ有効化する(20レース到達などの単発条件では有効化しない)。
    const activation=await saveActivation(sr,{raceDate,asOf,validation:result.validation,
      budget:Math.min(budget,Date.now()+8000)});
    // 環境項目別の取得率・学習反映率を毎日1行で残す(同じ日は上書き)。
    const environment=environmentCoverage({races:inputs.races,results:inputs.results,
      observations:inputs.observations||[],observationsByRace:inputs.observationsByRace,
      asOfMs:Date.parse(asOf),racesScored:result.coverage.completed_races});
    const environmentSave=await saveEnvironmentCoverage(sr,environment,{raceDate,asOf,coverage:result.coverage,
      dimensions:result.dimensions,budget:Math.min(budget,Date.now()+8000)});
    return {ok:true,race_date:raceDate,as_of:asOf,revision:MEET_CONDITION_REVISION,
      saved,validation:result.validation,calibration,activation,coverage:result.coverage,
      environment:{...environment,race_date:raceDate,saved:environmentSave}};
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

// 環境の取得率・学習反映率と、場別/開催別/選手別/モーター別の補正後評価を
// 1日1行の校正レコードとして蓄積する(既存の予想経路には触れない)。
async function saveEnvironmentCoverage(sr,environment,{raceDate,asOf,coverage,dimensions,budget}){
  const calibrationKey='V9_ENVIRONMENT|'+raceDate;
  const existing=await readV8Rows(sr.EngineCalibration,{calibration_key:calibrationKey},
    {budget,maxPages:1,fields:['id','calibration_key','computed_at']});
  const record={
    engine:'V9_ENVIRONMENT',calibration_key:calibrationKey,revision:ENV_REVISION,
    model_id:'V9_ENVIRONMENT',model_revision:ENV_REVISION,stage:'MEET',version:ENV_REVISION,
    status:environment.comparable_races>0?'READY':'INSUFFICIENT_SAMPLE',
    reasons:[
      '対象レース '+environment.races+' / 環境比較可能 '+environment.comparable_races,
      '風速取得率 '+(environment.fields.wind_speed.rate??'算出不能')+'%',
      '波高取得率 '+(environment.fields.wave_height.rate??'算出不能')+'%',
      '気象観測 '+(environment.weather_observations||0)+'件',
    ],
    parameter:{env_min_samples:coverage.env_min_samples,env_bands:coverage.env_bands,
      max_adjust:0.75,applied:false},
    metrics:environment,
    profile:dimensions||null,
    sample_count:environment.races,observed_days:1,
    computed_at:asOf,available_at:asOf,
    selection:{race_date:raceDate,venues:coverage.venues||[],racers:coverage.racers},
  };
  if(existing.length===1)await sr.EngineCalibration.update(existing[0].id,record);
  else if(!existing.length)await sr.EngineCalibration.create(record);
  return {calibration_key:calibrationKey,status:record.status};
}

const BACKFILL_CURSOR_KEY='V9_ENV_BACKFILL_CURSOR';

async function loadBackfillCursor(sr,{raceDate,oldest,budget}){
  const rows=await readV8Rows(sr.EngineCalibration,{calibration_key:BACKFILL_CURSOR_KEY},
    {budget,maxPages:1,fields:['id','calibration_key','parameter']});
  const value=rows[0]?.parameter?.cursor_date;
  const start=shiftDate(raceDate,-1);
  if(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&value<start&&value>=oldest)return value;
  return start;
}

async function saveBackfillCursor(sr,{cursorDate,asOf,perDay,budget}){
  const existing=await readV8Rows(sr.EngineCalibration,{calibration_key:BACKFILL_CURSOR_KEY},
    {budget,maxPages:1,fields:['id','calibration_key']});
  const record={engine:'V9_ENVIRONMENT',calibration_key:BACKFILL_CURSOR_KEY,revision:ENV_REVISION,
    model_id:'V9_ENVIRONMENT_BACKFILL',model_revision:ENV_REVISION,stage:'BACKFILL',version:ENV_REVISION,
    status:'RUNNING',parameter:{cursor_date:cursorDate},metrics:{days:perDay},
    sample_count:perDay.length,observed_days:perDay.length,computed_at:asOf,available_at:asOf};
  if(existing.length===1)await sr.EngineCalibration.update(existing[0].id,record);
  else if(!existing.length)await sr.EngineCalibration.create(record);
}

// 1日ぶんの補完。補完済みの日はマーカーを残し、次回以降は読み直さない。
async function backfillDay(sr,{date,asOf,budget}){
  const markerKey='V9_ENV_BACKFILL|'+date;
  const marked=await readV8Rows(sr.EngineCalibration,{calibration_key:markerKey},
    {budget:Math.min(budget,Date.now()+6000),maxPages:1,fields:['id','calibration_key','status']});
  if(marked.length===1&&marked[0].status==='COMPLETE')return {race_date:date,status:'ALREADY_COMPLETE',updated:0};
  const races=await readV8Rows(sr.Race,{race_date:date},
    {budget:Math.min(budget,Date.now()+10000),maxPages:4,
      fields:['id','race_key','race_date','venue_code','race_number','deadline','wind_speed','wave_height','water_temp','air_temp','wind_dir','weather']});
  if(!races.length)return {race_date:date,status:'NO_RACES',updated:0};
  const ids=races.map(row=>row.id),results=[],observations=[];
  for(let index=0;index<ids.length;index+=50){
    const chunk=ids.slice(index,index+50);
    const [chunkResults,chunkObservations]=await Promise.all([
      readV8Rows(sr.RaceResult,{race_id:{$in:chunk}},
        {budget:Math.min(budget,Date.now()+8000),maxPages:4,fields:['id','race_id','conditions']}),
      readV8Rows(sr.V7WeatherObservation,{race_id:{$in:chunk}},
        {budget:Math.min(budget,Date.now()+8000),maxPages:4}).catch(()=>[]),
    ]);
    results.push(...chunkResults);
    observations.push(...chunkObservations);
  }
  const observationsByRace=new Map();
  for(const row of observations){
    if(!row?.race_id)continue;
    const list=observationsByRace.get(row.race_id)||[];
    list.push(row);
    observationsByRace.set(row.race_id,list);
  }
  const plan=planEnvironmentBackfill({races,results,observationsByRace,asOfMs:Date.parse(asOf)});
  let updated=0;
  for(const row of plan.result_patches){
    await sr.RaceResult.update(row.id,row.patch);
    updated++;
  }
  const status=plan.unavailable===0?'COMPLETE':'PARTIAL';
  const record={engine:'V9_ENVIRONMENT',calibration_key:markerKey,revision:ENV_REVISION,
    model_id:'V9_ENVIRONMENT_BACKFILL',model_revision:ENV_REVISION,stage:'BACKFILL',version:ENV_REVISION,status,
    reasons:['対象レース '+races.length,'結果へ補完 '+updated,'補完不能 '+plan.unavailable,'読取時解決 '+plan.race_patches.length],
    metrics:{races:races.length,results:results.length,weather_observations:observations.length,updated,
      unavailable:plan.unavailable,resolved_at_read:plan.race_patches.length,already_complete:plan.already_complete},
    sample_count:races.length,observed_days:1,computed_at:asOf,available_at:asOf,selection:{race_date:date}};
  if(marked.length===1)await sr.EngineCalibration.update(marked[0].id,record);
  else await sr.EngineCalibration.create(record);
  return {race_date:date,status,races:races.length,updated,unavailable:plan.unavailable};
}

// 過去分の補完: 保存済みの実測値で空欄だけを埋める。取得元が無い項目は触らない。
// 読取負荷を抑えるため1回の実行で扱う日数は絞り、前回の続き(日付カーソル)から
// 古い日へ順に進める。Race本体の更新日時は予想の再生成判定に使われるため変更しない。
export async function backfillEnvironment(client,{raceDate=jstDate(),daysPerRun=2,lookbackDays=30,asOf=new Date().toISOString(),budget=Date.now()+40000}={}){
  const sr=client.asServiceRole.entities;
  const lock=await acquireLock(client,'V9_ENV_BACKFILL','v9Environment',120000);
  if(!lock)return {ok:false,skipped:'locked'};
  try{
    const oldest=shiftDate(raceDate,-Math.max(1,Math.min(90,lookbackDays)));
    const cursor=await loadBackfillCursor(sr,{raceDate,oldest,budget:Math.min(budget,Date.now()+6000)});
    const days=[];
    let day=cursor;
    while(days.length<Math.max(1,Math.min(5,daysPerRun))&&day>=oldest){
      days.push(day);
      day=shiftDate(day,-1);
    }
    const perDay=[];
    for(const date of days){
      if(Date.now()>=budget-8000){perDay.push({race_date:date,status:'DEFERRED'});continue;}
      perDay.push(await backfillDay(sr,{date,asOf,budget}));
    }
    const lastDone=[...perDay].reverse().find(row=>row.status!=='DEFERRED');
    const nextCursor=lastDone?shiftDate(lastDone.race_date,-1):cursor;
    const done=nextCursor<oldest?null:nextCursor;
    if(done)await saveBackfillCursor(sr,{cursorDate:done,asOf,perDay,budget:Math.min(budget,Date.now()+6000)});
    return {ok:true,race_date:raceDate,cursor_from:cursor,cursor_to:done,oldest,days:perDay,
      updated:perDay.reduce((total,row)=>total+(row.updated||0),0)};
  }finally{
    await releaseLock(client,lock).catch(()=>{});
  }
}

export const MEET_ACTIVATION_KEY='V9_MEET_CONDITION_ACTIVATION';
export const ACTIVATION_CONSECUTIVE_DAYS=3;
export const ACTIVATION_WEIGHT=1;

// 直近の検証結果が連続でVALIDATEDになったときだけ有効化する。
// いったん有効化した後は検証が崩れても自動でOFFにしない(急な挙動変化を避ける)。
async function saveActivation(sr,{raceDate,asOf,validation,budget}){
  const dates=[];
  for(let offset=0;offset<ACTIVATION_CONSECUTIVE_DAYS+4;offset++)dates.push(shiftDate(raceDate,-offset));
  const [rows,existing]=await Promise.all([
    readV8Rows(sr.EngineCalibration,{calibration_key:{$in:dates.map(date=>'V9_MEET_CONDITION|'+date)}},
      {budget,maxPages:2,fields:['id','calibration_key','status']}),
    readV8Rows(sr.EngineCalibration,{calibration_key:MEET_ACTIVATION_KEY},
      {budget,maxPages:1,fields:['id','calibration_key','status','parameter']}),
  ]);
  const byDate=new Map(rows.map(row=>[row.calibration_key.split('|')[1],row.status]));
  let consecutive=0;
  for(const date of dates){
    const status=byDate.get(date);
    if(status==null)continue;
    if(status==='VALIDATED')consecutive++;
    else break;
  }
  const wasEnabled=existing[0]?.status==='VALIDATED'&&existing[0]?.parameter?.enabled===true;
  const enabled=wasEnabled||consecutive>=ACTIVATION_CONSECUTIVE_DAYS;
  const record={engine:'V9_MEET_CONDITION',calibration_key:MEET_ACTIVATION_KEY,revision:MEET_CONDITION_REVISION,
    model_id:'V9_MEET_CONDITION',model_revision:MEET_CONDITION_REVISION,stage:'ACTIVATION',
    version:MEET_CONDITION_REVISION,status:enabled?'VALIDATED':'INSUFFICIENT_SAMPLE',
    reasons:[
      '連続VALIDATED日数 '+consecutive+' / 必要 '+ACTIVATION_CONSECUTIVE_DAYS,
      '本日の判定 '+(validation?.verdict||'算出不能'),
      '評価レース数 '+(validation?.races_evaluated??0),
      enabled?'予想への反映: 有効':'予想への反映: 無効(検証継続)',
    ],
    parameter:{enabled,weight:enabled?ACTIVATION_WEIGHT:0,consecutive_validated_days:consecutive,
      required_days:ACTIVATION_CONSECUTIVE_DAYS,min_races:validation?.min_races??null,min_days:validation?.min_days??null},
    metrics:{consecutive_validated_days:consecutive,verdict:validation?.verdict||null,
      improvement:validation?.improvement??null,adjusted:validation?.adjusted||null,raw:validation?.raw||null},
    sample_count:validation?.races_evaluated??0,observed_days:consecutive,
    computed_at:asOf,available_at:asOf,selection:{race_date:raceDate}};
  if(existing.length===1)await sr.EngineCalibration.update(existing[0].id,record);
  else if(!existing.length)await sr.EngineCalibration.create(record);
  return {enabled,consecutive_validated_days:consecutive};
}

// 予想時の参照: 有効化されていなければ1回の読取で終わり、評価本体は読まない。
export async function loadMeetConditionActivation(sr,{budget=Date.now()+5000}={}){
  const rows=await readV8Rows(sr.EngineCalibration,{calibration_key:MEET_ACTIVATION_KEY},
    {budget,maxPages:1,fields:['id','calibration_key','status','parameter','version']});
  const row=rows[0];
  const enabled=row?.status==='VALIDATED'&&row?.parameter?.enabled===true;
  return {enabled,weight:enabled?(Number(row.parameter.weight)||0):0,version:row?.version||null};
}

// 有効時のみ、その場・その日の保存済み評価を1回読んで艇ごとの補正へ渡す。
export async function loadActiveMeetConditionDeltas(sr,{raceDate,venueCode,asOf=new Date().toISOString(),budget=Date.now()+8000}={}){
  const activation=await loadMeetConditionActivation(sr,{budget:Math.min(budget,Date.now()+4000)});
  if(!activation.enabled)return {enabled:false,weight:0,profiles:new Map(),version:activation.version};
  const profiles=await loadMeetConditionMap(sr,{raceDate,venueCode,asOf,budget:Math.min(budget,Date.now()+6000)});
  return {...activation,profiles};
}