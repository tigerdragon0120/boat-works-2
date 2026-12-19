// モーター研究室の参照表(MotorLabMeet / MotorLabStat)を開催・日単位の実処理キューで更新する。
//  - その日に走った開催を実処理し、日×開催の受領書(per_meet_receipts)を MotorLabDay に置換保存する
//  - 完了は「対象日終了・レースあり・全開催の受領書がqualified」の時だけ。
//    NO_SAMPLE / 未確定 / 欠損 / 重複 / 拒否 / 読取失敗 / 予算切れ は完了キーにしない
//  - 小さなバッチで分けても、日別の件数・研究行・ハッシュは受領書の合算で残す
//  - 既存集計の実測最大日より古い対象日は、累積行(MotorLabStat/MotorLabMeet)を上書きせず
//    日別参照と研究評価だけを書く(過去のrebuildで新しい累積を巻き戻さない)
//  - 既存行の読取失敗を [] として扱わない。重複行は書かずに拒否として残す
//  - 削除は行わない(未確認の削除・巻き戻しを避ける)
//  - 研究専用の節間評価(MeetConditionResearch)は確定前日までの保存結果・気象だけから作る
//  - 予想用の校正・activation・保存済み予想には書き込まない
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {readV8Rows, jstDate} from '../../shared/v8Repository.js';
import {acquireLock, releaseLock} from '../../shared/concurrencyLock.js';
import {
  MOTOR_LAB_REVISION, buildSlots, aggregateMotors, meetSummaryRow, meetIdentity,
  motorDayHash, motorDayOutcome, stableHash32,
} from '../../shared/motorLab.js';
import {shiftDate as shift, clampNumber as clamp, sanitizeDates, readByRaceIds, RATE_HINT} from '../../shared/labWindow.ts';
import {MEET_RESEARCH_REVISION, buildResearchRows, researchCoverage, researchCutoff} from '../../shared/meetResearch.js';

const RACE_FIELDS = ['id', 'race_key', 'race_date', 'venue_code', 'venue_name', 'race_number', 'series_name',
  'series_start_date', 'series_end_date', 'water_temp', 'wind_dir', 'status', 'updated_date'];
const RESULT_FIELDS = ['race_id', 'boats', 'conditions', 'is_finished', 'details_complete', 'result_status', 'finished_at'];
const ENTRY_FIELDS = ['race_id', 'boat_number', 'registration_number', 'register_number', 'racer_name', 'player_name',
  'player_class', 'grade_class', 'motor_number', 'motor_2rate', 'motor_3rate', 'motor_f2_rate', 'motor_f3_rate',
  'exhibition_time', 'exhibition_st'];
const STAT_FIELDS = ['id', 'motor_number', 'stats', 'official', 'data_status', 'revision', 'built_at'];
const MEET_FIELDS = ['id', 'meet_row_key', 'status', 'content_hash', 'measured_to', 'motor_count'];
const DAY_FIELDS = ['id', 'race_date', 'status', 'reason', 'revision', 'content_hash', 'meet_keys', 'per_meet_receipts',
  'meets_expected', 'meets_processed', 'pending_meets', 'races', 'slots', 'valid_finishes', 'races_pending', 'blocking_issues',
  'reference_only_meets', 'research_rows', 'research_status', 'applied_at', 'checked_at'];
const RESEARCH_FIELDS = ['id', 'research_key', 'status', 'races_observed', 'measured_to', 'revision', 'built_at'];
const WX_FIELDS = ['race_id', 'race_key', 'kind', 'wind_speed', 'wave_height', 'water_temp', 'air_temp', 'wind_dir', 'quality', 'observed_at'];
const WRITE_CHUNK = 200;
// 完了を止める欠損・重複。結合できない艇の除外(出走表欠損など)は記録だけして止めない。
const BLOCKING_ISSUES = new Set(['RESULT_MISSING', 'RESULT_BOATS_MISSING', 'DUPLICATE_AMBIGUOUS']);

const countWritten = (value: any) => (Array.isArray(value) ? value.length
  : Array.isArray(value?.items) ? value.items.length : null);
const dateList = (values: any[]) => [...new Set(values.filter((v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)))].sort();
const stableJson = (value: any): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
};

/** 結果の確定判定。公式確定・対象Race整合・期待艇との実結合まで確認する。 */
function resultState(race: any, result: any, entryKeys: Set<string>) {
  if (!result || String(result.race_id) !== String(race.id)) return {resolved: false, reason: 'RESULT_MISSING'};
  const status = String(result.result_status || '').toUpperCase();
  if (result.is_finished !== true && status !== 'RESULT_FINAL') return {resolved: false, reason: 'RESULT_NOT_FINAL'};
  const boats = Array.isArray(result.boats) ? result.boats : [];
  if (boats.length < 4) return {resolved: false, reason: 'BOATS_INSUFFICIENT'};
  // 期待艇(出走表)と実際に結合できる艇が4艇以上あることを確定の条件にする。
  // 欠場・返還・失格は結果側の状態であり、結合できていれば欠損として扱わない。
  const joined = boats.filter((boat: any) => entryKeys.has(`${race.id}|${Number(boat?.boat_number)}`)).length;
  if (joined < 4) return {resolved: false, reason: 'ENTRY_NOT_JOINED'};
  return {resolved: true, reason: null};
}

/** クエリの安全な概要。診断に残すのは条件の形だけで、値の一覧は残さない。 */
function querySummary(query: any) {
  const out: any = {};
  for (const [key, value] of Object.entries(query || {})) {
    if (Array.isArray(value)) { out[key] = `array(${value.length})`; continue; }
    if (value && typeof value === 'object') {
      const inner: any = {};
      for (const [op, raw] of Object.entries(value as any)) {
        if (Array.isArray(raw)) inner[op] = `array(${raw.length})`;
        else if (typeof raw === 'string' && raw.length > 32) inner[op] = `${raw.slice(0, 10)}…`;
        else inner[op] = raw;
      }
      out[key] = inner;
      continue;
    }
    out[key] = typeof value === 'string' && value.length > 32 ? `${value.slice(0, 10)}…` : value;
  }
  return out;
}

/** 読取失敗の分類。429は再試行しない。401/403は再試行しても直らない。 */
function readFailure(error: any) {
  const message = String(error?.message || error);
  const matched = message.match(/\b([45]\d{2})\b/);
  const status = Number(error?.http_status ?? error?.response?.status ?? error?.status) || (matched ? Number(matched[1]) : null);
  const rate = RATE_HINT.test(message) || status === 429;
  const code = rate ? 'RATE_LIMITED'
    : message === 'BUDGET' ? 'BUDGET'
      : status === 401 || status === 403 ? `HTTP_${status}`
        : message.includes('INCOMPLETE_READ') ? 'READ_TIMEOUT'
          : 'READ_FAILED';
  return {code, status, rate, retryable: rate ? false : status ? status >= 500 : true};
}

/** 1回の読取を段階名つきで記録する。失敗は診断に残したうえで投げ直す(握りつぶさない)。 */
async function trackRead(diag: any[], meta: any, run: any) {
  const startedAt = Date.now();
  const entry: any = {
    stage: meta.stage, entity: meta.entity, date: meta.date || null, venue: meta.venue || null,
    meet_key: meta.meet_key || null, query: meta.query ? querySummary(meta.query) : null,
    max_pages: meta.maxPages ?? null, rows: 0, ok: true, ms: 0,
    read_failure_code: null, http_status: null, retryable_read: null,
  };
  try {
    const value = await run();
    entry.rows = Array.isArray(value) ? value.length : 0;
    return value;
  } catch (error: any) {
    const failure = readFailure(error);
    entry.ok = false;
    entry.read_failure_code = failure.code;
    entry.http_status = failure.status;
    entry.retryable_read = failure.retryable;
    entry.error = String(error?.message || error).slice(0, 120);
    const wrapped: any = new Error(String(error?.message || error));
    wrapped.readFailure = failure;
    wrapped.readStage = meta.stage;
    throw wrapped;
  } finally {
    entry.ms = Date.now() - startedAt;
    if (diag) diag.push(entry);
  }
}

/** 診断を保存用にまとめる(失敗は全件、段階は集計)。last_summary・受領書とは別に持つ。 */
function mergeDiag(entries: any[]) {
  const stages = new Map<string, any>();
  for (const entry of entries) {
    const key = `${entry.stage}|${entry.entity}`;
    const current = stages.get(key) || {stage: entry.stage, entity: entry.entity, ok: 0, fail: 0, rows: 0, ms: 0};
    current.ok += entry.ok ? 1 : 0;
    current.fail += entry.ok ? 0 : 1;
    current.rows += Number(entry.rows) || 0;
    current.ms += Number(entry.ms) || 0;
    stages.set(key, current);
  }
  const failed = entries.filter((entry) => !entry.ok);
  return {
    at: new Date().toISOString(),
    reads: entries.length,
    failures: failed.length,
    truncated: failed.length > 40,
    stages: [...stages.values()].sort((a: any, b: any) => String(a.stage).localeCompare(String(b.stage))),
    failure_details: failed.slice(0, 40),
  };
}

