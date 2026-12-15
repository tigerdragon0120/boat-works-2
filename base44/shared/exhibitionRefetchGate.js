// 統合tick(step=auto_tick)の「2回目で再取得してよいか」の判定。
// 旧watchは毎回すべての対象レースを再取得していた。統合tickで重複要求を省くのは、
// 入力keyの保存と、そのレースに必要なFINALの保存まで確認できた場合だけに限る。
//  - 展示が不完全(未公開・一部不足) → 再取得する
//  - 入力keyの保存を確認できない(Race保存失敗・entry書込失敗) → 再取得する
//  - 即時FINALが必要なのに、lock・予算・失敗で保存できていない → 再取得する
//  - 締切12分前〜1分前(最終更新窓)は、取得済みでも公式を再取得する
// 入力keyとFINAL保存は別項目として扱い、混ぜない。
export function confirmedFetchKey({ raceSaved = false, sourceCommitted = false, complete = false,
  finalRequired = false, finalSaved = false } = {}) {
  if (raceSaved !== true || sourceCommitted !== true || complete !== true) return false;
  // FINALを要求した回だけ、保存成功を条件にする。要求していない回は入力だけで確定。
  return finalRequired === true ? finalSaved === true : true;
}

export function refetchDecision({ alreadyFetched = false, inFinalRefreshWindow = false,
  raceSaved = false, sourceCommitted = false, complete = false,
  finalRequired = false, finalSaved = false } = {}) {
  if (inFinalRefreshWindow) return { skip: false, reason: 'FINAL_REFRESH_WINDOW' };
  if (alreadyFetched !== true) return { skip: false, reason: 'NOT_FETCHED' };
  if (!confirmedFetchKey({ raceSaved, sourceCommitted, complete, finalRequired, finalSaved })) {
    return { skip: false, reason: 'INPUT_OR_FINAL_UNCONFIRMED' };
  }
  return { skip: true, reason: 'CONFIRMED' };
}