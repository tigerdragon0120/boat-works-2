const text=value=>typeof value==='string'?value.normalize('NFKC').trim():'';
const validDate=value=>/^\d{4}-\d{2}-\d{2}$/.test(text(value));
const venue=value=>/^\d{1,2}$/.test(String(value??''))?String(value).padStart(2,'0'):null;
const positiveDay=value=>value!==null&&value!==''&&typeof value!=='boolean'&&Number.isInteger(Number(value))&&Number(value)>0&&Number(value)<=31?Number(value):null;
const finalFlag=value=>typeof value==='boolean'?value:null;

export function normalizeMeetGrade(value){
  const label=text(value).toUpperCase().replace(/[\s-]/g,'');
  const aliases={SG:'SG',PG1:'PG1',PGI:'PG1',PREMIUMG1:'PG1',プレミアムG1:'PG1',G1:'G1',GI:'G1',G2:'G2',GII:'G2',G3:'G3',GIII:'G3',GENERAL:'一般',一般:'一般',一般戦:'一般'};
  return aliases[label]||null;
}

function officialField(row,field){
  const source=row.series_metadata_source;
  return source?.provider==='BOATRACE_OFFICIAL'&&source.race_date===row.race_date&&venue(row.venue_code)!=null
    &&venue(source.venue_code)===venue(row.venue_code)&&Array.isArray(source.verified_fields)&&source.verified_fields.includes(field);
}

function resolvedField(rows,field,normalize){
  const values=rows.map(row=>({value:normalize(row[field]),official:officialField(row,field)})).filter(row=>row.value!=null);
  const confirmed=values.filter(row=>row.official),candidates=confirmed.length?confirmed:values;
  const unique=[...new Set(candidates.map(row=>row.value))];
  return {value:unique.length===1?unique[0]:null,conflict:unique.length>1,official:confirmed.length>0};
}

function latestTodayRows(input,date){
  if(!validDate(date))return [];
  const slots=new Map();
  for(const row of Array.isArray(input)?input:[]){
    const number=Number(row?.race_number);
    if(row?.race_date!==date||!Number.isInteger(number)||number<1||number>12)continue;
    const at=Date.parse(row.updated_date||row.created_date||'')||0,previous=slots.get(number);
    if(!previous||at>previous.at)slots.set(number,{at,rows:[row]});
    else if(at===previous.at)previous.rows.push(row);
  }
  return [...slots.values()].flatMap(slot=>slot.rows);
}

function phase(row){
  const label=text(row.race_name)||text(row.race_type)||text(row.race_phase);
  if(/準優勝戦/.test(label))return '準優勝戦';
  if(/優勝戦/.test(label))return '優勝戦';
  return null;
}

export function formatMeetRaceNumbers(numbers){
  const sorted=[...new Set(numbers)].filter(n=>Number.isInteger(n)&&n>=1&&n<=12).sort((a,b)=>a-b),groups=[];
  for(let i=0;i<sorted.length;i++){
    const start=sorted[i];let end=start;
    while(sorted[i+1]===end+1)end=sorted[++i];
    groups.push(start===end?String(start):`${start}–${end}`);
  }
  return groups.length?groups.join('・')+'R':'';
}

function todayPhases(rows){
  const rounds=new Map();
  for(const row of rows){
    const n=Number(row.race_number),kinds=rounds.get(n)||new Set();
    kinds.add(phase(row));rounds.set(n,kinds);
  }
  return ['準優勝戦','優勝戦'].map(label=>({label,numbers:[...rounds.entries()].filter(([,kinds])=>kinds.size===1&&kinds.has(label)).map(([n])=>n)}))
    .filter(item=>item.numbers.length).map(item=>({...item,races:formatMeetRaceNumbers(item.numbers)}));
}

export function describeVenueMeet(input,{date}={}){
  const rows=latestTodayRows(input,date),grade=resolvedField(rows,'grade',normalizeMeetGrade);
  const day=resolvedField(rows,'series_day',positiveDay),total=resolvedField(rows,'series_total_days',positiveDay);
  const final=resolvedField(rows,'is_final_day',finalFlag);
  const invalidRange=day.value!=null&&total.value!=null&&day.value>total.value;
  const inferredFinal=!invalidRange&&day.value!=null&&total.value!=null?day.value===total.value:null;
  const inferredOfficial=day.official&&total.official;
  const disagreement=final.value!=null&&inferredFinal!=null&&final.value!==inferredFinal;
  const finalConflict=final.conflict||disagreement&&final.official===inferredOfficial;
  const resolvedFinal=disagreement?(final.official&&!inferredOfficial?final.value:inferredOfficial&&!final.official?inferredFinal:null):final.value??inferredFinal;
  // A verified final-day flag cannot make unverified, contradictory day counts true.
  const hideDays=invalidRange||disagreement&&final.official;
  const parts=hideDays?[]:[total.value!=null&&`${total.value}日間`,day.value!=null&&`${day.value}日目`].filter(Boolean);
  const isFinalDay=!invalidRange&&!finalConflict&&resolvedFinal===true;
  return {grade:grade.value,gradeLabel:grade.value||(grade.conflict?'グレード確認中':'グレード未取得'),
    scheduleLabel:parts.join('・')||(hideDays||day.conflict||total.conflict?'日程確認中':'日程未取得'),
    isFinalDay,phases:todayPhases(rows),conflicts:{grade:grade.conflict,day:day.conflict,total:total.conflict,final:finalConflict||invalidRange}};
}
