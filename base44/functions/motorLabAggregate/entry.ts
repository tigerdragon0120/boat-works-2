// モーター研究室の参照表(MotorLabMeet / MotorLabStat)を開催・日単位の実処理キューで更新する。
//  - その日に走った開催を実処理し、完了台帳(MotorLabDay)に1日1行で残す
//  - 完了は「対象日終了・全レース確定・全開催の実処理成功・書込確認済み」の時だけ。
//    NO_SAMPLE / 未完 / 読取失敗 / 予算切れ / スキップ / 重複拒否は完了にしない
//  - 開催カーソルは実処理できた開催の次を指す(選択数では進めない)
//  - 既存行の読取失敗を [] として扱わない(重複作成の原因)。重複行は書かずに拒否として残す
//  - 削除は集計が確定した時だけ。未確認では消さない
//  - 開催は 場+開始日+シリーズ名 で検証。開始日が無い日別暫定は当日だけを範囲とし、推測で結合しない
//  - 研究専用の節間評価(MeetConditionResearch)は確定前日までの保存結果・気象だけから作り、
//    予想用の校正・activation・保存済み予想には書き込まない
//  - 外部取得・全履歴走査・予想ロジックの変更はしない
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {readV8Rows, jstDate} from '../../shared/v8Repository.js';
import {acquireLock, releaseLock} from '../../shared/concurrencyLock.js';
import {
  MOTOR_LAB_REVISION, buildSlots, aggregateMotors, meetSummaryRow, meetIdentity,
  motorDayHash, motorDayOutcome, stableHash32,
} from '../../shared/motorLab.js';
import {shiftDate as shift, clampNumber as clamp, sanitizeDates, readByRaceIds, RATE_HINT} from '../../shared/labWindow.ts';
import {MEET_RESEARCH_REVISION, buildResearchRows, researchCoverage} from '../../shared/meetResearch.js';

const RACE_FIELDS = ['id', 'race_key', 'race_date', 'venue_code', 'venue_name', 'race_number', 'series_name',
  'series_start_date', 'series_end_date', 'water_temp', 'wind_dir', 'status'];
const RESULT_FIELDS = ['race_id', 'boats', 'conditions', 'is_finished', 'details_complete', 'result_status', 'finished_at'];
const ENTRY_FIELDS = ['race_id', 'boat_number', 'registration_number', 'register_number', 'racer_name', 'player_name',
  'player_class', 'grade_class', 'motor_number', 'motor_2rate', 'motor_3rate', 'motor_f2_rate', 'motor_f3_rate',
  'exhibition_time', 'exhibition_st'];
const STAT_FIELDS = ['id', 'motor_number', 'stats', 'official', 'data_status', 'revision', 'built_at'];
const MEET_FIELDS = ['id', 'meet_row_key', 'status', 'content_hash'];
const DAY_FIELDS = ['id', 'race_date', 'status', 'reason', 'revision', 'content_hash', 'meets_expected', 'meets_processed',
  'meet_keys', 'pending_meets', 'slots', 'research_rows', 'research_status', 'applied_at', 'checked_at'];
const RESEARCH_FIELDS = ['id', 'research_key', 'status', 'races_observed', 'measured_to', 'revision', 'built_at'];
const WX_FIELDS = ['race_id', 'race_key', 'kind', 'wind_speed', 'wave_height', 'water_temp', 'air_temp', 'wind_dir', 'quality', 'observed_at'];
const WRITE_CHUNK = 200;

const countWritten = (value: any) => (Array.isArray(value) ? value.length
  : Array.isArray(value?.items) ? value.items.length : null);
const dateList = (values: any[]) => [...new Set(values.filter((v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)))].sort();

