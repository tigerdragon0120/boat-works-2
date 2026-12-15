// トップ画面の初回レース取得が終わった(成功・失敗どちらでも)ことを知らせる合図。
// AI研究カードはこれを受けてから取得を始めるため、レース一覧の描画を遅らせない。
let settled = false;
const waiters = new Set();

export function markRaceListSettled() {
  if (settled) return;
  settled = true;
  for (const finish of [...waiters]) finish("settled");
  waiters.clear();
}

export function isRaceListSettled() {
  return settled;
}

export function whenRaceListSettled({ timeoutMs = 8000, timer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (settled) return Promise.resolve("settled");
  return new Promise((resolve) => {
    let done = false, handle = null;
    const finish = (reason) => {
      if (done) return;
      done = true;
      waiters.delete(finish);
      // 解決後はタイマーを残さない(待機中の無駄な処理を増やさない)。
      if (handle != null) clearTimer(handle);
      resolve(reason);
    };
    waiters.add(finish);
    handle = timer(() => finish("timeout"), timeoutMs);
  });
}

export function resetRaceListSettled() {
  settled = false;
  waiters.clear();
}