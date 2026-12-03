// V8_FORECAST_15_MEET_FORM: use the shared meet-form forecast and selection policy.
// Changed exhibition inputs bypass the unchanged-input throttle.
// V8-only standalone capture; scheduled consolidation calls the same shared runner.
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {runV8LiveCapture} from '../../shared/v8LiveCapture.js';
import {persistLiveStatus,liveResponseStatus} from '../../shared/v8LiveStatus.js';

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);let user:any=null;
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});
  const summary=await persistLiveStatus(client,await runV8LiveCapture(client,{generation_origin:'CAPTURE_HTTP'}));
  return Response.json(summary,{status:liveResponseStatus(summary)});
}
