// Read/build the one-row-per-race research table from data that is already
// saved. No external collection, no new integration credit, and no write to an
// existing prediction, verification or result record.
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {jstDate,dateValid} from '../../shared/v8Repository.js';
import {buildResearchRows,readResearchRows} from '../../shared/v8ResearchTableStore.js';

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);let user:any=null;
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});
  const body=await req.json().catch(()=>({}));
  const date=typeof body?.race_date==='string'&&dateValid(body.race_date)?body.race_date:jstDate(-1);
  const mode=body?.mode==='build'?'build':'read';
  const sr=client.asServiceRole.entities;
  try{
    return Response.json(mode==='build'?await buildResearchRows(sr,date,body):await readResearchRows(sr,date,body));
  }catch(error:any){
    console.error('[V8_RESEARCH]',String(error?.message||error).slice(0,160));
    return Response.json({ok:false,error:'RESEARCH_TABLE_INCOMPLETE'},{status:503});
  }
}