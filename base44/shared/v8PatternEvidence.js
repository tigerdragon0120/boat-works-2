// Append-only, versioned research evidence. Historical result weather is never a
// prospective input for that same race. Actual courses require official rows.
import {utcMs,racePhase} from './v7FeatureObservation.js';
import {hasCompleteResultDetails} from './v8ResultDetails.js';
export const V8_EVIDENCE_VERSION='V8_EVIDENCE_3_WEATHER';
const tri=/^[1-6]-[1-6]-[1-6]$/;
const reg=x=>String(x?.registration_number||x?.register_number||'').trim();
const rank=n=>Number.isInteger(n)&&n>=1&&n<=6;
const validMethod=new Set(['逃げ','差し','まくり','まくり差し','抜き','恵まれ']);
const num=x=>x==null||x===''?null:Number.isFinite(Number(x))?Number(x):null;
const uniq=xs=>new Set(xs).size===xs.length;
const normalDir=x=>typeof x==='string'?x.normalize('NFKC').replace(/\s+/g,'').trim():'';
// Official rows also use NORMAL / FINISHED. Match whole status codes: an
// unanchored F or L would mistake both of those ordinary finishes for refunds.
const refundStatuses=new Set(['F','L','REFUND','REFUNDED','CANCEL','CANCELLED','CANCELED','CANCELLATION','VOID','ABANDONED','SCRATCHED','ABSENT','DNS','FALSE_START','LATE_START','欠','欠場','返還','取消','取消し','中止','不成立']);
const refundStatus=value=>{const code=typeof value==='string'?value.normalize('NFKC').trim().toUpperCase():'';return refundStatuses.has(code)||/^[FL]\d+$/.test(code);};
const hasRefundOrCancellation=row=>row?.f_flag===true||row?.l_flag===true||row?.refund===true||row?.is_refund===true||row?.cancelled===true||['result_status','status','f_flag','l_flag'].some(key=>refundStatus(row?.[key]));
const canonicalWeather=w=>JSON.stringify([num(w.wind_speed),num(w.wind_icon_code),normalDir(w.wind_dir),num(w.wave_height),String(w.weather||'').replace(/\s+/g,'')]);
const sourceTime=row=>Math.max(...['observed_at','created_date','updated_date'].map(k=>utcMs(row?.[k])??0));
export function evidenceHash(value){let h=2166136261;for(const ch of JSON.stringify(value)){h^=ch.charCodeAt(0);h=Math.imul(h,16777619);}return (h>>>0).toString(16).padStart(8,'0');}
export function selectResultWeather(weatherRows,race,result,now){
  const at=utcMs(now),deadline=utcMs(race?.deadline);
  const valid=(weatherRows||[]).filter(w=>w.kind==='RESULT_ACTUAL'&&w.race_id===race.id&&w.race_key===race.race_key&&w.result_trifecta===result.result_trifecta&&w.quality==='COMPLETE'
    &&['RESULT_PAGE_OWN_RACE','OFFICIAL_RESULT_RECORD'].includes(w.source_scope)
    &&num(w.wind_speed)!=null&&num(w.wind_speed)>=0&&num(w.wind_speed)<=50
    &&(num(w.wind_speed)===0||normalDir(w.wind_dir)||(Number.isInteger(num(w.wind_icon_code))&&num(w.wind_icon_code)>=1&&num(w.wind_icon_code)<=16))
    &&utcMs(w.observed_at)!=null&&utcMs(w.observed_at)>deadline&&sourceTime(w)<=at);
  if(!valid.length)return {row:null,reason:'RACE_WEATHER_MISSING'};
  if(new Set(valid.map(canonicalWeather)).size>1)return {row:null,reason:'RACE_WEATHER_CONFLICT'};
  return {row:[...valid].sort((a,b)=>sourceTime(b)-sourceTime(a)||String(b.id).localeCompare(String(a.id)))[0],reason:null};
}
export function buildV8Evidence({race,resultRows=[],entries=[],histories=[],weatherRows=[],officialResult=null,now}){
  const captured=utcMs(now),deadline=utcMs(race?.deadline);
  if(!race?.id||!race?.race_key||captured==null||deadline==null||captured<=deadline||race.status==='cancelled')return {ok:false,reason:'NOT_FINISHED'};
  const finals=resultRows.filter(r=>r.race_id===race.id&&(r.result_status==='RESULT_FINAL'||r.is_finished===true)&&tri.test(String(r.result_trifecta||''))&&uniq(String(r.result_trifecta).split('-')));
  if(new Set(finals.map(r=>r.result_trifecta)).size!==1)return {ok:false,reason:'RESULT_MISSING_OR_CONFLICT'};
  if(new Set(finals.map(r=>Number(r.payout)).filter(n=>Number.isFinite(n)&&n>0)).size>1)return {ok:false,reason:'RESULT_PAYOUT_CONFLICT'};
  const result=[...finals].sort((a,b)=>Number(hasCompleteResultDetails(b,race))-Number(hasCompleteResultDetails(a,race)))[0];
  if(officialResult?.result_trifecta&&officialResult.result_trifecta!==result.result_trifecta)return {ok:false,reason:'OFFICIAL_RESULT_MISMATCH'};
  const resultAt=utcMs(result.finished_at);
  if(resultAt==null||resultAt<=deadline||resultAt>captured||['created_date','updated_date','details_fetched_at'].some(k=>utcMs(result[k])>captured))return {ok:false,reason:'RESULT_TIME_INVALID'};
  const observedEntries=officialResult?.entries?.length?officialResult.entries:result.boats||[];
  if((race.scratched_boats||[]).length||(result.refund_boats||[]).length||hasRefundOrCancellation(race)||hasRefundOrCancellation(result)||observedEntries.some(hasRefundOrCancellation))return {ok:false,reason:'REFUND_OR_CANCELLATION'};
  const officialByBoat=new Map();
  for(const b of observedEntries){const n=num(b.boat_number);if(!rank(n)||officialByBoat.has(n))return {ok:false,reason:'OFFICIAL_ENTRIES_CONFLICT'};officialByBoat.set(n,b);}
  const top=result.result_trifecta.split('-').map(Number),missing=[];
  const complete=(!!officialResult||['BOATCAST','LOCAL'].includes(result.source))&&hasCompleteResultDetails({...result,boats:observedEntries},race);
  const courses=observedEntries.map(b=>num(b.course));
  const courseVerified=complete&&courses.length===6&&courses.every(rank)&&uniq(courses);
  const uniqueEntries=new Map();
  for(const e of entries){if(e.race_id!==race.id||!rank(num(e.boat_number)))continue;const n=Number(e.boat_number),old=uniqueEntries.get(n);if(old&&reg(old)&&reg(e)&&reg(old)!==reg(e))return {ok:false,reason:'ENTRY_IDENTITY_CONFLICT'};if(!old||String(e.updated_date||'')>String(old.updated_date||''))uniqueEntries.set(n,e);}
  if(uniqueEntries.size!==6)missing.push('ENTRY_INCOMPLETE');
  const histByReg=new Map();
  for(const h of histories){if(!reg(h)||h.race_date!==race.race_date||String(h.venue_code).padStart(2,'0')!==String(race.venue_code).padStart(2,'0')||Number(h.race_number)!==Number(race.race_number))continue;if(histByReg.has(reg(h)))return {ok:false,reason:'HISTORY_DUPLICATE'};histByReg.set(reg(h),h);}
  const boatResults=[];
  for(let n=1;n<=6;n++){
    const e=uniqueEntries.get(n),h=e?histByReg.get(reg(e)):null,o=officialByBoat.get(n),expected=top.includes(n)?top.indexOf(n)+1:null;
    if(o&&e&&reg(o)&&reg(e)&&reg(o)!==reg(e))return {ok:false,reason:'OFFICIAL_IDENTITY_MISMATCH'};
    const finish=num(o?.finish_order)??num(h?.finish_order);
    if(finish!=null&&expected!=null&&finish!==expected)return {ok:false,reason:'FINISH_CONFLICT'};
    const rawMethod=o?.winning_method||h?.winning_method;
    boatResults.push({boat_number:n,registration_number:reg(e)||reg(o)||null,finish:expected??(rank(finish)?finish:null),finish_source:expected?'TRIFECTA':rank(finish)?(o?'OFFICIAL_RESULT':'RACER_HISTORY'):'UNKNOWN',win:top[0]===n,top2:top.slice(0,2).includes(n),top3:top.includes(n),winning_method:top[0]===n&&validMethod.has(rawMethod)?rawMethod:null,actual_course:courseVerified?Number(o.course):null,reported_course:rank(num(h?.course))?Number(h.course):null,course_verified:courseVerified,course_source:courseVerified?'OFFICIAL_RESULT':'UNVERIFIED_HISTORY',entry_known:!!e,history_known:!!h});
  }
  if(!complete)missing.push('OFFICIAL_FINISH_DETAILS_INCOMPLETE');
  if(!courseVerified)missing.push('ACTUAL_COURSES_UNVERIFIED');
  const winner=boatResults.find(b=>b.win),winningMethod=[winner?.winning_method,officialResult?.winning_method,result.winning_method].find(m=>validMethod.has(m))||null;
  if(!winningMethod)missing.push('WINNING_METHOD_MISSING');
  const selected=selectResultWeather(weatherRows,race,result,now),wind=selected.row;
  if(!wind)missing.push(selected.reason);
  missing.push('TIDE_NOT_COLLECTED');
  const source={evidence_revision:V8_EVIDENCE_VERSION,result_id:result.id,weather_id:wind?.id||null,official_result_checked:complete,provenance:'OFFICIAL_RESULT_AND_OBSERVED_WEATHER',course_provenance:courseVerified?'OFFICIAL_RESULT':'NOT_VERIFIED',weather_kind:wind?'RESULT_ACTUAL':null,weather_source_page:wind?.source_page||null,weather_source_scope:wind?.source_scope||null,weather_recorded_at:wind?.created_date||null,no_future_data_for_prediction:true,retrospective_evidence:true};
  const record={evidence_key:V8_EVIDENCE_VERSION+':'+race.race_key,race_key:race.race_key,race_id:race.id,race_date:race.race_date,venue_code:String(race.venue_code).padStart(2,'0'),race_number:Number(race.race_number),model:race.is_womens===true||/(女子|レディース|ヴィーナス)/i.test(String(race.series_name||''))?'WOMENS':'OPEN',phase:racePhase(race),result_trifecta:result.result_trifecta,winner_boat:top[0],winner_course:courseVerified?winner.actual_course:null,winner_register:winner.registration_number||undefined,winning_method:winningMethod||undefined,result_finished_at:new Date(resultAt).toISOString(),captured_at:now,weather_observation_id:wind?.id||undefined,weather_quality:wind?.quality||'MISSING',weather_kind:wind?'RESULT_ACTUAL':undefined,weather_observed_at:wind?.observed_at||undefined,weather_source_scope:wind?.source_scope||undefined,wind_icon_code:num(wind?.wind_icon_code)??undefined,wind_dir:normalDir(wind?.wind_dir)||undefined,wind_speed:num(wind?.wind_speed)??undefined,weather:wind?.weather||undefined,wave_height:num(wind?.wave_height)??undefined,boat_results:boatResults,data_quality:missing.some(m=>m!=='TIDE_NOT_COLLECTED')?'PARTIAL':'COMPLETE',missing,source};
  // Repaired evidence appends a new revision; previous observations and BUYs stay immutable.
  record.evidence_key+=':'+evidenceHash({result:result.result_trifecta,method:winningMethod,boats:boatResults,weather:wind?canonicalWeather(wind):null,missing});
  return {ok:true,record};
}