/** 1開催ぶんを実処理する。読取失敗・書込未確認は例外で止め、日を完了にしない。 */
async function processMeet({sr, meet, date, budget, force, diag}: any) {
  // 読取は段階名つきで記録する(どこで止まったかを場・開催・段階で残す)。
  const read = (stage: string, entity: string, query: any, maxPages: number, run: any) =>
    trackRead(diag, {date, venue: meet.venue_code, meet_key: meet.meet_key, stage, entity, query, maxPages}, run);
  const verified = meet.meet_identity === 'VERIFIED';
  const start = meet.meet_start;
  // 日別暫定(開始日なし)は当日だけを範囲にする。推測で節を結合しない。
  const end = verified
    ? (meet.series_end_date && meet.series_end_date >= start ? meet.series_end_date : shift(start, 6))
    : date;
  const upper = end < date ? end : date;
  const raceQuery = {venue_code: meet.venue_code, race_date: {$gte: start, $lte: upper}};
  const windowRaces = await read('race_window', 'Race', raceQuery, 6,
    () => readV8Rows(sr.Race, raceQuery, {budget, maxPages: 6, sort: 'race_date', fields: RACE_FIELDS}));
  const races = windowRaces.filter((race: any) => meetIdentity(race).meet_key === meet.meet_key);
  const dayRaces = races.filter((race: any) => race.race_date === date);
  const baseReceipt = {
    meet_key: meet.meet_key, venue_code: meet.venue_code, venue_name: meet.venue_name || null,
    meet_identity: meet.meet_identity, reference_only: false, qualified: false, reason: 'NO_RACES',
    slots: 0, valid: 0, races: dayRaces.length, pending: dayRaces.length, research_rows: 0,
    research_status: 'NOT_APPLICABLE', hash: null, updated: 0, created: 0, motors: 0, blocking_issues: 0,
    checked_at: new Date().toISOString(),
  };
  if (!races.length) return {receipt: baseReceipt};

  const ids = races.map((race: any) => String(race.id));
  const [results, entries] = await Promise.all([
    read('results', 'RaceResult', {race_id: {$in: ids}}, 4, () => readByRaceIds(sr.RaceResult, ids, RESULT_FIELDS, budget, 4)),
    read('entries', 'RaceEntry', {race_id: {$in: ids}}, 8, () => readByRaceIds(sr.RaceEntry, ids, ENTRY_FIELDS, budget, 8)),
  ]);
  const resultByRace = new Map(results.map((row: any) => [String(row.race_id), row]));
  const entryKeys = new Set(entries.map((row: any) => `${String(row.race_id)}|${Number(row.boat_number)}`));
  const states = new Map<string, any>(dayRaces.map((race: any) => [String(race.id), resultState(race, resultByRace.get(String(race.id)), entryKeys)]));
  const resolvedStates = [...states.values()].filter((state) => state.resolved);
  const dayResolved = resolvedStates.length;
  const pendingReasons = [...new Set([...states.values()].filter((state) => !state.resolved).map((state) => state.reason))];

  const {slots, issues, pending} = buildSlots({races, entries, results});
  const meetSlots = slots.filter((slot: any) => slot.meet_key === meet.meet_key);
  const daySlots = meetSlots.filter((slot: any) => slot.race_date === date);
  const blockingIssues = issues.filter((issue: any) => BLOCKING_ISSUES.has(String(issue.reason)));
  const agg: any = aggregateMotors({slots: meetSlots, issues, meetMeta: {}});
  const builtAt = new Date().toISOString();
  const dayHash = motorDayHash(daySlots);

  // 既存の累積行(開催×モーター)を先に読む。読取失敗は握りつぶさない(重複作成の原因)。
  const existing = await read('stat_rows', 'MotorLabStat', {meet_key: meet.meet_key}, 4,
    () => readV8Rows(sr.MotorLabStat, {meet_key: meet.meet_key},
      {budget: Math.min(budget, Date.now() + 12000), maxPages: 4, fields: STAT_FIELDS}));
  const priorMeetRows = await read('meet_row', 'MotorLabMeet', {meet_key: meet.meet_key}, 1,
    () => readV8Rows(sr.MotorLabMeet, {meet_key: meet.meet_key},
      {budget: Math.min(budget, Date.now() + 8000), maxPages: 1, fields: MEET_FIELDS}));
  // 同じ開催・同じ日の行が複数あるとどちらを正とするか決められない。書かずに未完了として残す。
  if (priorMeetRows.length > 1) throw new Error('DUPLICATE_MEET_ROW');
  const priorMeet: any = priorMeetRows[0] || null;
  // 過去日の再実行で、より新しい実測を持つ累積行を巻き戻さない。日別参照と研究だけを書く。
  const referenceOnly = !!priorMeet?.measured_to && String(priorMeet.measured_to) > String(date);

  const byMotor = new Map<number, any>();
  const duplicateMotors = new Set<number>();
  for (const row of existing) {
    const number = Number(row.motor_number);
    if (byMotor.has(number)) duplicateMotors.add(number);
    else byMotor.set(number, row);
  }
  const updates: any[] = [];
  const creates: any[] = [];
  const rejected: any[] = [];
  const expectedWritten = new Map<number, any>();
  if (!referenceOnly) {
    for (const motor of agg.motors) {
      const number = Number(motor.motor_number);
      if (duplicateMotors.has(number)) { rejected.push({motor_number: number, reason: 'DUPLICATE_STAT_ROW'}); continue; }
      const payload: any = {
        ...motor,
        data_status: motor.stats.runs > 0 ? 'READY' : 'NO_SAMPLE',
        revision: MOTOR_LAB_REVISION,
        built_at: builtAt,
      };
      const prior: any = byMotor.get(number);
      if (prior?.id) {
        const same = !force && prior.revision === MOTOR_LAB_REVISION
          && JSON.stringify(prior.stats) === JSON.stringify(motor.stats)
          && JSON.stringify(prior.official) === JSON.stringify(motor.official);
        if (!same) { updates.push({id: prior.id, ...payload}); expectedWritten.set(number, payload); }
      } else {
        creates.push(payload);
        expectedWritten.set(number, payload);
      }
    }
  }
  const writeStats = async (rows: any[], kind: 'bulkUpdate' | 'bulkCreate') => {
    let unknown = false;
    for (let i = 0; i < rows.length; i += WRITE_CHUNK) {
      if (Date.now() > budget - 8000) throw new Error('BUDGET');
      const slice = rows.slice(i, i + WRITE_CHUNK);
      const count = countWritten(await sr.MotorLabStat[kind](slice));
      if (count == null) unknown = true;
      else if (count !== slice.length) throw new Error('WRITE_NOT_CONFIRMED');
    }
    return unknown;
  };
  // 更新と作成は必ず両方を実行する(短絡評価で作成が飛ばないようにする)。
  const unknownUpdates = await writeStats(updates, 'bulkUpdate');
  const unknownCreates = await writeStats(creates, 'bulkCreate');
  // 戻り値が件数を返さない実装では、書いたモーターを読み戻して内容まで照合する。
  if ((unknownUpdates || unknownCreates) && expectedWritten.size) {
    const verify = await read('stat_verify', 'MotorLabStat', {meet_key: meet.meet_key}, 4,
      () => readV8Rows(sr.MotorLabStat, {meet_key: meet.meet_key},
        {budget: Math.min(budget, Date.now() + 12000), maxPages: 4, fields: ['motor_number', 'stats', 'official', 'revision', 'built_at']}));
    for (const [number, expected] of expectedWritten) {
      const row: any = verify.find((item: any) => Number(item.motor_number) === number);
      if (!row || row.revision !== MOTOR_LAB_REVISION
        || stableJson(row.stats) !== stableJson(expected.stats)
        || stableJson(row.official) !== stableJson(expected.official)) {
        throw new Error('WRITE_NOT_CONFIRMED');
      }
    }
  }
  // 削除は行わない(未確認の削除・過去日の巻き戻しを避ける)。件数だけ残す。
  const keep = new Set(agg.motors.map((motor: any) => Number(motor.motor_number)));
  const staleRows = existing.filter((row: any) => !keep.has(Number(row.motor_number))).length;

  // 研究専用の節間評価。気象観測はv9の純関数が配列を期待するため、race_id ごとに配列で渡す。
  let research: any = {status: 'NOT_APPLICABLE', rows: 0, coverage: null, error: null};
  if (daySlots.length) {
    const cutoffMs = Date.parse(researchCutoff(date));
    const observationsByRace = new Map<string, any[]>();
    // 前日以前の実走が無い(初日)開催は気象を読まない。読む場合も必要レースIDだけに絞る。
    const priorRaceIds = races.filter((race: any) => String(race.race_date) < String(date)).map((race: any) => String(race.id));
    if (priorRaceIds.length) {
      try {
        const wxQuery = {race_id: {$in: priorRaceIds}, kind: 'RESULT_ACTUAL'};
        const wxRows = await read('weather', 'V7WeatherObservation', wxQuery, 4,
          () => readV8Rows(sr.V7WeatherObservation, wxQuery,
            {fields: WX_FIELDS, budget: Math.min(budget, Date.now() + 8000), maxPages: 4}));
        for (const row of wxRows) {
          const key = String(row.race_id || '');
          if (!key) continue;
          // 評価時点より後に観測された値は使わない(訂正は新しい観測として残す)。
          const at = Date.parse(String(row.observed_at || ''));
          if (Number.isFinite(at) && at > cutoffMs) continue;
          const list = observationsByRace.get(key) || [];
          list.push(row);
          observationsByRace.set(key, list);
        }
        for (const list of observationsByRace.values()) {
          list.sort((a: any, b: any) => (Date.parse(String(b.observed_at || '')) || 0) - (Date.parse(String(a.observed_at || '')) || 0));
        }
      } catch (error: any) {
        // 読取失敗は観測0件ではない。未処理として巡回し、次回に回す。
        throw error;
      }
    }
    const built = buildResearchRows({
      races, results, entries, observationsByRace, raceDate: date,
      venueCode: meet.venue_code, venueName: meet.venue_name, meetKey: meet.meet_key,
      meetIdentity: meet.meet_identity, seriesName: meet.series_name, meetStart: meet.meet_start, builtAt,
    });
    const researchQuery = {race_date: date, venue_code: meet.venue_code};
    const priorResearch = await read('research_prior', 'MeetConditionResearch', researchQuery, 2,
      () => readV8Rows(sr.MeetConditionResearch, researchQuery,
        {budget: Math.min(budget, Date.now() + 8000), maxPages: 2, fields: RESEARCH_FIELDS}));
    const priorByKey = new Map(priorResearch.map((row: any) => [String(row.research_key), row]));
    const researchUpdates: any[] = [];
    const researchCreates: any[] = [];
    for (const row of built.rows) {
      const prev: any = priorByKey.get(row.research_key);
      if (prev?.id) {
        const same = !force && prev.revision === MEET_RESEARCH_REVISION
          && prev.measured_to === row.measured_to && prev.status === row.status
          && Number(prev.races_observed) === Number(row.races_observed);
        if (!same) researchUpdates.push({id: prev.id, ...row});
      } else researchCreates.push(row);
    }
    try {
      let unknown = false;
      for (const [kind, list] of [['bulkUpdate', researchUpdates], ['bulkCreate', researchCreates]] as any[]) {
        for (let i = 0; i < list.length; i += WRITE_CHUNK) {
          if (Date.now() > budget - 8000) throw new Error('BUDGET');
          const slice = list.slice(i, i + WRITE_CHUNK);
          const count = countWritten(await sr.MeetConditionResearch[kind](slice));
          if (count == null) unknown = true;
          else if (count !== slice.length) throw new Error('WRITE_NOT_CONFIRMED');
        }
      }
      if (unknown) {
        const verify = await read('research_verify', 'MeetConditionResearch', researchQuery, 2,
          () => readV8Rows(sr.MeetConditionResearch, researchQuery,
            {budget: Math.min(budget, Date.now() + 10000), maxPages: 2, fields: ['research_key']}));
        const keys = new Set(verify.map((row: any) => String(row.research_key)));
        for (const row of built.rows) if (!keys.has(row.research_key)) throw new Error('WRITE_NOT_CONFIRMED');
      }
      research = {status: 'CONFIRMED', rows: built.rows.length, coverage: built.coverage, error: null};
    } catch (error: any) {
      const message = String(error?.message || error);
      if (message === 'BUDGET') throw error;
      research = {status: 'UNCONFIRMED', rows: 0, coverage: built.coverage, error: message.slice(0, 120)};
    }
  }

  let meetStatus = 'NO_SAMPLE';
  if (!referenceOnly) {
    const meetRow: any = meetSummaryRow({
      venueCode: meet.venue_code, venueName: meet.venue_name, meetKey: meet.meet_key, meetStart: meet.meet_start,
      identity: meet.meet_identity, seriesName: meet.series_name,
      slots: meetSlots, motors: agg.motors, raceDates: races.map((race: any) => race.race_date),
      issues, pendingCount: pending.length, builtAt,
    });
    meetRow.status = agg.motors.length ? (issues.length || pending.length ? 'PARTIAL' : 'READY') : 'NO_SAMPLE';
    meetRow.revision = MOTOR_LAB_REVISION;
    meetRow.content_hash = motorDayHash(meetSlots);
    meetRow.time_median = agg.meet.time_median ?? null;
    meetRow.short_lap_suspects = agg.meet.short_lap_suspects || [];
    meetRow.abnormal_time_races = agg.meet.abnormal_time_races || [];
    meetRow.meet_avg_finish = agg.meet.meet_avg_finish ?? null;
    meetRow.research_rows = research.rows;
    meetRow.research_status = research.status;
    const saved: any = priorMeet?.id
      ? await sr.MotorLabMeet.update(priorMeet.id, meetRow)
      : await sr.MotorLabMeet.create(meetRow);
    if (!saved?.id || (saved.content_hash != null && saved.content_hash !== meetRow.content_hash)
      || (saved.status != null && saved.status !== meetRow.status)) throw new Error('WRITE_NOT_CONFIRMED');
    meetStatus = meetRow.status;
  } else {
    meetStatus = 'REFERENCE_ONLY';
  }

  // 過去日の参照専用処理も、結果欠損や未確定なら合格にしない。
  const qualified = rejected.length === 0 && research.status !== 'UNCONFIRMED' && daySlots.length > 0
    && (dayRaces.length - dayResolved) === 0 && blockingIssues.length === 0;
  const reason = qualified ? (referenceOnly ? 'REFERENCE_ONLY' : null)
    : rejected.length ? 'MOTOR_WRITE_REJECTED'
      : research.status === 'UNCONFIRMED' ? 'RESEARCH_UNCONFIRMED'
        : blockingIssues.length ? 'DATA_INCOMPLETE'
          : !daySlots.length ? 'NO_SAMPLE'
            : 'RACES_PENDING';
  return {
    receipt: {
      meet_key: meet.meet_key, venue_code: meet.venue_code, venue_name: meet.venue_name || null,
      meet_identity: meet.meet_identity, status: meetStatus, reference_only: referenceOnly,
      qualified, reason,
      slots: daySlots.length, valid: daySlots.filter((slot: any) => slot.finish != null).length,
      races: dayRaces.length, pending: dayRaces.length - dayResolved, pending_reasons: pendingReasons,
      research_rows: research.rows, research_status: research.status,
      research_measured_from: research.coverage?.measured_from || null,
      research_measured_to: research.coverage?.measured_to || null,
      hash: dayHash, updated: updates.length, created: creates.length, motors: agg.motors.length,
      rejected: rejected.length, rejected_rows: rejected.slice(0, 5), blocking_issues: blockingIssues.length,
      stale_rows: staleRows, checked_at: builtAt,
    },
  };
}

