import {VENUE_WEATHER_REVISION,VENUE_WEATHER_MIN_SAMPLE,normalizeVenueWeatherCondition} from '../../../base44/shared/v8VenueWeather.js';

const METHODS=['ESCAPE','SASHI','MAKURI','MAKURISASHI','NUKI','MEGUMARE'];
const KEYS=[1,2,3,4,5,6].flatMap(course=>METHODS.map(method=>course+'_'+method));
const LABELS=[['inside','1コース1着'],['1_ESCAPE','1コース逃げ'],['3_MAKURI','3コースまくり'],['3_MAKURISASHI','3コースまくり差し'],['4_MAKURI','4コースまくり'],['4_MAKURISASHI','4コースまくり差し']];
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const score=value=>finite(value)&&value>=0&&value<=100;
const count=value=>Number.isInteger(value)&&value>=0&&value<=1080;
const same=(a,b)=>finite(a)&&finite(b)&&Math.abs(a-b)<.002;
const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'));
const time=value=>typeof value==='string'?Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)?value:value+'Z'):NaN;
const clock=new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const formatTime=value=>Number.isFinite(time(value))?clock.format(new Date(time(value))):'時刻未確認';
const REASONS={
 NOT_SAVED:'この保存予想には気象による展開補正の記録がありません。',
 IDENTITY_MISMATCH:'このレースの気象評価記録と一致しません。',
 INVALID_SAVED_WEATHER:'保存された気象評価の件数・時刻・計算結果を確認できません。',
 PROFILE_MISSING_OR_INVALID:'この場の気象条件別の実績をまだ確認できていないため、補正を保留しています。',
 AWAITING_CURRENT_WEATHER:'事前の場別実績を保存し、展示後に取得した風・波との照合を待っています。',
 AWAITING_COMPLETE_EXHIBITION:'展示の進入・ST・タイムが揃うまで、気象による展開補正を保留しています。',
 REPLAY_EXCLUDED:'この予想は事後補完の記録です。当時の気象を使った直前判断としては扱っていません。',
 INSUFFICIENT_SAMPLE:'同じ条件の実績が30走に満たないため、件数を表示し、気象による補正は保留しています。',
 NO_MATCHING_CONDITION:'取得した気象と同じ条件の実績がまだないため、補正を保留しています。',
 PRE_RACE_WEATHER_IDENTITY_UNVERIFIED:'このレースに結びつく締切前の気象記録を確認できていません。',
 PRE_RACE_WEATHER_REJECTED:'気象記録の整合性を確認できないため、補正を保留しています。',
 PRE_RACE_WEATHER_STALE_OR_FUTURE:'予想時点で利用できる新しい気象記録を確認できていません。',
 PRE_RACE_WEATHER_UNAVAILABLE_AS_OF:'予想を保存した時点で取得済みの気象記録を確認できていません。',
 PRE_RACE_SOURCE_WEATHER_STALE_OR_FUTURE:'取得元に表示された気象の時刻を確認できないため、補正を保留しています。',
 RESULT_WEATHER_CANNOT_BE_CURRENT_INPUT:'結果確定後の気象は、そのレースの予想補正には使っていません。',
 WEATHER_OBSERVED_AFTER_DEADLINE:'締切前に取得した気象を確認できないため、補正を保留しています。',
 REFERENCE_RACE_INVALID_OR_FUTURE:'参照元のレースを確認できないため、補正を保留しています。',
 REFERENCE_WEATHER_TIME_UNKNOWN:'参照元レースの気象の時刻が不明なため、補正を保留しています。',
 WIND_SPEED_MISSING_OR_INVALID:'風速が未取得、または値を確認できないため、補正を保留しています。',
 WIND_DIRECTION_MISSING_OR_INVALID:'風向が未取得、または値を確認できないため、補正を保留しています。',
 CONFLICTING_CALM_WIND:'無風の表示と風速が一致しないため、補正を保留しています。',
 WAVE_HEIGHT_INVALID:'波高の値を確認できないため、補正を保留しています。',
};

