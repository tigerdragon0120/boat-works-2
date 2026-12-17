// 保存済み予想に付随する「検証済み実進入」履歴から、コース別・決まり手別の内訳を数える。
// 予想・買い目・BUY判定には使わない表示専用の集計で、外部取得も履歴の全件走査もしない。
// 数えるのは実進入(actual_course)だけで、枠番(boat_number)とは区別する。
import {utcMs} from './v7FeatureObservation.js';
import {EMPIRICAL_HISTORY_REVISION, EMPIRICAL_METHODS, summarizeEmpiricalRacerRecords} from './v8EmpiricalHistory.js';

export const ACTUAL_COURSE_METHOD_REVISION = 'ACTUAL_COURSE_METHOD_1';
// 表示する3列。逃げ・抜き・恵まれは列にしない(1着率と母数には含まれる)。
export const METHOD_STAT_COLUMNS = ['差し', 'まくり', 'まくり差し'];
const ESCAPE_METHOD = '逃げ';

const rank = value => Number.isInteger(value) && value >= 1 && value <= 6;
const digits = value => String(value ?? '').replace(/[\s\u3000]/g, '');
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const methodCounts = () => Object.fromEntries(METHOD_STAT_COLUMNS.map(method => [method, 0]));

export function emptyMethodBlock() {
  return {sample: 0, first: 0, method_known: 0, wins: methodCounts(), losses: methodCounts()};
}

// 表示できない理由は status と reason の両方に同じコードで残す(数字で埋めない)。
const fail = (row, code) => ({...row, status: code, reason: code});

// 保存時点で検証済みの記録だけを残す(別人・同一レース・未来の情報を混ぜない)。
function usableRecords(value, {registration, forecast, at}) {
  const kept = [];
  let excluded = 0;
  for (const record of Array.isArray(value) ? value : []) {
    const available = utcMs(record?.available_at);
    const finished = utcMs(record?.result_finished_at);
    const future = [record?.available_at, record?.captured_at, record?.result_finished_at]
      .some(stamp => utcMs(stamp) > at);
    const sameRace = record?.race_id === forecast.race_id || record?.race_key === forecast.race_key;
    const method = record?.race_winning_method ?? null;
    if (typeof record?.evidence_id !== 'string' || !record.evidence_id || sameRace || future
      || digits(record?.registration_number) !== registration
      || record?.course_verified !== true || record?.course_source !== 'OFFICIAL_RESULT'
      || !rank(record?.actual_course) || !rank(record?.finish)
      || !rank(record?.winner_boat) || !rank(record?.winner_course)
      || !day(record?.race_date) || record.race_date > forecast.race_date
      || available == null || finished == null
      || (method != null && !EMPIRICAL_METHODS.includes(method))) {
      excluded++;
      continue;
    }
    kept.push(record);
  }
  return {records: kept, excluded};
}

export const LAB_METHOD_REVISION = 'LAB_COURSE_METHOD_3';
export const LAB_STAT_SOURCE = 'RACER_LAB_STAT';
// 日別寄与のカウンタは決まり手キー(ESCAPE等)で保存する。表示列は日本語の3列。
const LAB_METHOD_KEYS = {SASHI: '差し', MAKURI: 'まくり', MAKURISASHI: 'まくり差し'};

/**
 * 研究室実測(確定結果の累計)から、参照コースの1着率と、日別寄与で確認できた
 * 攻守の内訳(1コース敗因・2コース逃がし・2〜6コースの自身の決まり手勝利)を返す。
 * 内訳が無い保存値(旧集計)では作らず、未取得として明示する。
 * 保存予想時点の集計とは母数も期間も違うので、同じ表の同じ行に混ぜない。
 */
