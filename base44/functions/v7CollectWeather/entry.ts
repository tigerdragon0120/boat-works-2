// Standalone/manual reference-weather fallback. Shared implementation also used by the grouped research tick.
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {runV7CollectWeather} from '../../shared/v7CollectWeather.js';
export default async function(req:Request):Promise<Response>{
 const client=createClientFromRequest(req);let user:any=null;try{user=await client.auth.me()}catch{}
 if(user?.role!=='admin')return Response.json({ok:false,status:'FAILED',complete:false,error:'Forbidden'},{status:403});
 return runV7CollectWeather(client);
}
