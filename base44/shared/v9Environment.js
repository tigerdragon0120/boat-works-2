// 環境データの解決・補完・集計(純粋関数)。
// 保存済みの実データ(確定結果・競技情報・気象観測)だけを突き合わせ、
// 取得できない値は捏造せず未取得として残す。
export const ENV_REVISION='V9_ENV_1';
export const ENV_FIELDS=['wind_speed','wave_height','water_temp','air_temp','wind_dir','weather'];

const num=value=>value==null||value===''?null:(Number.isFinite(Number(value))?Number(value):null);
const round=(value,digits=3)=>value==null||!Number.isFinite(value)?null:Math.round(value*10**digits)/10**digits;
const mean=rows=>rows.length?rows.reduce((total,value)=>total+value,0)/rows.length:null;
const pad=value=>String(value??'').padStart(2,'0');
const clean=value=>{
  const text=String(value??'').normalize('NFKC').trim();
  return text?text:null;
};

// 周回タイム "1'52\"3" / "1.52.3" / 112.3 をミリ秒へ。読めない書式は未取得。
export function parseRaceTime(value){
  if(value==null)return null;
  if(typeof value==='number')return Number.isFinite(value)&&value>0?Math.round(value*1000):null;
  const text=String(value).normalize('NFKC').trim();
  if(!text)return null;
  const quoted=text.match(/^(\d+)['’](\d{1,2})["”]?(\d)?$/);
  if(quoted)return ((Number(quoted[1])*60)+Number(quoted[2]))*1000+(quoted[3]?Number(quoted[3])*100:0);
  const dotted=text.match(/^(\d+)\.(\d{1,2})\.(\d)$/);
  if(dotted)return ((Number(dotted[1])*60)+Number(dotted[2]))*1000+Number(dotted[3])*100;
  const plain=Number(text);
  return Number.isFinite(plain)&&plain>0?Math.round(plain*1000):null;
}

export const windBand=value=>{
  const n=num(value);
  return n==null?null:n<2?'0-2':n<4?'2-4':n<6?'4-6':'6+';
};
export const waveBand=value=>{
  const n=num(value);
  return n==null?null:n<5?'0-5':n<10?'5-10':'10+';
};
export const tempBand=value=>{
  const n=num(value);
  return n==null?null:n<15?'LT15':n<20?'15-20':n<25?'20-25':'GE25';
};

// 気象観測は「レース時刻に最も近い、評価時点以前の観測」を1件だけ使う。
// 締切後に観測された値でレース前を説明しない(未来情報の混入禁止)。
export function selectWeatherObservation(observations,{race,asOfMs}={}){
  const deadline=Date.parse(race?.deadline||'');
  const anchor=Number.isFinite(deadline)?deadline:null;
  const usable=(observations||[]).filter(row=>{
    const at=Date.parse(row?.observed_at||row?.created_date||'');
    return Number.isFinite(at)&&at<=asOfMs&&(!anchor||at<=anchor);
  });
  if(!usable.length)return null;
  return usable.sort((a,b)=>{
    const da=Math.abs(Date.parse(a.observed_at||a.created_date)-anchor);
    const db=Math.abs(Date.parse(b.observed_at||b.created_date)-anchor);
    return da-db||String(b.observed_at||'').localeCompare(String(a.observed_at||''));
  })[0];
}

// 結果 → 競技情報 → 気象観測 の順に実測値を採用し、項目ごとに取得元を残す。
export function resolveEnvironment({race,result,observations,asOfMs=Date.now()}={}){
  const conditions=result?.conditions||{};
  const observation=selectWeatherObservation(observations,{race,asOfMs});
  const sources={},unavailable=[];
  const pick=(field,...candidates)=>{
    for(const [source,value] of candidates){
      const resolved=field==='wind_dir'||field==='weather'?clean(value):num(value);
      if(resolved!=null){sources[field]=source;return resolved;}
    }
    sources[field]=null;
    unavailable.push(field.toUpperCase());
    return null;
  };
  const wind_speed=pick('wind_speed',['RESULT',conditions.wind_speed],['RACE',race?.wind_speed],['OBSERVATION',observation?.wind_speed]);
  const wave_height=pick('wave_height',['RESULT',conditions.wave_height],['RACE',race?.wave_height],['OBSERVATION',observation?.wave_height]);
  const water_temp=pick('water_temp',['RACE',race?.water_temp],['RESULT',conditions.water_temp],['OBSERVATION',observation?.water_temp]);
  const air_temp=pick('air_temp',['RACE',race?.air_temp],['RESULT',conditions.air_temp],['OBSERVATION',observation?.air_temp]);
  const wind_dir=pick('wind_dir',['RESULT',conditions.wind_dir],['RACE',race?.wind_dir],['OBSERVATION',observation?.wind_dir]);
  const weather=pick('weather',['RESULT',conditions.weather],['RACE',race?.weather],['OBSERVATION',observation?.weather]);
  // 安定板・周回短縮は公式値が保存されていないため常に未取得。
  unavailable.push('STABILIZER','SHORTENED_COURSE');
  return {
    weather,wind_dir,wind_speed,wave_height,water_temp,air_temp,
    wind_band:windBand(wind_speed),wave_band:waveBand(wave_height),
    water_band:tempBand(water_temp),air_band:tempBand(air_temp),
    stabilizer:null,shortened_course:null,
    comparable:Number.isFinite(wind_speed)&&Number.isFinite(wave_height),
    observation_key:observation?.observation_key||observation?.id||null,
    observed_at:observation?.observed_at||null,
    sources,unavailable,revision:ENV_REVISION,
  };
}

// 場別・開催別・選手別・モーター別に、環境補正後の好走度を蓄積する。
export function buildEnvironmentDimensions(observations){
  const groups={venue:new Map(),series:new Map(),racer:new Map(),motor:new Map()};
  const push=(map,key,row)=>{
    if(key==null||key==='')return;
    const list=map.get(key)||[];
    list.push(row);
    map.set(key,list);
  };
  for(const row of observations){
    push(groups.venue,row.venue_code,row);
    push(groups.series,row.venue_code+'|'+(row.series_start_date||row.race_date),row);
    push(groups.racer,row.registration_number,row);
    push(groups.motor,row.venue_code+'|'+row.motor_number,row);
  }
  const summarize=list=>{
    const scored=list.filter(row=>row.delta!=null);
    return {
      samples:list.length,scored:scored.length,
      delta:round(mean(scored.map(row=>row.delta))),
      adjusted_delta:round(mean(scored.filter(row=>row.adjusted_delta!=null).map(row=>row.adjusted_delta))),
      env_bias:round(mean(list.map(row=>row.env_bias).filter(value=>value!=null))),
      comparable:list.filter(row=>row.env?.comparable).length,
    };
  };
  const out={revision:ENV_REVISION,venue:[],series:[],racer:[],motor:[]};
  for(const [key,list] of groups.venue)out.venue.push({venue_code:key,...summarize(list)});
  for(const [key,list] of groups.series){
    const [venue_code,series]=key.split('|');
    out.series.push({venue_code,series,...summarize(list)});
  }
  for(const [key,list] of groups.racer){
    const first=list[0];
    out.racer.push({registration_number:key,racer_name:first.racer_name||null,venue_code:first.venue_code,...summarize(list)});
  }
  for(const [key,list] of groups.motor){
    const [venue_code,motor]=key.split('|');
    out.motor.push({venue_code,motor_number:Number(motor),...summarize(list)});
  }
  // 蓄積サイズを抑える(母数の多い順)。
  for(const key of ['venue','series','racer','motor'])out[key]=out[key].sort((a,b)=>b.scored-a.scored).slice(0,key==='racer'?400:120);
  return out;
}

// 環境項目別の取得率と学習反映率(節間評価で実際に使えた割合)。
export function environmentCoverage({races=[],results=[],observations=[],observationsByRace=new Map(),asOfMs=Date.now(),racesScored=0}={}){
  const counts=Object.fromEntries(ENV_FIELDS.map(field=>[field,0]));
  const sources={RESULT:0,RACE:0,OBSERVATION:0};
  let comparable=0;
  const resultByRace=new Map(results.map(row=>[row.race_id,row]));
  for(const race of races){
    const env=resolveEnvironment({race,result:resultByRace.get(race.id),observations:observationsByRace.get(race.id)||[],asOfMs});
    for(const field of ENV_FIELDS)if(env[field]!=null)counts[field]++;
    for(const field of ENV_FIELDS)if(env.sources[field])sources[env.sources[field]]=(sources[env.sources[field]]||0)+1;
    if(env.comparable)comparable++;
  }
  const total=races.length;
  const rate=value=>total?round(value/total*100,1):null;
  return {
    race_date:null,races:total,results:results.length,weather_observations:observations.length,
    fields:Object.fromEntries(ENV_FIELDS.map(field=>[field,{count:counts[field],rate:rate(counts[field])}])),
    comparable_races:comparable,comparable_rate:rate(comparable),
    source_usage:sources,
    learning:{races_scored:racesScored,env_applied:racesScored?round(comparable/Math.max(1,racesScored)*100,1):null},
    revision:ENV_REVISION,
  };
}

// 過去分の補完計画: 空欄だけを実データで埋める。取得元が無い項目は触らない。
export function planEnvironmentBackfill({races=[],results=[],observationsByRace=new Map(),asOfMs=Date.now()}={}){
  const resultByRace=new Map(results.map(row=>[row.race_id,row]));
  const racePatches=[],resultPatches=[];
  let already=0,unavailable=0;
  for(const race of races){
    const result=resultByRace.get(race.id);
    const env=resolveEnvironment({race,result,observations:observationsByRace.get(race.id)||[],asOfMs});
    const patch={};
    for(const field of ENV_FIELDS){
      if(race[field]!=null||env[field]==null)continue;
      if(env.sources[field]==='RESULT'||env.sources[field]==='OBSERVATION')patch[field]=env[field];
    }
    if(Object.keys(patch).length)racePatches.push({id:race.id,race_key:race.race_key,patch});
    else if(ENV_FIELDS.every(field=>race[field]!=null))already++;
    else unavailable++;
    if(result){
      const conditions=result.conditions||{};
      const patchConditions={};
      for(const field of ['wind_speed','wave_height','wind_dir','weather']){
        if(conditions[field]!=null||env[field]==null)continue;
        if(env.sources[field]==='RACE'||env.sources[field]==='OBSERVATION')patchConditions[field]=env[field];
      }
      if(Object.keys(patchConditions).length)resultPatches.push({id:result.id,race_key:race.race_key,patch:{conditions:{...conditions,...patchConditions}}});
    }
  }
  return {race_patches:racePatches,result_patches:resultPatches,already_complete:already,unavailable};
}