export function buildLabCourseMethodStats({forecast, stats = [], readError = null} = {}) {
  if (!forecast?.id || !forecast?.race_key) return null;
  const boats = Array.isArray(forecast?.racer_evidence?.boats) ? forecast.racer_evidence.boats : [];
  if (!boats.length) return null;
  const byReg = new Map();
  for (const row of Array.isArray(stats) ? stats : []) {
    const reg = digits(row?.registration_number);
    if (reg) byReg.set(reg, row);
  }
  const rows = boats.map(boat => {
    const registration = digits(boat?.registration_number);
    const course = rank(boat?.selected_course) ? boat.selected_course : null;
    const row = {
      boat_number: rank(boat?.boat_number) ? boat.boat_number : null,
      registration_number: registration || null,
      course, course_basis: boat?.selected_course_basis || null,
      source: LAB_STAT_SOURCE, status: null, reason: null,
      window_from: null, window_to: null, as_of: null, records: 0, excluded: 0,
      sample: null, first: null, method_known: null, known_runs: null, wins: null, losses: null, escape: null,
      // 研究室実測は予想時点より後の結果を含み得る。予想根拠に混ぜないための目印。
      includes_target_race: false,
    };
    if (readError) return fail(row, 'LAB_READ_FAILED');
    if (!/^\d{4}$/.test(registration)) return fail(row, 'IDENTITY_MISMATCH');
    const stat = byReg.get(registration);
    if (!stat) return fail(row, 'LAB_NO_STAT');
    row.window_from = day(stat.period_from) ? stat.period_from : null;
    row.window_to = day(stat.period_to) ? stat.period_to : null;
    row.as_of = typeof stat.built_at === 'string' ? stat.built_at : null;
    // 対象レース当日以降を集計期間に含む実測は「最新参考」であり、予想時点の根拠ではない。
    row.includes_target_race = !!(row.window_to && forecast.race_date && row.window_to >= forecast.race_date);
    if (!course) return fail(row, 'NO_COURSE');
    const counters = stat?.counters || {};
    const bucket = counters?.course?.[String(course)] || null;
    const runs = Number(bucket?.runs) || 0;
    row.records = runs;
    row.sample = runs;
    row.first = Number(bucket?.wins) || 0;
    if (!runs) return fail(row, 'LAB_NO_COURSE_RECORDS');
    // 攻守の内訳の分母は「同じ実進入で勝者の実コース・決まり手を確認できた有効出走数」。
    // 旧分母(勝ち数・敗戦数)しか持たない保存値では作らず、未取得として明示する。
    const knownRuns = counters?.course_method_known_runs && typeof counters.course_method_known_runs === 'object'
      ? Number(counters.course_method_known_runs[String(course)]) || 0 : 0;
    row.known_runs = knownRuns;
    if (knownRuns > 0) {
      row.method_known = knownRuns;
      if (course === 1) {
        row.losses = methodCounts();
        for (const [key, label] of Object.entries(LAB_METHOD_KEYS)) row.losses[label] = Number(counters?.loss_cause?.[key]) || 0;
      } else {
        const own = counters?.course_methods?.[String(course)] || null;
        row.wins = methodCounts();
        for (const [key, label] of Object.entries(LAB_METHOD_KEYS)) row.wins[label] = Number(own?.[key]) || 0;
      }
    }
    // 逃がしの分母も同じ確認済み出走数。母数を超える保存値は不整合なので作らない。
    if (course === 2 && knownRuns > 0) {
      const hits = Number(counters?.escape_hits) || 0;
      if (hits <= knownRuns) row.escape = {hits, denom: knownRuns};
    }
    row.status = 'LAB_READY';
    return row;
  });
  return {
    revision: LAB_METHOD_REVISION,
    source: LAB_STAT_SOURCE,
    forecast_id: forecast.id,
    forecast_revision: forecast.revision || null,
    race_id: forecast.race_id || null,
    race_key: forecast.race_key,
    race_date: forecast.race_date,
    stage: forecast.stage || null,
    generated_at: forecast.generated_at || null,
    boats: rows,
  };
}