/** 日別の完了台帳を保存する(1日1行)。受領書は対象開催だけ置換し、他は引き継いで合算する。 */
async function saveDay({sr, date, outcome, meetKeys, receipts, races, prevRows, budget}: any) {
  const priorRows = prevRows === undefined
    ? await readV8Rows(sr.MotorLabDay, {race_date: date},
      {budget: Math.min(budget, Date.now() + 8000), maxPages: 1, fields: DAY_FIELDS})
    : prevRows;
  if (priorRows.length > 1) return {status: 'PARTIAL', reason: 'DUPLICATE_DAY_ROW', id: null};
  const prior: any = priorRows[0] || null;
  const keepPrior = !!prior && String(prior.revision || '') === MOTOR_LAB_REVISION
    && prior.per_meet_receipts && typeof prior.per_meet_receipts === 'object';
  const merged: any = {};
  for (const key of meetKeys) {
    const next = receipts.find((receipt: any) => receipt.meet_key === key);
    // 再確認で不合格になった開催は、以前の合格受領書を残さず降格する。
    if (next) merged[key] = next;
    else if (keepPrior && prior.per_meet_receipts[key]) merged[key] = prior.per_meet_receipts[key];
  }
  const values = meetKeys.map((key: string) => merged[key]).filter(Boolean);
  const confirmed = values.filter((receipt: any) => receipt.qualified);
  const status = outcome.complete ? 'APPLIED' : 'PARTIAL';
  const now = new Date().toISOString();
  const payload: any = {
    race_date: date,
    revision: MOTOR_LAB_REVISION,
    status,
    reason: outcome.reason,
    per_meet_receipts: merged,
    content_hash: stableHash32(meetKeys.map((key: string) => `${key}:${merged[key]?.hash || ''}`).sort().join(';')),
    previous_hash: prior?.content_hash || null,
    meet_keys: meetKeys,
    meets_expected: meetKeys.length,
    meets_processed: confirmed.length,
    pending_meets: meetKeys.filter((key: string) => !merged[key]?.qualified),
    reference_only_meets: values.filter((receipt: any) => receipt.reference_only).length,
    races: races.length,
    races_pending: values.reduce((sum: number, receipt: any) => sum + (Number(receipt.pending) || 0), 0),
    slots: values.reduce((sum: number, receipt: any) => sum + (Number(receipt.slots) || 0), 0),
    valid_finishes: values.reduce((sum: number, receipt: any) => sum + (Number(receipt.valid) || 0), 0),
    blocking_issues: values.reduce((sum: number, receipt: any) => sum + (Number(receipt.blocking_issues) || 0), 0),
    motors_written: values.reduce((sum: number, receipt: any) => sum + (Number(receipt.updated) || 0) + (Number(receipt.created) || 0), 0),
    research_rows: values.reduce((sum: number, receipt: any) => sum + (Number(receipt.research_rows) || 0), 0),
    research_status: !values.length ? 'NOT_APPLICABLE'
      : values.some((receipt: any) => receipt.research_status === 'UNCONFIRMED') ? 'UNCONFIRMED' : 'CONFIRMED',
    research_measured_from: dateList(values.map((receipt: any) => receipt.research_measured_from))[0] || null,
    research_measured_to: dateList(values.map((receipt: any) => receipt.research_measured_to)).at(-1) || null,
    measured_from: values.some((receipt: any) => (Number(receipt.slots) || 0) > 0) ? date : null,
    measured_to: values.some((receipt: any) => (Number(receipt.slots) || 0) > 0) ? date : null,
    checked_at: now,
    applied_at: outcome.complete ? now : (prior?.applied_at || null),
  };
  const saved: any = prior?.id ? await sr.MotorLabDay.update(prior.id, payload) : await sr.MotorLabDay.create(payload);
  if (!saved?.id || (saved.status != null && saved.status !== status)) throw new Error('WRITE_NOT_CONFIRMED');
  return {status, reason: outcome.reason, id: saved?.id || null};
}

