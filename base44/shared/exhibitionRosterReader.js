// The batch ledger is all-or-nothing (readV8Rows discards incomplete pages).
// On a failed batch, never repeat that same broad query for every next race.
// Small single-race reads can recover ordinary failures; a 429 is deferred
// for the rest of this tick, including the retry/normal exhibition lanes.
export function rosterReadFailure(error) {
  const raw=Number(error?.http_status ?? error?.response?.status ?? error?.status);
  const http_status=Number.isInteger(raw)&&raw>=100&&raw<=599?raw:null;
  const code=String(error?.read_failure_code || '').slice(0,60);
  return {http_status,reason:/^[A-Za-z0-9_]+$/.test(code)?code:'ROSTER_READ_FAILED',
    retryable:error?.retryable_read===true||http_status===429||http_status>=500};
}
const fatal=error=>[401,403].includes(rosterReadFailure(error).http_status)
  ||['TypeError','ReferenceError','SyntaxError','RangeError'].includes(error?.name);
function heldError(reason,http_status=null){
  return Object.assign(new Error(reason),{read_failure_code:reason,http_status,retryable_read:true});
}

export function createExhibitionRosterReader({keys,readRows,deadlineMs,sharedState={},now=Date.now,onFailure=()=>{}}){
  const unique=[...new Set((keys||[]).map(key=>String(key||'')).filter(Boolean))];
  const index=new Map();
  let batchAttempted=false;
  const guard=()=>{
    if(sharedState.rateLimited)throw heldError('ROSTER_RATE_LIMIT_HELD',429);
    if(now()>=deadlineMs)throw heldError('ROSTER_TIME_BUDGET');
  };
  const failed=(error,stage,race_key)=>{
    const detail=rosterReadFailure(error);
    if(detail.http_status===429)sharedState.rateLimited=true;
    // Emit only bounded codes/keys; do not retain provider error text.
    try{onFailure({stage,race_key:race_key||null,...detail});}catch{}
  };
  const loadBatch=async()=>{
    batchAttempted=true; // set before await: failures must never reset this lane
    if(!unique.length)return;
    guard();
    try{
      const rows=await readRows({race_key:{$in:unique}},
        {budget:Math.min(deadlineMs,now()+12000),maxPages:12,sort:'boat_number'});
      if(!Array.isArray(rows))throw heldError('ROSTER_BATCH_INVALID');
      for(const row of rows){
        const key=String(row?.race_key||'');
        if(!key)continue;
        if(!index.has(key))index.set(key,[]);
        index.get(key).push(row);
      }
    }catch(error){
      // A failed broad read supplies no proof of any valid roster.
      index.clear();
      failed(error,'batch',null);
      if(fatal(error)||sharedState.rateLimited)throw error;
      // A separate, fully confirmed single-race lookup can still recover
      // a non-rate-limit failure without repeating the broad query.
    }
  };
  return async function readRaceEntries(raceKey){
    if(!raceKey)throw heldError('ROSTER_KEY_MISSING');
    if(index.has(raceKey))return index.get(raceKey);
    if(!batchAttempted)await loadBatch();
    if(index.has(raceKey))return index.get(raceKey);
    guard();
    try{
      const rows=await readRows({race_key:raceKey},
        {budget:Math.min(deadlineMs,now()+8000),maxPages:2,sort:'-updated_date'});
      if(!Array.isArray(rows))throw heldError('ROSTER_SINGLE_INVALID');
      index.set(raceKey,rows);
      return rows;
    }catch(error){
      failed(error,'single',raceKey);
      throw error;
    }
  };
}
