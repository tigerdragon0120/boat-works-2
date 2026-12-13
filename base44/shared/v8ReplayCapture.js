// Fill missing PRE/FINAL research records for closed races. No result is ever
// read into this worker; settlement is a separate append-only operation.
import {acquireLock,releaseLock} from './concurrencyLock.js';
import {selectV7RaceEntries} from './v7RaceEntrySelector.js';
import {utcMs} from './v7FeatureObservation.js';
import {buildReplayForecast,REPLAY_REVISION} from './v8ReplayForecast.js';
import {jstDate,dateValid,readV8Rows,groupBy,chronological,canonicalForecasts,canonicalReplayForecasts} from './v8Repository.js';
import {readForecastReferences,readForecastBody,appendForecastWithReference} from './v8ForecastReadStore.js';

// Only identity and eligibility are needed to find missing stages. Frozen
// models can exceed half a megabyte each, so never retain a whole-day ledger
// of complete forecast documents just to decide which archive to read.
const FORECAST_INDEX_FIELDS=['id','forecast_key','race_id','race_key','race_date','venue_code','race_number',
  'revision','record_mode','stage','deadline','generated_at','created_date','input_as_of',
  'exhibition_complete','research_tickets','decision','comparison','provenance'];
const compactForecastIndex=row=>{
  if(!row||typeof row!=='object')return row;
  const index=Object.fromEntries(FORECAST_INDEX_FIELDS.filter(key=>Object.hasOwn(row,key))
    .map(key=>[key,row[key]]));
  if(row.decision&&typeof row.decision==='object')index.decision={status:row.decision.status};
  if(row.comparison&&typeof row.comparison==='object')index.comparison={baseline_id:row.comparison.baseline_id};
  if(row.provenance&&typeof row.provenance==='object')index.provenance={
    result_excluded:row.provenance.result_excluded,reconstruction:row.provenance.reconstruction,
    input_fields_whitelisted:row.provenance.input_fields_whitelisted};
  return index;
};

export async function readResearchForecastIndex(entity,query,options={}){
  // Request top-level fields only: the deployed API's nested field projection
  // is not assumed. Compact each page before the paging reader retains it.
  return readV8Rows({filter:async(q,paging)=>{
    const page=await entity.filter(q,paging);
    return Array.isArray(page?.items)?{...page,items:page.items.map(compactForecastIndex)}:page;
  }},query,{...options,fields:FORECAST_INDEX_FIELDS});
}

const sameArchiveIdentity=(row,stub)=>['id','forecast_key','race_id','race_key','race_date','revision',
  'record_mode','stage','deadline','generated_at','input_as_of','exhibition_complete']
  .every(key=>row?.[key]===stub?.[key])&&utcMs(row?.created_date)===utcMs(stub?.created_date);