/** 1日分を実処理する。日単位の読取失敗はその日だけ止める(他の日・開催を巻き込まない)。 */
async function applyDate({sr, date, budget, force, resumePending, recheckCompleted, today, meetLimit, cursor, venueCodes, diag}: any) {
  const read = (stage: string, entity: string, query: any, maxPages: number, run: any) =>
    trackRead(diag, {date, stage, entity, query, maxPages}, run);
  const emptyDay = (reason: string, failures: any[] = []) => ({
    date, status: 'READ_FAILED', complete: false, reason, races: 0, meets: 0, meets_processed: 0,
    pending_meets: [], next_cursor: Number(cursor) || 0, slots: 0, research_rows: 0,
    stopped: reason, read_failures: failures, read_ok: false,
  });
  const failureOf = (error: any, stage: string) => ({
    stage: error?.readStage || stage, venue_code: null,
    code: error?.readFailure?.code || 'READ_FAILED',
    http_status: error?.readFailure?.status ?? null,
    retryable_read: error?.readFailure?.retryable ?? true,
  });
  let races: any[] = [];
  try {
    races = await read('date_races', 'Race', {race_date: date}, 5,
      () => readV8Rows(sr.Race, {race_date: date}, {budget, maxPages: 5, fields: RACE_FIELDS}));
  } catch (error: any) {
    if (error?.readFailure?.rate) throw error;
    return emptyDay('READ_INCOMPLETE', [failureOf(error, 'date_races')]);
  }
  // 前回の台帳(受領書)を引き継ぎ、小さなバッチでも日単位で完了できるようにする。
  let prevRows: any[] = [];
  try {
    prevRows = await read('day_row', 'MotorLabDay', {race_date: date}, 1,
      () => readV8Rows(sr.MotorLabDay, {race_date: date},
        {budget: Math.min(budget, Date.now() + 8000), maxPages: 1, fields: DAY_FIELDS}));
  } catch (error: any) {
    if (error?.readFailure?.rate) throw error;
    return emptyDay('READ_INCOMPLETE', [failureOf(error, 'day_row')]);
  }
  if (prevRows.length > 1) return emptyDay('DUPLICATE_DAY_ROW');
  const prevDay: any = prevRows.length === 1 && String(prevRows[0].revision || '') === MOTOR_LAB_REVISION ? prevRows[0] : null;
  const prevReceipts: any = prevDay?.per_meet_receipts && typeof prevDay.per_meet_receipts === 'object' ? prevDay.per_meet_receipts : {};

  if (!races.length) {
    const outcome = motorDayOutcome({date, today, races: 0});
    const day = await saveDay({sr, date, outcome, meetKeys: [], receipts: [], races, prevRows, budget});
    return {date, status: day.status, complete: false, reason: outcome.reason, races: 0, meets: 0,
      meets_processed: 0, pending_meets: [], next_cursor: 0, slots: 0, research_rows: 0};
  }

  const meetMap = new Map<string, any>();
  for (const race of races) {
    const identity = meetIdentity(race);
    if (meetMap.has(identity.meet_key)) continue;
    meetMap.set(identity.meet_key, {
      meet_key: identity.meet_key,
      venue_code: identity.venue_code,
      venue_name: race.venue_name || null,
      meet_start: identity.meet_start,
      meet_identity: identity.identity,
      series_name: identity.series_name,
      series_end_date: race.series_end_date || null,
    });
  }
  const ordered = [...meetMap.values()].sort((a: any, b: any) => String(a.meet_key).localeCompare(String(b.meet_key)));
  const meetKeys = ordered.map((meet: any) => meet.meet_key);
  // 確定日は全開催の受領書と今の開催数・レース数を軽量照合し、変更が無ければ
  // 開催窓・結果詳細・出走表・気象・既存集計の読み直しをしない。
  // 対象日の更新があった開催は再確認する。明示rebuildは従来どおり全検証。
  const countByMeet = new Map<string, number>();
  for (const race of races) {
    const key = meetIdentity(race).meet_key;
    countByMeet.set(key, (countByMeet.get(key) || 0) + 1);
  }
  const changedMeets = new Set<string>();
  const canReuseComplete = resumePending && !recheckCompleted && prevDay?.status === 'APPLIED'
    && prevDay.meets_expected === meetKeys.length && prevDay.meets_processed === meetKeys.length
    && meetKeys.every((key: string) => prevReceipts[key]?.qualified === true
      && Number(prevReceipts[key].races) === countByMeet.get(key)
      && Number(prevReceipts[key].pending) === 0 && Number(prevReceipts[key].blocking_issues) === 0);
  if (canReuseComplete) {
    const checked = Date.parse(String(prevDay.checked_at || ''));
    if (Number.isFinite(checked)) {
      const since = new Date(checked).toISOString();
      const byId = new Map(races.map((r: any) => [String(r.id), meetIdentity(r).meet_key]));
      for (const race of races) {
        if (Date.parse(String(race.updated_date || '')) > checked) changedMeets.add(meetIdentity(race).meet_key);
      }
      // 更新時刻の差分だけを投影。変更が無い日は詳細データを再取得しない。
      const query = {race_id: {$in: [...byId.keys()]}, updated_date: {$gt: since}};
      const changes = await Promise.all([
        read('result_changes', 'RaceResult', query, 6,
          () => readV8Rows(sr.RaceResult, query, {budget, maxPages: 6, fields: ['id', 'race_id']})),
        read('entry_changes', 'RaceEntry', query, 8,
          () => readV8Rows(sr.RaceEntry, query, {budget, maxPages: 8, fields: ['id', 'race_id']})),
      ]);
      for (const row of changes.flat()) {
        const key = byId.get(String(row.race_id));
        if (key) changedMeets.add(key);
      }
      if (!changedMeets.size) {
        return {date, status: 'UNCHANGED', complete: true, reason: null, races: races.length,
          meets: meetKeys.length, meets_processed: meetKeys.length, pending_meets: [], next_cursor: 0,
          targets: 0, attempted: 0, read_failures: [], slots: Number(prevDay.slots) || 0,
          research_rows: Number(prevDay.research_rows) || 0};
      }
    } else for (const key of meetKeys) changedMeets.add(key);
  }
  // 明示した場だけを対象にする(他の開催の受領書はそのまま引き継ぐ)。
  const targets = venueCodes?.length
    ? ordered.filter((meet: any) => venueCodes.includes(String(meet.venue_code))) : ordered;
  const startIndex = targets.length ? (Number(cursor) || 0) % targets.length : 0;
  const rotated = [...targets.slice(startIndex), ...targets.slice(0, startIndex)];
  // 未完了日の定期再開だけ、同じ版で処理済みの開催を対象から外す。
  // 完了日の訂正確認と手動rebuildは従来どおり。
  const reuseReceipts = resumePending && prevDay?.status === 'PARTIAL';
  const picked = (canReuseComplete ? rotated.filter((meet: any) => changedMeets.has(meet.meet_key))
    : reuseReceipts ? rotated.filter((meet: any) => prevReceipts[meet.meet_key]?.qualified !== true || Number(prevReceipts[meet.meet_key]?.races) !== countByMeet.get(meet.meet_key)) : rotated)
    .slice(0, meetLimit);
  const invalidateKeys = new Set<string>(canReuseComplete ? [...changedMeets] : []);
  for (const key of meetKeys) if (prevReceipts[key]?.qualified && Number(prevReceipts[key].races) !== countByMeet.get(key)) invalidateKeys.add(key);
  for (const meet of picked) if (!canReuseComplete && prevReceipts[meet.meet_key]?.qualified) invalidateKeys.add(meet.meet_key);
  const receipts: any[] = [...invalidateKeys].map((key) => ({...prevReceipts[key], meet_key: key, qualified: false, reason: 'CHANGE_PENDING'}));
  const readFailures: any[] = [];
  let stopped: string | null = null;
  let attempted = 0;
  for (const meet of picked) {
    if (Date.now() > budget - 14000) { stopped = 'TIME_BUDGET'; break; }
    attempted += 1;
    try {
      const result: any = await processMeet({sr, meet, date, budget, force, diag});
      const oldIndex = receipts.findIndex((row: any) => row.meet_key === meet.meet_key);
      if (oldIndex >= 0) receipts.splice(oldIndex, 1);
      receipts.push(result.receipt);
    } catch (error: any) {
      const message = String(error?.message || error);
      if (message === 'BUDGET') { stopped = 'TIME_BUDGET'; break; }
      const failure = error?.readFailure || readFailure(error);
      // 429・再試行予算の失敗だけ即停止する(この実行内で追加のリトライはしない)。
      if (failure.rate) { stopped = 'RATE_LIMITED'; break; }
      // 1開催の読取失敗で他の開催を止めない。失敗は診断に残し、次回は巡回して再開する。
      if (error?.readFailure || message.includes('INCOMPLETE_READ')) {
        readFailures.push({meet_key: meet.meet_key, venue_code: meet.venue_code,
          stage: error?.readStage || null, code: failure.code,
          http_status: failure.status, retryable_read: failure.retryable});
        continue;
      }
      if (message === 'DUPLICATE_MEET_ROW') {
        readFailures.push({meet_key: meet.meet_key, venue_code: meet.venue_code, stage: 'meet_row',
          code: 'DUPLICATE_MEET_ROW', http_status: null, retryable_read: false});
        continue;
      }
      if (message === 'WRITE_NOT_CONFIRMED') { stopped = 'WRITE_UNCONFIRMED'; break; }
      throw error;
    }
  }

  // 今回の受領書と前回の受領書を合わせて日を判定する。
  const mergedView: any = {};
  for (const key of meetKeys) if (prevReceipts[key]) mergedView[key] = prevReceipts[key];
  for (const receipt of receipts) mergedView[receipt.meet_key] = receipt;
  let outcome = motorDayOutcome({date, today, races: races.length, meetKeys, receipts: mergedView});
  if (stopped && !outcome.complete) outcome = {complete: false, reason: stopped};
  // 1開催でも読取できていない日は完了にしない(理由は受領書ではなく診断に残す)。
  else if (readFailures.length && !outcome.complete) outcome = {complete: false, reason: 'READ_INCOMPLETE'};
  const day = await saveDay({sr, date, outcome, meetKeys, receipts, races, prevRows, budget});
  const confirmed = meetKeys.filter((key: string) => mergedView[key]?.qualified);
  // 開催カーソルは「受領書がqualifiedになった開催の次」を指す(選択数では進めない)。
  const firstPending = meetKeys.findIndex((key: string) => !mergedView[key]?.qualified);
  // 巡回: 次回は「今回試行した開催の次」から始める。同じ開催の読取失敗が先頭に固定されない。
  const lastAttempted = attempted > 0 ? picked[attempted - 1] : null;
  const nextCursor = targets.length && lastAttempted ? (targets.indexOf(lastAttempted) + 1) % targets.length : startIndex;
  return {
    date, status: day.status, complete: outcome.complete, reason: outcome.reason,
    races: races.length, meets: meetKeys.length, meets_processed: confirmed.length,
    pending_meets: meetKeys.filter((key: string) => !mergedView[key]?.qualified).slice(0, 24),
    next_cursor: firstPending >= 0 ? nextCursor : 0,
    targets: targets.length, attempted, read_failures: readFailures,
    slots: meetKeys.reduce((sum: number, key: string) => sum + (Number(mergedView[key]?.slots) || 0), 0),
    research_rows: meetKeys.reduce((sum: number, key: string) => sum + (Number(mergedView[key]?.research_rows) || 0), 0),
    stopped,
  };
}

