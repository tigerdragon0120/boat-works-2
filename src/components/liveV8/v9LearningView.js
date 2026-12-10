// Formatting helpers for the V9 learning panel (admin verification screen).
export const MODEL_STATUS_LABEL = {
  VALIDATED: '検証済み（候補・本番未使用）',
  REJECTED: '不採用（基準を上回らず）',
  INSUFFICIENT_DATA: 'データ不足',
  INSUFFICIENT_SAMPLE: '検証期間が不足',
  UNAVAILABLE: '未作成',
};
export const MODEL_STATUS_CLASS = {
  VALIDATED: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  REJECTED: 'bg-rose-50 text-rose-800 border-rose-200',
  INSUFFICIENT_DATA: 'bg-amber-50 text-amber-900 border-amber-200',
  INSUFFICIENT_SAMPLE: 'bg-amber-50 text-amber-900 border-amber-200',
  UNAVAILABLE: 'bg-slate-50 text-slate-700 border-slate-200',
};
export const pct = (part, total) => (total > 0 ? `${(part / total * 100).toFixed(1)}%` : '—');
export const rate = value => (typeof value === 'number' && Number.isFinite(value)
  ? `${(value * 100).toFixed(1)}%` : '—');
export const score = value => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(3) : '—');
export const num = value => (typeof value === 'number' && Number.isFinite(value)
  ? Math.round(value).toLocaleString('ja-JP') : '—');
export const yen = value => (typeof value === 'number' && Number.isFinite(value)
  ? `${Math.round(value).toLocaleString('ja-JP')}円` : '—');
export const windLabel = key => {
  const labels = {HEADWIND: '向かい風', TAILWIND: '追い風', CROSSWIND: '横風', CALM: '無風', MISSING: '未取得'};
  if (!key) return '—';
  if (labels[key]) return labels[key];
  return key.startsWith('RAW:') ? `公式風向 ${key.slice(4)}` : key;
};
export const bands = summary => summary?.bands || [];
export const headCourses = summary => summary?.head_course || [];
export const topVenues = (summary, limit = 8) => (summary?.venues || []).slice(0, limit);
export const topWinds = (summary, limit = 5) => (summary?.wind || []).filter(row => row.races > 0).slice(0, limit);
export const topMethods = (summary, limit = 6) => (summary?.methods || []).slice(0, limit);