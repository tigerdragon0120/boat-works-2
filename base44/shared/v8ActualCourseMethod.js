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