/**
 * 日付＋場を限定した読取専用の段階検証。processMeet と同じ投影・ページ条件で
 * Race → Result/Entry → 既存Stat → Meet → 研究参照 を順に確認する(ロックも書込みもしない)。
 */
async function planVenues({sr, date, venueCodes, budget}: any) {
  const diag: any[] = [];
  const read = (meta: any, run: any) => trackRead(diag, {...meta, date}, run);
  const dayRows = await read({stage: 'day_row', entity: 'MotorLabDay', query: {race_date: date}, maxPages: 1},
    () => readV8Rows(sr.MotorLabDay, {race_date: date},
      {budget: Math.min(budget, Date.now() + 6000), maxPages: 1, fields: DAY_FIELDS})).catch(() => []);
  const day: any = dayRows.length === 1 ? dayRows[0] : null;
  const receipts: any = day?.per_meet_receipts && typeof day.per_meet_receipts === 'object' ? day.per_meet_receipts : {};
  let races: any[] = [];
  try {
    races = await read({stage: 'date_races', entity: 'Race', query: {race_date: date}, maxPages: 5},
      () => readV8Rows(sr.Race, {race_date: date},
        {budget: Math.min(budget, Date.now() + 8000), maxPages: 5, fields: RACE_FIELDS}));
  } catch (error: any) {
    if (error?.readFailure?.rate) throw error;
  }
  const meets = new Map<string, any>();
  for (const race of races) {
    const identity = meetIdentity(race);
    if (meets.has(identity.meet_key)) continue;
    meets.set(identity.meet_key, {
      meet_key: identity.meet_key, venue_code: identity.venue_code, venue_name: race.venue_name || null,
      meet_start: identity.meet_start, meet_identity: identity.identity, series_name: identity.series_name,
      series_end_date: race.series_end_date || null,
    });
  }
  const targets = [...meets.values()].filter((meet: any) => venueCodes.includes(String(meet.venue_code)));
  const venues: any[] = [];
  for (const meet of targets) {
    const stage = async (name: string, entity: string, query: any, maxPages: number, run: any) => {
      try {
        const value = await read({stage: name, entity, query, maxPages, venue: meet.venue_code, meet_key: meet.meet_key}, run);
        return {value};
      } catch (error: any) {
        if (error?.readFailure?.rate) throw error;
        return {value: null};
      }
    };
    const start = meet.meet_start;
    const end = meet.meet_identity === 'VERIFIED'
      ? (meet.series_end_date && meet.series_end_date >= start ? meet.series_end_date : shift(start, 6)) : date;
    const upper = end < date ? end : date;
    const raceQuery = {venue_code: meet.venue_code, race_date: {$gte: start, $lte: upper}};
    const windowRaces = (await stage('race_window', 'Race', raceQuery, 6,
      () => readV8Rows(sr.Race, raceQuery,
        {budget: Math.min(budget, Date.now() + 8000), maxPages: 6, sort: 'race_date', fields: RACE_FIELDS}))).value || [];
    const racesInMeet = windowRaces.filter((race: any) => meetIdentity(race).meet_key === meet.meet_key);
    const dayRaces = racesInMeet.filter((race: any) => race.race_date === date);
    const ids = racesInMeet.map((race: any) => String(race.id));
    const results = (ids.length ? (await stage('results', 'RaceResult', {race_id: {$in: ids}}, 4,
      () => readByRaceIds(sr.RaceResult, ids, RESULT_FIELDS, Math.min(budget, Date.now() + 10000), 4))).value : []) || [];
    const entries = (ids.length ? (await stage('entries', 'RaceEntry', {race_id: {$in: ids}}, 8,
      () => readByRaceIds(sr.RaceEntry, ids, ENTRY_FIELDS, Math.min(budget, Date.now() + 12000), 8))).value : []) || [];
    const statRows = (await stage('stat_rows', 'MotorLabStat', {meet_key: meet.meet_key}, 4,
      () => readV8Rows(sr.MotorLabStat, {meet_key: meet.meet_key},
        {budget: Math.min(budget, Date.now() + 8000), maxPages: 4, fields: STAT_FIELDS}))).value || [];
    const meetRows = (await stage('meet_row', 'MotorLabMeet', {meet_key: meet.meet_key}, 1,
      () => readV8Rows(sr.MotorLabMeet, {meet_key: meet.meet_key},
        {budget: Math.min(budget, Date.now() + 6000), maxPages: 1, fields: MEET_FIELDS}))).value || [];
    const researchQuery = {race_date: date, venue_code: meet.venue_code};
    const researchRows = (await stage('research_prior', 'MeetConditionResearch', researchQuery, 2,
      () => readV8Rows(sr.MeetConditionResearch, researchQuery,
        {budget: Math.min(budget, Date.now() + 6000), maxPages: 2, fields: RESEARCH_FIELDS}))).value || [];
    const entryKeys = new Set(entries.map((row: any) => `${String(row.race_id)}|${Number(row.boat_number)}`));
    const resultByRace = new Map(results.map((row: any) => [String(row.race_id), row]));
    const states = dayRaces.map((race: any) => resultState(race, resultByRace.get(String(race.id)), entryKeys));
    const countDuplicates = (rows: any[], keyOf: (row: any) => string) => {
      const seen = new Set<string>();
      const duplicates = new Set<string>();
      for (const row of rows) { const key = keyOf(row); if (seen.has(key)) duplicates.add(key); else seen.add(key); }
      return {total: rows.length, unique: seen.size, duplicates: duplicates.size};
    };
    const resultCounts = countDuplicates(results, (row: any) => String(row.race_id));
    const entryCounts = countDuplicates(entries, (row: any) => `${String(row.race_id)}|${Number(row.boat_number)}`);
    const statCounts = countDuplicates(statRows, (row: any) => String(Number(row.motor_number)));
    const meetRow: any = meetRows[0] || null;
    const stageEntries = diag.filter((entry) => entry.meet_key === meet.meet_key);
    const failedStage: any = stageEntries.find((entry) => !entry.ok) || null;
    const receipt = receipts[meet.meet_key] || null;
    venues.push({
      venue_code: meet.venue_code, venue_name: meet.venue_name, meet_key: meet.meet_key,
      meet_identity: meet.meet_identity, meet_start: meet.meet_start,
      races_in_meet: racesInMeet.length, day_races: dayRaces.length,
      results: resultCounts.total, result_duplicates: resultCounts.duplicates,
      entries: entryCounts.total, entry_duplicates: entryCounts.duplicates,
      resolved: states.filter((state: any) => state.resolved).length,
      pending: states.filter((state: any) => !state.resolved).length,
      pending_reasons: [...new Set(states.filter((state: any) => !state.resolved).map((state: any) => state.reason))],
      stat_rows: statCounts.total, stat_duplicate_motors: statCounts.duplicates,
      meet_rows: meetRows.length,
      meet: meetRow ? {status: meetRow.status || null, measured_from: meetRow.measured_from || null,
        measured_to: meetRow.measured_to || null, motor_count: meetRow.motor_count ?? null} : null,
      research_rows: researchRows.length,
      receipt: receipt ? {qualified: receipt.qualified === true, reason: receipt.reason || null, slots: receipt.slots ?? null} : null,
      stages: stageEntries.map((entry: any) => ({stage: entry.stage, entity: entry.entity, ok: entry.ok,
        rows: entry.rows, ms: entry.ms, max_pages: entry.max_pages, query: entry.query,
        read_failure_code: entry.read_failure_code, http_status: entry.http_status,
        retryable_read: entry.retryable_read})),
      failed_stage: failedStage ? failedStage.stage : null,
      verdict: failedStage ? 'READ_FAILED' : !racesInMeet.length ? 'NO_RACES'
        : !dayRaces.length ? 'NO_DAY_RACES' : states.some((state: any) => !state.resolved) ? 'DATA_PENDING' : 'READY',
    });
  }
  return {
    date,
    day: day ? {status: day.status, reason: day.reason || null, meets_expected: day.meets_expected ?? null,
      meets_processed: day.meets_processed ?? null, slots: day.slots ?? null, research_rows: day.research_rows ?? null,
      pending_meets: Array.isArray(day.pending_meets) ? day.pending_meets : [],
      receipts_kept: Object.keys(receipts).length} : null,
    requested_venues: venueCodes,
    venues_found: targets.length,
    venues,
    reads: mergeDiag(diag),
  };
}

