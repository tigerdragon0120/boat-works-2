// 選手研究室: 確定着順から数える実測集計(純粋関数)。
// 守る規則:
//  - 1レース1選手は (登録番号, 日付, 場, R) で1回だけ数える
//  - 着順率の分母は「着順が確定した出走」。欠場・失格・返還は分母から外し、件数を別に残す
//  - 枠番と実進入コースは別項目。片方が無い行を他方へ読み替えない
//  - 気象は同一レースの RESULT_ACTUAL のみ結合。無い行は欠損として数え、推定で埋めない
//  - 分母0は 0% ではなく null(未算出)。母数は必ず一緒に返す
//  - 公式値(勝率・得点率)は算出しない。ここは実測カウントだけを持つ
import { VENUE_NAME } from './venueLab.js';

// RACER_LAB_3: 攻守の内訳の分母を「同じ実進入で勝者の実コース・決まり手を確認できた
// 有効出走数」に変更した。旧分母(勝ち数・敗戦数)の累計は流用しない。
export const RACER_LAB_REVISION = 'RACER_LAB_3';
export const MIN_SAMPLE = 30;
export const MIN_REFERENCE = 10;

export const METHOD_LABELS = {
  ESCAPE: '逃げ', SASHI: '差し', MAKURI: 'まくり', MAKURISASHI: 'まくり差し',
  NUKI: '抜き', MEGUMARE: '恵まれ', UNKNOWN: '不明',
};
const METHOD_KEYS = { 逃げ: 'ESCAPE', 差し: 'SASHI', まくり: 'MAKURI', まくり差し: 'MAKURISASHI', 抜き: 'NUKI', 恵まれ: 'MEGUMARE' };
export const WIND_SPEED_BANDS = [[0, 2, '0〜2m'], [3, 4, '3〜4m'], [5, 99, '5m以上']];
export const WAVE_BANDS = [[0, 2, '0〜2cm'], [3, 4, '3〜4cm'], [5, 9, '5〜9cm'], [10, 999, '10cm以上']];
export const WATER_BANDS = [[-50, 14.999, '15℃未満'], [15, 19.999, '15〜19℃'], [20, 24.999, '20〜24℃'], [25, 99, '25℃以上']];

