// Group independent research tasks into one billed workflow step. Keep the
// original deadlines, locks, and status semantics; errors never masquerade as success.
export function weatherFallbackHours(now=Date.now()){
  const h=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Tokyo',hour:'2-digit',hourCycle:'h23'}).format(new Date(now)));
  return h>=8&&h<=21;
}
export async function runResearchWithOptionalWeather({research,weather,enabled=false,dryRun=false,now=Date.now}={}){
  if(!enabled||dryRun||!weatherFallbackHours(now())){
    return {research:await research(),weather:{skipped:dryRun?'DRY_RUN':!enabled?'DISABLED':'OUTSIDE_WINDOW'}};
  }
  // Both existing tasks were clocked one minute apart and already overlapped.
  // Start independently so slow weather does not postpone time-sealed research.
  const [r,w]=await Promise.allSettled([
    Promise.resolve().then(research),Promise.resolve().then(weather),
  ]);
  if(r.status==='rejected')throw r.reason;
  let result;
  if(w.status==='rejected')result={ok:false,status:'FAILED',reason:'WEATHER_FALLBACK_THROWN'};
  else {
    try{result={...await w.value.json(),http_status:w.value.status};}
    catch{result={ok:false,status:'FAILED',reason:'WEATHER_FALLBACK_BAD_RESPONSE'};}
  }
  return {research:r.value,weather:result};
}
export async function runOptionalPattern({enabled=false,mode,verification,pattern,deadlineMs,now=Date.now}={}){
  if(!enabled||mode!=='execute')return {skipped:'NOT_REQUESTED'};
  // A 429 in the preceding tick must not fan out into another data request.
  if(verification?.verification_rate_limited===true)return {skipped:'RATE_LIMITED'};
  const remaining=deadlineMs-now()-10000;
  if(!(remaining>=20000))return {skipped:'TIME_BUDGET'};
  try{
    const result=await pattern({budgetMs:Math.min(45000,remaining),maxRaces:60,maxFetches:12,deferConfirmedExclusions:true});
    return {ok:result?.ok===true,attempted:result?.attempted??null,created:result?.created??null,
      pending:result?.pending??null,excluded:result?.excluded??null,deferred_exclusions:result?.deferred_exclusions??null,weather_saved:result?.weather_saved??null,fetches:result?.fetches??null,
      skipped:result?.skipped_reason??null,reasons:result?.reasons??{}};
  }catch{return {ok:false,status:'FAILED',reason:'PATTERN_FOLLOWUP_THROWN'};}
}