/** 対象日を限定した読取専用プラン(ロックも書込みもしない)。 */
async function planDates({sr, dates, budget, today}: any) {
  const out: any[] = [];
  for (const date of dates) {
    const races = await readV8Rows(sr.Race, {race_date: date},
      {budget: Math.min(budget, Date.now() + 8000), maxPages: 5, fields: RACE_FIELDS});
    const meetMap = new Map<string, any>();
    for (const race of races) {
      const identity = meetIdentity(race);
      if (!meetMap.has(identity.meet_key)) meetMap.set(identity.meet_key, identity);
    }
    const meetKeys = [...meetMap.keys()].sort();
    const dayRows = await readV8Rows(sr.MotorLabDay, {race_date: date},
      {budget: Math.min(budget, Date.now() + 6000), maxPages: 1, fields: DAY_FIELDS});
    const day: any = dayRows.length === 1 ? dayRows[0] : null;
    const receipts: any = day?.per_meet_receipts && typeof day.per_meet_receipts === 'object' ? day.per_meet_receipts : {};
    const meetRows = meetKeys.length
      ? await readV8Rows(sr.MotorLabMeet, {meet_key: {$in: meetKeys.slice(0, 24)}},
        {budget: Math.min(budget, Date.now() + 8000), maxPages: 2,
          fields: ['meet_key', 'meet_identity', 'status', 'measured_from', 'measured_to', 'measured_races',
            'motor_count', 'research_rows', 'research_status', 'built_at']})
      : [];
    const research = await readV8Rows(sr.MeetConditionResearch, {race_date: date},
      {budget: Math.min(budget, Date.now() + 8000), maxPages: 2,
        fields: ['research_key', 'status', 'measured_from', 'measured_to', 'races_observed', 'venue_code']});
    const revisionOk = !!day && String(day.revision || '') === MOTOR_LAB_REVISION;
    const complete = !!day && day.status === 'APPLIED' && revisionOk && date < today;
    out.push({
      date,
      races: races.length,
      meets_found: meetKeys.length,
      day_rows: dayRows.length,
      day: day ? {status: day.status, reason: day.reason || null, revision: day.revision || null,
        meets_expected: day.meets_expected ?? null, meets_processed: day.meets_processed ?? null,
        slots: day.slots ?? null, valid_finishes: day.valid_finishes ?? null, races_pending: day.races_pending ?? null,
        blocking_issues: day.blocking_issues ?? null, reference_only_meets: day.reference_only_meets ?? null,
        research_rows: day.research_rows ?? null, research_status: day.research_status || null,
        checked_at: day.checked_at || null} : null,
      receipts: meetKeys.map((key) => {
        const receipt = receipts[key];
        return {meet_key: key, qualified: receipt?.qualified === true, reason: receipt?.reason || null,
          slots: receipt?.slots ?? null, pending: receipt?.pending ?? null, research_rows: receipt?.research_rows ?? null,
          reference_only: receipt?.reference_only === true};
      }),
      meets: meetRows.map((row: any) => ({meet_key: row.meet_key, identity: row.meet_identity || null,
        status: row.status || null, measured_from: row.measured_from || null, measured_to: row.measured_to || null,
        measured_races: row.measured_races ?? null, motor_count: row.motor_count ?? null,
        research_rows: row.research_rows ?? null, research_status: row.research_status || null})),
      meets_missing: meetKeys.filter((key) => !meetRows.some((row: any) => row.meet_key === key)).length,
      research: researchCoverage(research),
      complete,
      next: complete ? 'NONE' : dayRows.length > 1 ? 'REBUILD_DAY_ROW' : 'REBUILD',
    });
  }
  return out;
}

