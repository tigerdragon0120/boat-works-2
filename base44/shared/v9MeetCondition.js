// 節間コンディション評価(純粋関数)。
// 環境値の解決は v9Environment.js に集約し、ここでは評価だけを行う。
import {resolveEnvironment,parseRaceTime,buildEnvironmentDimensions} from './v9Environment.js';
export {windBand,waveBand,tempBand} from './v9Environment.js';
export const readEnvironment=(race,result)=>resolveEnvironment({race,result});
// 同一開催(場×開催開始日)の実走データだけを使い、環境条件を考慮した
// 「補正あり」「補正なし」の2種類の評価と、両者の有効性比較を作る。
export const MEET_CONDITION_REVISION='V9_MEET_CONDITION_1';
// 少数データでの過剰補正を防ぐため、環境補正は帯の母数がこれ以上のときだけ行う。
export const ENV_MIN_SAMPLES=8;
export const MAX_ENV_ADJUST=0.75;
export const MIN_SCORED_RACES=2;
// 本番反映の判断は「レース数が20件に達したか」では行わない。十分な独立検証と
// 複数日の観測、補正なしに対する明確な改善をすべて満たしたときだけ有効化する。
export const VALIDATION_MIN_RACES=40;
export const VALIDATION_MIN_DAYS=3;
export const VALIDATION_MIN_IMPROVEMENT=0.02;

const num=value=>value==null||value===''?null:(Number.isFinite(Number(value))?Number(value):null);
const round=(value,digits=2)=>value==null||!Number.isFinite(value)?null:Math.round(value*10**digits)/10**digits;
const mean=rows=>rows.length?rows.reduce((total,value)=>total+value,0)/rows.length:null;
const sd=rows=>{
  if(rows.length<2)return null;
  const avg=mean(rows);
  return Math.sqrt(rows.reduce((total,value)=>total+(value-avg)**2,0)/(rows.length-1));
};
const pearson=(a,b)=>{
  if(a.length<3||a.length!==b.length)return null;
  const ma=mean(a),mb=mean(b),da=a.map(v=>v-ma),db=b.map(v=>v-mb);
  const den=Math.sqrt(da.reduce((s,v)=>s+v*v,0)*db.reduce((s,v)=>s+v*v,0));
  return den?da.reduce((s,v,i)=>s+v*db[i],0)/den:null;
};
const pad=value=>String(value??'').padStart(2,'0');
const seriesKey=race=>String(race?.series_start_date||race?.race_date||'');





// 同一開催の「コース別期待着順」を、自分自身を除いた平均で求める(自己参照を避ける)。
function courseLists(observations){
  const groups=new Map();
  for(const row of observations){
    if(row.course==null)continue;
    const list=groups.get(row.course)||[];
    list.push(row.finish);
    groups.set(row.course,list);
  }
  return groups;
}

function evaluateMeetConditionValue(observations,{days=0}={}){
  const raceNumbers=[...new Set(observations.map(row=>row.race_number))].sort((a,b)=>a-b);
  const adjustedCorr=[],rawCorr=[],adjustedTop3=[],rawTop3=[];
  for(const raceNumber of raceNumbers){
    const cross=observations.filter(row=>row.race_number===raceNumber&&row.registration_number);
    if(cross.length<4)continue;
    const prior=observations.filter(row=>row.race_number<raceNumber&&row.registration_number);
    const scored=[];
    for(const row of cross){
      const own=prior.filter(item=>item.registration_number===row.registration_number);
      if(own.length<MIN_SCORED_RACES)continue;
      scored.push({
        finish:row.finish,
        raw:mean(own.map(item=>item.delta)),
        adjusted:mean(own.map(item=>item.adjusted_delta??item.delta)),
      });
    }
    if(scored.length<4)continue;
    const actual=scored.map(item=>item.finish);
    const adjustedValue=pearson(scored.map(item=>item.adjusted),actual);
    const rawValue=pearson(scored.map(item=>item.raw),actual);
    if(adjustedValue!=null)adjustedCorr.push(adjustedValue);
    if(rawValue!=null)rawCorr.push(rawValue);
    adjustedTop3.push(scored.reduce((a,b)=>b.adjusted<a.adjusted?b:a).finish<=3?1:0);
    rawTop3.push(scored.reduce((a,b)=>b.raw<a.raw?b:a).finish<=3?1:0);
  }
  const adjusted={races:adjustedCorr.length,correlation:round(mean(adjustedCorr),4),
    top3_rate:round(mean(adjustedTop3)==null?null:mean(adjustedTop3)*100,1)};
  const raw={races:rawCorr.length,correlation:round(mean(rawCorr),4),
    top3_rate:round(mean(rawTop3)==null?null:mean(rawTop3)*100,1)};
  const improvement=adjusted.correlation==null||raw.correlation==null?null:round(adjusted.correlation-raw.correlation,4);
  // 相関と3着内率の両方が改善し、改善幅が下限を超えたときだけ有効と判定する。
  const top3Better=(adjusted.top3_rate??0)>(raw.top3_rate??0);
  const verdict=adjusted.races<VALIDATION_MIN_RACES||days<VALIDATION_MIN_DAYS?'INSUFFICIENT_SAMPLE'
    :improvement==null?'INSUFFICIENT_SAMPLE'
    :improvement>=VALIDATION_MIN_IMPROVEMENT&&top3Better&&adjusted.correlation>0.1?'VALIDATED':'REJECTED';
  return {races_evaluated:adjusted.races,days,adjusted,raw,improvement,top3_better:top3Better,verdict,
    min_races:VALIDATION_MIN_RACES,min_days:VALIDATION_MIN_DAYS,min_improvement:VALIDATION_MIN_IMPROVEMENT};
}

