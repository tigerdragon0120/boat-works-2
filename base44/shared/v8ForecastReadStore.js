import {readV8Rows,dateValid} from './v8Repository.js';
import {FORECAST_READ_FIELDS,forecastProjectionRecord,validForecastProjection,projectForecast,normalizeForecastClocks} from './v8ForecastProjection.js';
import {utcMs} from './v7FeatureObservation.js';

// Exact date partitions replace the large $in(race_id) query and global key scans.
// A projection is usable only when it covers the complete authoritative ledger.
export async function readForecastReferences(sr,dates,{budget=Date.now()+25000,repair=false}={}){
  if(!Array.isArray(dates)||!dates.length||dates.length>32||dates.some(day=>!dateValid(day)))throw new Error('INVALID_FORECAST_PARTITIONS');
  const output=[];
  for(const race_date of [...new Set(dates)]){
    let references=[];
    try{references=await readV8Rows(sr.V8ForecastReadModel,{race_date},{budget,maxPages:40});}
    catch(error){if(repair)throw error;}
    const valid=references.filter(validForecastProjection),bySource=new Map();
    for(const row of valid){
      const old=bySource.get(row.source_forecast_id);
      if(old&&JSON.stringify(old.forecast)!==JSON.stringify(row.forecast))throw new Error('FORECAST_PROJECTION_CONFLICT');
      bySource.set(row.source_forecast_id,row);
    }
    const count=await sr.V8RaceForecast.count({race_date});
    if(Number.isInteger(count)&&count>=0&&valid.length===references.length&&bySource.size===count){
      output.push(...[...bySource.values()].map(row=>projectForecast(row.forecast)));continue;
    }
    // Missing receipt after a confirmed archive save is repairable. Never treat
    // a failed/incomplete source read as an empty ledger or generate from it.
    const source=await readV8Rows(sr.V8RaceForecast,{race_date},{budget,maxPages:40,fields:FORECAST_READ_FIELDS});
    if(!Number.isInteger(count)||count<0||source.length<count)throw new Error('FORECAST_SOURCE_COUNT_MISMATCH');
    if(repair){
      const existing=new Set(references.map(row=>row.source_forecast_id));
      const missing=source.filter(row=>!existing.has(row.id)).map(forecastProjectionRecord);
      for(let i=0;i<missing.length;i+=50){
        if(Date.now()>=budget)throw new Error('FORECAST_PROJECTION_BUDGET');
        await sr.V8ForecastReadModel.bulkCreate(missing.slice(i,i+50));
      }
      if(valid.length!==references.length)throw new Error('FORECAST_PROJECTION_INVALID');
    }
    console.info('[V8_FORECAST_REFERENCE]',JSON.stringify({race_date,source_rows:source.length,reference_rows:valid.length,repair}));
    output.push(...source.map(row=>projectForecast(row)));
  }
  return output;
}

export async function appendForecastWithReference(sr,input){
  const record=await sr.V8RaceForecast.create(input);
  if(!record?.id)throw new Error('SAVE_NOT_CONFIRMED');
  // Never retry the authoritative append if this derived receipt fails.
  try{await sr.V8ForecastReadModel.create(forecastProjectionRecord(record));}
  catch{console.warn('[V8_FORECAST_REFERENCE_PENDING]',JSON.stringify({id:record.id,race_date:record.race_date}));}
  return normalizeForecastClocks(record);
}

// One immutable document by primary ID; no query-sort over the archive.
export async function readForecastBody(sr,index){
  const row=await sr.V8RaceForecast.get(index.id);
  if(!row||['id','forecast_key','race_id','race_key','race_date','revision','stage','record_mode']
    .some(key=>(row[key]??null)!==(index[key]??null))
    ||['created_date','generated_at'].some(key=>utcMs(row[key])==null||utcMs(row[key])!==utcMs(index[key])))
    throw new Error('FORECAST_BODY_IDENTITY_MISMATCH');
  return normalizeForecastClocks(row);
}