/** 直近の完了台帳と制御行を突き合わせる(読取専用)。 */
async function audit({sr, budget, ctrl, today}: any) {
  const dates = Array.from({length: 7}, (_, index) => shift(today, -index)).sort();
  const rows = await readV8Rows(sr.MotorLabDay, {race_date: {$in: dates}},
    {budget: Math.min(budget, Date.now() + 10000), maxPages: 2, fields: DAY_FIELDS});
  const byDate = new Map<string, any[]>();
  for (const row of rows) {
    const key = String(row.race_date || '');
    byDate.set(key, [...(byDate.get(key) || []), row]);
  }
  const processed = new Set<string>(Array.isArray(ctrl?.processed_dates) ? ctrl.processed_dates : []);
  const recent = dates.map((date) => {
    const list = byDate.get(date) || [];
    const day: any = list.length === 1 ? list[0] : null;
    const revisionOk = !!day && String(day.revision || '') === MOTOR_LAB_REVISION;
    const complete = !!day && day.status === 'APPLIED' && revisionOk && date < today;
    return {
      date, rows: list.length, status: day?.status || null, reason: day?.reason || null,
      revision_ok: revisionOk, meets_expected: day?.meets_expected ?? null, meets_processed: day?.meets_processed ?? null,
      slots: day?.slots ?? null, research_rows: day?.research_rows ?? null,
      complete, marked: processed.has(date),
      reason_final: !day ? 'NO_DAY_ROW' : list.length > 1 ? 'DUPLICATE_DAY_ROW' : !revisionOk ? 'REVISION_MISMATCH'
        : day.status !== 'APPLIED' ? (day.reason || 'PARTIAL') : !(date < today) ? 'DAY_NOT_ENDED' : null,
    };
  });
  return {
    audited_at: new Date().toISOString(),
    last_date: ctrl?.last_date || null,
    last_checked_date: ctrl?.last_checked_date || null,
    first_date: ctrl?.first_date || null,
    meet_cursor: ctrl?.meet_cursor ?? null,
    date_cursors: ctrl?.date_cursors || null,
    read_diagnostics: ctrl?.read_diagnostics || null,
    processed_dates: [...processed].sort().slice(-14),
    skipped_dates: Array.isArray(ctrl?.skipped_dates) ? ctrl.skipped_dates : [],
    unprocessed_dates: Array.isArray(ctrl?.unprocessed_dates) ? ctrl.unprocessed_dates : [],
    pending_meets: Array.isArray(ctrl?.pending_meets) ? ctrl.pending_meets.slice(0, 24) : [],
    recent,
    false_completed_dates: recent.filter((row) => row.marked && !row.complete).map((row) => row.date),
  };
}

