import {resolveRacerIdentity} from '../../lib/racerLink.js';

const text=value=>String(value??'').normalize('NFKC').trim();
const numeric=value=>value==null||text(value)===''||typeof value==='boolean'?null:Number.isFinite(Number(value))?Number(value):null;
const bounded=(value,min,max)=>{const n=numeric(value);return n!=null&&n>=min&&n<=max?n:null;};
const registration=row=>text(row?.registration_number||row?.register_number);
const absent=row=>row?.active===false||row?.is_absent===true||row?.is_scratched===true;
const stamp=row=>Date.parse(row?.updated_date||row?.created_date||'')||0;

export function isQualifyingRace(race={}){
  const labels=[race.prediction_logic_mode,race.race_phase,race.program_role,race.race_type,race.race_name].map(text);
  if(labels.some(value=>/準優|優勝|準決勝|決勝|順位決定|一般戦|選抜|^(?:SEMI_?FINAL|FINAL|CONSOLATION|GENERAL)$/i.test(value)))return false;
  return labels.some(value=>/予選|^QUALIFYING$/i.test(value));
}

export function parseMeetFinishes(value){
  const raw=Array.isArray(value)?value.map(text).join('-'):text(value);
  if(!raw||/^[-—–]+$/.test(raw))return [];
  const tokens=raw.toUpperCase().split(/[-,、/\s]+/).filter(Boolean);
  return tokens.every(token=>/^(?:[1-6]|F|L\d?|K\d?|S\d?|転|落|欠|失|妨|不|エ)$/.test(token))?tokens:[];
}

function forecastForRace(race,forecast){
  if(!forecast||forecast.record_mode==='REPLAY')return [];
  if(race.id&&forecast.race_id&&race.id!==forecast.race_id)return [];
  if(race.race_key&&forecast.race_key&&race.race_key!==forecast.race_key)return [];
  return (race.id&&race.id===forecast.race_id||race.race_key&&race.race_key===forecast.race_key)
    &&Array.isArray(forecast.boats)?forecast.boats:[];
}

function currentEntry(race,entries,boat){
  const rows=entries.filter(e=>Number(e?.boat_number)===boat&&(!race.id||!e.race_id||e.race_id===race.id)
    &&(!race.race_key||!e.race_key||e.race_key===race.race_key));
  const identities=new Set(rows.map(registration).filter(Boolean));
  if(identities.size>1)return {entry:null,conflict:true};
  return {entry:[...rows].sort((a,b)=>stamp(b)-stamp(a))[0]||null,conflict:false};
}

function meetRow(race,entries,saved,boat){
  const {entry,conflict}=currentEntry(race,entries,boat),snapshot=saved.find(b=>Number(b.boat_number)===boat);
  const sameRacer=!!registration(entry)&&registration(entry)===registration(snapshot);
  const identity=entry||(!conflict?snapshot:null),n=boat;
  const scratch=absent(entry)||((sameRacer||!entry&&!conflict)&&absent(snapshot))||(race.scratched_boats||[]).some(b=>Number(b)===boat);
  const finishes=parseMeetFinishes(entry?.section_finishes??entry?.finish_history),normal=finishes.filter(f=>/^[1-6]$/.test(f)).map(Number);
  const top3=normal.filter(f=>f<=3).length,wins=normal.filter(f=>f===1).length;
  const rank=bounded(entry?.qualifying_rank??entry?.series_rank,1,200),rate=numeric(entry?.qualifying_point_rate??entry?.point_rate);
  const officialRank=Number.isInteger(rank)?rank:null,points=bounded(entry?.section_points,0,10);
  const meet=sameRacer?snapshot?.meet_form:null,motor=numeric(entry?.motor_number);
  const forecastRuns=meet&&registration(meet)===registration(entry)&&motor>0&&motor===numeric(meet.motor_number)
    &&Number.isInteger(meet.runs)&&meet.runs>0?meet.runs:null;
  const strong=normal.length>=3&&normal.length===finishes.length&&top3/normal.length>=2/3;
  const attention=!scratch&&!conflict?(officialRank!=null&&officialRank<=6?'予選上位':strong?'今節好調':null):null;
  const reason=attention==='予選上位'?`予選順位 ${officialRank}位`:attention?`${finishes.length}走中${top3}走が3着以内${wins?`・${wins}勝`:''}`:null;
  // リンクに使う登録番号は出走表と保存予想の実フィールドだけで決める(重複艇の矛盾は空)。
  const who=conflict?{registration:''}:resolveRacerIdentity({entry,snapshot});
  return {n,name:identity?.player_name||identity?.racer_name||'出走選手未取得',registration:who.registration,scratch,finishes,rank:officialRank,rate,points,
    forecastRuns,attention,reason,top3,wins,mean:normal.length?normal.reduce((a,b)=>a+b,0)/normal.length:Infinity,
    emptyLabel:conflict?'選手情報が一致しません':Number(race.series_day)===1?'初日・成績待ち':'今節成績待ち'};
}

export function buildQualifyingMeetView(race={},entries=[],forecast=null){
  if(!isQualifyingRace(race))return null;
  entries=Array.isArray(entries)?entries:[];
  const saved=forecastForRace(race,forecast),rows=[1,2,3,4,5,6].map(n=>meetRow(race,entries,saved,n));
  const picks=rows.filter(row=>row.attention).sort((a,b)=>(a.rank??Infinity)-(b.rank??Infinity)
    ||b.top3/b.finishes.length-a.top3/a.finishes.length||a.mean-b.mean||b.wins-a.wins||a.n-b.n).slice(0,2);
  const highlighted=new Set(picks.map(row=>row.n));
  return {rows:rows.map(row=>({...row,attention:highlighted.has(row.n)?row.attention:null,reason:highlighted.has(row.n)?row.reason:null})),
    highlights:picks,hasOfficial:rows.some(row=>row.rank!=null||row.rate!=null),hasPoints:rows.some(row=>row.points!=null)};
}