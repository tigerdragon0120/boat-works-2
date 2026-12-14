// V9 節間コンディション評価の事前計算エンドポイント。
// 実走データから評価を作って保存するだけで、予想の生成・保存は行わない。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {buildAndSaveMeetConditions,backfillEnvironment} from '../../shared/v9MeetConditionStore.js';
import {jstDate} from '../../shared/v8Repository.js';

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);let user:any=null;
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});
  const body=await req.json().catch(()=>({}));
  if(!body||typeof body!=='object'||Array.isArray(body))return Response.json({ok:false,error:'INVALID_BODY'},{status:400});
  const mode=['build','audit','backfill'].includes(body.mode)?body.mode:'build';
  const raceDate=typeof body.race_date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(body.race_date)?body.race_date:jstDate();
  const venueCodes=Array.isArray(body.venue_codes)
    ?[...new Set(body.venue_codes.filter((code:any)=>typeof code==='string'&&/^\d{1,2}$/.test(code)))]:null;
  if(mode==='audit'){
    // 読取専用: 保存済み評価と比較結果の現状だけを返す。
    try{
      const [profiles,calibrations,environments]=await Promise.all([
        client.asServiceRole.entities.V9MeetCondition.filter({race_date:raceDate},{limit:200}),
        client.asServiceRole.entities.EngineCalibration.filter({calibration_key:'V9_MEET_CONDITION|'+raceDate},{limit:1}),
        client.asServiceRole.entities.EngineCalibration.filter({calibration_key:'V9_ENVIRONMENT|'+raceDate},{limit:1}),
      ]);
      const rows=profiles?.items||[];
      return Response.json({ok:true,mode,race_date:raceDate,profiles:rows.length,
        ready:rows.filter((row:any)=>row.status==='READY').length,
        venues:[...new Set(rows.map((row:any)=>row.venue_code))],
        latest_as_of:rows.map((row:any)=>row.as_of).sort().at(-1)||null,
        validation:calibrations?.items?.[0]||null,
        environment:environments?.items?.[0]?.metrics||null});
    }catch(error:any){
      const status=Number(error?.response?.status||error?.status);
      return Response.json({ok:false,mode,error:status===429?'READ_LIMITED':'AUDIT_FAILED',http_status:status||null},
        {status:status===429?503:500});
    }
  }
  if(mode==='backfill'){
    // 過去分の空欄を、保存済みの実測値だけで埋める(値の捏造はしない)。
    try{
      return Response.json({mode,...await backfillEnvironment(client,{raceDate,
        daysPerRun:body.days_per_run,lookbackDays:body.lookback_days})});
    }catch(error:any){
      const status=Number(error?.response?.status||error?.status);
      return Response.json({ok:false,mode,error:status===429?'BACKFILL_DEFERRED':'BACKFILL_FAILED',
        next_retry_policy:status===429?'NEXT_SCHEDULED_RUN':null},{status:status===429?503:500});
    }
  }
  try{
    const result=await buildAndSaveMeetConditions(client,{raceDate,venueCodes});
    return Response.json({mode,...result});
  }catch(error:any){
    const status=Number(error?.response?.status||error?.status);
    if(status===429)return Response.json({ok:false,mode,error:'BUILD_DEFERRED',next_retry_policy:'NEXT_SCHEDULED_RUN'},
      {status:503,headers:{'Retry-After':'60'}});
    return Response.json({ok:false,mode,error:'BUILD_FAILED',
      detail:String(error?.message||error).slice(0,200)},{status:500});
  }
}