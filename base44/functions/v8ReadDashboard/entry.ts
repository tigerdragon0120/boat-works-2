// V8_FORECAST_15_MEET_FORM: use the shared meet-form forecast and selection policy.
// Read-only API. Public forecasts and private external evidence have separate access paths.
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {jstDate,dateValid,readV8Rows,canonicalForecasts,canonicalReplayForecasts,latestForecasts,firstBuyForecasts,currentDecision,groupBy,publicRow,buildRaceProgress,isCompleteFinalForecast} from '../../shared/v8Repository.js';
import {utcMs} from '../../shared/v7FeatureObservation.js';
import {SETTLEMENT_REVISION} from '../../shared/v8Settlement.js';
import {selectDisplayOddsSnapshot} from '../../shared/v8DisplayOdds.js';
import {buildV9HistoricalRows} from '../../shared/v9HistoricalResearch.js';
import {readForecastReferences,readForecastBody} from '../../shared/v8ForecastReadStore.js';
import {buildActualCourseMethodStats,buildLabCourseMethodStats} from '../../shared/v8ActualCourseMethod.js';

const compactRace=(r:any)=>({id:r.id,race_key:r.race_key,race_date:r.race_date,venue_code:r.venue_code,venue_name:r.venue_name||r.venue,race_number:r.race_number,deadline:r.deadline,status:r.status,exhibition_ready:r.exhibition_ready,is_womens:r.is_womens,series_name:r.series_name});
// Verification consumes an index of immutable predictions, not the boat/source
// documents used by race detail. Project before paging to bound DB transfer and
// memory, then enforce the same whitelist on the returned overview payload.
const verificationFields:Record<string,string[]>={
  Race:['id','race_key','race_date','venue_code','venue_name','venue','race_number','deadline','status','exhibition_ready','is_womens','series_name'],
  V8RaceForecast:['id','revision','forecast_key','race_id','race_key','race_date','venue_code','venue_name','race_number','deadline','stage','record_mode',
    'generated_at','created_date','input_as_of','quality','exhibition_complete','research_tickets','comparison.baseline_id','baseline_id',
    'decision.status','decision.tickets','decision.valid_until','decision.odds_captured_at',
    'provenance.v9.ranked24','provenance.v9.revision','provenance.v9.selected_count','provenance.result_excluded','provenance.reconstruction','provenance.input_fields_whitelisted','provenance.meet_form_key',
    'probability_model.status','probability_model.revision','probability_model.head_basis','probability_model.head_temperature','probability_model.calibration','probability_model.probability_calibrated',
    'probability_model.head.boat_number','probability_model.head.probability','probability_model.head.course_rate','probability_model.head.prior_source','probability_model.head.non_course_score',
    'boats.boat_number','boats.observed_course','boats.local_win_rate','boats.avg_st','boats.motor_2rate','boats.exhibition_time','boats.exhibition_st','boats.meet_form.score_adjustment',
    'boats.active','boats.is_absent','boats.is_scratched','boats.expected_course','boats.national_win_rate','boats.sum_speed_score','boats.exhibition_flying','boats.exhibition_late',
    'boats.racer_parameters.profile_valid','boats.racer_parameters.selected_course','boats.racer_parameters.sample_size','boats.racer_parameters.adjusted.first_rate','boats.racer_parameters.adjusted.second_rate','boats.racer_parameters.adjusted.third_rate',
    'final_selection.revision','final_selection.status','final_selection.stage','final_selection.probability_calibrated',
    'final_selection.tickets','final_selection.ticket_count','final_selection.policy_revision',
    'final_selection.ranked_tickets.rank','final_selection.ranked_tickets.ticket','final_selection.ranked_tickets.score'],
  V8ForecastVerification:['id','revision','verification_key','source_kind','forecast_id','external_id','race_id','race_key','race_date','venue_code','venue_name',
    'race_number','stage','status','research_tickets','research_hit','research_stake','research_return','information_fee','result_trifecta',
    'final_selection_result','buy_selected','created_date','result_payout','actual_winning_method','result_id'],
  V8ExternalPrediction:['id','use_scope','verification_eligible','race_id','race_key','race_date','venue_code','venue_name','race_number',
    'source_name','forecaster_name','stage','generated_at','recorded_at','created_date'],
};
// Day/capture discovery uses the derived read model. Race detail hydrates only
// the selected primary IDs; immutable bodies never travel through day reads.
const forecastIndexFields=['id','race_id','race_key','race_date','stage','revision','record_mode','forecast_key','deadline','created_date','generated_at','input_as_of','exhibition_complete','research_tickets','quality','priority_score','top_scenario_key','decision','comparison.baseline_id','baseline_id','final_selection.price_checked','final_selection.odds_snapshot_id','final_selection.odds_captured_at'];
const dayForecastFields=['id','race_id','race_key','race_date','venue_code','venue_name','race_number','deadline','stage','record_mode','revision','forecast_key','generated_at','created_date','input_as_of','exhibition_complete','quality','research_tickets','priority_score','top_scenario_key','decision','final_selection','probability_model','comparison.baseline_id','baseline_id','scenarios.key','scenarios.label','scenarios.reason'];
// 当日一覧も照合記録を全項目で返さない。表示と集計に必要な項目だけに絞る。
const dayVerificationFields=[...verificationFields.V8ForecastVerification,'buy_hit','buy_stake','buy_return','settled_at','record_mode'];
// レース本体も表示に必要な項目だけを読む(開催情報の生データは表示に使わない)。
const raceDisplayFields=['id','race_key','race_date','venue_code','venue_name','venue','race_number','deadline','status','exhibition_ready','is_womens','series_name','scratched_boats'];
const fieldTree=(fields:string[])=>{
  const tree:any={};
  for(const field of fields){
    const keys=field.split('.');let branch=tree;
    keys.forEach((key,index)=>{if(index===keys.length-1)branch[key]=true;else branch=branch[key]||(branch[key]={});});
  }
  return tree;
};
const verificationTrees=Object.fromEntries(Object.entries(verificationFields).map(([name,fields])=>[name,fieldTree(fields)]));
const projectOverview=(value:any,tree:any):any=>{
  if(value==null||typeof value!=='object')return value;
  if(Array.isArray(value))return value.map(item=>projectOverview(item,tree));
  const out:any={};
  for(const [key,branch] of Object.entries(tree))if(Object.hasOwn(value,key))out[key]=branch===true?value[key]:projectOverview(value[key],branch);
  return out;
};
const safeReadCode=(error:any)=>{
  const codes=['read_budget_exhausted','page_read_failed_or_timed_out','page_format_invalid','page_row_invalid_or_repeated','terminal_cursor_invalid','continuation_invalid_or_repeated','page_safety_limit','retry_budget_exhausted'];
  return codes.some(code=>error?.message==='INCOMPLETE_READ:'+code)?error.message:'READ_FAILED';
};
const safeErrorKind=(error:any)=>['Error','TypeError','RangeError','ReferenceError','SyntaxError','URIError','AggregateError','AbortError','TimeoutError'].includes(error?.name)?error.name:'UnknownError';
export default async function(req:Request):Promise<Response>{
  const started=Date.now(),client=createClientFromRequest(req);let user:any=null,body:any={};
  try{user=await client.auth.me()}catch{}
  try{body=await req.json()}catch{return Response.json({ok:false,error:'INVALID_JSON'},{status:400});}
  if(!body||typeof body!=='object'||Array.isArray(body))return Response.json({ok:false,error:'INVALID_BODY'},{status:400});
  const mode=body.mode||'day',admin=user?.role==='admin',sr=client.asServiceRole.entities;
  if(!['day','race','verification'].includes(mode))return Response.json({ok:false,error:'INVALID_MODE'},{status:400});
  if(mode==='verification'&&!admin)return Response.json({ok:false,error:'Forbidden'},{status:403});
  const now=Date.now(),budget=now+35000;
  // Public entities use the request's caller, not the shared collector identity.
  // Private settlement/evidence reads retain their existing authorization path.
  const publicEntities=client.entities;
  let phase='READ_RACES';
  const readCounts:Record<string,number>={},readElapsed:Record<string,number>={},selectedCounts:Record<string,number>={};
  const diagnosticState=()=>({phase,mode,elapsed_ms:Math.max(0,Date.now()-started),read_rows:{...readCounts},read_ms:{...readElapsed},selected_rows:{...selectedCounts}});
  const publicOverview=(name:string,row:any)=>mode==='verification'?projectOverview(publicRow(row),verificationTrees[name]):publicRow(row);
  const readEntity=async(name:string,filter:any,options:any)=>{
    const readStarted=Date.now();
    try{
      const fields=mode==='verification'?verificationFields[name]:mode==='day'&&name==='V8ForecastVerification'?dayVerificationFields:name==='Race'&&mode!=='verification'?raceDisplayFields:null;
      const reader=['Race','V8RaceForecast','OddsSnapshot'].includes(name)?publicEntities[name]:sr[name];
      const rows=await readV8Rows(reader,filter,{...options,...(fields?{fields}:{})});
      readCounts[name]=(readCounts[name]||0)+rows.length;readElapsed[name]=(readElapsed[name]||0)+Math.max(0,Date.now()-readStarted);
      return rows;
    }
    catch(error:any){
      const code=safeReadCode(error);
      readElapsed[name]=(readElapsed[name]||0)+Math.max(0,Date.now()-readStarted);
      const wrapped:any=new Error(code);wrapped.read_context=name;wrapped.read_kind=safeErrorKind(error);
      if(Number.isInteger(error?.http_status)&&error.http_status>=100&&error.http_status<=599)wrapped.http_status=error.http_status;
      throw wrapped;
    }
  };
  try{
    // Optional, bounded rank lookup: the normal verification read never loads full distributions.
    if(mode==='verification'&&body.rank_items!==undefined){
      const day=body.race_date,items=body.rank_items;
      const validTicket=(t:any)=>typeof t==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(t)&&new Set(t.split('-')).size===3;
      if(body.days!==1||!dateValid(day)||day<jstDate(-6)||day>jstDate()||!Array.isArray(items)||items.length<1||items.length>100||
         items.some((i:any)=>!i||typeof i.id!=='string'||!/^[a-zA-Z0-9_-]{5,80}$/.test(i.id)||!validTicket(i.ticket))||new Set(items.map((i:any)=>i.id)).size!==items.length)
        return Response.json({ok:false,error:'INVALID_RANK_REQUEST'},{status:400});
      phase='READ_RANKS';
      const rows=await readV8Rows(sr.V8RaceForecast,{id:{$in:items.map((i:any)=>i.id)},race_date:day},{budget:Math.min(budget,Date.now()+9000),maxPages:2,fields:['id','race_date','stage','record_mode','probability_model.status','probability_model.combinations.ticket','probability_model.combinations.probability']});
      const groups=groupBy(rows,'id');
      const ranks=items.flatMap((item:any)=>{
        const group=groups.get(item.id),row=group?.length===1?group[0]:null,model=row?.probability_model,combos=model?.combinations;
        if(row?.race_date!==day||row.stage!=='FINAL'||row.record_mode==='REPLAY'||model?.status!=='READY'||!Array.isArray(combos)||combos.length!==120||
           new Set(combos.map((c:any)=>c?.ticket)).size!==120||!combos.every((c:any)=>validTicket(c?.ticket)&&typeof c.probability==='number'&&Number.isFinite(c.probability)&&c.probability>=0&&c.probability<=1)||
           Math.abs(combos.reduce((sum:number,c:any)=>sum+c.probability,0)-1)>1e-6)return [];
        const sorted=[...combos].sort((a:any,b:any)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket));
        return [{id:item.id,ticket:item.ticket,rank:sorted.findIndex((c:any)=>c.ticket===item.ticket)+1}];
      });
      return Response.json({ok:true,race_date:day,ranks},{headers:{'Cache-Control':'private, no-store'}});
    }
    if(mode==='verification'&&body.course_items!==undefined){
      const day=body.race_date,items=body.course_items;
      const validTicket=(t:any)=>typeof t==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(t)&&new Set(t.split('-')).size===3;
      const validId=(id:any)=>typeof id==='string'&&/^[a-zA-Z0-9_-]{5,80}$/.test(id);
      if(body.days!==1||!dateValid(day)||day<jstDate(-6)||day>jstDate()||!Array.isArray(items)||items.length<1||items.length>100||
         items.some((i:any)=>!i||!validId(i.id)||!validId(i.raceId)||!validTicket(i.actual))||new Set(items.map((i:any)=>i.id)).size!==items.length)
        return Response.json({ok:false,error:'INVALID_COURSE_REQUEST'},{status:400});
      phase='READ_ACTUAL_COURSES';
      const rows=await readV8Rows(sr.RaceResult,{id:{$in:items.map((i:any)=>i.id)},race_id:{$in:items.map((i:any)=>i.raceId)}},{budget:Math.min(budget,Date.now()+9000),maxPages:2,fields:['id','race_id','result_trifecta','is_finished','result_status','boats.boat_number','boats.finish_order','boats.course']});
      const groups=groupBy(rows,'id');
      const courses=items.flatMap((i:any)=>{
        const group=groups.get(i.id),r=group?.length===1?group[0]:null;
        if(!r||r.race_id!==i.raceId||r.result_trifecta!==i.actual||r.is_finished!==true||r.result_status!=='RESULT_FINAL'||!Array.isArray(r.boats))return [];
        const winners=r.boats.filter((b:any)=>b.boat_number===Number(i.actual[0])&&b.finish_order===1);
        const course=winners.length===1?winners[0].course:null;
        return Number.isInteger(course)&&course>=1&&course<=6?[{id:i.id,raceId:i.raceId,course}]:[];
      });
      return Response.json({ok:true,race_date:day,courses},{headers:{'Cache-Control':'private, no-store'}});
    }
    let query:any={},raceQuery:any={},races:any[]=[],dates:string[]=[];
    if(mode==='race'){
      if(typeof body.race_id!=='string'||!/^[a-zA-Z0-9_-]{5,80}$/.test(body.race_id))return Response.json({ok:false,error:'INVALID_RACE'},{status:400});
      const race=await publicEntities.Race.get(body.race_id).catch((error:any)=>Number(error?.status||error?.response?.status)===404?null:Promise.reject(error));
      if(!race?.id)return Response.json({ok:false,error:'RACE_NOT_FOUND'},{status:404});
      if(typeof race.race_key!=='string'||!race.race_key)return Response.json({ok:false,error:'RACE_IDENTITY_UNVERIFIED'},{status:409});
      // A single ID lookup cannot establish uniqueness of the logical race.
      // Read the whole key group so race/day views apply the same ambiguity guard.
      races=await readEntity('Race',{race_date:race.race_date,race_key:race.race_key},{budget,maxPages:16});
      if(!races.some(r=>r.id===race.id&&r.race_key===race.race_key))return Response.json({ok:false,error:'RACE_IDENTITY_CHANGED'},{status:409});
      dates=[race.race_date];query={race_id:race.id};
    }else{
      if(mode==='day'){
        const day=body.race_date||jstDate();
        if(!dateValid(day)||day<jstDate(-31)||day>jstDate(1))return Response.json({ok:false,error:'INVALID_DATE'},{status:400});
        dates=[day];
      }else{
        const days=Number(body.days??7);
        if(!Number.isInteger(days)||days<1||days>7)return Response.json({ok:false,error:'DAYS_MUST_BE_1_TO_7'},{status:400});
        if(body.race_date!=null){
          const day=body.race_date;
          if(days!==1||!dateValid(day)||day<jstDate(-6)||day>jstDate())return Response.json({ok:false,error:'INVALID_DATE'},{status:400});
          dates=[day];
        }else dates=Array.from({length:days},(_,i)=>jstDate(-i));
      }
      query={race_date:{$in:dates}};raceQuery=query;
      races=await readEntity('Race',raceQuery,{budget,maxPages:16});
    }
    phase='READ_RECORDS';
    // 表示に必須なのはレースと予想だけ。照合・比較・外部予想は補助データとして
    // 個別に読み、失敗しても保存済み予想の表示を止めない(一部欠けは unavailable で返す)。
    const unavailable:string[]=[];
    const readOptional=async(name:string,filter:any,options:any)=>{
      try{return await readEntity(name,filter,options);}
      catch{unavailable.push(name);return [];}
    };
    // 締切前のレースには照合記録が存在しないため、読まずに「照合待ち」として扱う。
    const raceDeadline=races.length===1?utcMs(races[0].deadline):null;
    const settlementDue=races.length===1&&(races[0].status==='finished'||races[0].status==='cancelled'||(raceDeadline!=null&&now>=raceDeadline-60000));
    // 比較・現地予想のタブは開いた時だけ読む(毎回の再読込を減らす)。
    const wantTheories=admin&&mode==='race'&&body.tabs==='theories';
    const wantExternal=admin&&mode!=='day'&&(mode!=='race'||body.tabs==='external');
    const indexOnly=mode!=='verification';
    const [raw,externalRaw,verificationRaw,theories,displayOdds]=await Promise.all([
      indexOnly?readForecastReferences(publicEntities,dates,{budget,raceId:mode==='race'?body.race_id:null,allowArchive:true})
        .then(rows=>mode==='race'?rows.filter(row=>row.race_id===body.race_id):rows)
        :readEntity('V8RaceForecast',query,{budget,maxPages:24}),
      wantExternal?(mode==='race'?readOptional('V8ExternalPrediction',query,{budget:Math.min(budget,Date.now()+8000),maxPages:30}):readEntity('V8ExternalPrediction',query,{budget,maxPages:30})):Promise.resolve([]),
      // 集計を出す画面(検証・当日)は欠けたまま集計しない。レース詳細だけ補助扱いにする。
      mode!=='race'?readEntity('V8ForecastVerification',{...query,...(!admin?{source_kind:{$in:['FORECAST','REPLAY']}}:{})},{budget,maxPages:90})
        :!settlementDue?Promise.resolve([])
        :readOptional('V8ForecastVerification',{...query,...(!admin?{source_kind:{$in:['FORECAST','REPLAY']}}:{})},{budget:Math.min(budget,Date.now()+12000),maxPages:6}),
      wantTheories?readOptional('V8TheoryTrial',query,{budget:Math.min(budget,Date.now()+8000),maxPages:6}):Promise.resolve([]),
      // Optional display data travels with the existing race request. It does not
      // create another paid function invocation or make forecast reads depend on odds.
      mode==='race'&&races.length===1
        ?readEntity('OddsSnapshot',{race_id:races[0].id},{budget:Math.min(budget,Date.now()+6000),maxPages:4,sort:'-captured_at'})
          .then(rows=>{const snapshot=selectDisplayOddsSnapshot(rows,races[0],now);return {status:snapshot?'AVAILABLE':'MISSING',snapshot};})
          .catch(()=>({status:'UNAVAILABLE',snapshot:null}))
        :Promise.resolve({status:'MISSING',snapshot:null})
    ]);
    phase='SELECT_RACES';
    const allRaceKeys=new Set(races.map(r=>r.race_key).filter(Boolean));
    const raceGroups=groupBy(races,'race_key');
    const ambiguousRaceKeys=[...raceGroups.entries()].filter(([,g])=>g.length!==1).map(([key])=>key);
    races=[...raceGroups.values()].filter(g=>g.length===1).map(g=>g[0]);
    const validRaceIds=new Set(races.map(r=>r.id));
    selectedCounts.races=races.length;
    phase='SELECT_FORECASTS';
    const canonical=canonicalForecasts(raw.filter(f=>validRaceIds.has(f.race_id)),now);
    const liveStages=canonical.rows.filter(row=>row.stage!=='FINAL'||isCompleteFinalForecast(row));
    // The main race/day display prefers the current model. Historical
    // verification keeps the original chronological cohort and first BUY.
    const preferModelRevision=mode!=='verification';
    const latest=latestForecasts(liveStages,{preferModelRevision}),buys=firstBuyForecasts(liveStages);
    const replayCanonical=canonicalReplayForecasts(raw.filter(f=>validRaceIds.has(f.race_id)),now);
    const replayLatest=latestForecasts(replayCanonical.rows.filter(row=>row.stage!=='FINAL'||isCompleteFinalForecast(row)),{preferModelRevision});
    const byId=new Map([...canonical.rows,...replayCanonical.rows].map(r=>[r.id,r]));
    const selected=new Map(latest.map(r=>[r.id,r]));
    const replaySelected=new Map(replayLatest.map(r=>[r.id,r]));
    // Include the actual referenced baseline even when another version exists.
    for(const final of [...latest,...replayLatest].filter(r=>r.stage==='FINAL')){const id=final.comparison?.baseline_id,row=id&&byId.get(id);if(row&&['DAY_BEFORE','PRE'].includes(row.stage))(row.record_mode==='REPLAY'?replaySelected:selected).set(id,row);}
    const ids=new Set(selected.keys()),replayIds=new Set(replaySelected.keys()),buyIds=new Set(buys.map(b=>b.id));
    selectedCounts.forecasts=selected.size;selectedCounts.replay_forecasts=replaySelected.size;selectedCounts.buy_forecasts=buys.length;
    // Only race detail needs selected archive bodies; day summaries are already materialized.
    const bodies=new Map<string,any>();
    if(mode==='race'){
      phase='HYDRATE_FORECASTS';
      // The day board already has its small display payload. Race detail reads
      // only selected immutable documents, each by primary ID (four at a time).
      // Price-only historical candidates need no full body: the reference keeps
      // their saved odds, source ID and original timestamps.
      const bodyIds=[...new Set<string>([...selected.keys(),...replaySelected.keys(),...buys.map(b=>b.id)])];
      for(let i=0;i<bodyIds.length;i+=4){
        const hydrated=await Promise.all(bodyIds.slice(i,i+4).map(id=>readForecastBody(publicEntities,byId.get(id))));
        for(const row of hydrated)bodies.set(row.id,row);
      }
      selectedCounts.hydrated_forecasts=bodies.size;
    }
    const bodyOf=(row:any)=>bodies.get(row?.id)||row;
    phase='SELECT_VERIFICATIONS';
    const external=externalRaw.filter(r=>r.use_scope==='PRIVATE_RESEARCH');
    const externalIds=new Set(external.map(r=>r.id));
    // Earlier ledgers did not require outcomes for every active boat. Preserve
    // those rows but publish only the current, fully checked settlement cohort.
    const verificationGroups=groupBy(verificationRaw.filter(row=>row.revision===SETTLEMENT_REVISION),'verification_key');
    const settlements=[...verificationGroups.values()].filter(g=>g.length===1).map(g=>g[0]);
    const verified=settlements.filter(v=>v.source_kind==='FORECAST'?ids.has(v.forecast_id):v.source_kind==='EXTERNAL'&&admin&&externalIds.has(v.external_id));
    const replayVerified=settlements.filter(v=>v.source_kind==='REPLAY'&&replayIds.has(v.forecast_id));
    const buyVerified=settlements.filter(v=>v.source_kind==='FORECAST'&&buyIds.has(v.forecast_id));
    selectedCounts.verifications=verified.length;selectedCounts.replay_verifications=replayVerified.length;
    selectedCounts.buy_verifications=buyVerified.length;selectedCounts.external=external.length;
    const racesById=new Map(races.map(r=>[r.id,r]));
    const finals=new Map(latest.filter(r=>r.stage==='FINAL').map(r=>[r.race_id,r]));
    const raceKeys=allRaceKeys;
    const captured=new Set([...latest,...replayLatest].map(r=>r.race_key));
    phase='BUILD_PROGRESS';
    const progress=buildRaceProgress({races,forecasts:[...selected.values()],replayForecasts:[...replaySelected.values()],verifications:verified,replayVerifications:replayVerified,now,preferModelRevision});
    // 展開データ(表示専用): 保存済み予想に付随する検証済み実進入の内訳を数える。
    // 追加の取得はせず、既に読み込んだ予想本文だけを使う。失敗しても他の出力は変えない。
    let actualCourseMethods:any[]=[];
    if(mode==='race'){
      try{
        actualCourseMethods=[...new Set<string>([...selected.keys(),...replaySelected.keys()])]
          .map(id=>bodies.get(id)).filter(Boolean)
          .map((body:any)=>buildActualCourseMethodStats(body)).filter(Boolean);
      }catch(error:any){
        console.warn('[ACTUAL_COURSE_METHODS]',String(error?.message||error).slice(0,120));
        actualCourseMethods=[];
      }
    }
    // 研究室実測(表示専用): 確定結果の累計から参照コースの1着率だけを別出典として補う。
    // 対象6人の登録番号で1回だけ絞り込み、失敗しても予想・オッズ・出走表の出力は変えない。
    let labCourseMethods:any[]=[];let labMethodStatus:any={source:'RACER_LAB_STAT',status:'SKIPPED'};
    if(mode==='race'){
      const raceBodies=[...new Set<string>([...selected.keys(),...replaySelected.keys()])].map(id=>bodies.get(id)).filter(Boolean);
      const registrations=[...new Set<string>(raceBodies.flatMap((body:any)=>(body?.racer_evidence?.boats||[])
        .map((boat:any)=>String(boat?.registration_number??'').trim()).filter((reg:string)=>/^\d{4}$/.test(reg))))].sort();
      if(registrations.length){
        try{
          const stats=await readV8Rows(sr.RacerLabStat,{registration_number:{$in:registrations}},
            {budget:Math.min(budget,Date.now()+8000),maxPages:1});
          labMethodStatus={source:'RACER_LAB_STAT',status:stats.length?'READY':'NO_DATA',rows:stats.length};
          labCourseMethods=raceBodies.map((body:any)=>buildLabCourseMethodStats({forecast:body,stats})).filter(Boolean);
        }catch(error:any){
          labMethodStatus={source:'RACER_LAB_STAT',status:'READ_FAILED',message:String(error?.message||error).slice(0,80)};
          labCourseMethods=[];
        }
      }
    }
    phase='BUILD_RESPONSE';
    const publicForecast=(f:any)=>({...publicOverview('V8RaceForecast',f),effective_status:currentDecision(f,racesById.get(f.race_id),now)});
    const publicVerification=(v:any)=>publicOverview('V8ForecastVerification',v);
    const payload={ok:true,mode,generated_at:new Date(now).toISOString(),race_date:dates[0]||races[0]?.race_date,
      races:races.map(compactRace),forecasts:[...selected.values()].map(row=>publicForecast(bodyOf(row))),
      ...(mode==='race'?{display_odds:displayOdds,actual_course_methods:actualCourseMethods,
        lab_actual_course_methods:labCourseMethods,lab_method_status:labMethodStatus,
        saved_display_odds:(()=>{
          // Last verified V9 price reference, separate from current snapshot.
          // The forecast's server creation time is the proof of availability,
          // not a claimed quote creation timestamp.
          const race=races[0];
          const candidates=canonical.rows.map(bodyOf).filter(f=>f.race_id===race?.id&&f.stage==='FINAL'&&f.revision==='V9_FORECAST_1_ADAPTIVE'
            &&f.final_selection?.price_checked===true&&f.final_selection?.odds_snapshot_id
            &&utcMs(f.final_selection.odds_captured_at)!=null&&utcMs(f.final_selection.odds_captured_at)<=utcMs(f.generated_at));
          const snapshot=selectDisplayOddsSnapshot(candidates.map(f=>({id:f.final_selection.odds_snapshot_id,race_id:f.race_id,stage:'FINAL',
            captured_at:f.final_selection.odds_captured_at,created_date:f.created_date,odds_map:f.final_selection.odds})),race,now);
          return {status:snapshot?'AVAILABLE':'MISSING',snapshot};
        })()}:{}),
      ...(mode==='verification'?{v9_history:buildV9HistoricalRows([...selected.values()],verified)}:{}),
      replay_forecasts:[...replaySelected.values()].map(row=>({...publicOverview('V8RaceForecast',bodyOf(row)),effective_status:'REPLAY'})),replay_verifications:replayVerified.map(publicVerification),race_progress:progress.rows,
      buy_forecasts:buys.map(row=>publicForecast(bodyOf(row))),
      verifications:verified.map(publicVerification),buy_verifications:buyVerified.map(publicVerification),
      external:external.map(row=>publicOverview('V8ExternalPrediction',row)),theories:theories.map(publicRow),ambiguous_race_keys:ambiguousRaceKeys,
      coverage:{...progress.coverage,expected_races:raceKeys.size,pending_races:progress.coverage.pending_races+ambiguousRaceKeys.length,captured_races:captured.size,missing_races:[...raceKeys].filter(k=>!captured.has(k)).length,
        day_before_count:latest.filter(f=>f.stage==='DAY_BEFORE').length,pre_count:latest.filter(f=>f.stage==='PRE').length,final_count:finals.size,
        active_buy_count:[...finals.values()].filter(f=>currentDecision(f,racesById.get(f.race_id),now)==='BUY').length,
        ambiguous_race_keys:ambiguousRaceKeys.length,ambiguous_forecast_keys:canonical.conflicts.length+replayCanonical.conflicts.length,ambiguous_verification_keys:[...verificationGroups.values()].filter(g=>g.length!==1).length},
      unavailable,
      errors:[...(canonical.conflicts.length||replayCanonical.conflicts.length?['予想キーの重複がある記録を保留しました']:[]),
        ...(unavailable.length?['一部の照合・比較データを読み取れませんでした。保存済みの予想を表示しています。']:[])],
      policies:{buy_evaluation:'FIRST_PUBLISHED_BUY_PER_RACE',forecast_evaluation:'LATEST_STAGE_BEFORE_DEADLINE',replay_evaluation:'POST_DEADLINE_RECONSTRUCTION_SEPARATE_COHORT',all_races_research:true,stake_per_ticket:100,research_only:true,external_automatic_collection:'NOT_CONNECTED',weather_forecast:'NOT_CONNECTED',tide:'NOT_CONNECTED'}
    };
    phase='SERIALIZE_RESPONSE';
    const response=Response.json(admin&&body.diagnostic_only===true?{ok:true,mode,race_date:payload.race_date,
      races:payload.races.length,forecasts:payload.forecasts.length,replay_forecasts:payload.replay_forecasts.length,
      verifications:payload.verifications.length,coverage:payload.coverage,unavailable,
      payload_bytes:new TextEncoder().encode(JSON.stringify(payload)).byteLength,diagnostic:diagnosticState()}:payload,
      {headers:{'Cache-Control':'private, no-store'}});
    if(mode==='verification')console.info('[V8_READ_DONE]',JSON.stringify(diagnosticState()));
    return response;
  }catch(error:any){
    const contexts=['Race','V8RaceForecast','V8ExternalPrediction','V8ForecastVerification','V8TheoryTrial'];
    const diagnostic:any={context:contexts.includes(error?.read_context)?error.read_context:'RACE_OR_FORMAT',code:safeReadCode(error),
      kind:safeErrorKind({name:error?.read_kind||error?.name}),...diagnosticState()};
    if(Number.isInteger(error?.http_status)&&error.http_status>=100&&error.http_status<=599)diagnostic.http_status=error.http_status;
    console.error('[V8_READ]',JSON.stringify(diagnostic));
    return Response.json({ok:false,error:'READ_INCOMPLETE',diagnostic,message:'データを最後まで確認できないため表示を保留しました。再読込してください。'},{status:503});
  }
}