// モーター研究室: 出走表(RaceEntry)と確定結果(RaceResult)を照合し、
// 場×開催×モーター番号で実測をまとめる純粋関数。
// 守る規則:
//  - 結合は race_id(無ければ race_key)+艇番+登録番号の整合が取れた行だけ
//  - モーターの識別は 場+交換期+番号。交換期が未確認なら開催内だけの暫定識別とし、長期統合しない
//  - 開催は 場+開始日+シリーズ名で検証する(シリーズ名だけで結合しない)
//  - 実走タイムは公式表記を秒に正規化し、欠損・異常・非完走を区別する
//  - 周回数は公式データに無いため未確認。同一開催内で極端に短いタイムは短縮周回の疑いとして集計から外す
//  - 気象条件が揃う比較だけ補正前後を出し、選手差とモーター性能は分離できない旨を必ず添える
import { VENUE_NAME, share } from './venueLab.js';

export const MOTOR_LAB_REVISION = 'MOTOR_LAB_1';
export const MIN_SAMPLE = 6;
export const MIN_REFERENCE = 3;
export const PERIOD_UNCONFIRMED = 'UNCONFIRMED';

// 欠損(null/undefined/空文字)を0にしない。実測の0(風速0m・ST0.00)と区別する。
const num = (value) => {
  if (value == null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const normName = (value) => String(value ?? '').replace(/[\s\u3000]/g, '');
const pad = (value) => String(value ?? '').padStart(2, '0');
const round = (value, digits = 2) => (value == null || !Number.isFinite(value) ? null : Math.round(value * 10 ** digits) / 10 ** digits);
const hash32 = (text) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

/** 公式表記の実走タイム(例 1'49"4 / 1分49秒4 / 109.4)を秒へ正規化する。 */
export function parseRaceTime(value) {
  if (value == null) return { seconds: null, status: 'MISSING' };
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 40 && value <= 300
      ? { seconds: round(value, 1), status: 'OK' }
      : { seconds: null, status: 'INVALID' };
  }
  const text = String(value).trim();
  if (!text) return { seconds: null, status: 'MISSING' };
  if (/転覆|失格|欠場|沈没|完走せず|落水|中止|返還/i.test(text) && !/\d/.test(text)) {
    return { seconds: null, status: 'NO_FINISH' };
  }
  const match = text.match(/^(\d+)\s*['’′分]\s*(\d+)\s*(?:["”″秒])?\s*(\d)?$/);
  if (match) {
    const minutes = Number(match[1]);
    const seconds = Number(match[2]);
    const tenth = match[3] != null ? Number(match[3]) : 0;
    const total = minutes * 60 + seconds + tenth / 10;
    return total >= 40 && total <= 300 ? { seconds: round(total, 1), status: 'OK' } : { seconds: null, status: 'INVALID' };
  }
  const plain = Number(text.replace(/[^0-9.]/g, ''));
  if (Number.isFinite(plain) && plain >= 40 && plain <= 300) return { seconds: round(plain, 1), status: 'OK' };
  return { seconds: null, status: 'INVALID' };
}

/** 開催の識別: 場+開始日+シリーズ名。開始日が無い場合は日単位の弱い識別として明示する。 */
export function meetIdentity(race) {
  const venue = pad(race?.venue_code);
  const series = String(race?.series_name || '').trim();
  // 開始日はYYYY-MM-DDだけを採用する。複合表記(例 24|2026-12-15)は末尾の日付を使い、
  // 日付が取れない場合は日単位の識別に落とす(壊れた開催キーを作らない)。
  const rawStart = String(race?.series_start_date || '').trim();
  const startMatch = rawStart.match(/(\d{4}-\d{2}-\d{2})/);
  const start = startMatch ? startMatch[1] : '';
  if (start && series) {
    return { meet_key: `${venue}|${start}|${hash32(series)}`, meet_start: start, identity: 'VERIFIED', series_name: series, venue_code: venue };
  }
  const date = String(race?.race_date || '');
  return {
    meet_key: `${venue}|${date}|${series ? hash32(series) : 'NOSERIES'}`,
    meet_start: date,
    identity: series ? 'DATE_ONLY' : 'DATE_ONLY_NO_SERIES',
    series_name: series || null,
    venue_code: venue,
  };
}

export const motorKeyOf = (venueCode, periodKey, motorNumber) =>
  `${pad(venueCode)}|${periodKey || PERIOD_UNCONFIRMED}|${String(Number(motorNumber))}`;

/** 1レース分の艇別スロットを作る。整合が取れない艇は理由付きで除外する。 */
export function buildSlots({ races = [], entries = [], results = [] } = {}) {
  const resultByRace = new Map((results || []).map((row) => [String(row.race_id), row]));
  const entryByRaceBoat = new Map();
  const entryDuplicates = new Set();
  for (const entry of entries || []) {
    const key = `${String(entry.race_id)}|${Number(entry.boat_number)}`;
    // 同一レース・同一艇番の出走表が複数あると、どちらが正か決められないので結合しない。
    if (entryByRaceBoat.has(key)) entryDuplicates.add(key);
    else entryByRaceBoat.set(key, entry);
  }
  const slots = [];
  const issues = [];
  const pending = [];
  for (const race of races || []) {
    const result = resultByRace.get(String(race.id));
    const boats = Array.isArray(result?.boats) ? result.boats : [];
    if (!boats.length) {
      // 未確定のレースは欠損ではなく「まだ結果が出ていない」として分ける。
      const finished = !race.status || race.status === 'finished';
      if (finished) issues.push({ race_key: race.race_key, reason: result ? 'RESULT_BOATS_MISSING' : 'RESULT_MISSING' });
      else pending.push(race.race_key);
      continue;
    }
    const identity = meetIdentity(race);
    const seenBoats = new Set();
    for (const boat of boats) {
      const boatNumber = Number(boat.boat_number);
      if (seenBoats.has(boatNumber)) {
        // 同じ艇番の結果が複数あると着順を決められないため、この艇は結合しない。
        issues.push({ race_key: race.race_key, boat: boatNumber, reason: 'DUPLICATE_AMBIGUOUS' });
        continue;
      }
      seenBoats.add(boatNumber);
      const lookupKey = `${String(race.id)}|${boatNumber}`;
      if (entryDuplicates.has(lookupKey)) {
        issues.push({ race_key: race.race_key, boat: boatNumber, reason: 'DUPLICATE_AMBIGUOUS' });
        continue;
      }
      const entry = entryByRaceBoat.get(lookupKey);
      if (!entry) { issues.push({ race_key: race.race_key, boat: boatNumber, reason: 'ENTRY_MISSING' }); continue; }
      const entryReg = String(entry.registration_number || entry.register_number || '').trim();
      const resultReg = String(boat.registration_number || boat.register_number || '').trim();
      const missing = [];
      if (!entryReg) missing.push('ENTRY_REGISTRATION');
      if (!resultReg) missing.push('RESULT_REGISTRATION');
      // 明示された登録番号が食い違う艇は結合しない。
      if (entryReg && resultReg && entryReg !== resultReg) {
        issues.push({ race_key: race.race_key, boat: boatNumber, reason: 'REGISTRATION_MISMATCH', entry_registration: entryReg, result_registration: resultReg });
        continue;
      }
      // 出走表の氏名は「氏名＋支部/出身」の複合表記、結果は氏名のみのため、前方一致で照合する。
      const entryName = normName(entry.racer_name || entry.player_name);
      const resultName = normName(boat.racer_name || boat.player_name);
      const nameChecked = !!entryName && !!resultName;
      const nameAgrees = nameChecked && (entryName.startsWith(resultName) || resultName.startsWith(entryName));
      if (!entryName) missing.push('ENTRY_NAME');
      if (!resultName) missing.push('RESULT_NAME');
      // どちらも相手を含まない場合は別の選手として結合しない。
      if (nameChecked && !nameAgrees) {
        issues.push({ race_key: race.race_key, boat: boatNumber, reason: 'NAME_MISMATCH', entry_name: entryName, result_name: resultName });
        continue;
      }
      // 照合できた水準。結果に登録番号が無い艇は「登録番号で照合済み」とは扱わない。
      const verification = entryReg && resultReg
        ? (nameAgrees ? 'REGISTRATION_AND_NAME' : 'REGISTRATION_ONLY')
        : (nameAgrees ? 'NAME_ONLY' : 'BOAT_ONLY');
      const motor = num(entry.motor_number);
      if (motor == null || motor < 1 || motor > 99) {
        issues.push({ race_key: race.race_key, boat: boat.boat_number, reason: 'MOTOR_MISSING' });
        continue;
      }
      const time = parseRaceTime(boat.race_time);
      const finish = num(boat.finish_order);
      const resultStatus = String(boat.result_status || '').toUpperCase();
      const noFinish = finish == null || finish < 1 || finish > 6
        || (resultStatus && resultStatus !== 'NORMAL') || time.status === 'NO_FINISH';
      const m2 = num(entry.motor_2rate ?? entry.motor_f2_rate);
      const m3 = num(entry.motor_3rate ?? entry.motor_f3_rate);
      slots.push({
        venue_code: identity.venue_code,
        venue_name: VENUE_NAME[identity.venue_code] || race.venue_name || identity.venue_code,
        meet_key: identity.meet_key,
        meet_start: identity.meet_start,
        meet_identity: identity.identity,
        series_name: identity.series_name,
        race_key: String(race.race_key),
        race_date: race.race_date,
        race_number: num(race.race_number),
        boat_number: num(boat.boat_number),
        motor_number: motor,
        period_key: PERIOD_UNCONFIRMED,
        registration_number: entryReg || resultReg || null,
        result_registration_number: resultReg || null,
        verification,
        verification_missing: missing,
        racer_name: entry.racer_name || entry.player_name || boat.racer_name || boat.player_name || null,
        player_class: entry.player_class || entry.grade_class || null,
        course: num(boat.course),
        finish: noFinish ? null : finish,
        no_finish: noFinish,
        st: num(boat.st),
        exhibition_time: num(entry.exhibition_time),
        exhibition_st: num(entry.exhibition_st),
        race_time: time.seconds,
        time_status: time.status,
        winning_method: boat.winning_method || null,
        official_m2: m2 != null && m2 > 0 ? m2 : null,
        official_m3: m3 != null && m3 > 0 ? m3 : null,
        wind_speed: num(result.conditions?.wind_speed),
        wave_height: num(result.conditions?.wave_height),
        // 水温0℃は実測ではなく未取得の番兵。0を実測として扱わない。
        water_temp: Number(race.water_temp) > 0 ? Number(race.water_temp) : null,
        wind_dir: result.conditions?.wind_dir || race.wind_dir || null,
      });
    }
  }
  return { slots, issues, pending };
}

/** 開催内の周回短縮・異常タイムの疑いを判定する(公式の周回数が無いための代替で、確定ではない)。 */
export function detectTimeAnomalies(slots) {
  const byRace = new Map();
  for (const slot of slots || []) {
    if (slot.time_status !== 'OK' || slot.race_time == null) continue;
    const list = byRace.get(slot.race_key) || [];
    list.push(slot.race_time);
    byRace.set(slot.race_key, list);
  }
  const fastest = [...byRace.entries()].map(([key, values]) => ({ key, fastest: Math.min(...values) }))
    .sort((a, b) => a.fastest - b.fastest);
  const median = fastest.length ? fastest[Math.floor(fastest.length / 2)].fastest : null;
  const flagged = new Map();
  for (const item of fastest) {
    if (median == null) break;
    if (item.fastest < median * 0.85) flagged.set(item.key, 'SHORT_LAP_SUSPECT');
    else if (item.fastest > median * 1.25) flagged.set(item.key, 'ABNORMAL_TIME');
  }
  return { flagged, median };
}

const avg = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

/** 開催×モーターでまとめる。 */
export function aggregateMotors({ slots = [], issues = [], meetMeta = {} } = {}) {
  const { flagged, median } = detectTimeAnomalies(slots);
  // コース・級別の期待着順(同一開催の実測)。母数3件未満は使わない。
  const courseSum = new Map();
  const courseClassSum = new Map();
  for (const slot of slots) {
    if (slot.finish == null) continue;
    if (slot.course != null) {
      const row = courseSum.get(slot.course) || { sum: 0, n: 0 };
      row.sum += slot.finish; row.n += 1; courseSum.set(slot.course, row);
    }
    if (slot.course != null && slot.player_class) {
      const key = `${slot.course}|${slot.player_class}`;
      const row = courseClassSum.get(key) || { sum: 0, n: 0 };
      row.sum += slot.finish; row.n += 1; courseClassSum.set(key, row);
    }
  }
  const expectedOf = (slot) => {
    if (slot.course == null) return null;
    if (slot.player_class) {
      const row = courseClassSum.get(`${slot.course}|${slot.player_class}`);
      if (row && row.n >= MIN_REFERENCE) return row.sum / row.n;
    }
    const row = courseSum.get(slot.course);
    return row && row.n >= MIN_REFERENCE ? row.sum / row.n : null;
  };
  const residualOf = (rows) => rows.map((row) => {
    const expected = expectedOf(row);
    return expected == null ? null : row.finish - expected;
  }).filter((value) => value != null);

  const groups = new Map();
  for (const slot of slots) {
    const key = `${slot.meet_key}|${slot.motor_number}`;
    const list = groups.get(key) || [];
    list.push(slot);
    groups.set(key, list);
  }

  const motors = [...groups.entries()].map(([key, rows]) => {
    const sorted = [...rows].sort((a, b) => String(a.race_date).localeCompare(String(b.race_date)) || (a.race_number || 0) - (b.race_number || 0));
    const first = sorted[0];
    const valid = sorted.filter((row) => row.finish != null);
    const finishes = valid.map((row) => row.finish);
    const sts = sorted.map((row) => row.st).filter((value) => value != null);
    const exhibitions = sorted.map((row) => row.exhibition_time).filter((value) => value != null);
    // 非完走・未確定・異常タイムは、数値が残っていてもタイム平均から外す。
    const times = sorted.filter((row) => !row.no_finish && row.time_status === 'OK' && !flagged.has(row.race_key))
      .map((row) => row.race_time).filter((value) => value != null);
    const residuals = residualOf(valid);
    // 気象が揃うレースだけの比較(補正前後)。揃わない行は件数として残す。
    const measured = valid.filter((row) => row.wind_speed != null && row.wave_height != null && row.water_temp != null);
    const measuredResiduals = residualOf(measured);
    const officialRow = [...sorted].reverse().find((row) => row.official_m2 != null);
    const officialM3Row = [...sorted].reverse().find((row) => row.official_m3 != null);
    const top3 = finishes.filter((value) => value <= 3).length;
    return {
      motor_key: motorKeyOf(first.venue_code, first.period_key, first.motor_number),
      venue_code: first.venue_code,
      venue_name: first.venue_name,
      meet_key: first.meet_key,
      meet_start: first.meet_start,
      meet_identity: first.meet_identity,
      series_name: first.series_name,
      motor_number: first.motor_number,
      period_key: first.period_key,
      identity_level: 'PROVISIONAL_MEET',
      official: {
        m2: officialRow?.official_m2 ?? null,
        m3: officialM3Row?.official_m3 ?? null,
        source: 'RaceEntry.motor_2rate / motor_3rate',
        acquired_at: officialRow?.race_date || null,
      },
      parts: { status: 'NOT_AVAILABLE' },
      stats: {
        runs: valid.length,
        starts: sorted.length,
        wins: finishes.filter((value) => value === 1).length,
        second: finishes.filter((value) => value === 2).length,
        third: finishes.filter((value) => value === 3).length,
        top3,
        first_rate: share(finishes.filter((value) => value === 1).length, valid.length),
        top3_rate: share(top3, valid.length),
        avg_finish: round(avg(finishes)),
        avg_st: round(avg(sts), 3),
        st_n: sts.length,
        avg_exhibition: round(avg(exhibitions)),
        exhibition_n: exhibitions.length,
        avg_race_time: round(avg(times), 1),
        race_time_n: times.length,
        time_excluded: sorted.filter((row) => row.no_finish || row.time_status !== 'OK' || flagged.has(row.race_key)).length,
        no_finish: sorted.filter((row) => row.no_finish).length,
        residual: round(avg(residuals)),
        residual_n: residuals.length,
        // 照合の水準。登録番号が両側に無い艇は「艇番のみ」で数え、登録番号照合とは書かない。
        verification: {
          registration_and_name: sorted.filter((row) => row.verification === 'REGISTRATION_AND_NAME').length,
          registration_only: sorted.filter((row) => row.verification === 'REGISTRATION_ONLY').length,
          name_only: sorted.filter((row) => row.verification === 'NAME_ONLY').length,
          boat_only: sorted.filter((row) => row.verification === 'BOAT_ONLY').length,
          missing_registration: sorted.filter((row) => (row.verification_missing || []).some((item) => String(item).includes('REGISTRATION'))).length,
          level: !sorted.length ? null
            : sorted.every((row) => row.verification === 'REGISTRATION_AND_NAME' || row.verification === 'REGISTRATION_ONLY') ? 'REGISTRATION'
              : sorted.every((row) => row.verification === 'BOAT_ONLY') ? 'BOAT_ONLY' : 'MIXED',
        },
      },
      conditions: {
        measured_runs: measured.length,
        missing_runs: valid.length - measured.length,
        raw_avg_finish: round(avg(measured.map((row) => row.finish))),
        // 気象による補正は行っていない。気象が揃う行に限った「コース・級別補正」の残差。
        course_corrected_residual: round(avg(measuredResiduals)),
        course_corrected_n: measuredResiduals.length,
        weather_correction: 'NOT_APPLIED',
        lap_count: 'UNCONFIRMED',
        stabilizer: 'UNCONFIRMED',
        wind_avg: measured.length ? round(avg(measured.map((row) => row.wind_speed)), 1) : null,
        wave_avg: measured.length ? round(avg(measured.map((row) => row.wave_height)), 1) : null,
      },
      evidence: sorted.map((row) => ({
        race_date: row.race_date, race_number: row.race_number, race_key: row.race_key,
        boat_number: row.boat_number, registration_number: row.registration_number, racer_name: row.racer_name,
        player_class: row.player_class, course: row.course, finish: row.finish, st: row.st,
        verification: row.verification, verification_missing: row.verification_missing,
        result_registration_number: row.result_registration_number,
        exhibition_time: row.exhibition_time, race_time: row.race_time, time_status: row.time_status,
        time_flag: flagged.get(row.race_key) || null,
        wind_speed: row.wind_speed, wave_height: row.wave_height, water_temp: row.water_temp,
        winning_method: row.winning_method,
      })),
      racers: [...new Set(sorted.map((row) => row.registration_number).filter(Boolean))],
    };
  }).sort((a, b) => a.motor_number - b.motor_number);

  const meetAvgFinish = round(avg(slots.map((slot) => slot.finish).filter((value) => value != null)));
  return {
    motors: motors.map((motor) => ({
      ...motor,
      relative: {
        meet_avg_finish: meetAvgFinish,
        diff: motor.stats.avg_finish != null && meetAvgFinish != null ? round(motor.stats.avg_finish - meetAvgFinish) : null,
      },
    })),
    meet: {
      ...meetMeta,
      time_median: median,
      short_lap_suspects: [...flagged.entries()].filter(([, reason]) => reason === 'SHORT_LAP_SUSPECT').map(([key]) => key),
      abnormal_time_races: [...flagged.entries()].filter(([, reason]) => reason === 'ABNORMAL_TIME').map(([key]) => key),
      meet_avg_finish: meetAvgFinish,
      issues,
    },
  };
}

/** 開催単位の参照行。 */
export function meetSummaryRow({ venueCode, venueName, meetKey, meetStart, identity, seriesName, slots, motors, raceDates, issues, pendingCount, builtAt }) {
  const valid = slots.filter((slot) => slot.finish != null);
  const withWind = slots.filter((slot) => slot.wind_speed != null && slot.wave_height != null);
  return {
    meet_row_key: meetKey,
    venue_code: pad(venueCode),
    venue_name: venueName || VENUE_NAME[pad(venueCode)] || pad(venueCode),
    meet_key: meetKey,
    meet_start: meetStart,
    meet_identity: identity,
    series_name: seriesName || null,
    period_key: PERIOD_UNCONFIRMED,
    identity_level: 'PROVISIONAL_MEET',
    race_dates: [...new Set(raceDates)].sort(),
    race_count: new Set(slots.map((slot) => slot.race_key)).size,
    // 実測の範囲。開催予定日(race_dates)ではなく「着順が確定した走」の日付だけを持つ。
    measured_dates: [...new Set(valid.map((slot) => slot.race_date).filter(Boolean))].sort(),
    measured_from: [...new Set(valid.map((slot) => slot.race_date).filter(Boolean))].sort()[0] || null,
    measured_to: [...new Set(valid.map((slot) => slot.race_date).filter(Boolean))].sort().at(-1) || null,
    measured_races: new Set(valid.map((slot) => slot.race_key)).size,
    slot_count: slots.length,
    motor_count: motors.length,
    valid_finishes: valid.length,
    no_finish: slots.length - valid.length,
    wind_measured: withWind.length,
    wind_missing: slots.length - withWind.length,
    pending_races: Number(pendingCount) || 0,
    issue_count: issues.length,
    issues: issues.slice(0, 20),
    built_at: builtAt,
  };
}

/** 文字列の安定ハッシュ(日別ハッシュの合成などに使う)。 */
export const stableHash32 = (text) => hash32(String(text ?? ''));

/** その日の実測(レース×艇×モーター×着順×ST×照合水準)のハッシュ。後着・訂正で変わる。 */
export function motorDayHash(slots = []) {
  const parts = (slots || []).map((slot) => [
    slot.race_key, slot.boat_number, slot.motor_number, slot.finish,
    slot.st, slot.no_finish ? 'NF' : 'F', slot.verification,
  ].join('|')).sort();
  return hash32(parts.join(';'));
}

/**
 * 日次の完了判定。NO_SAMPLE・未完・読取失敗・予算切れ・スキップ・重複拒否は完了にしない。
 * 対象日のレースが0件と確認できた時だけ「確定非開催」として完了にする。
 */
export function motorDayOutcome({
  date, today, races = 0, meets = 0, meetsProcessed = 0, pendingMeets = 0,
  pendingRaces = 0, slots = 0, rejected = 0, stopped = null, writeConfirmed = true,
  researchUnconfirmed = false,
} = {}) {
  if (String(date) >= String(today)) return {complete: false, reason: 'DAY_NOT_ENDED'};
  if (!races) return {complete: true, reason: 'CONFIRMED_NON_HELD'};
  if (stopped) return {complete: false, reason: stopped};
  // 重複行などで書けなかった開催は、スキップより具体的な理由として先に示す。
  if (rejected > 0) return {complete: false, reason: 'MOTOR_WRITE_REJECTED'};
  if (pendingMeets > 0) return {complete: false, reason: 'MEET_PENDING'};
  if (meetsProcessed < meets) return {complete: false, reason: 'MEET_UNPROCESSED'};
  if (pendingRaces > 0) return {complete: false, reason: 'RACES_PENDING'};
  if (!slots) return {complete: false, reason: 'NO_SAMPLE'};
  if (!writeConfirmed) return {complete: false, reason: 'WRITE_UNCONFIRMED'};
  if (researchUnconfirmed) return {complete: false, reason: 'RESEARCH_UNCONFIRMED'};
  return {complete: true, reason: null};
}