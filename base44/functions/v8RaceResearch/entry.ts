// V8_FORECAST_15_MEET_FORM: use the shared meet-form forecast and selection policy.
// Read/build the one-row-per-race research table from data that is already
// saved. No external collection, no new integration credit, and no write to an
// existing prediction, verification or result record.
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {jstDate,dateValid} from '../../shared/v8Repository.js';
import {buildResearchRows,readResearchRows} from '../../shared/v8ResearchTableStore.js';
import {refreshV8JointLearning,refreshV8Learning} from '../../shared/v8Calibration.js';

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);let user:any=null;
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});
  const body=await req.json().catch(()=>({}));
  const date=typeof body?.race_date==='string'&&dateValid(body.race_date)?body.race_date:jstDate(-1);
  // build=研究行の作成 / read=最新行の読取 / learning=保存済み研究行からの
  // 場・相対配置の残差と全120通りの共同校正の更新（日次フローと同じ共有処理）
  const mode=['build','learning'].includes(body?.mode)?body.mode:'read';
  const sr=client.asServiceRole.entities;
  try{
    if(mode==='learning'){
      const hour=new Date(Date.now()+9*3600000).getUTCHours();
      const result=body?.stage==='PLACEMENT'||(!body?.stage&&hour===3)
        ?await refreshV8Learning(client,{date:jstDate(-1),days:7,budgetMs:Number(body?.budgetMs)||40000,placementOnly:true})
        :await refreshV8JointLearning(client,{date,
            // Two overnight passes widen the rolling training window. Other
            // hourly runs remain bounded to seven days if the longer read defers.
            days:!body?.stage&&(hour===4||hour===5)?14:7,stage:body?.stage,budgetMs:Number(body?.budgetMs)||40000});
      console.info('[V8_LEARNING_RUN]',JSON.stringify({ok:result.ok,status:result.status,reason:result.reason,diagnostic:result.diagnostic,stage:result.stage,selected_rows:result.selected_rows,selection:result.selection,read_days:result.read_days,record_id:result.record_id,duration_ms:result.duration_ms}));
      return Response.json(result);
    }
    return Response.json(mode==='build'?await buildResearchRows(sr,date,body):await readResearchRows(sr,date,body));
  }catch(error:any){
    console.error('[V8_RESEARCH]',String(error?.message||error).slice(0,160));
    return Response.json({ok:false,error:'RESEARCH_TABLE_INCOMPLETE'},{status:503});
  }
}