// 1場・1開催ぶんの評価。場や開催が混ざるとコース別期待成績が意味を失うため、
// 必ずこの単位で計算する。
function buildVenueProfiles({venueCode,venueName,venueRaces,resultByRace,entryByBoat,observationsByRace,asOfMs,revision,raceDate}){
  const observations=[],usedResults=[],environment={bands:new Set(),comparable:0};
  for(const race of [...venueRaces].sort((a,b)=>Number(a.race_number)-Number(b.race_number))){
    const result=resultByRace.get(race.id);
    if(!result)continue;
    if(result.is_finished!==true&&result.result_status!=='RESULT_FINAL')continue;
    const finishedAt=Date.parse(result.finished_at||result.details_fetched_at||result.updated_date||'');
    // 結果が確定していない/この評価時点より後に確定したレースは使わない。
    if(!Number.isFinite(finishedAt)||finishedAt>asOfMs)continue;
    const boats=Array.isArray(result.boats)?result.boats:[];
    if(boats.length<4)continue;
    // 結果→競技情報→気象観測の順に実測値を採用(取得できない値は未取得)。
    const env=resolveEnvironment({race,result,observations:observationsByRace.get(race.id)||[],asOfMs});
    usedResults.push({race_id:race.id,race_date:race.race_date,race_number:Number(race.race_number),
      finished_at:new Date(finishedAt).toISOString()});
    if(env.comparable)environment.comparable++;
    if(env.wind_band||env.wave_band)environment.bands.add([env.wind_band,env.wave_band].join('|'));
    for(const boat of boats){
      const finish=num(boat.finish_order);
      const boatNumber=num(boat.boat_number);
      if(finish==null||finish<1||boatNumber==null)continue;
      const entry=entryByBoat.get(race.id+':'+boatNumber)||null;
      const registration=String(entry?.registration_number??entry?.register_number??'').trim();
      observations.push({
        venue_code:venueCode,race_date:race.race_date,series_start_date:race.series_start_date||race.race_date,
        race_number:Number(race.race_number),boat_number:boatNumber,finish,
        race_time_ms:parseRaceTime(boat.race_time),
        course:num(boat.course)??num(entry?.entry_course),
        st:num(boat.st),
        exhibition_time:num(entry?.exhibition_time),
        exhibition_st:num(entry?.exhibition_st),
        registration_number:registration||null,
        racer_name:entry?.racer_name||entry?.player_name||boat.racer_name||null,
        motor_number:num(entry?.motor_number),
        qualifying:entry?{
          rank:num(entry.qualifying_rank),point_rate:num(entry.qualifying_point_rate),
          pressure:num(entry.qualifying_scenario_score),must_win:entry.qualifying_must_win===true,
          safe_even_6th:entry.qualifying_safe_even_6th===true,
        }:null,
        env,
      });
    }
  }
  // 1) コース別期待着順(自分を除く平均) 2) 環境帯ごとの偏り(自分を除く平均)
  const groups=courseLists(observations);
  for(const row of observations){
    const list=row.course==null?null:groups.get(row.course);
    row.course_expected=list&&list.length>=3?round((list.reduce((a,b)=>a+b,0)-row.finish)/(list.length-1),3):null;
    row.delta=row.course_expected==null?null:round(row.finish-row.course_expected,3);
  }
  // 同一レース内のタイム差(船足)を基準に、開催が進むにつれての変化を見る。
  const raceTimes=new Map();
  for(const row of observations){
    if(row.race_time_ms==null)continue;
    const list=raceTimes.get(row.race_number)||[];
    list.push(row.race_time_ms);
    raceTimes.set(row.race_number,list);
  }
  for(const row of observations){
    const list=raceTimes.get(row.race_number);
    row.race_time_delta_ms=list&&list.length>=4&&row.race_time_ms!=null?Math.round(row.race_time_ms-mean(list)):null;
  }
  const bandGroups=new Map();
  for(const row of observations){
    if(row.delta==null)continue;
    const band=[row.env.wind_band,row.env.wave_band].join('|');
    const list=bandGroups.get(band)||[];
    list.push(row.delta);
    bandGroups.set(band,list);
  }
  for(const row of observations){
    const list=bandGroups.get([row.env.wind_band,row.env.wave_band].join('|'))||[];
    const usable=list.length>=ENV_MIN_SAMPLES&&row.delta!=null;
    row.band_samples=list.length;
    row.env_bias=usable?round((list.reduce((total,value)=>total+value,0)-row.delta)/(list.length-1),3):null;
    row.adjusted_delta=row.env_bias==null?row.delta:round(row.delta-row.env_bias,3);
  }
  const byRacer=new Map();
  for(const row of observations){
    if(!row.registration_number)continue;
    const list=byRacer.get(row.registration_number)||[];
    list.push(row);
    byRacer.set(row.registration_number,list);
  }
  const profiles=[];
  for(const [registration,rows] of byRacer){
    rows.sort((a,b)=>a.race_date===b.race_date?a.race_number-b.race_number:String(a.race_date).localeCompare(String(b.race_date)));
    const scored=rows.filter(row=>row.delta!=null);
    const adjustedRows=rows.filter(row=>row.adjusted_delta!=null);
    const stRows=rows.map(row=>row.st).filter(value=>value!=null);
    const exhibitionRows=rows.map(row=>row.exhibition_time).filter(value=>value!=null);
    const rawDelta=mean(scored.map(row=>row.delta));
    const adjustedDelta=mean(adjustedRows.map(row=>row.adjusted_delta));
    // 上昇/下降: 出走順に対する好走度の傾き(3走以上でのみ評価)
    let slope=null;
    if(adjustedRows.length>=3){
      const xs=adjustedRows.map((_,index)=>index+1),ys=adjustedRows.map(row=>row.adjusted_delta);
      const mx=mean(xs),my=mean(ys);
      const den=xs.reduce((total,x)=>total+(x-mx)**2,0);
      slope=den?round(xs.reduce((total,x,index)=>total+(x-mx)*(ys[index]-my),0)/den,3):null;
    }
    const trend=slope==null?'INSUFFICIENT':slope<-0.12?'UP':slope>0.12?'DOWN':'FLAT';
    const stMean=mean(stRows),stSd=sd(stRows);
    // 船足(タイム)の推移。負に傾くほど開催が進んで伸びている。
    const timeRows=rows.filter(row=>row.race_time_delta_ms!=null);
    let timeSlope=null;
    if(timeRows.length>=3){
      const xs=timeRows.map((_,index)=>index+1),ys=timeRows.map(row=>row.race_time_delta_ms);
      const mx=mean(xs),my=mean(ys);
      const den=xs.reduce((total,x)=>total+(x-mx)**2,0);
      timeSlope=den?xs.reduce((total,x,index)=>total+(x-mx)*(ys[index]-my),0)/den:null;
    }
    const bandSamples=Math.max(0,...rows.map(row=>row.band_samples||0));
    const confidence=Math.min(100,Math.round(scored.length*22+(bandSamples>=ENV_MIN_SAMPLES?10:0)+(rows.length>=3?8:0)));
    const scoredEnough=scored.length>=MIN_SCORED_RACES;
    let conditionScore=null;
    if(scoredEnough){
      let value=50-(adjustedDelta??rawDelta??0)*14;
      if(stMean!=null)value+=(0.17-stMean)*180;
      if(slope!=null)value+=-slope*18;
      conditionScore=round(Math.max(0,Math.min(100,value)),1);
    }
    const last=rows[rows.length-1];
    profiles.push({
      condition_key:raceDate+'|'+venueCode+'|'+registration,
      race_date:raceDate,venue_code:venueCode,venue_name:venueName,
      registration_number:registration,racer_name:rows[0].racer_name||null,
      revision,as_of:new Date(asOfMs).toISOString(),
      races_observed:rows.length,races_scored:scored.length,last_race_number:last.race_number,
      raw:{
        finish_delta:round(rawDelta,3),avg_finish:round(mean(rows.map(row=>row.finish)),2),
        avg_course_expected:round(mean(scored.map(row=>row.course_expected)),3),
        st_mean:round(stMean,3),st_sd:round(stSd,3),
        exhibition_mean:round(mean(exhibitionRows),3),
        wins:rows.filter(row=>row.finish===1).length,
        top3:rows.filter(row=>row.finish<=3).length,
      },
      adjusted:{
        finish_delta_adj:round(adjustedDelta,3),
        env_bias:round(mean(rows.map(row=>row.env_bias).filter(value=>value!=null)),3),
        band_samples:bandSamples,
        applied:bandSamples>=ENV_MIN_SAMPLES,
        max_adjust:MAX_ENV_ADJUST,
      },
      race_time:{
        samples:timeRows.length,
        avg_delta_ms:timeRows.length?Math.round(mean(timeRows.map(row=>row.race_time_delta_ms))):null,
        best_delta_ms:timeRows.length?Math.min(...timeRows.map(row=>row.race_time_delta_ms)):null,
        slope_ms:timeSlope==null?null:Math.round(timeSlope),
        trend:timeSlope==null?'INSUFFICIENT':timeSlope<-40?'UP':timeSlope>40?'DOWN':'FLAT',
      },
      motor_trend:{direction:trend,slope,delta:round(adjustedDelta,3),samples:adjustedRows.length},
      start_stability:{
        score:stMean==null?null:round(Math.max(0,Math.min(100,(0.24-stMean)*500+(stSd==null?0:(0.06-stSd)*300))),1),
        st_mean:round(stMean,3),st_sd:round(stSd,3),st_spread:round(stSd,3),samples:stRows.length,
      },
      qualifying:last.qualifying||null,
      environment:{
        races:rows.length,comparable_races:rows.filter(row=>row.env.comparable).length,
        wind_bands:[...new Set(rows.map(row=>row.env.wind_band).filter(Boolean))],
        wave_bands:[...new Set(rows.map(row=>row.env.wave_band).filter(Boolean))],
        water_bands:[...new Set(rows.map(row=>row.env.water_band).filter(Boolean))],
        air_bands:[...new Set(rows.map(row=>row.env.air_band).filter(Boolean))],
        stabilizer:null,shortened_course:null,
        unavailable:['STABILIZER','SHORTENED_COURSE'],
      },
      condition_score:conditionScore,
      confidence,
      status:scoredEnough&&confidence>=40?'READY':'INSUFFICIENT',
      evidence:rows.map(row=>({
        race_date:row.race_date,race_number:row.race_number,finish:row.finish,course:row.course,st:row.st,
        exhibition_time:row.exhibition_time,exhibition_st:row.exhibition_st,
        course_expected:row.course_expected,delta:row.delta,adjusted_delta:row.adjusted_delta,
        wind_speed:row.env.wind_speed,wave_height:row.env.wave_height,wind_dir:row.env.wind_dir,
        water_temp:row.env.water_temp,air_temp:row.env.air_temp,
      })),
      provenance:{
        result_ids:usedResults.map(row=>row.race_id),
        last_result_at:usedResults.length?usedResults.map(row=>row.finished_at).sort().at(-1):null,
        environment_bands:[...environment.bands],
        future_excluded:true,no_imputation:true,
      },
    });
  }
  return {observations,usedResults,profiles,environment};
}

