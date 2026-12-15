// CANDIDATE (credit reduction stage 2). どのワークフローからも呼ばれていない。
// 切替時に V8 Two Stage Forecasts の prepare_references / check_references / capture を
// この1ステップへ置き換える想定。それまでは管理実行の比較用にだけ存在する。
//
// 2段階(参照表の確認 → 予想の保存)を1回の関数呼出で実行し、課金対象の呼出ステップを
// 2つから1つへ減らす。各段階の中身は既存実装をそのまま使う。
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
    // 参照表の検証・修復(版・日付・公開状態・変更/欠損、ロック、429/503のDEFERRED)は既存実装のまま。
    prepare:()=>prepareForecastReferences(client),
    // 予想の保存も現行の scheduled 経路と同一実装。origin と保存(状態記録は runV8LiveGeneration 内)を
    // 変えないため、締切前PRE/FINALの窓・冪等・障害分離はここで再実装しない。
    capture:async()=>{
      const summary:any=await runV8LiveGeneration(client,{generation_origin:'SCHEDULED_HTTP'});
      // 現行 v8GenerateLiveForecasts と同じ形へ揃える(監視項目の互換を保つ)。
      const {ok,result_status,error,work_result_status,worker_completed,status_persisted,status_failure,next_retry_policy,fatal,...details}=summary;
      return {summary:{ok,result_status,error,work_result_status,worker_completed,status_persisted,status_failure,next_retry_policy,fatal,...details},
        status:liveResponseStatus(summary)};
    },
  });
  return Response.json(out.body,{status:out.http_status});
}