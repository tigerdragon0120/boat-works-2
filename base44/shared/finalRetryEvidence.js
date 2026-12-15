// 統合tick(step=auto_tick)の final_retry で「保存できたレース」を決める判定。
// 生成側の戻り値(保存件数)だけでは、ある1レースが保存できたことを他のレースの件数から
// 推定してしまう。ここでは現行のV9 LIVE正本(V8RaceForecast の FINAL)だけを証拠とし、
// 正本の読み取り規則(eligibleForecast / isCompleteFinalForecast)をそのまま使う。
// 判定できない場合は解決にせず、未解決として次回へ残す。
import {eligibleForecast, isCompleteFinalForecast} from './v8Repository.js';

const text = (value) => String(value ?? '').trim();

// race_keys         : 再試行したレースキー
// finalRows         : V8RaceForecast から読んだ FINAL 行(1ページ)
// races             : 現在の Race 行(締切・展示入力・再生成要求の確認用)
// revision          : 現行の予想正本の版(呼出側が V9_FORECAST_REVISION を渡す)
// pendingKeys       : 生成側が未完了として返したレース
// 戻り値の reasons は確認できなかった理由(短いコード)で、未解決の内訳を示す。
export function confirmFinalSaves({race_keys=[],finalRows=[],races=[],revision=null,pendingKeys=new Set(),now=Date.now()}={}){
  const pending=pendingKeys instanceof Set?pendingKeys:new Set(pendingKeys||[]);
  const expected=text(revision);
  const raceByKey=new Map();
  for(const race of races||[]){
    const key=text(race?.race_key);
    if(key&&race?.id)raceByKey.set(key,race);
  }
  const resolved=[],unresolved=[],reasons={};
  for(const key of race_keys||[]){
    const value=text(key);
    if(!value)continue;
    const give=(reason)=>{unresolved.push(value);reasons[value]=reason;};
    if(pending.has(value)){give('PENDING');continue;}
    // 現在のレース(締切・展示入力)を確認できない行は証拠にしない。
    const race=raceByKey.get(value);
    if(!race){give('RACE_UNREAD');continue;}
    // 展示変更などでFINALの作り直しが要求されているレースは、保存済みFINALを解決にしない。
    if(race.final_refresh_required===true){give('REFRESH_REQUIRED');continue;}
    if(!expected){give('REVISION_UNKNOWN');continue;}
    const inputKey=text(race.exhibition_input_key);
    const candidates=(finalRows||[]).filter((row)=>text(row?.race_key)===value);
    if(!candidates.length){give('FINAL_ROW_MISSING');continue;}
    let reason='NO_VALID_FINAL',saved=false;
    for(const row of candidates){
      // stage欠損はFINAL扱い不可。IDの無い行も保存の証拠にしない。
      if(!row?.id||row?.stage!=='FINAL'){reason='STAGE_NOT_FINAL';continue;}
      // 同じレースの行であることをIDで確認する(キーだけでは別レースの行を拾い得る)。
      if(text(row.race_id)!==text(race.id)){reason='RACE_ID_MISMATCH';continue;}
      // 旧版のFINALは現行の正本ではない。
      if(text(row.revision)!==expected){reason='NOT_CURRENT_REVISION';continue;}
      // LIVE・締切前の保存・当日の行だけを正本として扱う(REPLAY/締切後は除外)。
      if(!eligibleForecast(row,now)){reason='NOT_ELIGIBLE_LIVE';continue;}
      // 展示が揃っていないFINALは保存途中の履歴であり、完成したFINALではない。
      if(!isCompleteFinalForecast(row)){reason='FINAL_INCOMPLETE';continue;}
      // 現在の展示入力と対応しないFINALは、その後の進入・展示変更で無効になっている。
      if(!inputKey||text(row.provenance?.exhibition_input_key)!==inputKey){reason='EXHIBITION_INPUT_MISMATCH';continue;}
      saved=true;
      break;
    }
    if(saved)resolved.push(value);
    else give(reason);
  }
  return {resolved,unresolved,reasons,resolved_count:resolved.length,unresolved_count:unresolved.length};
}