const band = (value, bands) => {
  const found = bands.find(([low, high]) => value >= low && value <= high);
  return found ? found[2] : null;
};
// Number(null)=0 / Number('')=0 を 0 として数えない。欠損は欠損のまま返す。
export const toNumber = (value) => {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const num = toNumber;
// 率は母数0でnull。件数が母数を超える保存値は不整合なので、100%で頭打ちにせずnullを返す
// (compactで落ちた0の復元は fillNumbers が担う。不整合の隠蔽とは分離する)。
const rate = (count, total) => {
  if (!(total > 0)) return null;
  const value = Number(count);
  if (!Number.isFinite(value) || value < 0 || value > total) return null;
  return Math.round((value / total) * 1000) / 10;
};

export const emptyCounters = () => ({
  runs: 0, wins: 0, second: 0, third: 0, st_sum: 0, st_n: 0,
  absent: 0, disqualified: 0, no_finish: 0, returned: 0,
  weather_joined: 0, weather_missing: 0,
  // 攻守の内訳(②)。母数(known)を必ず併記し、確認できた行だけで数える。
  course_methods: {}, loss_cause: {}, loss_known: 0, escape_known: 0, escape_hits: 0,
  // コース別の分母(決まり手を確認できた有効出走数)。0件と未取得を区別するため必ず併記する。
  course_method_known_runs: {},
  venue: {}, course: {}, frame: {}, methods: {}, wind: {}, wind_speed: {}, wave: {}, water: {},
});

/** レース識別子(日付|場|R)。寄与と勝者文脈の突合に使う。 */
export const raceKeyOf = (row) => `${String(row?.race_date ?? '')}_${String(row?.venue_code ?? '').padStart(2, '0')}_${String(Number(row?.race_number) || 0).padStart(2, '0')}`;

const bucket = () => ({ runs: 0, wins: 0, second: 0, third: 0, st_sum: 0, st_n: 0 });
const bump = (row, finish, st) => {
  row.runs += 1;
  if (finish === 1) row.wins += 1;
  else if (finish === 2) row.second += 1;
  else if (finish === 3) row.third += 1;
  if (st != null) { row.st_sum += st; row.st_n += 1; }
};
const slot = (map, key) => map[key] || (map[key] = bucket());

/** One row per racer-race. A duplicated key keeps the row that actually has a finish. */
export function dedupeHistory(rows = []) {
  const kept = new Map();
  let removed = 0;
  for (const row of rows) {
    const reg = String(row?.registration_number ?? '').trim();
    const date = String(row?.race_date ?? '');
    if (!reg || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const key = `${reg}|${date}|${String(row.venue_code ?? '').padStart(2, '0')}|${Number(row.race_number) || 0}`;
    const current = kept.get(key);
    if (!current) { kept.set(key, row); continue; }
    removed += 1;
    const score = (r) => (toNumber(r.finish_order) != null ? 4 : 0) + (toNumber(r.st) != null ? 2 : 0)
      + (r.is_absent === true ? 1 : 0) + (r.is_disqualified === true ? 1 : 0);
    const a = score(row), b = score(current);
    if (a > b || (a === b && String(row.updated_date || row.created_date || '') > String(current.updated_date || current.created_date || ''))) {
      kept.set(key, row);
    }
  }
  return { rows: [...kept.values()], removed };
}

/**
 * Merge one settled racer-race into counters. `weather` = same-race RESULT_ACTUAL row.
 * `context` = 同一レースの勝者(実進入・決まり手)が1件に確定した時だけ渡す。
 */
export function applyHistoryRow(counters, row, weather = null, context = null) {
  const finish = num(row?.finish_order);
  if (row?.is_absent === true) { counters.absent += 1; return counters; }
  if (row?.is_disqualified === true) { counters.disqualified += 1; return counters; }
  if (row?.finish_status && /返還|REFUND/i.test(String(row.finish_status))) { counters.returned += 1; return counters; }
  if (finish == null || finish < 1 || finish > 6) { counters.no_finish += 1; return counters; }

  const st = num(row?.st);
  counters.runs += 1;
  if (finish === 1) counters.wins += 1;
  else if (finish === 2) counters.second += 1;
  else if (finish === 3) counters.third += 1;
  if (st != null) { counters.st_sum += st; counters.st_n += 1; }

  const venue = String(row?.venue_code ?? '').padStart(2, '0');
  if (VENUE_NAME[venue]) bump(slot(counters.venue, venue), finish, st);
  const course = num(row?.course);
  if (course != null && course >= 1 && course <= 6) bump(slot(counters.course, String(course)), finish, st);
  const boat = num(row?.boat_number);
  if (boat != null && boat >= 1 && boat <= 6) bump(slot(counters.frame, String(boat)), finish, st);
  if (finish === 1) {
    const key = METHOD_KEYS[String(row?.winning_method || '').trim()] || 'UNKNOWN';
    counters.methods[key] = (counters.methods[key] || 0) + 1;
  }

  // 攻守の内訳(②)。勝者と決まり手が同一レースで1件に確定した時だけ数え、
  // 欠損・重複・返還は分母に入れない(枠番での代用もしない)。
  if (context && course != null && course >= 1 && course <= 6) {
    counters.course_methods = counters.course_methods || {};
    counters.loss_cause = counters.loss_cause || {};
    counters.course_method_known_runs = counters.course_method_known_runs || {};
    // 分母は「同じ実進入の有効出走のうち、勝者の実コースと決まり手が確認できた数」。
    // 勝ち数・敗戦数ではないため、0勝のレースも分母に入る。
    const knownKey = String(course);
    counters.course_method_known_runs[knownKey] = (counters.course_method_known_runs[knownKey] || 0) + 1;
    const own = METHOD_KEYS[String(row?.winning_method || '').trim()] || null;
    // 2〜6コースの自身の決まり手勝利(分母は上の確認済み出走数)。
    if (finish === 1 && own) {
      const bucketRow = counters.course_methods[String(course)] || (counters.course_methods[String(course)] = {});
      bucketRow[own] = (bucketRow[own] || 0) + 1;
    }
    // 1コース敗因(分母は確認済み出走数。敗戦数だけを分母にしない)。
    if (course === 1 && finish !== 1 && context.winner_method) {
      counters.loss_cause[context.winner_method] = (counters.loss_cause[context.winner_method] || 0) + 1;
      counters.loss_known += 1;
    }
    // 2コース逃がし(分母は勝者の実進入と決まり手が確認できた実2コース出走数)。
    if (course === 2 && context.winner_course != null && context.winner_method) {
      counters.escape_known += 1;
      if (context.winner_course === 1 && context.winner_method === 'ESCAPE') counters.escape_hits += 1;
    }
  }

  const windSpeed = num(weather?.wind_speed);
  const wave = num(weather?.wave_height);
  const water = num(weather?.water_temp);
  const iconCode = num(weather?.wind_icon_code);
  if (windSpeed == null && wave == null && water == null) { counters.weather_missing += 1; return counters; }
  counters.weather_joined += 1;
  const codeKey = iconCode == null ? 'NA' : String(iconCode);
  bump(slot(counters.wind, codeKey), finish, st);
  const speedBand = windSpeed == null ? null : band(windSpeed, WIND_SPEED_BANDS);
  if (speedBand) bump(slot(counters.wind_speed, speedBand), finish, st);
  const waveBand = wave == null ? null : band(wave, WAVE_BANDS);
  if (waveBand) bump(slot(counters.wave, waveBand), finish, st);
  const waterBand = water == null ? null : band(water, WATER_BANDS);
  if (waterBand) bump(slot(counters.water, waterBand), finish, st);
  return counters;
}

const addNumbers = (a = {}, b = {}) => {
  const out = { ...a };
  for (const [key, value] of Object.entries(b || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value)) out[key] = addNumbers(a?.[key] || {}, value);
    else if (typeof value === 'number') out[key] = (Number(a?.[key]) || 0) + value;
    else if (value != null) out[key] = value;
  }
  return out;
};

/** Additive merge so the daily job can append a delta without re-reading all history. */
export function mergeCounters(existing, delta) {
  const base = existing && typeof existing === 'object' ? existing : emptyCounters();
  return addNumbers(base, delta);
}

// ---- 日別寄与(第4段階) ----
// applied_dates(処理済み日付)だけでは、当日の後続レース追加や後日の訂正を検出できない。
// 日付ごとの確定内容ハッシュと寄与を持ち、その日の寄与だけを置換する。
// 合算は日付キーの置換なので、同じ日を何度処理しても二重加算にならない。

/** 32bit FNV-1a。内容の同一性判定用(暗号用途ではない)。 */
const hash32 = (text) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

/** 0件・空バケツを落として保存量を抑える。合算結果は変わらない。 */
export function compactCounters(counters) {
  const out = {};
  for (const [key, value] of Object.entries(counters || {})) {
    if (value && typeof value === 'object') {
      const nested = compactCounters(value);
      if (Object.keys(nested).length) out[key] = nested;
    } else if (typeof value === 'number' && value !== 0) out[key] = value;
    else if (typeof value === 'string' && value) out[key] = value;
  }
  return out;
}

// ---- 保存済みカウンタの復元 ----
// compactCounters は 0 を落とすため、保存値をそのまま足すと undefined が混ざり
// 率が NaN(表示は「—」)になる。数える前に必ず既知のキーを0で補う。

const COUNTER_KEYS = ['runs', 'wins', 'second', 'third', 'st_sum', 'st_n', 'absent', 'disqualified',
  'no_finish', 'returned', 'weather_joined', 'weather_missing', 'loss_known', 'escape_known', 'escape_hits'];
const BUCKET_KEYS = ['runs', 'wins', 'second', 'third', 'st_sum', 'st_n'];

const fillNumbers = (row, keys) => keys.reduce((acc, key) => {
  const value = toNumber(row?.[key]);
  acc[key] = value == null ? 0 : value;
  return acc;
}, {});

const fillBuckets = (map) => Object.entries(map && typeof map === 'object' ? map : {})
  .reduce((acc, [key, row]) => {
    if (row && typeof row === 'object') acc[key] = fillNumbers(row, BUCKET_KEYS);
    return acc;
  }, {});

const fillNumericMap = (map) => Object.entries(map && typeof map === 'object' ? map : {})
  .reduce((acc, [key, value]) => {
    const parsed = toNumber(value);
    if (parsed != null) acc[key] = parsed;
    return acc;
  }, {});

const fillMethodCounts = (map) => Object.entries(map && typeof map === 'object' ? map : {})
  .reduce((acc, [key, value]) => {
    const counts = Object.entries(value && typeof value === 'object' ? value : {})
      .reduce((inner, [method, count]) => {
        const parsed = toNumber(count);
        if (parsed != null) inner[method] = parsed;
        return inner;
      }, {});
    if (Object.keys(counts).length) acc[key] = counts;
    return acc;
  }, {});

/** 保存時に0を落としたカウンタを、数える前の形に戻す(欠損キーは0)。 */
export function normalizeCounters(counters) {
  const methods = Object.entries(counters?.methods && typeof counters.methods === 'object' ? counters.methods : {})
    .reduce((acc, [key, value]) => {
      const count = toNumber(value);
      if (count != null) acc[key] = count;
      return acc;
    }, {});
  return {
    ...fillNumbers(counters, COUNTER_KEYS),
    venue: fillBuckets(counters?.venue),
    course: fillBuckets(counters?.course),
    frame: fillBuckets(counters?.frame),
    wind: fillBuckets(counters?.wind),
    wind_speed: fillBuckets(counters?.wind_speed),
    wave: fillBuckets(counters?.wave),
    water: fillBuckets(counters?.water),
    methods,
    course_methods: fillMethodCounts(counters?.course_methods),
    loss_cause: fillMethodCounts({all: counters?.loss_cause}).all || {},
    course_method_known_runs: fillNumericMap(counters?.course_method_known_runs),
  };
}

/**
 * 保存済みカウンタの整合性検査。件数が母数を超える・ST件数が走数を超える等は
 * 「率を出せない状態」として明示する(0で埋めて正常に見せない)。
 */
export function checkCounters(counters) {
  const c = normalizeCounters(counters);
  const reasons = [];
  const bucketCheck = (label, row) => {
    if (!row) return;
    if (row.wins < 0 || row.second < 0 || row.third < 0) reasons.push(`${label}: 件数が負`);
    if (row.wins + row.second + row.third > row.runs) reasons.push(`${label}: 1〜3着の合計が出走数を超過`);
    if (row.st_n > row.runs) reasons.push(`${label}: ST件数が出走数を超過`);
  };
  bucketCheck('全体', c);
  for (const key of ['venue', 'course', 'frame', 'wind', 'wind_speed', 'wave', 'water']) {
    for (const [k, row] of Object.entries(c[key] || {})) bucketCheck(`${key}:${k}`, row);
  }
  const methodWins = Object.values(c.methods || {}).reduce((sum, value) => sum + (Number(value) || 0), 0);
  if (methodWins > c.wins) reasons.push('決まり手の合計が勝ち数を超過');
  // 攻守の内訳は「確認できた有効出走数」を分母にする。分母を超える内訳は不整合。
  const knownRuns = c.course_method_known_runs || {};
  for (const [course, row] of Object.entries(c.course_methods || {})) {
    const wins = Object.values(row || {}).reduce((sum, value) => sum + (Number(value) || 0), 0);
    if (wins > (Number(knownRuns[course]) || 0)) reasons.push(`コース${course}の決まり手が確認済み出走数を超過`);
  }
  if (c.escape_hits > (Number(knownRuns['2']) || 0)) reasons.push('2コース逃がしの件数が母数を超過');
  if (c.loss_known > (Number(knownRuns['1']) || 0)) reasons.push('1コース敗因の母数が確認済み出走数を超過');
  return { consistent: reasons.length === 0, reasons: reasons.slice(0, 6) };
}

/** 1日分の確定内容ハッシュ。追加・訂正・取消・気象の後着のいずれでも値が変わる。 */
export function dayContentHash(rows = [], weatherOf = null) {
  const parts = rows.map((row) => [
    String(row?.registration_number ?? '').trim(),
    String(row?.venue_code ?? '').padStart(2, '0'),
    Number(row?.race_number) || 0,
    Number(row?.boat_number) || 0,
    Number.isFinite(Number(row?.course)) ? Number(row.course) : '',
    Number.isFinite(Number(row?.finish_order)) ? Number(row.finish_order) : '',
    Number.isFinite(Number(row?.st)) ? Number(row.st) : '',
    String(row?.winning_method ?? ''),
    row?.is_absent === true ? 'A' : '',
    row?.is_disqualified === true ? 'D' : '',
    String(row?.finish_status ?? ''),
  ].join(',')).sort();
  if (typeof weatherOf !== 'function') return hash32(parts.join('|'));
  // 気象の後着・訂正でも寄与が変わるため、結合に使った気象行を署名に含める。
  const weather = rows.map((row) => {
    const observed = weatherOf(row);
    return observed
      ? [raceKeyOf(row), observed.quality ?? '', observed.wind_icon_code ?? '', observed.wind_speed ?? '',
        observed.wave_height ?? '', observed.water_temp ?? ''].join(',')
      : [raceKeyOf(row), 'NO_WEATHER'].join(',');
  }).sort();
  return hash32(`${parts.join('|')}#${weather.join('|')}`);
}

/**
 * 同一レースの勝者文脈。1着が1件だけ・実進入と決まり手が確認できた時だけ作る。
 * 1着の重複・欠落は保留(null)とし、勝者を推測で選ばない。
 */
export function raceContexts(rows = []) {
  const groups = new Map();
  for (const row of rows) {
    const key = raceKeyOf(row);
    if (!key) continue;
    const list = groups.get(key) || [];
    list.push(row);
    groups.set(key, list);
  }
  const out = new Map();
  for (const [key, group] of groups) {
    const winners = group.filter((row) => toNumber(row?.finish_order) === 1
      && row?.is_absent !== true && row?.is_disqualified !== true && !isRefundRow(row));
    if (winners.length !== 1) { out.set(key, null); continue; }
    const winner = winners[0];
    const course = toNumber(winner?.course);
    const method = METHOD_KEYS[String(winner?.winning_method || '').trim()] || null;
    out.set(key, course != null && course >= 1 && course <= 6 && method ? {winner_course: course, winner_method: method} : null);
  }
  return out;
}

/** 1日分の寄与を選手ごとに作る。 */
export function dayContributions(rows = [], weatherOf = () => null) {
  const contexts = raceContexts(rows);
  const out = new Map();
  for (const row of rows) {
    const reg = String(row?.registration_number ?? '').trim();
    if (!reg) continue;
    const target = out.get(reg) || emptyCounters();
    applyHistoryRow(target, row, weatherOf(row), contexts.get(raceKeyOf(row)) || null);
    out.set(reg, target);
  }
  return out;
}

/**
 * 旧分母(勝ち数・敗戦数)で数えた攻守の内訳は合算に混ぜない。
 * 分母キーを持たない日の寄与は、内訳ごと落として「未取得」として扱う。
 */
const withoutLegacyMethodSplit = (day) => {
  if (!day || typeof day !== 'object') return day;
  if (day.course_method_known_runs && typeof day.course_method_known_runs === 'object') return day;
  const {course_methods, loss_cause, loss_known, escape_known, escape_hits, ...rest} = day;
  return rest;
};

/** days(日付→寄与)を合算する。日付キーの置換なので二重加算しない。 */
export function mergeDays(days = {}) {
  let total = emptyCounters();
  for (const key of Object.keys(days || {}).sort()) total = mergeCounters(total, withoutLegacyMethodSplit(days[key]));
  return total;
}

const rateRows = (map, keys, extra = {}) => keys.map((key) => {
  const row = fillNumbers(map?.[key], BUCKET_KEYS);
  return {
    ...extra, key,
    runs: row.runs, wins: row.wins, second: row.second, third: row.third,
    first_rate: rate(row.wins, row.runs),
    top2_rate: rate(row.wins + row.second, row.runs),
    top3_rate: rate(row.wins + row.second + row.third, row.runs),
    avg_st: row.st_n ? Math.round((row.st_sum / row.st_n) * 1000) / 1000 : null,
    st_n: row.st_n,
  };
});
const conditionRows = (map, labelOf) => Object.entries(map || {})
  .map(([key, value]) => {
    const row = fillNumbers(value, BUCKET_KEYS);
    return {
      key, label: labelOf(key), runs: row.runs, wins: row.wins,
      first_rate: rate(row.wins, row.runs),
      top3_rate: rate(row.wins + row.second + row.third, row.runs),
      avg_st: row.st_n ? Math.round((row.st_sum / row.st_n) * 1000) / 1000 : null,
      st_n: row.st_n,
    };
  })
  .sort((a, b) => b.runs - a.runs);

const windLabel = (key) => (key === 'NA' ? '風向コード未取得' : `公式風向コード${key}（向きは未判定）`);

/** Display-ready summary. Every rate keeps its denominator (runs). */
export function summarize(counters) {
  // 保存値は0を落として圧縮されているため、数える前に欠損キーを0で復元する。
  const c = normalizeCounters(counters);
  // 復元しても説明できない保存値(件数が母数を超える等)は、率を出さずに不整合として示す。
  const quality = checkCounters(counters);
  const venueKeys = Object.keys(VENUE_NAME).filter((code) => (c.venue?.[code]?.runs || 0) > 0).sort();
  const venues = rateRows(c.venue, venueKeys, {}).map((row) => ({ ...row, venue_code: row.key, venue_name: VENUE_NAME[row.key] }))
    .sort((a, b) => b.runs - a.runs);
  const methodWins = Object.values(c.methods || {}).reduce((sum, value) => sum + (Number(value) || 0), 0);
  const methods = Object.keys(METHOD_LABELS).map((key) => {
    const count = Number(c.methods?.[key]) || 0;
    return { key, label: METHOD_LABELS[key], count, share: rate(count, methodWins) };
  }).filter((row) => row.count > 0).sort((a, b) => b.count - a.count);
  const outside = ['3', '4', '5', '6'].reduce((acc, key) => {
    const row = fillNumbers(c.course?.[key], BUCKET_KEYS);
    acc.runs += row.runs; acc.wins += row.wins; acc.top2 += row.wins + row.second; acc.top3 += row.wins + row.second + row.third;
    return acc;
  }, { runs: 0, wins: 0, top2: 0, top3: 0 });
  return {
    data_quality: quality,
    overall: {
      runs: c.runs, wins: c.wins, second: c.second, third: c.third,
      first_rate: rate(c.wins, c.runs), top2_rate: rate(c.wins + c.second, c.runs), top3_rate: rate(c.wins + c.second + c.third, c.runs),
      avg_st: c.st_n ? Math.round(c.st_sum / c.st_n * 1000) / 1000 : null, st_n: c.st_n,
      inconsistent: !quality.consistent,
    },
    by_venue: venues,
    by_course: rateRows(c.course, ['1', '2', '3', '4', '5', '6']).map((row) => ({ ...row, course: Number(row.key) })),
    by_frame: rateRows(c.frame, ['1', '2', '3', '4', '5', '6']).map((row) => ({ ...row, boat: Number(row.key) })),
    outside: { runs: outside.runs, wins: outside.wins, first_rate: rate(outside.wins, outside.runs), top3_rate: rate(outside.top3, outside.runs) },
    methods: { wins: methodWins, items: methods },
    conditions: {
      wind: conditionRows(c.wind, windLabel),
      wind_speed: conditionRows(c.wind_speed, (key) => `風速${key}`),
      wave: conditionRows(c.wave, (key) => `波高${key}`),
      water: conditionRows(c.water, (key) => `水温${key}`),
      joined: c.weather_joined || 0,
      missing: c.weather_missing || 0,
    },
    excluded: {
      absent: c.absent || 0, disqualified: c.disqualified || 0,
      no_finish: c.no_finish || 0, returned: c.returned || 0,
    },
  };
}

/** 返還・欠場・失格・着順未確定は「数える走」から外す(件数は別項目で数える)。 */
export const isRefundRow = (row) => !!(row?.finish_status && /返還|REFUND/i.test(String(row.finish_status)));
const validRow = (row) => {
  const finish = toNumber(row?.finish_order);
  return finish != null && finish >= 1 && finish <= 6
    && row?.is_absent !== true && row?.is_disqualified !== true && !isRefundRow(row);
};

function windowOf(rows, size, label) {
  const target = rows.slice(0, size);
  const valid = target.filter(validRow);
  const wins = valid.filter((row) => Number(row.finish_order) === 1).length;
  const second = valid.filter((row) => Number(row.finish_order) === 2).length;
  const third = valid.filter((row) => Number(row.finish_order) === 3).length;
  const stValues = valid.map((row) => num(row.st)).filter((value) => value != null);
  return {
    label, size, races: target.length, runs: valid.length,
    wins, second, third,
    first_rate: rate(wins, valid.length), top2_rate: rate(wins + second, valid.length), top3_rate: rate(wins + second + third, valid.length),
    avg_st: stValues.length ? Math.round((stValues.reduce((a, b) => a + b, 0) / stValues.length) * 1000) / 1000 : null,
    st_n: stValues.length,
    excluded: target.length - valid.length,
    period_from: target.length ? target.map((row) => row.race_date).filter(Boolean).sort()[0] : null,
    period_to: target.length ? target.map((row) => row.race_date).filter(Boolean).sort().at(-1) : null,
  };
}

/** 直近N走は保存済みの着順行から数える(新しい順に渡す)。 */
export function recentWindows(rows = []) {
  return {
    d10: windowOf(rows, 10, '直近10走'),
    d30: windowOf(rows, 30, '直近30走'),
    d90: windowOf(rows, 90, '直近90走'),
  };
}

/** 同一開催(場×シリーズ)の節間成績。開催の識別はRaceのseries_nameを使う。 */
export function meetSummary(rows = [], races = []) {
  const byKey = new Map((races || []).map((race) => [String(race.race_key), race]));
  const withSeries = rows
    .map((row) => ({ row, race: byKey.get(`${row.race_date}_${String(row.venue_code).padStart(2, '0')}_${String(Number(row.race_number)).padStart(2, '0')}`) }))
    .filter((item) => item.race?.series_name);
  if (!withSeries.length) return null;
  const latest = withSeries.slice().sort((a, b) => String(b.row.race_date).localeCompare(String(a.row.race_date)))[0];
  const series = String(latest.race.series_name);
  const venue = String(latest.row.venue_code).padStart(2, '0');
  const members = withSeries.filter((item) => String(item.race.series_name) === series && String(item.row.venue_code).padStart(2, '0') === venue)
    .sort((a, b) => String(a.row.race_date).localeCompare(String(b.row.race_date)) || Number(a.row.race_number) - Number(b.row.race_number));
  const rowsOnly = members.map((item) => item.row);
  const valid = rowsOnly.filter(validRow);
  const wins = valid.filter((row) => Number(row.finish_order) === 1).length;
  const stValues = valid.map((row) => num(row.st)).filter((value) => value != null);
  return {
    series_name: series,
    venue_code: venue,
    venue_name: VENUE_NAME[venue] || venue,
    race_date: latest.row.race_date,
    races: valid.length,
    wins,
    first_rate: rate(wins, valid.length),
    top3_rate: rate(valid.filter((row) => Number(row.finish_order) <= 3).length, valid.length),
    avg_st: stValues.length ? Math.round((stValues.reduce((a, b) => a + b, 0) / stValues.length) * 1000) / 1000 : null,
    st_n: stValues.length,
    finishes: rowsOnly.map((row) => ({ race_number: Number(row.race_number), race_date: row.race_date, finish: num(row.finish_order), st: num(row.st), course: num(row.course) })),
  };
}

/** 実績から言えること。母数10件未満は出さない(小標本は参考表示)。因果・予測とは書かない。 */
export function buildFindings(summary) {
  const findings = [];
  const push = (key, text, sample, confound) => findings.push({ key, text, sample, level: sample >= MIN_SAMPLE ? 'OK' : 'REFERENCE', confound });
  const overall = summary?.overall || {};
  const c1 = (summary?.by_course || []).find((row) => row.course === 1);
  if (c1?.runs >= MIN_REFERENCE && c1.first_rate != null) {
    const diff = overall.first_rate != null ? Math.round((c1.first_rate - overall.first_rate) * 10) / 10 : null;
    push('COURSE1', `1コース進入時の1着率は${c1.first_rate}%（n=${c1.runs}${diff != null ? `、全コース通算${overall.first_rate}%との差${diff > 0 ? '+' : ''}${diff}pt` : ''}）`, c1.runs,
      '進入コースは番組編成と枠順で決まるため、コース別の差は選手の能力差だけではありません。');
  }
  const outside = summary?.outside;
  if (outside?.runs >= MIN_REFERENCE && outside.first_rate != null) {
    push('OUTSIDE', `3コース以降の進入では1着率${outside.first_rate}%・3連対率${outside.top3_rate}%（n=${outside.runs}）`, outside.runs,
      '外コースは進入機会そのものが少なく、相手関係や枠順の影響を強く受けます。');
  }
  const methods = summary?.methods;
  if (methods?.wins >= MIN_REFERENCE) {
    const top = methods.items[0];
    if (top) push('METHOD', `勝利${methods.wins}件のうち最多は「${top.label}」で${top.count}件（${top.share}%）`, methods.wins,
      '決まり手はそのレースの進入・展示・相手関係で変わります。選手固有の型として断定はできません。');
  }
  const venues = summary?.by_venue || [];
  const main = venues[0];
  if (main?.runs >= MIN_REFERENCE && overall.first_rate != null) {
    const diff = Math.round((main.first_rate - overall.first_rate) * 10) / 10;
    push('VENUE', `最も出走が多い${main.venue_name}（n=${main.runs}）では1着率${main.first_rate}%（通算${overall.first_rate}%との差${diff > 0 ? '+' : ''}${diff}pt）`, main.runs,
      '場ごとの出走数・相手層・期間が異なるため、場別の差は当地適性だけを示すものではありません。');
  }
  const tempGroups = (summary?.conditions?.water || []).filter((row) => row.runs >= MIN_REFERENCE && row.first_rate != null);
  if (tempGroups.length >= 2) {
    const best = tempGroups.slice().sort((a, b) => b.first_rate - a.first_rate)[0];
    const worst = tempGroups.slice().sort((a, b) => a.first_rate - b.first_rate)[0];
    push('CONDITION', `${best.label}で1着率${best.first_rate}%（n=${best.runs}）、${worst.label}で${worst.first_rate}%（n=${worst.runs}）`, Math.min(best.runs, worst.runs),
      '水温帯は季節と場に強く結びつくため、条件そのものの効果とは切り分けられません。');
  }
  if (overall.st_n >= MIN_REFERENCE && overall.avg_st != null) {
    push('ST', `平均STは${overall.avg_st.toFixed(3)}（ST記録のある${overall.st_n}走）`, overall.st_n,
      'STは艇・進入・展示で変動し、レース全体の平均STも時期で動きます。');
  }
  return findings;
}