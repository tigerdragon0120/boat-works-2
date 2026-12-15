// 取込状況の問い合わせ間隔。稼働中は従来どおり5秒、待機中は間隔を広げ、
// 非表示タブ・権限なしでは問い合わせない(復帰時に即確認する)。
export const IMPORT_POLL_RUNNING_MS = 5000;
export const IMPORT_POLL_IDLE_MS = 90000;

export function nextImportPollDelay({ enabled = true, running = false, hidden = false } = {}) {
  if (!enabled || hidden) return null;
  return running ? IMPORT_POLL_RUNNING_MS : IMPORT_POLL_IDLE_MS;
}

// 状態が変わっていないときは再描画しないための比較(取込バナーの項目のみ)。
export function sameImportState(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.running === b.running && a.uploading === b.uploading && a.current === b.current &&
    a.total === b.total && a.file === b.file && a.batchId === b.batchId &&
    a.recordCurrent === b.recordCurrent && a.recordTotal === b.recordTotal &&
    a.uploadCurrent === b.uploadCurrent && a.uploadTotal === b.uploadTotal;
}