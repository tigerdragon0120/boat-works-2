// Independent reference-weather collector. The live exhibition collector also
// saves from its existing HTML; this provides a small scheduled fallback.
import {acquireLock,releaseLock} from './concurrencyLock.js';
import {readV8Rows,jstDate} from './v8Repository.js';
import {fetchHtml,buildUrl} from './boatraceOfficialParser.js';
import {parseWeatherEvidence} from './v7WeatherEvidence.js';
import {saveV8WeatherObservation,weatherCaptureFailure} from './v8WeatherEvidenceStore.js';
import {utcMs} from './v7FeatureObservation.js';
export async function runV7CollectWeather(client){
 const sr=client.asServiceRole.entities,day=jstDate(),started=Date.now(),budget=started+24000;
 const report={ok:true,day,status:'COMPLETE',complete:false,pending:0,eligible:0,attempted:0,saved:0,already_saved:0,pre:0,result:0,partial:0,errors:0,fatal_errors:0,reasons:{},failures:[]};let lock=null;
 const note=(reason:string,raceKey)=>{report.reasons[reason]=(report.reasons[reason]||0)+1;if(raceKey&&report.failures.length<12)report.failures.push({race_key:raceKey,reason});};
 try{
   lock=await acquireLock(client,'V7_WEATHER_CAPTURE_'+day,'v7CollectWeather',40000);
   if(!lock)return Response.json({...report,status:'PARTIAL',pending:null,retryable:true,skipped:'locked',reasons:{LOCKED:1}});
   const [races,weather]=await Promise.all([readV8Rows(sr.Race,{race_date:day},{budget,maxPages:4}),readV8Rows(sr.V7WeatherObservation,{race_date:day,kind:'PRE_REFERENCE'},{budget,maxPages:12})]);
   const now=Date.now(),ready=races.filter((r)=>r.status!=='cancelled'&&utcMs(r.deadline)>now+60000&&utcMs(r.deadline)<=now+30*60000&&!weather.some((w)=>w.race_id===r.id&&w.quality==='COMPLETE'&&utcMs(w.observed_at)>now-3*60000)).sort((a,b)=>utcMs(a.deadline)-utcMs(b.deadline));
   report.eligible=ready.length;report.pending=ready.length;
   if(ready.length>6)report.reasons.BATCH_LIMIT=ready.length-6;
   for(const race of ready.slice(0,6)){
     if(Date.now()>=budget-6000){note('TIME_BUDGET');break;}report.attempted++;
     try{
       const url=buildUrl('beforeinfo',race.race_date,String(race.venue_code).padStart(2,'0'),race.race_number),response=await fetchHtml(url,0,{timeoutMs:4000,deadlineMs:budget-3000});
       if(!response?.ok){
         const message=String(response?.error?.message||response?.error||'');
         const code=Number(response?.status)||Number(message.match(/HTTP\s+(\d{3})/)?.[1]);
         note(code?'SOURCE_HTTP_'+code:/timeout|timed?\s*out|abort|budget/i.test(message)?'SOURCE_TIMEOUT':'SOURCE_NETWORK_FAILURE',race.race_key);continue;
       }
       const parsed=parseWeatherEvidence(response.html,'PRE_REFERENCE',race.race_date);
       if(!parsed?.ok){note('WEATHER_NOT_PUBLISHED',race.race_key);continue;}
       const saved=await saveV8WeatherObservation(sr,{race,kind:'PRE_REFERENCE',parsed,observedAt:new Date().toISOString(),sourceUrl:url,existingRows:weather,budget});
       if(!saved.ok){
         note('SAVE_HELD:'+String(saved.reason||'UNKNOWN'),race.race_key);
         if(['WEATHER_STORE_UNAVAILABLE','WEATHER_PAGE_IDENTITY_MISMATCH','WEATHER_RESULT_REQUIRED'].includes(saved.reason)){report.errors++;report.fatal_errors++;}
         continue;
       }
       if(saved.created){report.saved++;report.pre++;}else report.already_saved++;
       if(saved.record?.quality==='COMPLETE')report.pending--;
       else {report.partial++;note('WEATHER_INPUT_PARTIAL',race.race_key);}
     }catch(error){
       report.errors++;
       const failure=weatherCaptureFailure(error),http=Number(error?.response?.status||error?.status);
       const reason=http?'STORE_HTTP_'+http:(error instanceof TypeError||error instanceof ReferenceError||error instanceof SyntaxError)?'PROGRAMMING_ERROR':failure.error;
       note(reason,race.race_key);
       if(!failure.retryable)report.fatal_errors++;
     }
   }
   report.ok=report.fatal_errors===0;report.complete=report.pending===0&&report.errors===0;
   report.status=report.fatal_errors?'FAILED':report.complete?'COMPLETE':'PARTIAL';
   report.retryable=!report.fatal_errors&&!report.complete;
   if(!report.complete)console.warn('[V7_WEATHER_CAPTURE]',JSON.stringify({day,status:report.status,pending:report.pending,attempted:report.attempted,saved:report.saved,reasons:report.reasons,failures:report.failures}));
   return Response.json({...report,completed_at:new Date().toISOString()},{status:report.fatal_errors?503:200});
 }catch(error){
   const failure=weatherCaptureFailure(error);console.error('[V7_WEATHER_CAPTURE]',failure.status,failure.error);
   return Response.json({...report,...failure,pending:null,reasons:{...report.reasons,[failure.error]:1}},{status:failure.retryable?200:503});
 }
 finally{if(lock)await releaseLock(client,lock).catch(()=>{});}
}
