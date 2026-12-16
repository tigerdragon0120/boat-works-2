// 見出しの版表記は保存予想のrevisionだけから決める(表示の都合で版を書き換えない)。
// 予想なし/事前/展示後/事後研究を混同しないための共通ラベル。
export function forecastVersion(revision) {
  const value = String(revision || '');
  if (/^V9/i.test(value)) return 'V9';
  if (/^V8/i.test(value)) return 'V8';
  return '';
}

export function forecastStageLabel({forecast = null, final = false, activePred = null} = {}) {
  if (!forecast) return activePred ? 'V5 展開' : '予想なし';
  const head = [forecastVersion(forecast.revision), final ? '展示後' : '事前'].filter(Boolean).join(' ');
  return forecast.record_mode === 'REPLAY' ? `${head}・事後研究` : head;
}