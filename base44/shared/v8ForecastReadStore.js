import {readV8Rows,dateValid} from './v8Repository.js';
import {FORECAST_READ_FIELDS,forecastProjectionRecord,validForecastProjection,projectForecast,normalizeForecastClocks} from './v8ForecastProjection.js';
import {utcMs} from './v7FeatureObservation.js';
import {CAPTURE_INDEX_FIELDS,projectCaptureIndex} from './v8ForecastCaptureIndex.js';

// Public reads never count or repair the archive. Generation verifies coverage once
// per date; only the explicit maintenance path may rebuild missing receipts.
export async function readForecastReferences(sr,dates,{budget=Date.now()+25000,repair=false,verify=false,view='display',raceId=null,allowArchive=false}={}){
  if(!Array.isArray(dates)||!dates.length||dates.length>32||dates.some(day=>!dateValid(day)))throw new Error('INVALID_FORECAST_PARTITIONS');
  const output=[];
  const metadata=['id','source_forecast_id','forecast_key','race_date','race_id','race_key','projection_revision','source_created_at','source_updated_at'];
  for(const race_date of [...new Set(dates)]){
    const query={race_date,...(raceId?{race_id:raceId}:{})};
    const references=await readV8Rows(sr.V8ForecastReadModel,query,{budget,maxPages:40,
      fields:repair?undefined:[...metadata,view==='capture'?'capture_index':'forecast']});
    const valid=references.filter(row=>validForecastProjection(row,view)),bySource=new Map();
    for(const row of valid){
      const previous=bySource.get(row.source_forecast_id);
      if(previous&&JSON.stringify(previous[view==='capture'?'capture_index':'forecast'])!==JSON.stringify(row[view==='capture'?'capture_index':'forecast']))throw new Error('FORECAST_PROJECTION_CONFLICT');
      bySource.set(row.source_forecast_id,row);
    }
    const count=repair||verify?await sr.V8RaceForecast.count(query):bySource.size;
    // 参照表が空(投影の後追い待ち・受領書の書込失敗)でも画面を空にしない。
    // 明示的に許された経路だけ、正本を投影して読む(全件本文の読取はしない)。
    const emptyProjection=allowArchive&&!repair&&!references.length;
    const needsRepair=emptyProjection||!Number.isInteger(count)||count<0||valid.length!==references.length||bySource.size!==count;
    const needsUpgrade=repair&&references.some(row=>!validForecastProjection(row,'capture'));
    if(!needsRepair&&!needsUpgrade){
      output.push(...[...bySource.values()].map(row=>normalizeForecastClocks(view==='capture'?row.capture_index:row.forecast)));continue;
    }
    if(!repair&&!allowArchive){
      const error=new Error('FORECAST_REFERENCE_REPAIR_REQUIRED');error.retryable_read=true;throw error;
    }
    // Top-level field projection only. Nested field projection may omit complete
    // provenance objects, which previously broke baseline identity checks.
    const captureOnly=view==='capture'&&!repair;
    const fields=[...new Set((captureOnly?CAPTURE_INDEX_FIELDS:FORECAST_READ_FIELDS).map(path=>path.split('.')[0]))];
    // Compact each page BEFORE pagination retains it. Historical verification
    // previously accumulated full provenance/distributions for thousands of rows.
    const reader={filter:async(q,options)=>{
      const page=await sr.V8RaceForecast.filter(q,options);
      return Array.isArray(page?.items)?{...page,items:page.items.map(row=>captureOnly?normalizeForecastClocks(projectCaptureIndex(row)):projectForecast(row))}:page;
    }};
    const source=await readV8Rows(reader,query,{budget,maxPages:160,pageSize:50,fields});
    // 投影経由の読取は件数の正本が無い。厳密一致は再構築(repair)のときだけ検査する。
    if(repair&&source.length!==count)throw new Error('FORECAST_SOURCE_COUNT_MISMATCH');
    if(repair){
      const existing=new Map(references.map(row=>[row.source_forecast_id,row]));
      const inserts=[],updates=[];
      for(const row of source){const payload=forecastProjectionRecord(row),old=existing.get(row.id);
        if(!old)inserts.push(payload);
        else if(!validForecastProjection(old,'capture')||!validForecastProjection(old))updates.push({id:old.id,...payload});
      }
      for(let i=0;i<inserts.length;i+=100){if(Date.now()>=budget)throw new Error('FORECAST_PROJECTION_BUDGET');await sr.V8ForecastReadModel.bulkCreate(inserts.slice(i,i+100));}
      for(let i=0;i<updates.length;i+=100){if(Date.now()>=budget)throw new Error('FORECAST_PROJECTION_BUDGET');await sr.V8ForecastReadModel.bulkUpdate(updates.slice(i,i+100));}
      output.push(...await readForecastReferences(sr,[race_date],{budget,verify:true,view,raceId}));continue;
    }
    output.push(...source.map(row=>view==='capture'?projectCaptureIndex(row):projectForecast(row)));
  }
  return output;
}

export async function appendForecastWithReference(sr,input){
  const record=await sr.V8RaceForecast.create(input);
  if(!record?.id)throw new Error('SAVE_NOT_CONFIRMED');
  const confirmed=await readV8Rows(sr.V8RaceForecast,{race_date:record.race_date,forecast_key:record.forecast_key},
    {budget:Date.now()+8000,maxPages:2,fields:['id','forecast_key','created_date']});
  if(confirmed.length!==1||confirmed[0].id!==record.id||utcMs(confirmed[0].created_date)!==utcMs(record.created_date))throw new Error('SAVE_NOT_CONFIRMED');
  // Never retry the authoritative append if this derived receipt fails.
  try{await sr.V8ForecastReadModel.create(forecastProjectionRecord(record));}
  catch{console.warn('[V8_FORECAST_REFERENCE_PENDING]',JSON.stringify({id:record.id,race_date:record.race_date}));}
  return normalizeForecastClocks(record);
}

// One immutable document by primary ID; no query-sort over the archive.
export async function readForecastBody(sr,index){
  const row=await sr.V8RaceForecast.get(index.id);
  return checkedForecastBody(row,index);
}
function checkedForecastBody(row,index){
  if(!row||['id','forecast_key','race_id','race_key','race_date','revision','stage','record_mode']
    .some(key=>(row[key]??null)!==(index[key]??null))
    ||['created_date','generated_at'].some(key=>utcMs(row[key])==null||utcMs(row[key])!==utcMs(index[key])))
    throw new Error('FORECAST_BODY_IDENTITY_MISMATCH');
  return normalizeForecastClocks(row);
}

// Hydrate at most one work batch, partitioned by date. Never send hundreds of
// race IDs to the archive or retain a day's full frozen input documents.
export async function readForecastBodies(sr,indices,{budget=Date.now()+15000}={}){
  const unique=[...new Map(indices.map(row=>[row.id,row])).values()],output=new Map();
  if(unique.length>24)throw new Error('FORECAST_BODY_BATCH_LIMIT');
  for(const race_date of [...new Set(unique.map(row=>row.race_date))]){
    const own=unique.filter(row=>row.race_date===race_date);
    const rows=await readV8Rows(sr.V8RaceForecast,{race_date,id:{$in:own.map(row=>row.id)}},{budget,maxPages:2});
    const byId=new Map(rows.map(row=>[row.id,row]));
    for(const index of own)output.set(index.id,checkedForecastBody(byId.get(index.id),index));
  }
  return output;
}