// 保存済み予想の「検証済み実進入」集計(ACTUAL_COURSE_METHOD_1)から、表示用の率を組み立てる。
// 率は必ず集計側が返した母数で割る。母数0はnull(—)とし、0.0%とは区別する。
export const SMALL_SAMPLE_RUNS = 20;
export const METHOD_COLUMNS = [
  {key: '差し', short: '差し', beaten: '差され'},
  {key: 'まくり', short: 'まく', beaten: 'まくられ'},
  {key: 'まくり差し', short: 'まく差', beaten: 'まくり差され'},
];

// 表示できる状態かどうかと、表示できない理由(データ不足を数字で埋めない)。
export const BLOCK_STATUS = {
  READY: {show: true, short: null, note: null},
  NO_SAVED_EVIDENCE: {show: false, short: '蓄積中', note: '蓄積中（この予想に実進入の実績なし）'},
  IDENTITY_MISMATCH: {show: false, short: '登録番号不一致', note: '登録番号が一致しないため不使用'},
  CONTRACT_MISMATCH: {show: false, short: '形式不一致', note: '集計形式が異なるため不使用'},
  STALE: {show: false, short: '時点不一致', note: '予想時点より後の情報のため不使用'},
  NO_RECORDS: {show: false, short: '蓄積中', note: '蓄積中（有効な実進入の記録なし）'},
  NO_COURSE: {show: false, short: '進入未確定', note: '参照コースが未確定'},
  NO_COURSE_RECORDS: {show: false, short: '蓄積中', note: '蓄積中（このコースの記録なし）'},
};

const percent = (hits, denom) => (Number.isFinite(hits) && Number.isFinite(denom) && denom > 0
  ? Math.round((hits / denom) * 1000) / 10 : null);

/** 1艇ぶんの表示行。1コースは敗因、2〜6コースは自分の決まり手。 */
export function methodRow(boat = {}) {
  const course = Number.isInteger(boat.course) ? boat.course : null;
  const sample = Number(boat.sample) || 0;
  const methodKnown = Number(boat.method_known) || 0;
  const status = BLOCK_STATUS[boat.status] || BLOCK_STATUS.NO_SAVED_EVIDENCE;
  const source = course === 1 ? boat.losses : boat.wins;
  const columns = METHOD_COLUMNS.map(column => {
    const hits = Number(source?.[column.key]) || 0;
    return {
      key: column.key,
      short: column.short,
      label: course === 1 ? column.beaten : column.key,
      hits,
      denom: methodKnown,
      rate: percent(hits, methodKnown),
      small: methodKnown > 0 && methodKnown < SMALL_SAMPLE_RUNS,
    };
  });
  const escapeHits = Number(boat.escape?.hits) || 0;
  const escapeDenom = Number(boat.escape?.denom) || 0;
  return {
    course,
    basis: boat.course_basis || null,
    sample,
    methodKnown,
    first: percent(Number(boat.first) || 0, sample),
    firstSmall: sample > 0 && sample < SMALL_SAMPLE_RUNS,
    columns,
    escape: course === 2
      ? {hits: escapeHits, denom: escapeDenom, rate: percent(escapeHits, escapeDenom),
        small: escapeDenom > 0 && escapeDenom < SMALL_SAMPLE_RUNS}
      : null,
    status: boat.status || null,
    available: status.show === true,
    short: status.short,
    note: status.note,
    // 枠番と実進入が違う艇は「進入変更」として明示する。
    changed: Number.isInteger(boat.boat_number) && course != null && boat.boat_number !== course,
  };
}

/** 表示中の予想IDに属する集計だけを選ぶ(別予想・別時点の数値を混ぜない)。 */
export function findMethodBlock(blocks, forecastId) {
  if (!forecastId || !Array.isArray(blocks)) return null;
  return blocks.find(block => block?.forecast_id === forecastId) || null;
}

export function formatRate(rate) {
  return Number.isFinite(rate) ? `${rate.toFixed(1)}%` : '—';
}

export function formatRuns(runs) {
  return Number.isFinite(runs) && runs > 0 ? `${runs}走` : '—';
}

export function methodBlockMeta(block) {
  return {
    period: block?.window_from && block?.window_to ? `${block.window_from}〜${block.window_to}` : null,
    asOf: block?.as_of || null,
    generatedAt: block?.generated_at || null,
    forecastRevision: block?.forecast_revision || null,
  };
}