function savedRates(evidence){
 const n=evidence.sample_size;
 if(!count(n)||n===0)return null;
 const rates=evidence.scenario_rates;
 if(!rates||Object.keys(rates).length!==KEYS.length)return null;
 const validRate=(row,field)=>row&&count(row.count)&&row.count<=n&&row.denominator===n&&finite(row[field])&&Math.abs(row[field]-row.count/n)<1e-9;
 if(!KEYS.every(key=>validRate(rates[key],'observed_rate'))
  ||KEYS.reduce((sum,key)=>sum+rates[key].count,0)!==n
  ||!validRate(evidence.inside,'rate')
  ||METHODS.reduce((sum,method)=>sum+rates['1_'+method].count,0)!==evidence.inside.count)return null;
 const display=n>=VENUE_WEATHER_MIN_SAMPLE;
 return LABELS.map(([key,label])=>{
  const raw=key==='inside'?evidence.inside:rates[key],value=key==='inside'?raw.rate:raw.observed_rate;
  return {key,label,count:raw.count,denominator:n,rate:display?value:null,display_rate:display,
   rate_text:display?(value*100).toFixed(1)+'%':'件数のみ'};
 });
}

function scoreChanges(forecast,evidence){
 const saved=Array.isArray(forecast.comparison?.weather_changes)?forecast.comparison.weather_changes:[];
 const comparison=new Map();
 for(const row of saved){
  if(!row?.scenario_id||comparison.has(row.scenario_id))continue;
  comparison.set(row.scenario_id,row);
 }
 return (Array.isArray(forecast.scenarios)?forecast.scenarios:[]).flatMap(scenario=>{
  const detail=scenario?.weather_evidence;
  if(!detail||!score(detail.score_before)||!score(detail.score_after)||!finite(detail.score_adjustment)
   ||Math.abs(detail.score_adjustment)>10||!same(detail.score_after-detail.score_before,detail.score_adjustment)
   ||!same(scenario.score,detail.score_after)||detail.probability_calibrated!==false
   ||(detail.profile_content_hash||null)!==(evidence.profile_content_hash||null))return [];
  if(detail.score_adjustment!==0&&(evidence.status!=='READY'||evidence.sample_size<VENUE_WEATHER_MIN_SAMPLE))return [];
  const change=comparison.get(scenario.key);
  const matches=change&&same(change.score_before_weather,detail.score_before)
   &&same(change.weather_adjustment,detail.score_adjustment)&&same(change.final_score,detail.score_after);
  return [{key:scenario.key,label:typeof scenario.label==='string'?scenario.label:scenario.key,
   baseline_score:matches&&score(change.baseline_score)?change.baseline_score:null,
   score_before_weather:detail.score_before,weather_adjustment:detail.score_adjustment,final_score:detail.score_after,
   applied:detail.score_adjustment!==0}];
 }).slice(0,6);
}

export function weatherScoreText(value,{signed=false}={}){
 if(!finite(value))return '—';
 const text=Math.abs(value-Math.round(value))<.001?String(Math.round(value)):value.toFixed(1);
 return (signed&&value>0?'+':'')+text;
}

