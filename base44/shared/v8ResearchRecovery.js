// Recover observable official inputs after a race closes. Prediction generation is separate.
import {fetchHtml,parseBeforeInfo,parseResult,buildUrl} from './boatraceOfficialParser.js';
import {dateValid,readV8Rows,groupBy} from './v8Repository.js';
import {utcMs} from './v7FeatureObservation.js';
import {isSavedExhibitionComplete} from './liveInputPriority.js';
import {buildProvenanceDoc,isValidTrifecta} from './resultProvenance.js';
import {hasCompleteResultDetails} from './v8ResultDetails.js';

const finalResult=row=>row&&(row.result_status==='RESULT_FINAL'||row.is_finished===true)&&isValidTrifecta(row.result_trifecta)&&Number(row.payout)>0;
const hasProof=(row,proof)=>proof.some(p=>p.evidence_type==='LIVE'&&p.result_id===row.id&&p.result_trifecta===row.result_trifecta&&p.source===row.source&&utcMs(p.fetched_at)!=null);
const uniqueRows=rows=>[...groupBy(rows,'boat_number').values()].every(group=>group.length===1);
const changed=(a,b)=>b!=null&&b!==''&&(a==null||a===''||String(a)!==String(b));
const safeError=e=>String(e?.message||'INPUT_RECOVERY_FAILED').split('\n')[0].replace(/Bearer\s+\S+/gi,'Bearer [redacted]').replace(/[a-f0-9]{64,}/gi,'[redacted]').slice(0,160);
const sourceUnavailable=(reason,response)=>{
  const status=response?.status;
  const message=String(response?.error?.message||response?.error||(status?`HTTP ${status}`:'FETCH_FAILED'))
    .replace(/(https?:\/\/)[^/\s@]+@/gi,'$1[redacted]@')
    .replace(/([?&][^=\s]+)=([^&\s)]+)/g,'$1=[redacted]')
    .replace(/\b((?:api[_-]?key|access[_-]?token|token|secret|password)\s*[:=]\s*)[^\s,;]+/gi,'$1[redacted]');
  return Object.assign(new Error(reason),{
    source_http_status:Number.isInteger(status)&&(status===0||status>=100&&status<=599)?status:null,
    source_error:safeError({message})
  });
};
const recoveryFailure=(race,phase,error)=>({race_key:race.race_key,phase,reason:safeError(error),
  ...(Object.prototype.hasOwnProperty.call(error||{},'source_http_status')
    ?{source_http_status:error.source_http_status,source_error:error.source_error}:{})});
const recoveryIds=(value,name)=>{
  if(value==null)return null;
  if(!Array.isArray(value)||value.length>200||value.some(id=>typeof id!=='string'||!id.trim()||id!==id.trim()))
    throw new Error('INVALID_RECOVERY_'+name);
  return [...new Set(value)];
};
const recoveryCursor=value=>Number.isFinite(Number(value))?Math.max(0,Math.floor(Number(value))):0;
const rotate=(rows,cursor)=>rows.length?[...rows.slice(cursor%rows.length),...rows.slice(0,cursor%rows.length)]:[];

