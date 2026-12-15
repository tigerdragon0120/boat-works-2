// 研究室系の集計で共通に使う日付・引数ユーティリティ。
// 日次増分と過去遡りの両方で同じ境界の扱いにするため、ここに1つだけ置く。
import {readV8Rows} from './v8Repository.js';

export const RATE_HINT = /429|rate.?limit|too many/i;

/** 日付文字列(YYYY-MM-DD)を日単位で加減する。 */
export function shiftDate(date: string, days: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function clampNumber(min: number, max: number, value: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 明示された日付リストを検証・整列する。 */
export function sanitizeDates(input: any): string[] {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.filter((d: any) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort();
}

/** race_id の $in を分割して読む(1回のクエリを小さく保つ)。 */
export async function readByRaceIds(entity: any, ids: string[], fields: string[], budget: number, maxPages: number, chunkSize = 100) {
  const out: any[] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const rows = await readV8Rows(entity, {race_id: {$in: chunk}}, {budget, maxPages, fields});
    out.push(...rows);
  }
  return out;
}