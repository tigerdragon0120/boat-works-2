// V8_FORECAST_14_COURSE_MIXTURE: synchronize the shared model version for research and verification.
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {runV8VerificationService} from '../../shared/v8VerificationService.js';

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);let user:any=null,body:any={};
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});
  try{body=await req.json()}catch{}
  try{
    const result=await runV8VerificationService(client,{race_date:body?.race_date});
    console.info('[V8_VERIFY]',JSON.stringify({ok:result.ok,created:result.created,remaining_sources:result.remaining_sources,
      reasons:result.reasons,recovery:result.recovery?.map((row:any)=>({date:row.date,saved:row.result_saved,pending:row.remaining_pending,errors:row.errors})),recovery_errors:result.recovery_errors}));
    return Response.json(result);
  }
  catch(error:any){console.error('[V8_VERIFY]',String(error?.message||error).slice(0,150));return Response.json({ok:false,error:'VERIFICATION_INCOMPLETE'},{status:503});}
}