export async function runV8ReplayForecasts(client    ,options              ={}){
  const sr=client.asServiceRole.entities,started=Date.now();
  const dates=options.date?[options.date]:options.dates||[jstDate(),jstDate(-1),jstDate(-2)];
  if(!Array.isArray(dates)||!dates.length||dates.length>7||dates.some(date=>!dateValid(date)||date>jstDate()))throw new Error('INVALID_REPLAY_DATES');
  const maxRaces=Math.max(1,Math.min(48,Math.trunc(Number(options.max_races)||24)));
  const budget=started+Math.max(1000,Math.min(75000,Number(options.budgetMs)||45000));
  const summary    ={ok:true,revision:REPLAY_REVISION,dates,races:0,processed:0,created:0,pre:0,final:0,existing:0,held:0,errors:0,reasons:{}};
  const hold=(reason       )=>{summary.held++;summary.reasons[reason]=(summary.reasons[reason]||0)+1;};
  let lock    =null;
  try{
    lock=await acquireLock(client,'V8_REPLAY_FORECASTS','v8ReplayForecasts',120000);
    if(!lock)return {...summary,skipped:'locked'};
    const [races,prior]=await Promise.all([
      readV8Rows(sr.Race,{race_date:{$in:dates}},{budget,maxPages:12}),
      readForecastReferences(sr,dates,{budget,view:'capture',verify:true,allowArchive:true})
    ]);
    const unique=[...groupBy(races,'race_key').values()].filter(group=>group.length===1).map(group=>group[0]);
    const closed=unique.filter(race=>race.status!=='cancelled'&&utcMs(race.deadline)!=null&&utcMs(race.deadline)<=Date.now());
    const live=canonicalForecasts(prior),replay=canonicalReplayForecasts(prior);
    const rows=[...live.rows,...replay.rows],byRace=groupBy(rows,'race_id');
    const saved=new Set(prior.map(row=>row.forecast_key));
    const coversPre=(records      )=>records.some(row=>['PRE','DAY_BEFORE'].includes(row.stage)&&row.research_tickets?.length);
    const coversFinal=(records      )=>records.some(row=>row.stage==='FINAL'&&row.exhibition_complete===true&&row.research_tickets?.length);
    const todo=closed.filter(race=>{const records=byRace.get(race.id)||[];return !coversPre(records)||!coversFinal(records);})
      // Newer race dates first, but a previous incomplete race never blocks a
      // different race once its attempted batch has been processed.
      .sort((a,b)=>String(b.race_date).localeCompare(String(a.race_date))||utcMs(a.deadline)-utcMs(b.deadline));
    summary.races=closed.length;summary.pending=todo.length;
    // Reserve batch input reads for work this run can actually process.
    const cursor=todo.length?Math.max(0,Math.trunc(Number(options.cursor)||0))%todo.length:0;
    const ordered=[...todo.slice(cursor),...todo.slice(0,cursor)];
    const chosen=ordered.slice(0,maxRaces);
    summary.cursor=cursor;
    const entries=chosen.length?await readV8Rows(sr.RaceEntry,{race_id:{$in:chosen.map(race=>race.id)}},{budget,maxPages:12}):[];
    const entriesByRace=groupBy(entries,'race_id');
    for(const race of chosen){
      if(Date.now()>=budget)break;
      summary.processed++;
      const selected=selectV7RaceEntries(entriesByRace.get(race.id)||[],race);
      if(selected.reason){hold(selected.reason);continue;}
      const records=byRace.get(race.id)||[];
      const baselineStub=records.filter(row=>['DAY_BEFORE','PRE'].includes(row.stage))
        .sort((a,b)=>Number(a.record_mode==='REPLAY')-Number(b.record_mode==='REPLAY')||Number(a.stage!=='DAY_BEFORE')-Number(b.stage!=='DAY_BEFORE')||chronological(a,b))[0]||null;
      const archiveStub=baselineStub||records.filter(row=>row.record_mode!=='REPLAY'&&row.stage==='FINAL').sort(chronological)[0]||null;
      let archived=null;
      if(archiveStub){
        try{
          const row=await readForecastBody(sr,archiveStub);
          if(!sameArchiveIdentity(row,archiveStub)){hold('REPLAY_ARCHIVE_CHANGED_OR_MISSING');continue;}
          archived=row;
        }catch(error){summary.errors++;hold(error?.message==='FORECAST_BODY_IDENTITY_MISMATCH'?'REPLAY_ARCHIVE_CHANGED_OR_MISSING':'REPLAY_ARCHIVE_READ_FAILED');continue;}
      }
      let baseline=baselineStub?archived:null;
      for(const stage of ['PRE','FINAL']){
        if(Date.now()>=budget)break;
        if(stage==='PRE'?coversPre(records):coversFinal(records)){summary.existing++;continue;}
        const key=REPLAY_REVISION+':'+race.race_key+':'+stage;
        if(saved.has(key)){hold('REPLAY_KEY_REQUIRES_REVIEW');continue;}
        const built=buildReplayForecast({race,entries:selected.entries,stage,now:new Date().toISOString(),baseline,archived:baseline||archived});
        if(!built.ok){hold(built.reason||'REPLAY_BUILD_HELD');continue;}
        try{
          // A dedicated workflow lock and the complete ledger avoid ordinary
          // repeat inserts; readers hold any rare competing duplicate keys.
          const record=await appendForecastWithReference(sr,built.record);
          if(!record?.id)throw new Error('REPLAY_SAVE_NOT_CONFIRMED');
          // Keep only the index in the day ledger. The current race's full PRE
          // remains available as baseline for its FINAL, then can be released.
          saved.add(key);records.push(compactForecastIndex(record));byRace.set(race.id,records);
          if(stage==='PRE')baseline=record;
          summary.created++;summary[stage==='PRE'?'pre':'final']++;
        }catch(error    ){summary.errors++;hold('REPLAY_SAVE_FAILED');console.error('[V8_REPLAY_SAVE]',race.race_key,String(error?.message||error).slice(0,120));}
      }
    }
    summary.next_cursor=todo.length?(cursor+summary.processed)%todo.length:0;
    summary.pending_remaining=closed.filter(race=>{const records=byRace.get(race.id)||[];return !coversPre(records)||!coversFinal(records);}).length;
    summary.ok=summary.errors===0;
    return {...summary,completed_at:new Date().toISOString(),duration_ms:Date.now()-started};
  }finally{if(lock)await releaseLock(client,lock).catch(()=>{});}
}