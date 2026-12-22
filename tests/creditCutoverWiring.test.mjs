// 実配線の検証: 統合tickが本番の関数・サービスへどう繋がっているか。
// 単体テストの合格だけを安全根拠にしないため、時間帯の取得元・キャッシュ失効・
// オッズ枠・FINAL再試行・照合の対象範囲をファイル配線として固定する。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const read=(path)=>readFile(path,'utf8');

test('B: the tick receives the real JST hour (watch lanes only 8-22)',async()=>{
  const entry=await read('base44/functions/runDailyAutoUpdate/entry.ts');
  assert.ok(entry.includes("jstHour: parseInt(nowJSTTime().split(':')[0], 10),"));
  const tick=await read('base44/shared/dailyAutoTick.js');
  assert.ok(tick.includes('export function exhibitionWatchEnabled(jstHour)'));
  // 展示レーンは watch の時間帯だけ。auto は常に実行する。
  assert.ok(tick.includes("if (watch && typeof deadlines === 'function')"));
});

test('B: a deadline change clears the shared read cache instead of hiding it',async()=>{
  const entry=await read('base44/functions/runDailyAutoUpdate/entry.ts');
  assert.ok(entry.includes("runCache.clear?.('race|' + today);"));
  assert.ok(entry.includes("runCache.clear?.('entry|' + today);"));
  assert.ok(entry.includes("cache?.clear?.('race|' + today);"));
  // 変更が無い日は余分な再読取をしない。
  assert.ok(entry.includes('Number(schedule.deadline_updated||0) + Number(schedule.disruption_updated||0) > 0'));
  const cache=await read('base44/shared/runReadCache.js');
  assert.ok(cache.includes('clear(key)'));
});

test('B: the odds window is reserved before exhibition, and the deadline phase comes first',async()=>{
  const entry=await read('base44/functions/runDailyAutoUpdate/entry.ts');
  assert.ok(entry.includes('const exhibitionBudget = Math.min(45000, Math.max(0, remaining() - (preOdds ? 0 : oddsReserveMs)));'));
  const tick=await read('base44/shared/dailyAutoTick.js');
  assert.ok(tick.includes('oddsReserveMs: oddsSettled ? 0 : cfg.oddsReserveMs'));
  assert.ok(tick.includes('skipDeadlines: deadlinesSettled'));
  // 統合tickでは締切確認が展示より前(レーンの並び)。
  const deadlinesAt=tick.indexOf("runLane('deadlines'");
  const exhibitionAt=tick.indexOf("runLane('exhibition_immediate'");
  assert.ok(deadlinesAt>0&&exhibitionAt>deadlinesAt);
  // オッズは20秒待機より前に取得する(締切直前のレースを待機で落とさない)。
  const oddsAt=tick.indexOf("runLane('odds'");
  const sleepAt=tick.indexOf('await sleep(cfg.retryDelayMs)');
  assert.ok(oddsAt>exhibitionAt&&sleepAt>oddsAt);
});

test('B: unsaved FINALs are retried through the existing generation path',async()=>{
  const entry=await read('base44/functions/runDailyAutoUpdate/entry.ts');
  assert.ok(entry.includes('retryFinals: async ({race_keys, budgetMs}: any) => {'));
  assert.ok(entry.includes("generation_origin: 'DAILY_AUTO_UPDATE',"));
  // 再読取(最大6秒)を15秒の枠内に残してから生成を打ち切る。
  assert.ok(entry.includes('race_keys, deadlineMs: generationDeadline'));
  assert.ok(entry.includes('FINAL_EVIDENCE_RESERVE_MS'));
  // 保存できたレースだけを解決済みとして返す。件数からは推定せず、現行V9 LIVE正本の
  // FINAL行と現在の展示入力で確認する。
  assert.ok(entry.includes('const evidence = confirmFinalSaves({race_keys, finalRows, races, revision: V9_FORECAST_REVISION, pendingKeys});'));
  assert.ok(entry.includes('race_keys: evidence.resolved'));
  const tick=await read('base44/shared/dailyAutoTick.js');
  assert.ok(tick.includes("const resolved = Array.isArray(finalRetry?.race_keys) ? finalRetry.race_keys : [];"));
});

test('B: the existing auto / exhibition_watch paths keep their behaviour',async()=>{
  const entry=await read('base44/functions/runDailyAutoUpdate/entry.ts');
  assert.ok(entry.includes('result = await autoUpdate(base44, today, tomorrow, TIME_BUDGET, logs, errors, warnings);'));
  assert.ok(entry.includes("for (let pass = 0; pass < 2; pass++)"));
  // 既定経路では締切確認をskipしない(統合tickのときだけ)。
  assert.ok(entry.includes('if (options.skipDeadlines === true) {'));
});

test('C: verification keeps the 3-day default and research keeps today',async()=>{
  const entry=await read('base44/functions/v8VerifyResearch/entry.ts');
  assert.ok(entry.includes('runV8VerificationService(client,{deadline_ms:args?.deadline_ms})'));
  assert.ok(entry.includes('runV8CompleteRaceResearch(client,{deadline_ms:args?.deadline_ms})'));
  const verification=await read('base44/shared/v8VerificationService.js');
  assert.ok(verification.includes('[today,jstDate(-1),jstDate(-2)]'));
  const research=await read('base44/shared/v8CompleteRaceResearch.js');
  assert.ok(research.includes('researchBootstrapDates(recentRaces,queue,today,requested)'));
  assert.ok(research.includes('resolveResearchQueue(queue)'));
  assert.ok(research.includes('selectResearchDay(resolved.rows,today,requested)'));
});

test('C: both services respect the passed absolute deadline',async()=>{
  const verification=await read('base44/shared/v8VerificationService.js');
  assert.ok(verification.includes('Math.min(started+80000,Number.isFinite(options.deadline_ms)?options.deadline_ms:Infinity)'));
  assert.ok(verification.includes('Math.min(started+25000,budget)'));
  const research=await read('base44/shared/v8CompleteRaceResearch.js');
  assert.ok(research.includes('Math.min(started+90000,Number.isFinite(options.deadline_ms)?options.deadline_ms:Infinity)'));
});

test('consolidated ticks are restricted to their designated workflows and explicit modes',async()=>{
  const {readdir}=await import('node:fs/promises');
  for(const file of await readdir('base44/workflows')){
    const text=await read(`base44/workflows/${file}`);
    if(text.includes('auto_tick')) {
      assert.equal(file,'Daily Auto Update.jsonc');
      const wf=JSON.parse(text),task=Object.values(wf.definition.do[0])[0];
      assert.equal(wf.definition.do.length,1);
      assert.equal(task.with.function_name,'runDailyAutoUpdate');
      assert.equal(task.with.args.step,'auto_tick');
    }
    if(text.includes('v8VerifyResearch')) {
      assert.equal(file,'V8 Forecast Verification.jsonc');
      const wf=JSON.parse(text),task=Object.values(wf.definition.do[0])[0];
      assert.equal(wf.definition.do.length,1);
      assert.equal(task.with.function_name,'v8VerifyResearch');
      assert.equal(task.with.args.mode,'execute');
      assert.equal(task.with.args.capture_pattern,true);
      assert.equal(wf.trigger.config.cron_expression,'1,21,41 * * * *');
    }
  }
});