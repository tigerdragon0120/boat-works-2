import {buildVenueWeatherProfile,venueWeatherRates} from '../../../base44/shared/v8VenueWeather.js';

export const VENUE_NAMES={'01':'桐生','02':'戸田','03':'江戸川','04':'平和島','05':'多摩川','06':'浜名湖','07':'蒲郡','08':'常滑','09':'津','10':'三国','11':'びわこ','12':'住之江','13':'尼崎','14':'鳴門','15':'丸亀','16':'児島','17':'宮島','18':'徳山','19':'下関','20':'若松','21':'芦屋','22':'福岡','23':'唐津','24':'大村'};
export const PATTERN_METHODS=[['ESCAPE','逃げ'],['SASHI','差し'],['MAKURI','まくり'],['MAKURISASHI','まくり差し'],['NUKI','抜き'],['MEGUMARE','恵まれ']];
const ms=value=>typeof value==='string'?Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)?value:value+'Z'):NaN;
const lane=value=>Number.isInteger(value)&&value>=1&&value<=6;
const dateLabel=value=>value?.replaceAll('-','/');
const nextDay=value=>new Date(Date.parse(value+'T00:00:00Z')+86400000).toISOString().slice(0,10);
const stamp=row=>Math.max(ms(row?.captured_at)||0,ms(row?.created_date)||0);
const identity=row=>row?.race_key===`${row.race_date}_${String(row.venue_code).padStart(2,'0')}_${String(row.race_number).padStart(2,'0')}`;

function playerRows(records,asOf){
 const byRace=new Map(),at=ms(asOf);
 for(const row of records){
  if(!identity(row)||!row.race_id||!row.source?.result_id||!/^[1-6]-[1-6]-[1-6]$/.test(row.result_trifecta||'')
    ||new Set(row.result_trifecta.split('-')).size!==3
    ||!['created_date','captured_at','result_finished_at'].every(key=>Number.isFinite(ms(row[key]))&&ms(row[key])<=at)
    ||ms(row.result_finished_at)>ms(row.captured_at)
    ||['REFUND','CANCELLED','CONFLICT','REJECTED'].includes(row.data_quality)
    ||(row.missing||[]).some(reason=>/REFUND|RESULT_CONFLICT|FALSE_START/.test(reason)))continue;
  const group=byRace.get(row.race_key)||[];group.push(row);byRace.set(row.race_key,group);
 }
 return [...byRace.values()].filter(group=>new Set(group.map(row=>row.result_trifecta)).size===1)
  .map(group=>[...group].sort((a,b)=>stamp(b)-stamp(a)||String(b.id).localeCompare(String(a.id)))[0]);
}

function playerStats(records,asOf,basis){
 const stats=new Map();
 for(const row of playerRows(records,asOf)){
  const boats=Array.isArray(row.boat_results)?row.boat_results:[],seen=new Set();
  // Duplicate boat slots are ambiguous and cannot count as two appearances.
  if(boats.some(boat=>!lane(boat.boat_number)||seen.has(boat.boat_number)||!seen.add(boat.boat_number)))continue;
  const top=row.result_trifecta.split('-').map(Number);
  for(const boat of boats){
   if(!boat.registration_number||(!boat.entry_known&&!boat.course_verified))continue;
   const position=basis==='BOAT'?boat.boat_number:boat.course_verified===true?boat.actual_course:null;
   if(!lane(position))continue;
   const registration=String(boat.registration_number),key=registration+'-'+position;
   const out=stats.get(key)||{key,registration,lane:position,n:0,w:0,two:0,three:0};
   out.n++;if(top[0]===boat.boat_number)out.w++;
   if(top.slice(0,2).includes(boat.boat_number))out.two++;
   if(top.includes(boat.boat_number))out.three++;
   stats.set(key,out);
  }
 }
 return [...stats.values()].sort((a,b)=>b.n-a.n||a.key.localeCompare(b.key)).slice(0,30);
}

export function patternRateText(rate,displayRates){
 if(!rate||!Number.isFinite(rate.rate)||!Number.isInteger(rate.denominator)||rate.denominator<=0)return '—';
 return displayRates?(100*rate.rate).toFixed(1)+'%':'件数のみ';
}

// Every method keeps the same all-race denominator. Summing these mutually
// exclusive outcomes gives a course win frequency, not a boat-number rate.
export function patternCourseRate(rates,course){
 const position=Number(course),n=rates?.sample_size;
 if(!lane(position)||!Number.isInteger(n)||n<=0)return null;
 const methods=PATTERN_METHODS.map(([key])=>rates.scenarios?.[`${position}_${key}`]);
 if(methods.some(row=>!row||!Number.isInteger(row.count)||row.count<0||row.denominator!==n))return null;
 const count=methods.reduce((sum,row)=>sum+row.count,0);
 return count<=n?{count,denominator:n,rate:count/n}:null;
}

export function patternMetrics(rates,selectedCourse='ALL'){
 const course=Number(selectedCourse);
 if(!lane(course))return [1,2,3,4,5,6].map(position=>({
  key:`${position}_WIN`,label:`${position}コース1着`,course:position,method:null,rate:patternCourseRate(rates,position)
 }));
 return PATTERN_METHODS.map(([method,label])=>({key:`${course}_${method}`,label:`${course}コース${label}`,
  course,method,rate:rates?.scenarios?.[`${course}_${method}`]||null}));
}

