// Credit reduction: combined verification and research scheduler.
// V8 Forecast Verification(01,11,21,…分) と V8 All Race Research(09,19,29,…分) を
// 1回の関数呼出にまとめる。定期実行は mode:execute を明示する。
//
// 順序と対象範囲:
//  1) 照合 … runV8VerificationService(既定の[当日,前日,前々日]・BUY優先・専用ロック)
//  2) 研究 … runV8CompleteRaceResearch(既定のqueue/bootstrap/選択=当日を含む・専用ロック)
// 対象日はここで固定しない(過去日だけを選ぶ独自ロジックを持たない)。
// 予算は絶対時刻(deadline_ms)で渡し、サービス側の上限と早い方で打ち切る。
// 研究が失敗・予算切れでも照合の結果はそのまま返す(巻き添えにしない)。
//
// モード(admin のみ):
//  plan_only … サービスを一切呼ばない。順序・予算・対象範囲だけ返す
//  dry_run   … 読取もせず、実行したら何をするかを返す(書込なし)
//  execute   … 実際に実行する
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {runV8VerificationService} from '../../shared/v8VerificationService.js';
import {runV8CompleteRaceResearch} from '../../shared/v8CompleteRaceResearch.js';
import {captureV8PatternEvidenceBatch} from '../../shared/v8WeatherEvidenceStore.js';
import {runOptionalPattern} from '../../shared/creditSavingResearchTick.js';
import {runVerifyResearchTick,verifyResearchSummary,persistVerifyResearchStatus} from '../../shared/v8VerifyResearchTick.js';

const MODES=['plan_only','dry_run','execute'];

export default async function(req:Request):Promise<Response>{
  const client=createClientFromRequest(req);let user:any=null,body:any={};
  try{user=await client.auth.me()}catch{}
  if(user?.role!=='admin')return Response.json({ok:false,error:'Forbidden'},{status:403});
  try{body=await req.json()}catch{}
  const mode=String(body?.mode||'plan_only');
  if(!MODES.includes(mode))return Response.json({ok:false,error:'INVALID_MODE',modes:MODES},{status:400});

  const startedAt=new Date().toISOString();
  const out=await runVerifyResearchTick({
    mode,
    // 当日・前日・前々日は既存サービスの既定。ここで race_date を固定しない。
    verify:(args:any)=>runV8VerificationService(client,{deadline_ms:args?.deadline_ms}),
    // 当日を含む研究日の登録・選択は既存サービスに任せる(過去日だけに絞らない)。
    research:(args:any)=>runV8CompleteRaceResearch(client,{deadline_ms:args?.deadline_ms}),
  });
  // 実行1回のサマリを1行で残す(日付・真偽・件数・理由・所要時間のみ。
  // 個人情報・認証情報・巨大データは含めない)。失敗時の原因追跡に使う。
  if(mode==='execute')console.info('[VERIFY_RESEARCH_TICK]',JSON.stringify(verifyResearchSummary(out)));
  if(mode==='execute'){
    const status=await persistVerifyResearchStatus(client.asServiceRole.entities.AutoUpdateStatus,out,{startedAt});
    const enabled=body?.capture_pattern===true;
    const pattern=await runOptionalPattern({enabled,mode,verification:out,deadlineMs:Date.parse(startedAt)+265000,
      pattern:(options:any)=>captureV8PatternEvidenceBatch(client,options)});
    if(enabled)console.info('[VERIFY_PATTERN_FOLLOWUP]',JSON.stringify(pattern));
    return Response.json(enabled?{...out,...status,pattern_followup:pattern}:{...out,...status});
  }
  return Response.json(out);
}