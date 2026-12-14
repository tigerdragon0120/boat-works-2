// Bounded operational append. The immutable archive is never updated/deleted.
import {readV8Rows,groupBy} from './v8Repository.js';
import {utcMs} from './v7FeatureObservation.js';
import {forecastProjectionRecord,normalizeForecastClocks} from './v8ForecastProjection.js';
import {forecastCaptureOpen} from './v8CaptureWindow.js';

export async function appendForecastBatch(sr,inputs,{budget=Date.now()+12000}={}){
  if(!inputs.length)return [];
  if(inputs.length>4||new Set(inputs.map(row=>row.forecast_key)).size!==inputs.length)throw new Error('FORECAST_SAVE_BATCH_INVALID');
  const output=[];
  for(const race_date of [...new Set(inputs.map(row=>row.race_date))]){
    const own=inputs.filter(row=>row.race_date===race_date);
    const query={race_date,forecast_key:{$in:own.map(row=>row.forecast_key)}};
    const before=await readV8Rows(sr.V8RaceForecast,query,{budget,maxPages:2,fields:['id','forecast_key']});
    const groups=groupBy(before,'forecast_key');
    if([...groups.values()].some(rows=>rows.length!==1))throw new Error('SAVE_NOT_CONFIRMED');
    const missing=own.filter(row=>!groups.has(row.forecast_key));
    if(missing.some(row=>!forecastCaptureOpen(row.deadline)))throw new Error('FORECAST_BATCH_CUTOFF');
    if(Date.now()>=budget)throw new Error('FORECAST_PROJECTION_BUDGET');
    if(missing.length){
      const races=await readV8Rows(sr.Race,{race_date,id:{$in:missing.map(row=>row.race_id)}},{budget,maxPages:2,
        fields:['id','race_key','race_date','status','deadline','exhibition_input_key']});
      const byId=groupBy(races,'id');
      for(const row of missing){const matches=byId.get(row.race_id)||[],race=matches[0];
        if(matches.length!==1||race.race_key!==row.race_key||['finished','cancelled'].includes(race.status)
          ||utcMs(race.deadline)!==utcMs(row.deadline)||!forecastCaptureOpen(race.deadline)
          ||row.stage==='FINAL'&&row.exhibition_complete===true&&race.exhibition_input_key!==row.provenance?.exhibition_input_key)
          throw new Error('FORECAST_BATCH_RACE_CHANGED');
      }
    }
    // Await the write, even when its acknowledgement is uncertain. Never retry
    // bulkCreate here; the next complete ledger read discovers persisted keys.
    if(missing.length)await sr.V8RaceForecast.bulkCreate(missing);
    let confirmed=await readV8Rows(sr.V8RaceForecast,query,{budget,maxPages:2});
    // A read-after-write visibility gap is not a failed append. Retry the read
    // once only; never repeat the bulk write or accept an unconfirmed row.
    if(own.some(input=>!confirmed.some(row=>row.forecast_key===input.forecast_key))&&Date.now()+500<budget){
      await new Promise(resolve=>setTimeout(resolve,500));
      confirmed=await readV8Rows(sr.V8RaceForecast,query,{budget,maxPages:2});
    }
    const confirmedGroups=groupBy(confirmed,'forecast_key');
    const records=own.map(input=>{
      const matches=confirmedGroups.get(input.forecast_key)||[],row=matches[0];
      if(matches.length!==1||row.race_id!==input.race_id||row.race_key!==input.race_key||row.stage!==input.stage
        ||row.revision!==input.revision||utcMs(row.created_date)==null)throw new Error('SAVE_NOT_CONFIRMED');
      return {row:normalizeForecastClocks(row),created:!groups.has(input.forecast_key)};
    });
    const receipts=records.filter(item=>item.created).map(item=>forecastProjectionRecord(item.row));
    if(receipts.length)try{await sr.V8ForecastReadModel.bulkCreate(receipts);}
    catch{console.warn('[V8_FORECAST_REFERENCE_PENDING]',JSON.stringify({race_date,rows:receipts.length}));}
    output.push(...records);
  }
  return output;
}