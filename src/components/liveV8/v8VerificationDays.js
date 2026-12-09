// Merge only complete, date-validated responses; never turn missing dates into zero records.
const arrays=['races','forecasts','replay_forecasts','replay_verifications','race_progress','buy_forecasts','verifications','buy_verifications','external','theories','ambiguous_race_keys','errors'];
export function validateVerificationDay(data,date){
  if(!data||data.ok!==true||data.complete===false||data.mode!=='verification'||data.race_date!==date||arrays.some(key=>!Array.isArray(data[key])))throw new Error('必要な記録をすべて取得できませんでした。時間を置いて再読込してください。');
  for(const key of ['races','forecasts','replay_forecasts','buy_forecasts','verifications','replay_verifications','buy_verifications','external']){
    if(data[key].some(row=>row?.race_date!==date))throw new Error('必要な記録をすべて取得できませんでした。時間を置いて再読込してください。');
  }
  return data;
}
export function combineVerificationDays(days,requestedDates){
  const loaded=requestedDates.filter(date=>days[date]).map(date=>validateVerificationDay(days[date],date));
  if(!loaded.length)return null;
  return {ok:true,mode:'verification',race_date:loaded[0].race_date,...Object.fromEntries(arrays.map(key=>[key,loaded.flatMap(day=>day[key])])),v9_history:loaded.every(day=>Array.isArray(day.v9_history))?loaded.flatMap(day=>day.v9_history):null};
}
