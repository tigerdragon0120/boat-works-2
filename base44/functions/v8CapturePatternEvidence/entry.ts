// Append-only pattern repair. May be called manually or by the scheduled V8
// research pipeline; prediction and BUY records are never modified here.
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {captureV8PatternEvidenceBatch,weatherCaptureFailure} from '../../shared/v8WeatherEvidenceStore.js';
export default async function(req:Request):Promise<Response>{
 const client=createClientFromRequest(req);let user:any=null;
 try{user=await client.auth.me()}catch{}
 if(!user)return Response.json({ok:false,error:'Unauthorized'},{status:401});
 if(user.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});
 const body=await req.json().catch(()=>({}));
 try{
   return Response.json(await captureV8PatternEvidenceBatch(client,{date:body.race_date,days:body.days??7,maxRaces:body.max_races??40,budgetMs:body.budget_ms??45000,maxFetches:body.max_fetches??6,cursor:body.cursor}));
 }catch(error:any){
   console.error('[V8_PATTERN]',String(error?.message||error).slice(0,160));
   const failure=weatherCaptureFailure(error);return Response.json(failure,{status:failure.retryable?200:503});
 }
}
