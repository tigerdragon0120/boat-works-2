// CANDIDATE (credit reduction stage 3, C) - plan only, no writes.
// どのワークフローからも呼ばれていない。当日結果確定後の差分キューと夜間残件を、
// 実データ(読取のみ)で量を確認するための管理用エンドポイント。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {jstDate,dateValid,readV8Rows} from '../../shared/v8Repository.js';
import {readResearchForecastIndex} from '../../shared/v8ReplayCapture.js';
import {planResultFollowUp} from '../../shared/v8ResultFollowUp.js';

const RACE_FIELDS=['id','race_key','race_date','venue_code','race_number','deadline','status'];

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);
  let user:any=null;
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});

  const body=await req.json().catch(()=>({}));
  const date=typeof body?.date==='string'&&dateValid(body.date)?body.date:jstDate();
  const sr=client.asServiceRole.entities;
  const budget=Date.now()+25000;

  let races:any[]=[],results:any[]=[],forecasts:any[]=[],verifications:any[]=[],researchRows:any[]=[];
  try{
    races=await readV8Rows(sr.Race,{race_date:date},{budget,maxPages:6,fields:RACE_FIELDS});
    const ids=races.map((row:any)=>row.id);
    if(ids.length){
      [results,forecasts,verifications,researchRows]=await Promise.all([
        readV8Rows(sr.RaceResult,{race_id:{$in:ids}},{budget,maxPages:6,fields:['id','race_id','is_finished','result_status','confirmed_at','created_date','updated_date']}),
        readResearchForecastIndex(sr.V8RaceForecast,{race_date:date},{budget,maxPages:40}),
        readV8Rows(sr.V8ForecastVerification,{race_date:date},{budget,maxPages:40,fields:['id','race_id','source_kind','revision','status']}),
        readV8Rows(sr.V8RaceResearch,{race_date:date},{budget,maxPages:40,fields:['id','race_id','race_key']}),
      ]);
    }
  }catch(error:any){
    if(error?.retryable_read===true||error?.http_status===429||error?.response?.status===429)
      return Response.json({ok:false,error:'PLAN_DEFERRED',next_retry_policy:'NEXT_SCHEDULED_RUN'},{status:503});
    throw error;
  }

  const plan=planResultFollowUp({
    now:Date.now(),races,results,forecasts,verifications,researchRows,
    budgetMs:Number.isFinite(body?.budget_ms)?body.budget_ms:30000,
  });

  return Response.json({...plan,mode:'result_follow_up_plan',date,plan_only:true,execution_supported:false,
    read:{races:races.length,results:results.length,forecasts:forecasts.length,verifications:verifications.length,research_rows:researchRows.length},
    remaining_work:'実行は runV8VerificationService / buildResearchRows の呼出し配線が必要。当日10分目標は現行のまま。'});
}