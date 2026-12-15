// CANDIDATE C (credit reduction stage 4). どのワークフローからも呼ばれていない。
// V8 Forecast Verification(01,11,21,…分=144回/日) と V8 All Race Research(09,19,29,…分=144回/日) を
// 1回の関数呼出にまとめるための統合候補。切替時はこの関数を1ステップで呼ぶ。
//
// 順序と分離:
//  1) 当日の確定後照合 … runV8VerificationService(現行と同一サービス・同一80秒予算・専用ロック)
//  2) 研究(過去日のみ) … runV8CompleteRaceResearch(現行と同一サービス・同一90秒予算・専用ロック)
// 研究は過去日を明示して呼ぶため、当日のLIVE検証・時点観測・学習データには触れない。
// 研究が失敗・例外・予算切れでも当日照合の結果はそのまま返す(巻き添えにしない)。
//
// モード(admin のみ):
//  plan_only … サービスを一切呼ばない。順序と予算だけ返す
//  dry_run   … 読取だけで対象の過去日を確認し、実行したら何をするかを返す(書込なし)
//  execute   … 実際に実行する
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {runV8VerificationService} from '../../shared/v8VerificationService.js';
import {runV8CompleteRaceResearch} from '../../shared/v8CompleteRaceResearch.js';
import {runVerifyResearchTick} from '../../shared/v8VerifyResearchTick.js';
import {jstDate,dateValid,readV8Rows} from '../../shared/v8Repository.js';

const MODES=['plan_only','dry_run','execute'];

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);let user:any=null,body:any={};
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});
  try{body=await req.json()}catch{}
  const mode=String(body?.mode||'plan_only');
  if(!MODES.includes(mode))return Response.json({ok:false,error:'INVALID_MODE',modes:MODES},{status:400});

  const today=jstDate();
  const out=await runVerifyResearchTick({
    mode,
    raceDate:today,
    // 当日の確定後照合(現行と同じサービス)。
    verify:(args:any)=>runV8VerificationService(client,{race_date:args?.race_date||today}),
    // 研究は過去日だけ。当日を渡さない(REPLAY・過去補完の分離)。
    research:(args:any)=>runV8CompleteRaceResearch(client,{race_date:args?.race_date}),
    pickPastDate:async()=>{
      const rows=await readV8Rows(client.asServiceRole.entities.V8ResearchDay,{},
        {budget:Date.now()+8000,maxPages:6,fields:['id','race_date','status','last_attempt_at']});
      const past=rows
        .filter((row:any)=>dateValid(row.race_date)&&row.race_date<today&&row.status!=='COMPLETE')
        .sort((a:any,b:any)=>(Date.parse(a.last_attempt_at||0)||0)-(Date.parse(b.last_attempt_at||0)||0)
          ||String(a.race_date).localeCompare(String(b.race_date)));
      return past[0]?.race_date||null;
    },
  });
  return Response.json(out);
}