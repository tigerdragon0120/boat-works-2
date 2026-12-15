// V8_FORECAST_15_MEET_FORM: use the shared meet-form forecast and selection policy.
// 本体は base44/shared/v8CompleteRaceResearch.js に移し、統合候補(v8VerifyResearch)と共有する。
// 既定の呼出し・引数・挙動は従来どおり(1実行1日・90秒予算・専用ロック)。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {runV8CompleteRaceResearch} from '../../shared/v8CompleteRaceResearch.js';

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);let user:any=null;
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});
  const body=await req.json().catch(()=>({}));
  return Response.json(await runV8CompleteRaceResearch(client,{race_date:body.race_date}));
}

// Input source diagnostics revision: 2026-11-24.