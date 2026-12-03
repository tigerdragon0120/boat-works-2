// Use official finish times only against boats in the very same heat. This
// makes wind, stabilizers and shortened races common to both observations.
import {readV8Rows,groupBy} from './v8Repository.js';
import {utcMs} from './v7FeatureObservation.js';
import {hasCompleteResultDetails} from './v8ResultDetails.js';

const raceFields=['id','race_key','venue_code','race_date','race_number','series_name','series_day','deadline','status','race_name','wind_speed','wave_height','scratched_boats','updated_date','created_date'];
const resultFields=['id','race_id','is_finished','result_status','source','boats','conditions','result_trifecta','finished_at','details_fetched_at','created_date','updated_date'];
const entryFields=['id','race_id','boat_number','registration_number','register_number','motor_number','racer_name','player_name','is_absent','is_scratched','created_date','updated_date'];
const number6=value=>Number.isInteger(Number(value))&&Number(value)>=1&&Number(value)<=6;
const stamp=row=>utcMs(row?.updated_date||row?.created_date);
const dayBefore=date=>new Date(Date.parse(date+'T00:00:00Z')-86400000).toISOString().slice(0,10);
const series=r=>String(r?.series_name||'').trim();
const normalizedName=s=>String(s||'').normalize('NFKC').replace(/[\s　]/g,'');
const motor=e=>/^0*[1-9]\d*$/.test(String(e?.motor_number||''))?String(Number(e.motor_number)):null;
const reg=e=>String(e?.registration_number||e?.register_number||'').trim();
const round=x=>Math.round(x*1000)/1000;
const limit=x=>Math.max(-1,Math.min(1,x));
export function raceSeconds(value){
  const m=String(value??'').normalize('NFKC').trim().match(/^(\d{1,2})['′:](\d{2})(?:["″.](\d{1,2}))?$/);
  if(!m||+m[2]>=60)return null;
  const seconds=+m[1]*60 + +m[2]+Number('0.'+(m[3]||0));
  return seconds>=30&&seconds<=300?seconds:null;
}

export async function readMeetHistory(entities,target,budget){
  if(!series(target))return null;
  const dates=[target.race_date];
  for(let i=1;i<10;i++)dates.push(dayBefore(dates.at(-1)));
  const opts=fields=>({fields,budget,maxPages:6});
  const races=await readV8Rows(entities.Race,{venue_code:target.venue_code,series_name:target.series_name,race_date:{$in:dates}},opts(raceFields));
  const ids=races.filter(r=>r.status==='finished').map(r=>r.id);
  if(!ids.length)return {races,results:[],entries:[]};
  const scope={race_id:{$in:ids}};
  const [results,entries]=await Promise.all([readV8Rows(entities.RaceResult,scope,opts(resultFields)),
    readV8Rows(entities.RaceEntry,scope,opts(entryFields))]);
  return {races,results,entries};
}

export function buildMeetForm(history,target,current,asOf){
  const empty={key:'NONE',boats:{},available_at:null};
  if(!history||!series(target))return empty;
  const now=Math.min(utcMs(asOf)??0,utcMs(target.deadline)??0);
  const byDay=groupBy(history.races.filter(r=>series(r)===series(target)&&r.venue_code===target.venue_code),'race_date');
  const dates=new Set([target.race_date]);
  let date=target.race_date;
  for(let i=1;i<10;i++){
    const today=byDay.get(date)||[];
    if((date===target.race_date&&Number(target.series_day)===1)||today.some(r=>Number(r.series_day)===1))break;
    date=dayBefore(date);
    if(!byDay.has(date))break;
    dates.add(date);
  }
  const entriesByRace=groupBy(history.entries,'race_id'),resultsByRace=groupBy(history.results,'race_id');
  const samples=new Map(),valid=current.filter(e=>/^\d{4}$/.test(reg(e))&&motor(e));
  const refs=[];
  let last=0;
  const distinct=groupBy(history.races,'race_key');
  for(const r of history.races){
    if(!dates.has(r.race_date)||series(r)!==series(target)||r.venue_code!==target.venue_code||r.status!=='finished'
      ||r.id===target.id||!r.race_key||r.race_key===target.race_key||distinct.get(r.race_key)?.length!==1
      ||r.race_date===target.race_date&&Number(r.race_number)>=Number(target.race_number)
      ||!utcMs(r.deadline)||utcMs(r.deadline)>=now||!stamp(r)||stamp(r)>now)continue;
    const finals=(resultsByRace.get(r.id)||[]).filter(x=>x.is_finished&&x.result_status==='RESULT_FINAL'&&['BOATCAST','LOCAL','TXT'].includes(x.source));
    if(finals.length!==1)continue;
    const result=finals[0],available=Math.max(stamp(r),stamp(result)||0,utcMs(result.finished_at)||0,utcMs(result.details_fetched_at)||0);
    if(!stamp(result)||available>now||!hasCompleteResultDetails(result,r))continue;
    const distance=String(r.race_name||'').normalize('NFKC').match(/(\d{4})\s*[mｍ]/i);
    const difficult=/安定板|周回短縮/.test(r.race_name||'')||distance&&Number(distance[1])!==1800
      ||Number(result.conditions?.wind_speed??r.wind_speed)>=6||Number(result.conditions?.wave_height??r.wave_height)>=6;
    const boats=result.boats.filter(b=>number6(b.finish_order)&&number6(b.course));
    if(boats.length!==6||new Set(boats.map(b=>Number(b.course))).size!==6)continue;
    const timed=boats.map(b=>({place:Number(b.finish_order),t:raceSeconds(b.race_time)})).filter(b=>b.t!==null).sort((a,b)=>a.place-b.place);
    const usable=!difficult&&timed.length>=3&&timed[0].place===1&&timed.at(-1).t>timed[0].t&&timed.every((a,i)=>!i||a.t>=timed[i-1].t);
    for(const b of boats){
      const lineup=(entriesByRace.get(r.id)||[]).filter(e=>Number(e.boat_number)===Number(b.boat_number));
      if(lineup.length!==1)continue;
      const e=lineup[0],at=stamp(e);
      if(!at||at>now||e.is_absent||e.is_scratched)continue;
      const targetEntry=valid.find(x=>reg(x)===reg(e)&&motor(x)===motor(e));
      const official=normalizedName(b.racer_name),declared=normalizedName(e.racer_name||e.player_name);
      if(!targetEntry||!official||!declared.startsWith(official))continue;
      const place=Number(b.finish_order),course=Number(b.course);
      // Compare performance with a conservative course handicap; repeated runs
      // gain weight gradually. The timer adds spacing information beyond place.
      const placing=limit((3.5+.45*(course-3.5)-place)/2.5);
      const time=timed.find(x=>x.place===place);
      let spacing=0;
      if(usable&&time){
        const span=timed.at(-1);
        const average=timed.reduce((sum,x)=>sum+x.t,0)/timed.length;
        const averagePlace=timed.reduce((sum,x)=>sum+x.place,0)/timed.length;
        spacing=limit((average-time.t)/(span.t-timed[0].t)-(averagePlace-place)/(span.place-1));
      }
      const id=Number(targetEntry.boat_number);
      const rows=samples.get(id)||[];
      rows.push({key:r.race_key,value:limit(placing+.35*spacing)*(difficult ? .5 : 1),timed:!!(usable&&time)});
      samples.set(id,rows);last=Math.max(last,at,available);
      refs.push([id,reg(e),motor(e),r.race_key,place,course,!!difficult,usable&&time?round(spacing):null]);
    }
  }
  if(!refs.length)return empty;
  const boats={};
  for(const [boat,rows] of samples){
    const total=rows.reduce((sum,row)=>sum+row.value,0);
    const e=valid.find(row=>Number(row.boat_number)===boat);
    boats[boat]={registration_number:reg(e),motor_number:motor(e),runs:rows.length,timed_runs:rows.filter(r=>r.timed).length,score_adjustment:round(4*total/(3+rows.length))};
  }
  let hash=2166136261;
  for(const c of JSON.stringify(refs.sort((a,b)=>a[0]-b[0]||a[3].localeCompare(b[3])))){hash^=c.charCodeAt(0);hash=Math.imul(hash,16777619);}
  return {race_key:target.race_key,series_name:target.series_name,venue_code:target.venue_code,key:(hash>>>0).toString(16),available_at:new Date(last).toISOString(),boats};
}