export function buildMeetConditionProfiles({races=[],results=[],entries=[],observationsByRace=new Map(),raceDate,asOf=new Date().toISOString(),revision=MEET_CONDITION_REVISION}={}){
  const asOfMs=Date.parse(asOf);
  if(!raceDate||!Number.isFinite(asOfMs))throw new Error('INVALID_MEET_CONDITION_INPUT');
  const resultByRace=new Map(results.map(row=>[row.race_id,row]));
  const entryByBoat=new Map();
  for(const entry of entries)entryByBoat.set(entry.race_id+':'+Number(entry.boat_number),entry);
  // 対象日のレースから「場×開催開始日」を特定し、その開催に属するレースだけを使う。
  const targets=new Map(),venueNames=new Map();
  for(const race of races){
    if(race.race_date!==raceDate)continue;
    const code=pad(race.venue_code);
    targets.set(code,seriesKey(race));
    if(race.venue_name||race.venue)venueNames.set(code,race.venue_name||race.venue);
  }
  const grouped=new Map();
  for(const race of races){
    const code=pad(race.venue_code);
    const series=targets.get(code);
    if(!series)continue;
    if(seriesKey(race)!==series)continue;
    if(String(race.race_date)>raceDate)continue;
    const list=grouped.get(code)||[];
    list.push(race);
    grouped.set(code,list);
  }
  const observations=[],usedResults=[],profiles=[];
  const bands=new Set();
  let comparable=0;
  for(const [code,venueRaces] of grouped){
    const built=buildVenueProfiles({venueCode:code,venueName:venueNames.get(code)||null,venueRaces,
      resultByRace,entryByBoat,observationsByRace,asOfMs,revision,raceDate});
    observations.push(...built.observations);
    usedResults.push(...built.usedResults);
    profiles.push(...built.profiles);
    comparable+=built.environment.comparable;
    for(const band of built.environment.bands)bands.add(code+'|'+band);
  }
  // 検証期間の分離: 判定は直近の開催日だけを対象にし、それ以前の日は
  // 事前分布の材料にとどめる(同一日でも先行レースのみを参照する)。
  const dates=[...new Set(observations.map(row=>String(row.race_date)))].sort();
  const holdoutDate=dates.at(-1)||null;
  const validation=evaluateMeetConditionValue(observations.filter(row=>String(row.race_date)===holdoutDate),{days:dates.length});
  return {
    profiles,validation,holdout_date:holdoutDate,observed_days:dates.length,
    dimensions:buildEnvironmentDimensions(observations),
    coverage:{
      race_date:raceDate,venues:[...grouped.keys()],completed_races:usedResults.length,
      observations:observations.length,racers:profiles.length,
      ready_racers:profiles.filter(row=>row.status==='READY').length,
      environment_comparable:comparable,env_bands:[...bands],env_min_samples:ENV_MIN_SAMPLES,
    },
  };
}

