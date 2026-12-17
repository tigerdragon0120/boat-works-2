// 保存済み予想の「検証済み実進入」集計(ACTUAL_COURSE_METHOD_1)から、表示用の率を組み立てる。
// 率は必ず集計側が返した母数で割る。母数0はnull(—)とし、0.0%とは区別する。
export const SMALL_SAMPLE_RUNS = 20;
export const METHOD_COLUMNS = [
  {key: '差し', short: '差し', beaten: '差され'},
  {key: 'まくり', short: 'まく', beaten: 'まくられ'},
  {key: 'まくり差し', short: 'まく差', beaten: 'まくり差され'},
];
// 出典。保存予想時点の実進入と、研究室実測(確定結果の累計)を混ぜない。
export const METHOD_SOURCES = {
  saved: {key: 'saved', label: '保存予想時点', short: '保存時点'},
  lab: {key: 'lab', label: '研究室実測', short: '研究室'},
};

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
  LAB_READY: {show: true, short: null, note: null},
  LAB_NO_STAT: {show: false, short: '実測なし', note: '研究室実測にこの選手の記録がありません'},
  LAB_NO_COURSE_RECORDS: {show: false, short: '実測なし', note: '研究室実測にこのコースの記録がありません'},
  LAB_READ_FAILED: {show: false, short: '読取失敗', note: '研究室実測を読み取れませんでした'},
};
// 決まり手と逃がしを持たない出典で、その列が未取得である理由。
export const NO_METHOD_REASON = '未取得';
export const NO_ESCAPE_REASON = '未取得';

const percent = (hits, denom) => (Number.isFinite(hits) && Number.isFinite(denom) && denom > 0
  ? Math.round((hits / denom) * 1000) / 10 : null);

/** 1艇ぶんの表示行。1コースは敗因、2〜6コースは自分の決まり手。 */
export function methodRow(boat = {}) {
  const course = Number.isInteger(boat.course) ? boat.course : null;
  const sample = Number(boat.sample) || 0;
  const status = BLOCK_STATUS[boat.status] || BLOCK_STATUS.NO_SAVED_EVIDENCE;
  // 決まり手の内訳を持たない出典(研究室実測)は method_known が null になる。
  const hasMethods = Number.isInteger(boat.method_known);
  const methodKnown = hasMethods ? Number(boat.method_known) || 0 : 0;
  const source = course === 1 ? boat.losses : boat.wins;
  // 数字を出せない理由。行全体が使えない時は行の理由、使える時は列ごとの理由。
  const rowReason = status.show ? null : status.short;
  const columns = METHOD_COLUMNS.map(column => {
    const hits = Number(source?.[column.key]) || 0;
    const denom = hasMethods ? methodKnown : null;
    const rate = hasMethods ? percent(hits, methodKnown) : null;
    return {
      key: column.key,
      short: column.short,
      label: course === 1 ? column.beaten : column.key,
      hits,
      denom,
      rate,
      small: methodKnown > 0 && methodKnown < SMALL_SAMPLE_RUNS,
      reason: rate != null ? null : rowReason || NO_METHOD_REASON,
    };
  });
  const escapeHits = Number(boat.escape?.hits) || 0;
  const escapeDenom = Number(boat.escape?.denom) || 0;
  const escapeRate = course === 2 ? percent(escapeHits, escapeDenom) : null;
  return {
    course,
    basis: boat.course_basis || null,
    source: boat.source || 'V8PatternEvidence',
    sample,
    methodKnown,
    first: percent(Number(boat.first) || 0, sample),
    firstSmall: sample > 0 && sample < SMALL_SAMPLE_RUNS,
    firstReason: percent(Number(boat.first) || 0, sample) != null ? null : rowReason || NO_METHOD_REASON,
    columns,
    escape: course === 2
      ? {hits: escapeHits, denom: escapeDenom, rate: escapeRate,
        small: escapeDenom > 0 && escapeDenom < SMALL_SAMPLE_RUNS,
        reason: escapeRate != null ? null : rowReason || NO_ESCAPE_REASON}
      : null,
    status: boat.status || null,
    // 研究室実測が対象レース当日以降を含む場合の目印(予想時点の根拠ではない)。
    includesTargetRace: boat.includes_target_race === true,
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

/**
 * 表示中の予想に対応する集計を選ぶ。IDが欠けた応答でも、同じレース・同じ段階なら
 * その集計を使う(別レース・別段階の数値は決して混ぜない)。
 */
export function resolveMethodBlock(blocks, forecast) {
  if (!Array.isArray(blocks) || !blocks.length || !forecast) return null;
  return findMethodBlock(blocks, forecast.id)
    || blocks.find(block => block?.race_key && block.race_key === forecast.race_key && block?.stage === forecast.stage)
    || null;
}

export function formatRate(rate) {
  return Number.isFinite(rate) ? `${rate.toFixed(1)}%` : '—';
}

export function formatRuns(runs) {
  return Number.isFinite(runs) && runs > 0 ? `${runs}走` : '—';
}

/**
 * 集計の期間と時点。期間は艇ごとの記録に付くため、行から最小開始日・最大終了日を取る
 * (集計本体に期間が無い版でも「—」にせず、実際に数えた範囲を示す)。
 */
export function methodBlockMeta(block) {
  const rows = Array.isArray(block?.boats) ? block.boats : [];
  const dates = key => rows.map(row => row?.[key]).filter(value => typeof value === 'string' && value).sort();
  const from = dates('window_from')[0] || block?.window_from || null;
  const to = dates('window_to').at(-1) || block?.window_to || null;
  const asOf = dates('as_of').at(-1) || block?.as_of || null;
  return {
    period: from && to ? `${from}〜${to}` : null,
    asOf,
    generatedAt: block?.generated_at || null,
    forecastRevision: block?.forecast_revision || null,
    source: block?.source || 'V8PatternEvidence',
    isLab: block?.source === 'RACER_LAB_STAT',
  };
}