/** 1開催ぶんを実処理する。読取失敗・書込未確認は例外で止め、日を完了にしない。 */
async function processMeet({sr, meet, date, budget, force}: any) {
  const verified = meet.meet_identity === 'VERIFIED';
  const start = meet.meet_start;
  // 日別暫定(開始日なし)は当日だけを範囲にする。推測で節を結合しない。
  const end = verified
    ? (meet.series_end_date && meet.series_end_date >= start ? meet.series_end_date : shift(start, 6))
    : date;
  const upper = end < date ? end : date;
  const windowRaces = await readV8Rows(sr.Race, {venue_code: meet.venue_code, race_date: {$gte: start, $lte: upper}},
    {budget, maxPages: 6, sort: 'race_date', fields: RACE_FIELDS});
  const races = windowRaces.filter((race: any) => meetIdentity(race).meet_key === meet.meet_key);
  const dayRaces = races.filter((race: any) => race.race_date === date);
  if (!races.length) {
    return {meet_key: meet.meet_key, venue_code: meet.venue_code, status: 'NO_RACES', write_ok: false, reason: 'NO_RACES',
      rejected: 0, removed: 0, updated: 0, created: 0, slots: 0, motors: 0,
      research: {status: 'NOT_APPLICABLE', rows: 0},
      day: {date, races: dayRaces.length, resolved: 0, pending: dayRaces.length, slots: 0, hash: null}};
  }

  const ids = races.map((race: any) => String(race.id));
  const [results, entries] = await Promise.all([
    readByRaceIds(sr.RaceResult, ids, RESULT_FIELDS, budget, 4),
    readByRaceIds(sr.RaceEntry, ids, ENTRY_FIELDS, budget, 8),
  ]);
  const resultByRace = new Map(results.map((row: any) => [String(row.race_id), row]));
  const resolvedOf = (race: any) => {
    const result: any = resultByRace.get(String(race.id));
    return !!result && Array.isArray(result.boats) && result.boats.length >= 4;
  };
  const dayResolved = dayRaces.filter(resolvedOf).length;
  const {slots, issues, pending} = buildSlots({races, entries, results});
  const meetSlots = slots.filter((slot: any) => slot.meet_key === meet.meet_key);
  const daySlots = meetSlots.filter((slot: any) => slot.race_date === date);
  const agg: any = aggregateMotors({slots: meetSlots, issues, meetMeta: {}});
  const builtAt = new Date().toISOString();
  const hash = motorDayHash(meetSlots);

  // 既存行の読取は握りつぶさない(読めないまま作成すると重複行になる)。
  const existing = await readV8Rows(sr.MotorLabStat, {meet_key: meet.meet_key},
    {budget: Math.min(budget, Date.now() + 12000), maxPages: 4, fields: STAT_FIELDS});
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
  const written = new Set<number>();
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
      // 実測と公式値・版が前回と同じなら書かない(読取・書込の負荷を抑える)。
      const same = !force && prior.revision === MOTOR_LAB_REVISION
        && JSON.stringify(prior.stats) === JSON.stringify(motor.stats)
        && JSON.stringify(prior.official) === JSON.stringify(motor.official);
      if (!same) { updates.push({id: prior.id, ...payload}); written.add(number); }
    } else {
      creates.push(payload);
      written.add(number);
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
  const unknownStats = (await writeStats(updates, 'bulkUpdate')) || (await writeStats(creates, 'bulkCreate'));
  // 戻り値が件数を返さない実装では、書いたモーターを読み戻して照合する。
  if (unknownStats && written.size) {
    const verify = await readV8Rows(sr.MotorLabStat, {meet_key: meet.meet_key},
      {budget: Math.min(budget, Date.now() + 12000), maxPages: 4, fields: ['motor_number', 'built_at', 'revision']});
    for (const number of written) {
      const row: any = verify.find((item: any) => Number(item.motor_number) === number);
      if (!row || row.built_at !== builtAt || row.revision !== MOTOR_LAB_REVISION) throw new Error('WRITE_NOT_CONFIRMED');
    }
  }

  // 削除は「全レース確定・結合問題なし・実測あり・重複拒否なし」の時だけ。未確認では消さない。
  const keep = new Set(agg.motors.map((motor: any) => Number(motor.motor_number)));
  const staleIds = existing.filter((row: any) => !keep.has(Number(row.motor_number))).map((row: any) => row.id);
  const canRemove = races.every(resolvedOf) && pending.length === 0 && meetSlots.length > 0 && rejected.length === 0;
  const removable = canRemove ? staleIds : [];
  if (removable.length) {
    await sr.MotorLabStat.deleteMany({id: {$in: removable}});
    const still = await readV8Rows(sr.MotorLabStat, {id: {$in: removable}},
      {budget: Math.min(budget, Date.now() + 8000), maxPages: 1, fields: ['id']});
    if (still.length) throw new Error('WRITE_NOT_CONFIRMED');
  }

  const meetRow: any = meetSummaryRow({
    venueCode: meet.venue_code, venueName: meet.venue_name, meetKey: meet.meet_key, meetStart: meet.meet_start,
    identity: meet.meet_identity, seriesName: meet.series_name,
    slots: meetSlots, motors: agg.motors, raceDates: races.map((race: any) => race.race_date),
    issues, pendingCount: pending.length, builtAt,
  });
  meetRow.status = agg.motors.length ? (issues.length || pending.length ? 'PARTIAL' : 'READY') : 'NO_SAMPLE';
  meetRow.revision = MOTOR_LAB_REVISION;
  meetRow.content_hash = hash;
  meetRow.time_median = agg.meet.time_median ?? null;
  meetRow.short_lap_suspects = agg.meet.short_lap_suspects || [];
  meetRow.abnormal_time_races = agg.meet.abnormal_time_races || [];
  meetRow.meet_avg_finish = agg.meet.meet_avg_finish ?? null;

  // 研究専用の節間評価(確定前日までの保存結果・気象だけを使う)。
  let research: any = {status: 'NOT_APPLICABLE', rows: 0, coverage: null, error: null};
  if (daySlots.length) {
    const observationsByRace = new Map<string, any>();
    try {
      const wxRows = await readV8Rows(sr.V7WeatherObservation, {race_date: {$gte: start, $lte: shift(date, -1)}, kind: 'RESULT_ACTUAL'},
        {budget: Math.min(budget, Date.now() + 8000), maxPages: 4, fields: WX_FIELDS});
      for (const row of wxRows) {
        const key = String(row.race_id || '');
        if (key) observationsByRace.set(key, row);
      }
    } catch {
      // 気象が読めない時は環境補正なしで評価する(値を補間しない)。
    }
    const built = buildResearchRows({
      races, results, entries, observationsByRace, raceDate: date,
      venueCode: meet.venue_code, venueName: meet.venue_name, meetKey: meet.meet_key,
      meetIdentity: meet.meet_identity, seriesName: meet.series_name, meetStart: meet.meet_start, builtAt,
    });
    const priorResearch = await readV8Rows(sr.MeetConditionResearch, {race_date: date, venue_code: meet.venue_code},
      {budget: Math.min(budget, Date.now() + 8000), maxPages: 2, fields: RESEARCH_FIELDS});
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
        const verify = await readV8Rows(sr.MeetConditionResearch, {race_date: date, venue_code: meet.venue_code},
          {budget: Math.min(budget, Date.now() + 10000), maxPages: 2, fields: ['research_key']});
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
  meetRow.research_rows = research.rows;
  meetRow.research_status = research.status;

  const priorMeet = await readV8Rows(sr.MotorLabMeet, {meet_row_key: meetRow.meet_row_key},
    {budget: Math.min(budget, Date.now() + 8000), maxPages: 1, fields: MEET_FIELDS});
  // 同じ開催の行が複数あるとどちらを更新するか決められない。書かずに未完了として残す。
  if (priorMeet.length > 1) throw new Error('DUPLICATE_MEET_ROW');
  const saved: any = priorMeet[0]?.id
    ? await sr.MotorLabMeet.update(priorMeet[0].id, meetRow)
    : await sr.MotorLabMeet.create(meetRow);
  if (!saved?.id || (saved.content_hash != null && saved.content_hash !== hash)
    || (saved.status != null && saved.status !== meetRow.status)) throw new Error('WRITE_NOT_CONFIRMED');

  return {
    meet_key: meet.meet_key, venue_code: meet.venue_code, venue_name: meet.venue_name,
    meet_identity: meet.meet_identity, status: meetRow.status,
    // 重複拒否・研究評価の書込未確認がある開催は「実処理できた」と数えない。
    write_ok: rejected.length === 0 && research.status !== 'UNCONFIRMED',
    rejected: rejected.length, rejected_rows: rejected.slice(0, 5),
    removed: removable.length, removal_skipped: !canRemove && staleIds.length > 0,
    updated: updates.length, created: creates.length,
    slots: meetSlots.length, motors: agg.motors.length, issues: issues.length,
    research: {status: research.status, rows: research.rows,
      measured_from: research.coverage?.measured_from || null, measured_to: research.coverage?.measured_to || null,
      capped: research.coverage?.capped === true, error: research.error},
    day: {date, races: dayRaces.length, resolved: dayResolved, pending: dayRaces.length - dayResolved,
      slots: daySlots.length, valid: daySlots.filter((slot: any) => slot.finish != null).length,
      hash: motorDayHash(daySlots)},
  };
}

/** 日別の完了台帳を保存する(1日1行。重複行がある日は書かない)。 */
async function saveDay({sr, date, outcome, hash, meets, results, races, budget, prevRows, previouslyProcessed}: any) {
  const priorRows = prevRows === undefined
    ? await readV8Rows(sr.MotorLabDay, {race_date: date},
      {budget: Math.min(budget, Date.now() + 8000), maxPages: 1, fields: DAY_FIELDS})
    : prevRows;
  if (priorRows.length > 1) return {status: 'PARTIAL', reason: 'DUPLICATE_DAY_ROW', id: null};
  const prior: any = priorRows[0] || null;
  const status = outcome.complete ? 'APPLIED' : 'PARTIAL';
  const research = results.map((row: any) => row.research).filter(Boolean);
  const confirmed = new Set<string>([...(previouslyProcessed || []),
    ...results.filter((row: any) => row.write_ok).map((row: any) => row.meet_key)]);
  const now = new Date().toISOString();
  const payload: any = {
    race_date: date,
    revision: MOTOR_LAB_REVISION,
    status,
    reason: outcome.reason,
    content_hash: hash,
    previous_hash: prior?.content_hash || null,
    meet_keys: meets.map((meet: any) => meet.meet_key),
    meets_expected: meets.length,
    meets_processed: confirmed.size,
    pending_meets: meets.map((meet: any) => meet.meet_key)
      .filter((key: string) => !confirmed.has(key)),
    races: races.length,
    races_pending: results.reduce((sum: number, row: any) => sum + (row.day?.pending || 0), 0),
    slots: results.reduce((sum: number, row: any) => sum + (row.day?.slots || 0), 0),
    valid_finishes: results.reduce((sum: number, row: any) => sum + (row.day?.valid || 0), 0),
    motors_written: results.reduce((sum: number, row: any) => sum + (row.updated || 0) + (row.created || 0), 0),
    research_rows: research.reduce((sum: number, row: any) => sum + (row.rows || 0), 0),
    research_status: !research.length ? 'NOT_APPLICABLE'
      : research.some((row: any) => row.status === 'UNCONFIRMED') ? 'UNCONFIRMED' : 'CONFIRMED',
    research_measured_from: dateList(research.map((row: any) => row.measured_from))[0] || null,
    research_measured_to: dateList(research.map((row: any) => row.measured_to)).at(-1) || null,
    measured_from: results.some((row: any) => (row.day?.slots || 0) > 0) ? date : null,
    measured_to: results.some((row: any) => (row.day?.slots || 0) > 0) ? date : null,
    checked_at: now,
    applied_at: outcome.complete ? now : (prior?.applied_at || null),
  };
  const saved: any = prior?.id ? await sr.MotorLabDay.update(prior.id, payload) : await sr.MotorLabDay.create(payload);
  if (!saved?.id || (saved.status != null && saved.status !== status)) throw new Error('WRITE_NOT_CONFIRMED');
  return {status, reason: outcome.reason, id: saved?.id || null};
}

/** 1日分を実処理する。読取失敗は例外で止める(「データなし」と区別する)。 */
async function applyDate({sr, date, budget, force, today, meetLimit, cursor}: any) {
  const races = await readV8Rows(sr.Race, {race_date: date},
    {budget, maxPages: 5, fields: RACE_FIELDS});
  // 前回の完了台帳。既に確認済みの開催は「未処理」に数え直さない(小バッチで分割実行できるようにする)。
  const prevRows = await readV8Rows(sr.MotorLabDay, {race_date: date},
    {budget: Math.min(budget, Date.now() + 8000), maxPages: 1, fields: DAY_FIELDS});
  if (!races.length) {
    const outcome = motorDayOutcome({date, today, races: 0});
    const day = await saveDay({sr, date, outcome, hash: motorDayHash([]), meets: [], results: [], races, budget, prevRows});
    return {date, status: day.status, complete: outcome.complete, reason: outcome.reason,
      races: 0, meets: 0, meets_processed: 0, pending_meets: [], next_cursor: 0, slots: 0, research_rows: 0};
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
  const prevDay: any = prevRows.length === 1 && String(prevRows[0].revision || '') === MOTOR_LAB_REVISION ? prevRows[0] : null;
  const prevPending = new Set<string>(prevDay && Array.isArray(prevDay.pending_meets) ? prevDay.pending_meets : []);
  const previouslyProcessed = (prevDay && Array.isArray(prevDay.meet_keys) ? prevDay.meet_keys : [])
    .filter((key: string) => !prevPending.has(key) && ordered.some((meet: any) => meet.meet_key === key));
  const startIndex = ordered.length ? (Number(cursor) || 0) % ordered.length : 0;
  const rotated = [...ordered.slice(startIndex), ...ordered.slice(0, startIndex)];
  const picked = rotated.slice(0, meetLimit);
  const results: any[] = [];
  let stopped: string | null = null;
  for (const meet of picked) {
    if (Date.now() > budget - 14000) { stopped = 'TIME_BUDGET'; break; }
    try {
      results.push(await processMeet({sr, meet, date, budget, force}));
    } catch (error: any) {
      const message = String(error?.message || error);
      if (message === 'BUDGET') { stopped = 'TIME_BUDGET'; break; }
      if (RATE_HINT.test(message)) { stopped = 'RATE_LIMITED'; break; }
      if (message.includes('INCOMPLETE_READ')) { stopped = 'READ_INCOMPLETE'; break; }
      if (message === 'DUPLICATE_MEET_ROW') { stopped = 'DUPLICATE_MEET_ROW'; break; }
      if (message === 'WRITE_NOT_CONFIRMED') { stopped = 'WRITE_UNCONFIRMED'; break; }
      throw error;
    }
  }

  const confirmedKeys = new Set<string>([...previouslyProcessed,
    ...results.filter((row: any) => row.write_ok).map((row: any) => row.meet_key)]);
  const pendingMeets = ordered.map((meet: any) => meet.meet_key).filter((key: string) => !confirmedKeys.has(key));
  const slots = results.reduce((sum: number, row: any) => sum + (row.day?.slots || 0), 0);
  const rejected = results.reduce((sum: number, row: any) => sum + (row.rejected || 0), 0);
  const outcome = motorDayOutcome({
    date, today, races: races.length, meets: ordered.length, meetsProcessed: confirmedKeys.size,
    pendingMeets: pendingMeets.length,
    pendingRaces: results.reduce((sum: number, row: any) => sum + (row.day?.pending || 0), 0),
    slots, rejected, stopped, writeConfirmed: true,
    researchUnconfirmed: results.some((row: any) => row.research?.status === 'UNCONFIRMED'),
  });
  const hash = stableHash32(results.map((row: any) => row.day?.hash || '').sort().join(';'));
  const day = await saveDay({sr, date, outcome, hash, meets: ordered, results, races, budget, prevRows, previouslyProcessed});
  // 開催カーソルは「実処理できた開催の次」を指す(選択数では進めない)。
  const firstPending = ordered.findIndex((meet: any) => !confirmedKeys.has(meet.meet_key));
  return {
    date, status: day.status, complete: outcome.complete, reason: outcome.reason,
    races: races.length, meets: ordered.length, meets_processed: confirmedKeys.size,
    pending_meets: pendingMeets.slice(0, 24), next_cursor: firstPending >= 0 ? firstPending : 0,
    slots, research_rows: results.reduce((sum: number, row: any) => sum + (row.research?.rows || 0), 0),
    stopped,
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
        slots: day.slots ?? null, research_rows: day.research_rows ?? null,
        research_status: day.research_status || null, checked_at: day.checked_at || null} : null,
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
    first_date: ctrl?.first_date || null,
    meet_cursor: ctrl?.meet_cursor ?? null,
    processed_dates: [...processed].sort().slice(-14),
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

  // 読取専用: ロック(ProcessLock)も取らず、一切書かない。
  if (action === 'plan' || action === 'audit' || body?.dry_run === true) {
    try {
      const dates = sanitizeDates(body?.dates).filter((date) => date <= today);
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

    let dates: string[] = [];
    let cursorNext: string | null = null;
    if (action === 'incremental') {
      const maxDays = clamp(1, 4, Number(body?.max_days) || 2);
      const yesterday = shift(today, -1);
      // 昨日・一昨日の確定結果を毎回優先して再確認する(後着・訂正を拾う)。
      const recheck = [yesterday, shift(today, -2)];
      const from: string = body?.from_date || (ctrl?.last_date ? shift(ctrl.last_date, 1) : shift(today, -maxDays));
      const gap: string[] = [];
      for (let d = from; d <= yesterday && gap.length < maxDays; d = shift(d, 1)) gap.push(d);
      // 未完了の日は古い順に先頭2日までを優先して再開する(滞留させない)。
      const pending = (Array.isArray(ctrl?.unprocessed_dates) ? ctrl.unprocessed_dates : [])
        .filter((d: string) => d <= yesterday).sort().slice(0, 2);
      dates = [...new Set([...pending, ...gap, ...recheck])].filter((d) => d <= yesterday).sort();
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
      slots: 0, research_rows: 0, motors_updated: 0, motors_created: 0,
    };
    const dayResults: any[] = [];
    let stopped: string | null = null;
    for (const date of dates) {
      if (Date.now() > budget - 20000) { stopped = 'TIME_BUDGET'; summary.ok = false; break; }
      try {
        const result = await applyDate({sr, date, budget, force: action === 'rebuild',
          today, meetLimit, cursor: ctrl?.meet_cursor || 0});
        dayResults.push(result);
        summary.per_date.push({
          date, status: result.status, complete: result.complete, reason: result.reason || null,
          races: result.races, meets: result.meets, meets_processed: result.meets_processed,
          pending_meets: result.pending_meets.length, slots: result.slots, research_rows: result.research_rows,
        });
        if (result.complete) summary.completed_dates.push(date);
        else summary.incomplete_dates.push({date, reason: result.reason, races: result.races,
          meets: result.meets, meets_processed: result.meets_processed, pending_meets: result.pending_meets});
        summary.meets += result.meets_processed;
        summary.meets_skipped += result.pending_meets.length;
        summary.slots += result.slots;
        summary.research_rows += result.research_rows;
        // 読取失敗・予算切れ・書込未確認で止まった実行は、成功として返さない。
        if (result.stopped) { stopped = result.stopped; summary.ok = false; break; }
      } catch (error: any) {
        const message = String(error?.message || error);
        if (message === 'BUDGET') { stopped = 'TIME_BUDGET'; summary.ok = false; break; }
        if (RATE_HINT.test(message)) { stopped = 'RATE_LIMITED'; summary.ok = false; break; }
        if (message.includes('INCOMPLETE_READ')) { stopped = 'READ_INCOMPLETE'; summary.ok = false; break; }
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
    const demoted = dates.filter((date) => processed.includes(date) && !completed.includes(date));
    const processedDates = [...new Set([...processed.filter((date) => !demoted.includes(date)), ...completed])].sort();
    // カーソルは完了した最終日まで。誤って飛んだカーソルは確定日まで戻す。
    const latest = processedDates.slice().sort().at(-1) || null;
    let lastDate: string | null = ctrl?.last_date || null;
    if (lastDate && latest && lastDate > latest) lastDate = latest;
    if (latest && (!lastDate || latest > lastDate)) lastDate = latest;
    const pendingMeets = dayResults
      .filter((row: any) => !row.complete)
      .flatMap((row: any) => row.pending_meets.map((key: string) => ({date: row.date, meet_key: key, reason: row.reason || null})))
      .slice(0, 60);
    const lastDay = [...dayResults].reverse().find((row: any) => !row.complete) || dayResults[dayResults.length - 1];

    const payload: any = {
      revision: MOTOR_LAB_REVISION,
      status: !summary.ok ? (stopped === 'RATE_LIMITED' ? 'error' : 'partial')
        : summary.incomplete_dates.length ? 'partial' : 'idle',
      built_at: new Date().toISOString(),
      last_summary: summary,
      processed_dates: processedDates.slice(-200),
      unprocessed_dates: [...new Set([...(Array.isArray(ctrl?.unprocessed_dates) ? ctrl.unprocessed_dates : []),
        ...summary.incomplete_dates.map((row: any) => row.date)])]
        .filter((date) => !completed.includes(date)).sort().slice(-400),
      pending_meets: pendingMeets,
      meet_cursor: lastDay ? lastDay.next_cursor : (Number(ctrl?.meet_cursor) || 0),
      processed_meets: Array.isArray(ctrl?.processed_meets) ? ctrl.processed_meets.slice(-200) : [],
      meet_count: Number(ctrl?.meet_count) || 0,
      motor_count: Number(ctrl?.motor_count) || 0,
    };
    if (action === 'backfill') {
      payload.last_date = ctrl?.last_date || lastDate;
      payload.first_date = [ctrl?.first_date, ...completed].filter(Boolean).sort()[0] || null;
      payload.backfill_cursor = cursorNext ?? ctrl?.backfill_cursor ?? null;
    } else {
      payload.last_date = lastDate;
      payload.first_date = [ctrl?.first_date, ...completed].filter(Boolean).sort()[0] || null;
      payload.backfill_cursor = ctrl?.backfill_cursor || null;
    }
    if (ctrl?.id) await sr.MotorLabBuild.update(ctrl.id, payload);
    else await sr.MotorLabBuild.create({name: 'default', ...payload});

    return Response.json(summary);
  } catch (error: any) {
    const message = String(error?.message || error).slice(0, 200);
    console.error('[MOTOR_LAB_AGGREGATE]', message);
    return Response.json({ok: false, error: 'AGGREGATE_FAILED', message}, {status: 503});
  } finally {
    if (lock) await releaseLock(client, lock).catch(() => {});
  }
}