export function buildPatternLabView(records,{venue='ALL',model='ALL',periodStart,periodEnd,asOf,detail='WIND_WAVE',playerBasis='COURSE'}={}){
 const selected=(Array.isArray(records)?records:[]).filter(row=>row&&row.race_date>=periodStart&&row.race_date<=periodEnd
  &&(venue==='ALL'||String(row.venue_code).padStart(2,'0')===venue)&&(model==='ALL'||row.model===model));
 const codes=venue==='ALL'?[...new Set(selected.map(row=>String(row.venue_code).padStart(2,'0')).filter(code=>VENUE_NAMES[code]))]:[venue];
 const profileDate=nextDay(periodEnd),profiles=codes.map(code=>buildVenueWeatherProfile({
  records:selected.filter(row=>String(row.venue_code).padStart(2,'0')===code),venueCode:code,raceDate:profileDate,asOf
 })).filter(Boolean);
 const totals={race_count:0,confirmed_result_count:0,weather_result_count:0,eligible_count:0,
  missing_weather_count:0,missing_course_count:0,missing_method_count:0,conflict_count:0};
 let missingWave=0,invalidIdentity=0;
 const patterns=[];
 for(const profile of profiles){
  for(const key of Object.keys(totals))totals[key]+=profile.diagnostics?.[key]||0;
  invalidIdentity+=profile.exclusions?.INVALID_RACE_IDENTITY||0;
  missingWave+=(profile.source_refs||[]).filter(ref=>ref.condition&&ref.condition.wave_height_band==null).length;
  for(const group of profile.groups||[]){
   if(group.level!==detail)continue;
   const rates=venueWeatherRates(group);if(!rates)continue;
   const condition=group.condition;
   const components=[VENUE_NAMES[profile.venue_code],condition.direction_label,'風速 '+condition.wind_speed_label,
    ...(detail==='WIND_WAVE'?['波高 '+condition.wave_height_label]:[])];
   patterns.push({key:profile.venue_code+'|'+group.key,venueCode:profile.venue_code,label:components.join(' / '),
    sampleSize:group.sample_size,rates,condition,
    periodLabel:`対象 ${dateLabel(periodStart)}〜${dateLabel(periodEnd)}`,
    directionNote:condition.direction_basis==='OFFICIAL_ICON'?'この風向は公式コードで区分しています。向かい風・追い風への変換は未確認です。':null});
  }
 }
 patterns.sort((a,b)=>b.sampleSize-a.sampleSize||a.key.localeCompare(b.key));
 const missing=[
  {key:'WEATHER',label:'当該レースの風向・風速が未取得／未照合',count:totals.missing_weather_count},
  {key:'COURSE',label:'実進入コースの確認待ち',count:totals.missing_course_count},
  {key:'METHOD',label:'決まり手の確認待ち',count:totals.missing_method_count},
  {key:'WAVE',label:'波高未取得（風の集計は利用可）',count:missingWave},
  {key:'CONFLICT',label:'結果・記録の不一致',count:totals.conflict_count},
  {key:'RESULT',label:'確定結果・保存時刻の確認待ち',count:Math.max(0,totals.race_count-totals.confirmed_result_count-totals.conflict_count)},
  {key:'IDENTITY',label:'レース識別の確認待ち',count:invalidIdentity},
 ].filter(row=>row.count>0);
 const emptyMessage=totals.race_count===0?'この期間・条件の保存記録はまだありません。'
  :totals.weather_result_count===0?'結果の記録はありますが、そのレースの風向・風速との照合がまだできていません。上の不足件数を確認し、欠損の補完を実行できます。'
  :totals.eligible_count===0?'気象と結果は照合できています。展開別の割合を計算するには、実進入コースと決まり手の確認が必要です。'
  :detail==='WIND_WAVE'?'波高まで確認できる条件はまだありません。「風向・風速」に切り替えると、取得済みの風による実績を確認できます。'
  :'選択した条件で集計できる記録がまだありません。';
 return {raceCount:totals.race_count,confirmedCount:totals.confirmed_result_count,weatherCount:totals.weather_result_count,
  eligibleCount:totals.eligible_count,missing,patterns:patterns.slice(0,30),hiddenPatternCount:Math.max(0,patterns.length-30),
  players:playerStats(selected,asOf,playerBasis),emptyMessage};
}

export function patternRepairMessage(result){
 if(!result||typeof result.ok!=='boolean'||result.error)throw new Error(result?.error||'欠損の補完結果を確認できませんでした。');
 const fields=['created','weather_saved','pending'];
 if(!fields.every(key=>Number.isInteger(result[key])&&result[key]>=0)||!Array.isArray(result.errors)
  ||!result.errors.every(error=>error&&typeof error==='object'&&typeof error.reason==='string'&&error.reason.trim()))
  throw new Error('欠損の補完件数を確認できませんでした。');
 const errorCount=result.errors.length;
 // The collector returns saved counts with ok:false for a partially failed batch.
 // Preserve those confirmed saves and refresh the table, while reporting failures.
 if(result.ok!==(errorCount===0))throw new Error('欠損の補完結果を確認できませんでした。');
 if(result.skipped_reason){
  if(result.skipped_reason==='locked'&&result.ok)return '別の収集処理が進行中です。完了後に「データ更新」で保存状況を確認できます。';
  throw new Error('欠損の補完結果を確認できませんでした。');
 }
 return `直近7日の補完処理：新しい実績 ${result.created}件、気象 ${result.weather_saved}件を保存。残り ${result.pending}件。`
  +(errorCount?` 処理エラー ${errorCount}件は次回以降に再確認します。`:'')
  +(result.pending?' 残りは次の収集処理で順次補完します。':'');
}