export function selectResearchRecoveryWork({races,entriesByRace,resultsByRace,proofByRace,now=Date.now(),cursor=0,maxRaces=6,resultsOnly=false,priorityRaceIds=[]}){
  const candidates=[];
  for(const race of races){
    const deadline=utcMs(race.deadline);
    if(deadline==null||deadline>now||race.status==='cancelled')continue;
    const entries=entriesByRace.get(race.id)||[],results=resultsByRace.get(race.id)||[],proof=proofByRace.get(race.id)||[];
    const exhibition=!resultsOnly&&!isSavedExhibitionComplete(entries,race.scratched_boats||[]);
    const result=now>=deadline+300000&&!results.some(r=>finalResult(r)&&hasProof(r,proof)&&hasCompleteResultDetails(r,race));
    if(exhibition||result)candidates.push({race,exhibition,result});
  }
  candidates.sort((a,b)=>(utcMs(a.race.deadline)||0)-(utcMs(b.race.deadline)||0)||String(a.race.id).localeCompare(String(b.race.id)));
  if(!candidates.length)return {work:[],nextCursor:0,total:0};
  const start=recoveryCursor(cursor)%candidates.length,priority=new Set(priorityRaceIds);
  // A carried cursor must not put ordinary recovery ahead of a pending BUY.
  // Rotate within each bucket so repeated source failures cannot monopolize it.
  const rotated=priority.size
    ?[...rotate(candidates.filter(item=>priority.has(item.race.id)),start),...rotate(candidates.filter(item=>!priority.has(item.race.id)),start)]
    :rotate(candidates,start);
  const limit=Number.isFinite(Number(maxRaces))?Math.max(1,Math.min(48,Math.floor(Number(maxRaces)))):6;
  const work=rotated.slice(0,limit);
  return {work,nextCursor:(start+work.length)%candidates.length,total:candidates.length};
}