export function weatherEvidenceView(forecast,race=forecast){
 const empty=reason=>({available:false,reason,reason_text:REASONS[reason]||REASONS.INVALID_SAVED_WEATHER,
  used:false,weather:null,rows:[],changes:[],sample_size:null,period:null,badge:reason==='NOT_SAVED'?'当時の記録なし':'確認待ち'});
 const e=forecast?.weather_evidence;
 if(!e)return empty('NOT_SAVED');
 const targetRaceId=race?.race_id||race?.id;
 if((targetRaceId&&forecast.race_id&&targetRaceId!==forecast.race_id)
  ||(race?.race_key&&forecast.race_key&&race.race_key!==forecast.race_key)
  ||(race?.race_date&&forecast.race_date!==race.race_date)
  ||(race?.venue_code&&String(forecast.venue_code).padStart(2,'0')!==String(race.venue_code).padStart(2,'0'))
  ||(e.target_race_date&&e.target_race_date!==forecast.race_date)
  ||(e.venue_code&&String(e.venue_code).padStart(2,'0')!==String(forecast.venue_code).padStart(2,'0')))return empty('IDENTITY_MISMATCH');
 if(e.revision!==VENUE_WEATHER_REVISION||e.probability_calibrated!==false||e.rate_basis!=='HISTORICAL_OBSERVED_FREQUENCY')return empty('INVALID_SAVED_WEATHER');
 const generated=time(forecast.generated_at),deadline=time(forecast.deadline);
 let weather=null;
 if(e.weather_status==='READY'){
  const w=e.current_weather,observed=time(w?.observed_at),displayed=w?.source_display_time?time(w.source_display_time):null;
  if(!w||!Number.isFinite(generated)||!Number.isFinite(observed)||observed>generated||generated-observed>3600000
   ||(Number.isFinite(deadline)&&observed>=deadline)||!finite(w.wind_speed)||w.wind_speed<0||w.wind_speed>100
   ||(w.wave_height!=null&&(!finite(w.wave_height)||w.wave_height<0||w.wave_height>1000))
   ||(displayed!=null&&(!Number.isFinite(displayed)||displayed>observed||generated-displayed>3600000))
   ||(w.reference_scope==='RECENT_RACE_REFERENCE'&&displayed==null))return empty('INVALID_SAVED_WEATHER');
  const condition=normalizeVenueWeatherCondition(w);
  if(!condition.ok||['direction_key','wind_speed_band','wave_height_band'].some(key=>condition[key]!==e.condition?.[key]))return empty('INVALID_SAVED_WEATHER');
  weather={direction:typeof e.condition?.direction_label==='string'?e.condition.direction_label:'風向未確認',
   wind_speed:w.wind_speed,wave_height:w.wave_height??null,observed_label:formatTime(w.observed_at),
   source_display_label:w.source_display_time?formatTime(w.source_display_time):null,
   reference_scope:w.reference_scope,reference_race_number:w.reference_race_number,
   direction_is_code:e.condition?.direction_basis==='OFFICIAL_ICON'};
 }
 const hasHistory=['READY','INSUFFICIENT_SAMPLE'].includes(e.status),rows=hasHistory?savedRates(e):null;
 if(hasHistory&&(!rows||!weather||!date(e.period_start)||!date(e.period_end)||e.period_start>e.period_end
  ||e.period_end>=forecast.race_date||!Number.isFinite(time(e.profile_as_of))||time(e.profile_as_of)>generated
  ||e.min_group_sample!==VENUE_WEATHER_MIN_SAMPLE||(e.status==='READY'&&e.sample_size<VENUE_WEATHER_MIN_SAMPLE)
  ||(e.status==='INSUFFICIENT_SAMPLE'&&e.sample_size>=VENUE_WEATHER_MIN_SAMPLE)))return empty('INVALID_SAVED_WEATHER');
 const changes=scoreChanges(forecast,e),used=!!rows&&e.status==='READY'&&changes.some(row=>row.applied);
 const ready=e.status==='READY';
 const reason=ready?used?'同じ気象条件の実績と場全体の実績の差を、展開評価に反映しました。':'同じ気象条件を照合しました。表示中の展開評価に気象による加減点はありません。'
  :forecast.stage==='DAY_BEFORE'?'前日の保存予想には当日の観測気象を使っていません。直前に取得した風・波を、展示と合わせて照合します。'
  :REASONS[e.status]||REASONS[e.weather_status]||'この予想時点で気象補正の条件を確認できていません。';
 const backoff=e.backoff_reason==='EXACT_WAVE_SAMPLE_INSUFFICIENT'?'波高まで同じ条件では件数が少ないため、風向・風速が同じ実績を使っています。'
  :e.backoff_reason==='CURRENT_WAVE_UNKNOWN'?'今回の波高が未取得のため、風向・風速が同じ実績を使っています。':null;
 return {available:true,reason:e.status,reason_text:reason,used,weather,rows:rows||[],changes,
  sample_size:count(e.sample_size)?e.sample_size:null,min_sample:VENUE_WEATHER_MIN_SAMPLE,
  period:date(e.period_start)&&date(e.period_end)?e.period_start.replaceAll('-','/')+'〜'+e.period_end.replaceAll('-','/'):null,
  badge:ready?used?'評価に反映':'同条件を照合':e.status==='INSUFFICIENT_SAMPLE'?'件数不足・補正保留':'補正待ち',
  backoff,selected_level:e.selected_level,reference_note:weather?.reference_scope==='RECENT_RACE_REFERENCE'
   ?`同じ場の${weather.reference_race_number?weather.reference_race_number+'R':'直近レース'}の気象を参考にしています。補正の強さを抑えています。`:null,
  history_note:e.history_changed===true?'事前保存後に、気象別の過去実績を追加しています。資料の追加を、展示・当日の気象による変化と分けて記録しています。'
   :e.newer_profile_available===true?'新しい過去実績もありますが、事前との比較には事前保存と同じ資料を使っています。':null,
  model_changed:forecast.comparison?.model_revision_changed===true,is_final:forecast.stage==='FINAL'};
}