/**
 * 1予想ぶんの展開データ。艇ごとに「参照コース」(予想が使った進入)の内訳だけを返す。
 * 率は表示側で母数から計算し、ここでは件数だけを持つ(0件と未取得を区別できるようにする)。
 */
export function buildActualCourseMethodStats(forecast) {
  const at = utcMs(forecast?.generated_at);
  if (!forecast?.id || !forecast?.race_key || !day(forecast?.race_date) || at == null) return null;
  const boats = Array.isArray(forecast?.racer_evidence?.boats) ? forecast.racer_evidence.boats : [];
  if (!boats.length) return null;
  const rows = boats.map(boat => {
    const registration = digits(boat?.registration_number);
    const course = rank(boat?.selected_course) ? boat.selected_course : null;
    const row = {
      boat_number: rank(boat?.boat_number) ? boat.boat_number : null,
      registration_number: registration || null,
      course, course_basis: boat?.selected_course_basis || null,
      status: null, reason: null,
      window_from: null, window_to: null, as_of: null, records: 0, excluded: 0,
      inward: 0, outward: 0, same: 0, escape: null,
      ...emptyMethodBlock(),
    };
    const frame = boat?.frame_tendencies;
    if (!frame) return fail(row, 'NO_SAVED_EVIDENCE');
    if (!/^\d{4}$/.test(registration) || digits(frame.registration_number) !== registration) return fail(row, 'IDENTITY_MISMATCH');
    if (frame.source !== 'V8PatternEvidence' || frame.empirical_history?.revision !== EMPIRICAL_HISTORY_REVISION) return fail(row, 'CONTRACT_MISMATCH');
    const asOf = utcMs(frame.as_of);
    const latest = frame.latest_source_at == null ? null : utcMs(frame.latest_source_at);
    row.as_of = asOf == null ? null : new Date(asOf).toISOString();
    row.window_from = day(frame.window_start) ? frame.window_start : null;
    row.window_to = day(frame.window_end) ? frame.window_end : null;
    // 予想保存時点より後に利用可能になった集計は使わない。
    if (asOf == null || asOf > at || (latest != null && latest > asOf)) return fail(row, 'STALE');
    const {records, excluded} = usableRecords(frame.empirical_history?.records, {registration, forecast, at: asOf});
    row.records = records.length;
    row.excluded = excluded;
    if (!records.length) return fail(row, 'NO_RECORDS');
    const summary = summarizeEmpiricalRacerRecords(records);
    row.inward = summary.entry_tendencies.inward_count;
    row.outward = summary.entry_tendencies.outward_count;
    row.same = summary.entry_tendencies.same_count;
    if (!course) return fail(row, 'NO_COURSE');
    const block = summary.courses[String(course)];
    row.sample = block.sample_size;
    row.first = block.first_count;
    row.method_known = block.method_known_races;
    for (const method of METHOD_STAT_COLUMNS) {
      row.wins[method] = block.winning_methods[method] || 0;
      row.losses[method] = block.opponent_wins_by_method[method] || 0;
    }
    // 逃がしは2コースのみ。実2コース出走のうち実1コースが「逃げ」で勝った件数で、
    // 分母は決まり手と勝者コースが確認済みの有効出走数(勝ったレースだけを分母にしない)。
    if (course === 2) {
      row.escape = {
        hits: records.filter(record => record.actual_course === 2 && record.winner_course === 1
          && record.race_winning_method === ESCAPE_METHOD).length,
        denom: block.method_known_races,
      };
    }
    if (!block.sample_size) return fail(row, 'NO_COURSE_RECORDS');
    row.status = 'READY';
    return row;
  });
  return {
    revision: ACTUAL_COURSE_METHOD_REVISION,
    forecast_id: forecast.id,
    forecast_revision: forecast.revision || null,
    race_id: forecast.race_id || null,
    race_key: forecast.race_key,
    race_date: forecast.race_date,
    stage: forecast.stage || null,
    generated_at: new Date(at).toISOString(),
    boats: rows,
  };
}