export default async function (req: Request): Promise<Response> {
  const client = createClientFromRequest(req);
  let user: any = null;
  try { user = await client.auth.me(); } catch {}
  if (user?.role !== 'admin') return Response.json({ok: false, error: 'Forbidden: admin only'}, {status: 403});

  let body: any = {};
  try { body = await req.json(); } catch {}
  const sr = client.asServiceRole.entities;
  const started = Date.now();
  const budget = Date.now() + Math.min(55000, Math.max(15000, Number(body?.budget_ms) || 45000));
  const today = jstDate();
  const action = String(body?.action || (Array.isArray(body?.dates) ? 'backfill' : 'incremental'));
  const meetLimit = clamp(1, 24, Number(body?.meet_limit) || 8);

  // 場を限定した対象(例: venue_codes:['17'])。日付と場が揃った時だけ段階別に検証する。
  const venueCodes: string[] = (Array.isArray(body?.venue_codes) ? body.venue_codes : [])
    .map((code: any) => String(code).trim().padStart(2, '0'))
    .filter((code: string) => /^\d{2}$/.test(code));

  // 読取専用: ロック(ProcessLock)も取らず、一切書かない。
  if (action === 'plan' || action === 'audit' || body?.dry_run === true) {
    try {
      const dates = sanitizeDates(body?.dates).filter((date) => date <= today);
      if (dates.length && venueCodes.length) {
        const inspected: any[] = [];
        for (const date of dates) inspected.push(await planVenues({sr, date, venueCodes, budget}));
        return Response.json({ok: true, action: 'plan', dry_run: true, mode: 'venues',
          venue_codes: venueCodes, dates: inspected});
      }
      if (dates.length) {
        return Response.json({ok: true, action: 'plan', dry_run: true, mode: 'dates',
          dates: await planDates({sr, dates, budget, today})});
      }
      const control = await readV8Rows(sr.MotorLabBuild, {name: 'default'},
        {budget: Math.min(budget, Date.now() + 8000), maxPages: 1});
      const result = await audit({sr, budget, ctrl: control[0] || null, today});
      return Response.json({ok: true, action: 'plan', dry_run: true, mode: 'audit', ...result});
    } catch (error: any) {
      return Response.json({ok: false, action: 'plan', dry_run: true, error: 'PLAN_FAILED',
        message: String(error?.message || error).slice(0, 200)}, {status: 503});
    }
  }

  let lock: any = null;
  try {
    lock = await acquireLock(client, 'MOTOR_LAB_AGGREGATE', 'motorLabAggregate', 300000);
    if (!lock) return Response.json({ok: true, skipped: 'locked', message: 'other run in progress'});

    // 制御行が読めない時に [] として扱うと、新規作成で二重の制御行ができる。読取失敗はそのまま止める。
    const control = await readV8Rows(sr.MotorLabBuild, {name: 'default'},
      {budget: Math.min(budget, Date.now() + 8000), maxPages: 1});
    const ctrl: any = control[0] || null;
    const processed: string[] = Array.isArray(ctrl?.processed_dates) ? ctrl.processed_dates : [];
    const checkedCursor: string | null = ctrl?.last_checked_date || ctrl?.last_date || null;

    let dates: string[] = [];
    let cursorNext: string | null = null;
    if (action === 'incremental') {
      const maxDays = clamp(1, 4, Number(body?.max_days) || 2);
      const yesterday = shift(today, -1);
      // 昨日・一昨日の確定結果を毎回優先して再確認する(後着・訂正を拾う)。
      const recheck = [yesterday, shift(today, -2)];
      const from: string = body?.from_date || (checkedCursor ? shift(checkedCursor, 1) : shift(today, -maxDays));
      const gap: string[] = [];
      for (let d = from; d <= yesterday && gap.length < maxDays; d = shift(d, 1)) gap.push(d);
      // 未完了の日は古い順に先頭2日までを優先して再開する(滞留させない)。
      const pending = (Array.isArray(ctrl?.unprocessed_dates) ? ctrl.unprocessed_dates : [])
        .filter((d: string) => d <= yesterday).sort().slice(0, 2);
      // 最新の確定日を先に処理する(古い日が最新日を止めない)。
      dates = [...new Set([...pending, ...gap, ...recheck])].filter((d) => d <= yesterday).sort().reverse();
      if (!dates.length) return Response.json({ok: true, skipped: 'NO_NEW_DATES', last_date: ctrl?.last_date || null});
    } else if (action === 'backfill') {
      const explicit = sanitizeDates(body?.dates);
      const maxDates = clamp(1, 8, Number(body?.max_dates) || 3);
      if (explicit.length) dates = explicit.filter((d) => d <= shift(today, -1)).slice(0, maxDates);
      else {
        const floor: string = body?.floor_date || '2026-01-01';
        let cursor: string = ctrl?.backfill_cursor ? shift(ctrl.backfill_cursor, -1)
          : ctrl?.first_date ? shift(ctrl.first_date, -1) : shift(today, -2);
        while (dates.length < maxDates && cursor >= floor) { dates.push(cursor); cursor = shift(cursor, -1); }
        cursorNext = cursor >= floor ? cursor : null;
      }
    } else if (action === 'rebuild') {
      // 対象日を限定しない rebuild は不可(全履歴の一括再集計を防ぐ)。
      const explicit = sanitizeDates(body?.dates);
      if (!explicit.length) return Response.json({ok: false, error: 'REBUILD_REQUIRES_DATES'}, {status: 400});
      dates = explicit.filter((d) => d <= shift(today, -1));
    } else {
      return Response.json({ok: false, error: 'INVALID_ACTION'}, {status: 400});
    }

    const summary: any = {
      ok: true, action, revision: MOTOR_LAB_REVISION, dates: dates.length, per_date: [],
      completed_dates: [], incomplete_dates: [], meets: 0, meets_skipped: 0,
      slots: 0, research_rows: 0,
    };
    const dayResults: any[] = [];
    const diagEntries: any[] = [];
    const dateCursors: any = ctrl?.date_cursors && typeof ctrl.date_cursors === 'object' ? {...ctrl.date_cursors} : {};
    let stopped: string | null = null;
    for (const date of dates) {
      if (Date.now() > budget - 20000) { stopped = 'TIME_BUDGET'; summary.ok = false; break; }
      try {
        const result = await applyDate({sr, date, budget, force: action === 'rebuild',
          resumePending: action === 'incremental', recheckCompleted: body?.recheck_completed === true, today, meetLimit,
          cursor: Number(dateCursors[date]) || 0, venueCodes, diag: diagEntries});
        // 日別カーソル: 次回はこの日の続き(巡回位置)から再開する。
        dateCursors[date] = result.next_cursor;
        dayResults.push(result);
        summary.per_date.push({
          date, status: result.status, complete: result.complete, reason: result.reason || null,
          races: result.races, meets: result.meets, meets_processed: result.meets_processed,
          pending_meets: result.pending_meets.length, slots: result.slots, research_rows: result.research_rows,
          read_failures: (result.read_failures || []).length,
        });
        if (result.complete) summary.completed_dates.push(date);
        else summary.incomplete_dates.push({date, reason: result.reason, races: result.races,
          meets: result.meets, meets_processed: result.meets_processed, pending_meets: result.pending_meets,
          read_failures: result.read_failures || []});
        summary.meets += result.meets_processed;
        summary.meets_skipped += result.pending_meets.length;
        summary.slots += result.slots;
        summary.research_rows += result.research_rows;
        // 1開催でも読取できていない日は成功として返さない(理由は診断に残す)。
        if ((result.read_failures || []).length) {
          summary.ok = false;
          summary.read_failed_dates = (summary.read_failed_dates || 0) + 1;
        }
        // 429・予算切れ・書込未確認で止まった実行は、成功として返さない。
        if (result.stopped) {
          summary.ok = false;
          if (result.stopped === 'RATE_LIMITED' || result.stopped === 'TIME_BUDGET'
            || result.stopped === 'WRITE_UNCONFIRMED') {
            stopped = result.stopped;
            break;
          }
          // 読取失敗は他の日・他の開催を止めない(失敗箇所は診断に残す)。
          summary.read_failed_dates = (summary.read_failed_dates || 0) + 1;
        }
      } catch (error: any) {
        const message = String(error?.message || error);
        if (message === 'BUDGET') { stopped = 'TIME_BUDGET'; summary.ok = false; break; }
        const failure = error?.readFailure || readFailure(error);
        if (failure.rate) { stopped = 'RATE_LIMITED'; summary.ok = false; break; }
        if (error?.readFailure || message.includes('INCOMPLETE_READ')) {
          summary.ok = false;
          summary.read_failed_dates = (summary.read_failed_dates || 0) + 1;
          summary.incomplete_dates.push({date, reason: 'READ_INCOMPLETE', races: null, meets: null,
            meets_processed: null, pending_meets: [],
            read_failures: [{stage: error?.readStage || null, code: failure.code,
              http_status: failure.status, retryable_read: failure.retryable}]});
          continue;
        }
        if (message === 'WRITE_NOT_CONFIRMED') { stopped = 'WRITE_UNCONFIRMED'; summary.ok = false; break; }
        throw error;
      }
    }
    if (stopped) {
      summary.stopped = stopped;
      for (const date of dates) {
        if (!summary.per_date.some((row: any) => row.date === date)) {
          summary.incomplete_dates.push({date, reason: stopped, races: null, meets: null, meets_processed: null, pending_meets: []});
        }
      }
    }
    summary.elapsed_ms = Date.now() - started;

    const completed = summary.completed_dates;
    const demoted = dayResults.filter((row: any) => row.status === 'PARTIAL' && !row.complete && processed.includes(row.date)).map((row: any) => row.date);
    const processedDates = [...new Set([...processed.filter((date) => !demoted.includes(date)), ...completed])].sort();
    const latest = processedDates.slice().sort().at(-1) || null;
    let lastDate: string | null = ctrl?.last_date || null;
    // 誤って飛んだカーソルは確定日まで戻す。
    if (lastDate && latest && lastDate > latest) lastDate = latest;
    if (latest && (!lastDate || latest > lastDate)) lastDate = latest;
    // 判定済みの最終日(レース0件の日も含む)。last_date(完了)とは区別する。
    const checkedDates = dateList([...dates]);
    const lastChecked = checkedDates.at(-1) || checkedCursor || null;
    const skippedNew = summary.incomplete_dates.filter((row: any) => row.reason === 'NO_RACES').map((row: any) => row.date);
    const readDates = new Set(dayResults.filter((row: any) => row.read_ok !== false).map((row: any) => row.date));
    const pendingMeets = [
      ...(Array.isArray(ctrl?.pending_meets) ? ctrl.pending_meets.filter((row: any) => !readDates.has(row.date)) : []),
      ...dayResults.filter((row: any) => !row.complete && row.read_ok !== false)
        .flatMap((row: any) => row.pending_meets.map((key: string) => ({date: row.date, meet_key: key, reason: row.reason || null}))),
    ].slice(0, 60);
    const lastDay = [...dayResults].reverse().find((row: any) => !row.complete) || dayResults[dayResults.length - 1];

    // 読取の診断は last_summary・受領書とは別の項目に残す(どの段階・場で止まったかを後から確認する)。
    const diagnostics = mergeDiag(diagEntries);
    const payload: any = {
      revision: MOTOR_LAB_REVISION,
      status: !summary.ok ? (stopped === 'RATE_LIMITED' ? 'error' : 'partial')
        : summary.incomplete_dates.length ? 'partial' : 'idle',
      built_at: new Date().toISOString(),
      last_summary: summary,
      read_diagnostics: {...diagnostics, action, dates, venue_codes: venueCodes},
      date_cursors: Object.fromEntries(Object.entries(dateCursors).sort().slice(-12)),
      processed_dates: processedDates.slice(-200),
      skipped_dates: [...new Set([...(Array.isArray(ctrl?.skipped_dates) ? ctrl.skipped_dates : []), ...skippedNew])]
        .filter((date) => !completed.includes(date)).sort().slice(-400),
      unprocessed_dates: [...new Set([...(Array.isArray(ctrl?.unprocessed_dates) ? ctrl.unprocessed_dates : []),
        ...summary.incomplete_dates.filter((row: any) => row.reason !== 'NO_RACES').map((row: any) => row.date)])]
        .filter((date) => !completed.includes(date)).sort().slice(-400),
      pending_meets: pendingMeets,
      meet_cursor: lastDay ? lastDay.next_cursor : (Number(ctrl?.meet_cursor) || 0),
      processed_meets: Array.isArray(ctrl?.processed_meets) ? ctrl.processed_meets.slice(-200) : [],
      meet_count: Number(ctrl?.meet_count) || 0,
      motor_count: Number(ctrl?.motor_count) || 0,
    };
    if (action === 'backfill') {
      payload.last_date = ctrl?.last_date || lastDate;
      payload.last_checked_date = lastChecked;
      payload.first_date = [ctrl?.first_date, ...completed].filter(Boolean).sort()[0] || null;
      payload.backfill_cursor = cursorNext ?? ctrl?.backfill_cursor ?? null;
    } else {
      payload.last_date = lastDate;
      payload.last_checked_date = lastChecked;
      payload.first_date = [ctrl?.first_date, ...completed].filter(Boolean).sort()[0] || null;
      payload.backfill_cursor = ctrl?.backfill_cursor || null;
    }
    if (ctrl?.id) await sr.MotorLabBuild.update(ctrl.id, payload);
    else await sr.MotorLabBuild.create({name: 'default', ...payload});

    return Response.json({...summary, diagnostics});
  } catch (error: any) {
    const message = String(error?.message || error).slice(0, 200);
    console.error('[MOTOR_LAB_AGGREGATE]', message);
    return Response.json({ok: false, error: 'AGGREGATE_FAILED', message}, {status: 503});
  } finally {
    if (lock) await releaseLock(client, lock).catch(() => {});
  }
}