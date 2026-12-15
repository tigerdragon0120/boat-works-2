// CANDIDATE (credit reduction stage 2/3). どのワークフローからも呼ばれていない。
// 切替時に V8 Two Stage Forecasts の prepare_references / check_references / capture を
// この1ステップへ置き換える想定。それまでは管理実行の比較用にだけ存在する。
//
// 2段階(参照表の確認 → 予想の保存)を1回の関数呼出・1つの総予算で実行し、
// 課金対象の呼出ステップを2つから1つへ減らす。各段階の中身は既存実装をそのまま使う。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {prepareForecastReferences} from '../../shared/v8ForecastOperations.js';
import {runV8LiveGeneration} from '../../shared/v8LiveGeneration.js';
import {liveResponseStatus} from '../../shared/v8LiveStatus.js';
import {runTwoStageTick} from '../../shared/v8TwoStageTick.js';

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);
  let user:any=null;
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});

  const out=await runTwoStageTick({
    // 参照表の検証・修復は既存実装のまま。残り予算だけを渡す(既定は現行と同じ45秒)。
    prepare:(b:any)=>prepareForecastReferences(client,{budgetMs:b?.budgetMs,deadlineMs:b?.deadlineMs}),
    // 予想の保存も現行の scheduled 経路と同一実装(origin・状態保存・締切窓・冪等は不変)。
    capture:async(b:any)=>{
      const summary:any=await runV8LiveGeneration(client,{
        generation_origin:'SCHEDULED_HTTP',
        timeBudgetMs:b?.timeBudgetMs,
        deadlineMs:b?.deadlineMs,
      });
      // HTTP status は既存判定をそのまま使い、ここで再判定しない。
      return {summary,status:liveResponseStatus(summary)};
    },
  });
  return Response.json(out.body,{status:out.http_status});
}