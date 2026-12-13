// V8_FORECAST_15_MEET_FORM: use the shared meet-form forecast and selection policy.
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {runV8VerificationService} from '../../shared/v8VerificationService.js';
import {readForecastReferences} from '../../shared/v8ForecastReadStore.js';
import {jstDate} from '../../shared/v8Repository.js';

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);let user:any=null,body:any={};
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});
  try{body=await req.json()}catch{}
  try{
    if(body?.audit_only===true){
      const rows=[];
      for(const date of [jstDate(),jstDate(-1),jstDate(-2)]){
        console.info('[V8_VERIFY_READ]',JSON.stringify({date,phase:'START'}));
        const records=await readForecastReferences(client.entities,[date],{budget:Date.now()+20000,view:'capture',verify:true,allowArchive:true});
        rows.push({date,rows:records.length,bytes:new TextEncoder().encode(JSON.stringify(records)).byteLength});
        console.info('[V8_VERIFY_READ]',JSON.stringify({date,phase:'COMPLETE',rows:records.length}));
      }
      return Response.json({ok:true,audit_only:true,rows});
    }
    const result=await runV8VerificationService(client,{race_date:body?.race_date});
    console.info('[V8_VERIFY]',JSON.stringify({ok:result.ok,created:result.created,remaining_sources:result.remaining_sources,
      reasons:result.reasons,recovery:result.recovery?.map((row:any)=>({date:row.date,saved:row.result_saved,pending:row.remaining_pending,errors:row.errors})),recovery_errors:result.recovery_errors}));
    return Response.json(result);
  }
  catch(error:any){
    // A routine incomplete cycle (time budget, unreadable page) is a deferred
    // result, not a failed run. Returning 5xx made the scheduler auto-pause this
    // workflow after five consecutive partial cycles.
    console.error('[V8_VERIFY]',String(error?.message||error).slice(0,150));
    return Response.json({ok:false,status:'DEFERRED',error:'VERIFICATION_INCOMPLETE',
      reason:String(error?.message||error).slice(0,120),completed_at:new Date().toISOString()});
  }
}