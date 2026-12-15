// 統合tick(step=auto_tick)の final_retry で「保存できたレース」を決める判定。
// 生成側の戻り値(保存件数)だけでは、ある1レースが保存できたことを他のレースの件数から
// 推定してしまう。ここでは個別レースのFINAL行という明示的な証拠だけを解決とし、
// 行が無い・IDが無い・pendingに載っているレースは未解決として残す。
export function confirmFinalSaves({race_keys=[],finalRows=[],pendingKeys=new Set()}={}){
  const saved=new Set();
  for(const row of finalRows||[]){
    const key=String(row?.race_key||'');
    // IDの無い行は保存が確認できた行ではない。FINAL以外の段階も証拠にしない。
    if(key&&row?.id&&String(row?.stage||'FINAL')==='FINAL')saved.add(key);
  }
  const pending=pendingKeys instanceof Set?pendingKeys:new Set(pendingKeys||[]);
  const resolved=[],unresolved=[];
  for(const key of race_keys||[]){
    const value=String(key||'');
    if(!value)continue;
    if(saved.has(value)&&!pending.has(value))resolved.push(value);
    else unresolved.push(value);
  }
  return {resolved,unresolved,resolved_count:resolved.length,unresolved_count:unresolved.length};
}