// 予想時の参照用: 保存済み評価を艇番へ割り当てる。検証で有効性が確認されるまで
// (validated=false)は空を返し、本番予想の数値を動かさない。
export function meetConditionAdjustments(entries,profiles,{validated=false,weight=1}={}){
  const output=new Map();
  if(!validated||!profiles||!profiles.size)return output;
  for(const entry of entries||[]){
    const registration=String(entry.registration_number??entry.register_number??'').trim();
    const profile=profiles.get(registration);
    if(!profile||profile.status!=='READY')continue;
    const delta=num(profile.adjusted?.finish_delta_adj);
    if(delta==null)continue;
    output.set(Number(entry.boat_number),{
      delta:round(Math.max(-MAX_ENV_ADJUST,Math.min(MAX_ENV_ADJUST,delta*weight)),3),
      confidence:profile.confidence??0,
      score:profile.condition_score??null,
    });
  }
  return output;
}

// 有効性が確認された後だけ、保存済み評価をV9予想の艇スコアへ反映する。
// 元の艇情報は変更せず複製し、反映内容と根拠を艇側に残す。
export function applyMeetConditionToBoats(boats,{profiles,weight=1,maxAdjust=MAX_ENV_ADJUST}={}){
  if(!profiles||!profiles.size)return boats;
  return (boats||[]).map(boat=>{
    const registration=String(boat?.registration_number??boat?.register_number??'').trim();
    const profile=registration?profiles.get(registration):null;
    if(!profile||profile.status!=='READY')return boat;
    const delta=num(profile.adjusted?.finish_delta_adj);
    if(delta==null)return boat;
    // 期待着順との差(負が好走)を節間調子の加点へ変換する。
    const adjust=round(Math.max(-maxAdjust,Math.min(maxAdjust,-delta*weight*4)),2);
    const current=num(boat.meet_form?.score_adjustment)??0;
    return {...boat,meet_form:{...(boat.meet_form||{}),
      score_adjustment:round(Math.max(-20,Math.min(20,current+adjust)),2),
      v9_condition:{delta:round(delta,3),condition_score:profile.condition_score??null,confidence:profile.confidence??0,weight}}};
  });
}