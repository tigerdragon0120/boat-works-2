// V8_FORECAST_15_MEET_FORM: use the shared meet-form forecast and selection policy.
// Changed exhibition inputs bypass the unchanged-input throttle.
// V8-only scheduled generation: own saved tickets, no legacy prediction dependency.
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {runV8LiveGeneration} from '../../shared/v8LiveGeneration.js';
import {liveResponseStatus} from '../../shared/v8LiveStatus.js';
import {prepareForecastReferences,forecastCoverage} from '../../shared/v8ForecastOperations.js';

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);let user:any=null;
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});
  const body=await req.json().catch(()=>({}));
  if(!body||typeof body!=='object'||Array.isArray(body)||!['generate','coverage','prepare_read_model'].includes(body.mode||'generate'))
    return Response.json({ok:false,error:'INVALID_MODE'},{status:400});
  if(body.mode==='coverage')return Response.json(await forecastCoverage(client));
  if(body.mode==='prepare_read_model')return Response.json(await prepareForecastReferences(client));
  const summary:any=await runV8LiveGeneration(client,{race_date:body?.race_date,race_keys:body?.race_keys,
    generation_origin:'SCHEDULED_HTTP'});
  // Workflow errors truncate the response text. Keep the outcome and its
  // classified cause before the potentially large per-race diagnostics.
  const {ok,result_status,error,work_result_status,worker_completed,status_persisted,status_failure,next_retry_policy,fatal,...details}=summary;
  return Response.json({ok,result_status,error,work_result_status,worker_completed,status_persisted,status_failure,next_retry_policy,fatal,...details},
    {status:liveResponseStatus(summary)});
}