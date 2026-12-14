// 締切前にFINALを保存できなかった原因の分類記録。
// 予想・判定・検証には一切使わない。取得の遅れを後から切り分けるためだけに残す。
export const FORECAST_MISS_REVISION = 'V8_FORECAST_MISS_1';

const missKey = row => `${row.race_key}|${row.reason}`;

export async function recordForecastMisses(sr, {raceDate, rows = []} = {}) {
  const valid = (Array.isArray(rows) ? rows : []).filter(row =>
    row && typeof row.race_key === 'string' && row.race_key && typeof row.reason === 'string' && row.reason);
  if (!valid.length) return {saved: 0, created: 0, updated: 0};
  const keys = [...new Set(valid.map(missKey))];
  const read = await sr.V8ForecastMiss.filter({miss_key: {$in: keys}}, '-observed_at', 200)
    .catch(() => []);
  const current = new Map((Array.isArray(read) ? read : read?.items || []).map(row => [row.miss_key, row]));
  const creates = [], updates = [], seen = new Set();
  const observedAt = new Date().toISOString();
  for (const row of valid) {
    const key = missKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    const record = {
      miss_key: key, revision: FORECAST_MISS_REVISION,
      race_date: row.race_date || raceDate || null,
      race_key: row.race_key, venue_code: String(row.venue_code ?? ''),
      race_number: Number.isFinite(Number(row.race_number)) ? Number(row.race_number) : null,
      deadline: row.deadline || null, reason: row.reason,
      seconds_before_deadline: Number.isFinite(row.seconds_before_deadline) ? row.seconds_before_deadline : null,
      exhibition_committed_at: row.exhibition_committed_at || null,
      source_provider: row.source_provider || null,
      http_status: Number.isFinite(row.http_status) ? row.http_status : null,
      detail: row.detail ? String(row.detail).slice(0, 200) : null,
      observed_at: observedAt,
    };
    const found = current.get(key);
    if (found?.id) updates.push({id: found.id, ...record});
    else creates.push(record);
  }
  // 同じ原因は最新の観測で1行に保つ(履歴は増やさない)。
  if (creates.length) await sr.V8ForecastMiss.bulkCreate(creates).catch(() => null);
  if (updates.length) await sr.V8ForecastMiss.bulkUpdate(updates).catch(() => null);
  return {saved: creates.length + updates.length, created: creates.length, updated: updates.length};
}