export async function recoverRaceResearchInputs(client,{date,budgetMs=18000,max_races=6,cursor=0,results_only=false,race_ids,priority_race_ids}={}){
  if(!dateValid(date))throw new Error('INVALID_RESEARCH_DATE');
  if(typeof results_only!=='boolean')throw new Error('INVALID_RECOVERY_MODE');
  const targetIds=recoveryIds(race_ids,'RACE_IDS'),priorityIds=recoveryIds(priority_race_ids,'PRIORITY_RACE_IDS')||[];
  const sr=client.asServiceRole.entities,started=Date.now();
  const duration=Number.isFinite(Number(budgetMs))?Math.max(1000,Math.min(45000,Number(budgetMs))):18000,budget=started+duration;
  const summary={date,results_only,exhibition_saved:0,result_saved:0,attempted:0,pending:0,remaining_pending:0,errors:0,
    next_cursor:recoveryCursor(cursor),budget_exhausted:false,failures:[]};
  const finish=()=>({...summary,errors:summary.failures.length,duration_ms:Date.now()-started});
  // An explicitly empty target set is a no-op, never a request for the whole day.
  if(targetIds&&targetIds.length===0)return finish();
  const races=await readV8Rows(sr.Race,{race_date:date,...(targetIds?{id:{$in:targetIds}}:{})},{budget,maxPages:4});
  if(races.some(race=>race.race_date!==date||(targetIds&&!targetIds.includes(race.id))))throw new Error('RECOVERY_SCOPE_MISMATCH');
  // Restricting by ID must not hide a second physical row for the same race key.
  const identityRows=targetIds&&races.length?await readV8Rows(sr.Race,
    {race_date:date,race_key:{$in:races.map(race=>race.race_key)}},{budget,maxPages:4,fields:['id','race_key','race_date']}):races;
  if(targetIds)for(const id of targetIds)if(!races.some(race=>race.id===id))
    summary.failures.push({race_id:id,phase:'IDENTITY',reason:'TARGET_RACE_NOT_FOUND_FOR_DATE'});
  const duplicateKeys=[...groupBy(identityRows,'race_key').values()].filter(group=>group.length>1);
  if(duplicateKeys.length)throw new Error('AMBIGUOUS_RACE_KEYS');
  if(races.some(race=>!race.race_key||!identityRows.some(row=>row.id===race.id&&row.race_key===race.race_key)))throw new Error('RACE_IDENTITY_CHANGED');
  const ids=races.map(r=>r.id);
  if(!ids.length)return finish();
  const [entries,results,proof]=await Promise.all([
    results_only?Promise.resolve([]):readV8Rows(sr.RaceEntry,{race_id:{$in:ids}},{budget,maxPages:15}),
    readV8Rows(sr.RaceResult,{race_id:{$in:ids}},{budget,maxPages:6}),
    readV8Rows(sr.ResultProvenance,{race_id:{$in:ids}},{budget,maxPages:8})
  ]);
  const entriesByRace=groupBy(entries,'race_id'),resultsByRace=groupBy(results,'race_id'),proofByRace=groupBy(proof,'race_id');
  const chosen=selectResearchRecoveryWork({races,entriesByRace,resultsByRace,proofByRace,cursor,maxRaces:max_races,
    resultsOnly:results_only,priorityRaceIds:priorityIds});
  summary.pending=chosen.total;
  let processed=0;
  for(const work of chosen.work){
    if(Date.now()>=budget-1000)break;
    const race=work.race;summary.attempted++;processed++;
    try{
      if(work.exhibition){
        const rows=entriesByRace.get(race.id)||[];
        if(!rows.length||!uniqueRows(rows))throw new Error('ENTRY_ROWS_MISSING_OR_AMBIGUOUS');
        const response=await fetchHtml(buildUrl('beforeinfo',date,race.venue_code,race.race_number),0,{timeoutMs:6000,deadlineMs:budget});
        if(!response.ok)throw sourceUnavailable('EXHIBITION_SOURCE_UNAVAILABLE',response);
        const parsed=parseBeforeInfo(response.html);
        if(!parsed.ok||!parsed.data?.entries?.length)throw new Error('EXHIBITION_NOT_PUBLISHED_OR_PARSE_FAILED');
        const byBoat=new Map(rows.map(row=>[Number(row.boat_number),row]));
        for(const incoming of parsed.data.entries){
          const row=byBoat.get(Number(incoming.boat_number));if(!row)continue;
          const update={};
          for(const key of ['exhibition_time','exhibition_st','exhibition_course','tilt'])if(changed(row[key],incoming[key]))update[key]=incoming[key];
          if(changed(row.exhibition_st_raw,incoming.exhibition_st))update.exhibition_st_raw=incoming.exhibition_st;
          if(incoming.is_absent){if(!row.is_absent)update.is_absent=true;if(!row.is_scratched)update.is_scratched=true;}
          if(Object.keys(update).length){
            const saved=await sr.RaceEntry.update(row.id,update);
            if(!saved?.id)throw new Error('EXHIBITION_WRITE_NOT_CONFIRMED');
            Object.assign(row,update);
          }
        }
        const scratched=[...new Set([...(race.scratched_boats||[]),...(parsed.data.scratched_boats||[])].map(Number))].filter(n=>Number.isInteger(n)&&n>=1&&n<=6).sort((a,b)=>a-b);
        const complete=isSavedExhibitionComplete(rows,scratched);
        const raceUpdate={exhibition_ready:complete,scratched_boats:scratched};
        for(const field of ['weather','wind_speed','water_temp','air_temp','wave_height'])if(parsed.data[field]!=null)raceUpdate[field]=parsed.data[field];
        const savedRace=await sr.Race.update(race.id,raceUpdate);
        if(!savedRace?.id)throw new Error('EXHIBITION_RACE_WRITE_NOT_CONFIRMED');
        Object.assign(race,raceUpdate);
        if(complete)summary.exhibition_saved++;
        else summary.failures.push({race_key:race.race_key,phase:'EXHIBITION',reason:'EXHIBITION_INCOMPLETE'});
      }
    }catch(error){summary.failures.push(recoveryFailure(race,'EXHIBITION',error));}
    // Result recovery is independent of a missing/failed exhibition. It never feeds a prediction.
    if(work.result&&Date.now()<budget-1000){
      try{
        const response=await fetchHtml(buildUrl('raceresult',date,race.venue_code,race.race_number),0,{timeoutMs:6000,deadlineMs:budget});
        if(!response.ok)throw sourceUnavailable('RESULT_SOURCE_UNAVAILABLE',response);
        const fetchedAt=new Date().toISOString(),parsed=parseResult(response.html,date,race.venue_code,race.venue_name);
        const input=parsed.data?.venues?.[0]?.results?.[0];
        if(!parsed.ok||!isValidTrifecta(input?.result_trifecta)||!(Number(input.payout)>0))throw new Error('RESULT_NOT_PUBLISHED_OR_PARSE_FAILED');
        const cachedResults=resultsByRace.get(race.id)||[];
        // A LOCAL row is not permission to ignore a conflicting final result
        // already observed in the complete race ledger (for example TXT).
        if(cachedResults.filter(finalResult).some(row=>row.result_trifecta!==input.result_trifecta||Number(row.payout)!==Number(input.payout)))
          throw new Error('OFFICIAL_RESULT_CONFLICT');
        const known=cachedResults.find(row=>finalResult(row)&&row.source==='LOCAL');
        const fresh=known?[await sr.RaceResult.get(known.id)]:await readV8Rows(sr.RaceResult,{race_id:race.id},{budget,maxPages:2});
        const existingFinal=fresh.filter(finalResult);
        if(existingFinal.some(row=>row.result_trifecta!==input.result_trifecta||Number(row.payout)!==Number(input.payout)))throw new Error('OFFICIAL_RESULT_CONFLICT');
        let result=existingFinal.find(row=>row.source==='LOCAL');
        const winner=(input.entries||[]).find(row=>Number(row.finish_order)===1);
        const details={finish_order:input.finish_order||[],boats:input.entries||[],winning_method:input.winning_method||winner?.winning_method||null,details_fetched_at:fetchedAt,details_revision:'OFFICIAL_RESULT_TABLE_V1'};
        if(!hasCompleteResultDetails({...input,...details},race))throw new Error('OFFICIAL_RESULT_DETAILS_INCOMPLETE');
        details.details_complete=true;
        if(!result){
          const document={race_id:race.id,result_trifecta:input.result_trifecta,payout:Number(input.payout),payouts:input.payouts||{},...details,is_finished:true,result_status:'RESULT_FINAL',finished_at:fetchedAt,source:'LOCAL'};
          result=await sr.RaceResult.create(document);
          if(!result?.id)throw new Error('RESULT_WRITE_NOT_CONFIRMED');
        }else{
          const saved=await sr.RaceResult.update(result.id,details);
          if(!saved?.id)throw new Error('RESULT_DETAILS_WRITE_NOT_CONFIRMED');
          result={...result,...details};
        }
        const cachedProof=proofByRace.get(race.id)||[];
        const existingProof=hasProof(result,cachedProof)?cachedProof:await readV8Rows(sr.ResultProvenance,{race_id:race.id,evidence_type:'LIVE'},{budget,maxPages:2});
        if(!hasProof(result,existingProof)){
          const document=buildProvenanceDoc(race,result,'boatrace.jp:result-html','LIVE',fetchedAt);
          if(!document)throw new Error('RESULT_PROVENANCE_INVALID');
          const saved=await sr.ResultProvenance.create(document);
          if(!saved?.id)throw new Error('RESULT_PROVENANCE_WRITE_NOT_CONFIRMED');
          existingProof.push(saved);
        }
        resultsByRace.set(race.id,[...(resultsByRace.get(race.id)||[]).filter(row=>row.id!==result.id),result]);
        proofByRace.set(race.id,existingProof);
        if(race.status!=='finished')await sr.Race.update(race.id,{status:'finished'});
        summary.result_saved++;
      }catch(error){summary.failures.push(recoveryFailure(race,'RESULT',error));}
    }
  }
  summary.next_cursor=chosen.total?(recoveryCursor(cursor)+processed)%chosen.total:0;
  summary.remaining_pending=selectResearchRecoveryWork({races,entriesByRace,resultsByRace,proofByRace,resultsOnly:results_only}).total;
  summary.budget_exhausted=Date.now()>=budget-1000&&summary.remaining_pending>0;
  return finish();
}
