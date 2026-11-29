// Admin research ledgers must reach an explicit final cursor before aggregation.
// Repeated, identical boundary rows are transport overlap, not extra races.
const canonical = value => JSON.stringify(value, (_key, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);

const timeout = (promise, milliseconds) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('全件取得が時間内に完了しませんでした。再取得してください。')), milliseconds); }),
  ]).finally(() => clearTimeout(timer));
};

export async function readResearchRows(entity, query, {
  pageSize = 200, maxPages = 100, timeoutMs = 45000, onProgress,
} = {}) {
  if (!entity || typeof entity.filter !== 'function' || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500
    || !Number.isInteger(maxPages) || maxPages < 1 || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('保存記録の取得設定が不正です。');
  }
  const deadline = Date.now() + timeoutMs;
  const rows = [], fingerprints = new Map(), cursors = new Set();
  let cursor;
  for (let index = 0; index < maxPages; index++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('全件取得が時間内に完了しませんでした。再取得してください。');
    const page = await timeout(entity.filter(query, {
      sort: '-created_date', limit: pageSize, ...(cursor ? { cursor } : {}),
    }), remaining);
    if (!page || !Array.isArray(page.items) || typeof page.has_more !== 'boolean' || page.items.length > pageSize) {
      throw new Error('保存記録の取得形式が不正です。全件確認できるまで集計を保留します。');
    }
    let added = 0;
    for (const row of page.items) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string' || !row.id.trim()) {
        throw new Error('保存記録に識別できない行があります。集計を保留します。');
      }
      const fingerprint = canonical(row);
      if (fingerprints.has(row.id)) {
        if (fingerprints.get(row.id) !== fingerprint) {
          throw new Error('同じ記録IDの内容が一致しません。再取得してください。');
        }
        continue;
      }
      fingerprints.set(row.id, fingerprint); rows.push(row); added++;
    }
    if (!page.has_more) {
      if (page.next_cursor != null && page.next_cursor !== '') {
        throw new Error('最終ページを確認できませんでした。再取得してください。');
      }
      onProgress?.({ pages: index + 1, rowCount: rows.length, complete: true });
      return rows;
    }
    if (!added || typeof page.next_cursor !== 'string' || !page.next_cursor.trim() || cursors.has(page.next_cursor)) {
      throw new Error('次のページを取得できませんでした。全件確認できるまで集計を保留します。');
    }
    cursors.add(page.next_cursor); cursor = page.next_cursor;
    onProgress?.({ pages: index + 1, rowCount: rows.length, complete: false });
  }
  throw new Error('取得が安全上限に達しました。全件確認できるまで集計を保留します。');
}

const time = value => {
  if (typeof value !== 'string' || !value) return 0;
  const parsed = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : value + 'Z');
  return Number.isFinite(parsed) ? parsed : 0;
};
const newest = (a, b) => time(a.generated_at) - time(b.generated_at)
  || time(a.created_date) - time(b.created_date) || String(a.id).localeCompare(String(b.id));

export function selectLatestTheoryTrials(rows, { model = 'OPEN', stage = 'FINAL' } = {}) {
  const byRace = new Map(), priority = { PRE: 1, FINAL: 2, LOCK: 3 };
  for (const row of rows || []) {
    if (row?.gender_model !== model || typeof row.race_key !== 'string' || !row.race_key) continue;
    if (stage === 'PRE' ? row.stage !== 'PRE' : !['FINAL', 'LOCK'].includes(row.stage)) continue;
    const prior = byRace.get(row.race_key);
    if (!prior || priority[row.stage] > priority[prior.stage]
      || (priority[row.stage] === priority[prior.stage] && newest(row, prior) > 0)) byRace.set(row.race_key, row);
  }
  return [...byRace.values()].sort((a, b) => newest(b, a));
}
