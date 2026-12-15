// CANDIDATE (credit reduction stage 3, B) - plan only, no writes.
// どのワークフローからも呼ばれていない。単一tickの作業順と予算配分を、実データ(読取のみ)で
// 確認するための管理用エンドポイント。取得・保存は行わない。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {jstDate,readV8Rows} from '../../shared/v8Repository.js';
import {planSingleTick} from '../../shared/v8TickPriority.js';

const RACE_FIELDS=['id','race_key','race_date','venue_code','race_number','deadline','status','exhibition_ready','exhibition_committed_at'];

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);
  let user:any=null;
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});

  const body=await req.json().catch(()=>({}));
  const now=Date.now();
  const sr=client.asServiceRole.entities;
  const budget=now+20000;
  let races:any[]=[];
  try{
    races=await readV8Rows(sr.Race,{race_date:{$in:[jstDate(),jstDate(1)]}},{budget,maxPages:10,fields:RACE_FIELDS});
  }catch(error:any){
    if(error?.retryable_read===true||error?.http_status===429||error?.response?.status===429)
      return Response.json({ok:false,error:'PLAN_DEFERRED',next_retry_policy:'NEXT_SCHEDULED_RUN'},{status:503});
    throw error;
  }

  // 保存済み・取得済みの状態は呼び出し側から渡す(この関数は書き込まない・重い全件読取をしない)。
  const plan=planSingleTick({
    now,
    races:races.map((race:any)=>({
      race_key:race.race_key,venue_code:race.venue_code,race_number:race.race_number,deadline:race.deadline,
      status:race.status,exhibition_ready:race.exhibition_ready===true,
      exhibition_committed_at:race.exhibition_committed_at||null,
      // 番組・気象・結果の充足は呼び出し側の指定を優先し、未指定は「不明」として作業に含めない。
      program_ready:typeof body?.program_ready==='boolean'?body.program_ready:undefined,
      next_day_program_ready:typeof body?.next_day_program_ready==='boolean'?body.next_day_program_ready:undefined,
      weather_ready:typeof body?.weather_ready==='boolean'?body.weather_ready:undefined,
      result_finished:Array.isArray(body?.finished_race_keys)?body.finished_race_keys.includes(race.race_key):false,
    })),
    saved:{final:body?.saved_final_race_keys||[],result:body?.saved_result_race_keys||[],odds:body?.odds_at||{}},
    providers:body?.providers||{},
    queue:Array.isArray(body?.queue)?body.queue:[],
    budgetMs:Number.isFinite(body?.budget_ms)?body.budget_ms:60000,
  });

  return Response.json({...plan,mode:'tick_plan',races_read:races.length,plan_only:true,
    execution_supported:false,
    remaining_work:'取得・保存の実行は runDailyAutoUpdate の step 本体の切り出しが必要。切替は非開催時間帯に限る。'});
}