// 選手履歴(RacerRaceHistory)の自動補完ロジック。DBに触れない純粋関数のみ。
// 規則:
//  - 結合は race_id(無ければ race_key)+艇番。登録番号は出走表(RaceEntry)のものを使う
//    (確定結果の艇別データは登録番号を持たないため)
//  - 結果側に登録番号がある場合は出走表と完全一致が必須
//  - 結果側に番号が無い場合は、正規化した氏名の完全一致のみ採用する。
//    許可する正規化は「全角/半角空白の除去」「47都道府県の支部・出身トークンの確実な除去」だけ。
//    前方一致・同姓・部分一致は採用せず隔離する
//  - 重複した確定結果は全内容が同一のときだけ1件に統合し、矛盾は除外
//  - 欠損を0で埋めない。予測値で実績を補わない。ST0.00は実測値として保持する
//  - 既存履歴は上書き・削除しない。食い違いは mismatch(要確認)として記録する
//  - 確定していないレース・締切前のレースは書かない
import { parseRaceTime } from './motorLab.js';

export const BACKFILL_REVISION = 'HIST_BACKFILL_1';
export const MAX_ROWS_PER_RUN = 500;

const PREFECTURES = [
  '北海道', '青森', '岩手', '宮城', '秋田', '山形', '福島', '茨城', '栃木', '群馬', '埼玉', '千葉',
  '東京', '神奈川', '新潟', '富山', '石川', '福井', '山梨', '長野', '岐阜', '静岡', '愛知', '三重',
  '滋賀', '京都', '大阪', '兵庫', '奈良', '和歌山', '鳥取', '島根', '岡山', '広島', '山口', '徳島',
  '香川', '愛媛', '高知', '福岡', '佐賀', '長崎', '熊本', '大分', '宮崎', '鹿児島', '沖縄',
];
// 長い名前を先に判定する(「神奈川」を「奈良」等で誤って削らないため)
const BRANCH_TOKENS = [...PREFECTURES].sort((a, b) => b.length - a.length);
const WHITESPACE = /[\s\u3000]/g;

export const pad = (value) => String(value ?? '').padStart(2, '0');
export const str = (value) => (value == null ? '' : String(value).trim());
export const numOrNull = (value) => {
  if (value == null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
export const round = (value, digits = 1) => (
  value == null || !Number.isFinite(value) ? null : Math.round(value * 10 ** digits) / 10 ** digits
);

export function hash32(text) {
  const source = String(text ?? '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** 出走表の「氏名+支部/出身」表記を、確実に分離できる範囲だけ正規化する。 */
export function normalizeRacerName(raw) {
  if (raw == null) return { base: '', branch: null, origin: null, raw: null };
  const text = String(raw).normalize('NFKC').replace(WHITESPACE, '');
  if (!text) return { base: '', branch: null, origin: null, raw: String(raw) };
  const [namePart, originRaw] = text.split('/');
  const origin = originRaw ? originRaw.replace(/支部$/, '') : null;
  let base = namePart;
  let branch = null;
  for (const token of BRANCH_TOKENS) {
    // 名前部分が残る場合だけ支部トークンを落とす(名前そのものを削らない)
    if (base.length > token.length + 1 && base.endsWith(token)) {
      branch = token;
      base = base.slice(0, -token.length);
      break;
    }
  }
  return { base, branch, origin, raw: String(raw) };
}

/** 正規化後に完全一致するときだけ同一人物とみなす(前方一致はしない)。 */
export function samePersonName(entryName, resultName) {
  const left = normalizeRacerName(entryName);
  const right = normalizeRacerName(resultName);
  if (!left.base || !right.base) return false;
  return left.base === right.base;
}

export function naturalKeyOf(row) {
  return `${str(row?.race_date)}|${pad(row?.venue_code)}|${Number(row?.race_number)}|${Number(row?.boat_number)}`;
}

export function auditKeyOf(race) {
  return `${str(race?.race_date)}|${pad(race?.venue_code)}|${Number(race?.race_number)}`;
}

/** 確定結果の内容署名。重複結果が「完全に同じ」かどうかの判定に使う。 */
export function resultSignature(result) {
  const boats = (Array.isArray(result?.boats) ? result.boats : [])
    .map((boat) => [
      Number(boat?.boat_number), numOrNull(boat?.finish_order), numOrNull(boat?.st), numOrNull(boat?.course),
      str(boat?.racer_name), str(boat?.race_time), str(boat?.result_status), str(boat?.winning_method),
    ].join('~'))
    .sort();
  return hash32([str(result?.result_trifecta), numOrNull(result?.payout), boats.join('|')].join('#'));
}

/** 書込み対象にしてよいレースか。未確定・締切前は書かない。 */
export function raceEligibility(race, nowMs = Date.now()) {
  if (!str(race?.race_date) || !str(race?.venue_code) || !Number.isFinite(Number(race?.race_number))) {
    return { ok: false, status: 'SKIP', reason: 'INVALID_RACE' };
  }
  if (str(race?.status) && str(race?.status) !== 'finished') {
    return { ok: false, status: 'PENDING', reason: 'RACE_NOT_FINISHED' };
  }
  const deadline = Date.parse(str(race?.deadline));
  if (Number.isFinite(deadline) && deadline > nowMs) {
    return { ok: false, status: 'PENDING', reason: 'DEADLINE_NOT_PASSED' };
  }
  return { ok: true, status: 'READY', reason: null };
}

export function emptyCounts() {
  return { entries: 0, result_boats: 0, joinable: 0, already: 0, missing: 0, absent: 0, excluded: 0 };
}

/**
 * 1レース分の補完計画。書込みは行わない。
 * rows には「不足していて追記してよい行」だけが入る。
 */
export function planRace({ race, entries = [], results = [], history = [], nowMs = Date.now() } = {}) {
  const counts = emptyCounts();
  // 期待艇数は結果の有無に関わらず出走表から数える(欠落を「対象外」に見せない)
  counts.entries = entries.length;
  const exclusions = [];
  const mismatch = [];
  const base = {
    audit_key: auditKeyOf(race),
    race_key: str(race?.race_key) || `${str(race?.race_date)}_${pad(race?.venue_code)}_${str(race?.race_number)}`,
    race_id: str(race?.id),
    race_date: str(race?.race_date),
    venue_code: pad(race?.venue_code),
    race_number: numOrNull(race?.race_number),
  };
  const finish = (status, reason, extra = {}) => ({
    ...base,
    status,
    reason,
    rows: [],
    expected_keys: [],
    exclusions,
    mismatch,
    counts,
    duplicates_merged: extra.duplicates_merged || 0,
    source: {
      result_ids: (results || []).map((row) => str(row.id)).filter(Boolean),
      entry_ids: (entries || []).map((row) => str(row.id)).filter(Boolean).slice(0, 6),
      content_hash: extra.content_hash || null,
    },
  });

  const eligibility = raceEligibility(race, nowMs);
  if (!eligibility.ok) return finish(eligibility.status, eligibility.reason);

  // 同一レースの確定結果が複数ある場合、内容が完全一致なら1件に統合する
  const mine = (results || []).filter((row) => !race?.id || str(row.race_id) === str(race.id));
  const bySignature = new Map();
  for (const row of mine) {
    const signature = resultSignature(row);
    if (!bySignature.has(signature)) bySignature.set(signature, []);
    bySignature.get(signature).push(row);
  }
  if (bySignature.size > 1) {
    exclusions.push({ boat: null, reason: 'DUPLICATE_RESULT_CONFLICT', detail: `同一レースの結果${mine.length}件で内容が一致しません` });
    counts.excluded = 1;
    return finish('CONFLICT', 'DUPLICATE_RESULT_CONFLICT');
  }
  const group = bySignature.size ? [...bySignature.values()][0] : [];
  const duplicatesMerged = Math.max(0, group.length - 1);
  const result = group.length
    ? [...group].sort((a, b) => (Date.parse(str(b.updated_date || b.created_date)) || 0) - (Date.parse(str(a.updated_date || a.created_date)) || 0))[0]
    : null;
  if (!result) return finish('PENDING', 'RESULT_MISSING', { duplicates_merged: duplicatesMerged });

  const boats = Array.isArray(result.boats) ? result.boats : [];
  counts.entries = entries.length;
  counts.result_boats = boats.length;
  if (!boats.length) {
    for (const entry of entries) {
      exclusions.push({ boat: numOrNull(entry.boat_number), reason: 'RESULT_BOATS_EMPTY', detail: '確定結果の艇別データが未取得' });
    }
    counts.excluded = exclusions.length;
    return finish('PARTIAL', 'RESULT_BOATS_EMPTY', { duplicates_merged: duplicatesMerged });
  }

  const entryByBoat = new Map();
  const duplicateEntry = new Set();
  for (const entry of entries) {
    const boat = numOrNull(entry.boat_number);
    if (boat == null) continue;
    if (entryByBoat.has(boat)) duplicateEntry.add(boat);
    else entryByBoat.set(boat, entry);
  }
  const boatByNumber = new Map();
  const duplicateBoat = new Set();
  for (const boat of boats) {
    const number = numOrNull(boat.boat_number);
    if (number == null) continue;
    if (boatByNumber.has(number)) duplicateBoat.add(number);
    else boatByNumber.set(number, boat);
  }

  // 既存履歴: 自然キー(日付+場+R+艇番)と登録番号の両方で索引する
  const historyByKey = new Map();
  const historyByReg = new Map();
  for (const row of history) {
    if (str(row.race_date) !== base.race_date) continue;
    if (pad(row.venue_code) !== base.venue_code) continue;
    if (Number(row.race_number) !== Number(base.race_number)) continue;
    historyByKey.set(naturalKeyOf(row), row);
    const reg = str(row.registration_number);
    if (reg) historyByReg.set(reg, row);
  }

  const candidates = [];
  for (const boatNumber of [...entryByBoat.keys()].sort((a, b) => a - b)) {
    if (duplicateEntry.has(boatNumber)) { exclusions.push({ boat: boatNumber, reason: 'DUPLICATE_ENTRY', detail: '同一艇番の出走表が複数' }); continue; }
    if (duplicateBoat.has(boatNumber)) { exclusions.push({ boat: boatNumber, reason: 'DUPLICATE_RESULT_BOAT', detail: '同一艇番の結果が複数' }); continue; }
    const entry = entryByBoat.get(boatNumber);
    const boat = boatByNumber.get(boatNumber) || null;
    const registration = str(entry.registration_number || entry.register_number);
    if (!/^\d{4}$/.test(registration)) {
      exclusions.push({ boat: boatNumber, reason: 'ENTRY_REGISTRATION_INVALID', detail: registration || '未取得' });
      continue;
    }
    const absent = !!entry.is_absent || !!entry.is_scratched;
    if (!boat) {
      // 艇別結果が無い場合、欠場が確認できている艇だけを欠場行として残す
      if (!absent) { exclusions.push({ boat: boatNumber, reason: 'RESULT_BOAT_MISSING', detail: '結果に該当艇が無く欠場も未確認' }); continue; }
      candidates.push({ boatNumber, entry, boat: null, registration, absent: true });
      continue;
    }
    const resultRegistration = str(boat.registration_number || boat.register_number);
    if (resultRegistration && resultRegistration !== registration) {
      exclusions.push({ boat: boatNumber, reason: 'REGISTRATION_MISMATCH', detail: `出走表${registration} / 結果${resultRegistration}` });
      continue;
    }
    if (!resultRegistration) {
      const resultName = str(boat.racer_name || boat.player_name);
      if (!resultName) { exclusions.push({ boat: boatNumber, reason: 'RESULT_NAME_MISSING', detail: '結果に氏名が無く照合できない' }); continue; }
      if (!samePersonName(entry.racer_name || entry.player_name, resultName)) {
        exclusions.push({
          boat: boatNumber,
          reason: 'NAME_MISMATCH',
          detail: `出走表「${str(entry.racer_name || entry.player_name)}」/ 結果「${resultName}」`,
        });
        continue;
      }
    }
    candidates.push({ boatNumber, entry, boat, registration, absent });
  }

  // スタート順は6艇すべてのSTが揃い、同値が無いときだけ算出する(推測で埋めない)
  const running = candidates.filter((item) => item.boat && !item.absent && numOrNull(item.boat.st) != null);
  const runningTotal = candidates.filter((item) => item.boat && !item.absent).length;
  const stValues = running.map((item) => numOrNull(item.boat.st));
  const startOrder = new Map();
  if (stValues.length > 1 && stValues.length === runningTotal && new Set(stValues).size === stValues.length) {
    [...running].sort((a, b) => numOrNull(a.boat.st) - numOrNull(b.boat.st))
      .forEach((item, index) => startOrder.set(item.boatNumber, index + 1));
  }

  const rows = [];
  const expectedKeys = [];
  for (const candidate of candidates) {
    const { boatNumber, entry, boat, registration, absent } = candidate;
    const statusText = str(boat?.result_status);
    const rawFinish = boat ? numOrNull(boat.finish_order) : null;
    const finishOrder = !absent && rawFinish != null && rawFinish >= 1 && rawFinish <= 6 ? rawFinish : null;
    const noFinish = !absent && (finishOrder == null || (statusText && statusText.toUpperCase() !== 'NORMAL'));
    const time = boat ? parseRaceTime(boat.race_time) : { seconds: null, status: 'MISSING' };
    const row = {
      registration_number: registration,
      race_date: base.race_date,
      venue_code: base.venue_code,
      race_number: Number(base.race_number),
      boat_number: boatNumber,
      course: boat ? numOrNull(boat.course) : null,
      finish_order: noFinish ? null : finishOrder,
      st: boat ? numOrNull(boat.st) : null,
      start_order: startOrder.get(boatNumber) ?? null,
      winning_method: str(boat?.winning_method) || null,
      race_time: time.seconds,
      grade: str(race?.grade) || null,
      series_day: numOrNull(race?.series_day),
      motor_number: numOrNull(entry.motor_number),
      is_absent: absent,
      is_disqualified: !absent && !!statusText && /失格|ＤＱ|DQ|DISQ|K0|F\d/i.test(statusText) ? true : null,
      // 原典の表記を優先する(「欠」「失格」等)。表記が無い欠場だけ ABSENT とする
      finish_status: statusText && statusText.toUpperCase() !== 'NORMAL' ? statusText : (absent ? 'ABSENT' : null),
    };
    const naturalKey = naturalKeyOf(row);
    expectedKeys.push(naturalKey);

    const existing = historyByKey.get(naturalKey);
    if (existing) {
      const existingReg = str(existing.registration_number);
      if (existingReg !== registration) {
        exclusions.push({ boat: boatNumber, reason: 'HISTORY_REGISTRATION_CONFLICT', detail: `既存${existingReg || '未取得'} / 候補${registration}` });
        continue;
      }
      counts.already += 1;
      // 既存行は上書きしない。値が入っていて食い違う場合だけ要確認として記録する
      // (既存の欠損は未取得であり、食い違いではない)
      const existingFinish = numOrNull(existing.finish_order);
      const existingCourse = numOrNull(existing.course);
      const existingSt = numOrNull(existing.st);
      const fields = [];
      if (existingFinish != null && existingFinish !== row.finish_order) fields.push('finish_order');
      if (existingCourse != null && existingCourse !== row.course) fields.push('course');
      if (existingSt != null && existingSt !== row.st) fields.push('st');
      if (fields.length) {
        mismatch.push({
          boat: boatNumber,
          fields,
          existing: {
            finish_order: numOrNull(existing.finish_order), course: numOrNull(existing.course), st: numOrNull(existing.st),
          },
          candidate: { finish_order: row.finish_order, course: row.course, st: row.st },
        });
      }
      continue;
    }
    const sameRegistrationOtherBoat = historyByReg.get(registration);
    if (sameRegistrationOtherBoat && Number(sameRegistrationOtherBoat.boat_number) !== boatNumber) {
      exclusions.push({
        boat: boatNumber,
        reason: 'HISTORY_BOAT_CONFLICT',
        detail: `同一選手の既存行が艇番${sameRegistrationOtherBoat.boat_number}にある`,
      });
      continue;
    }
    if (absent) counts.absent += 1;
    counts.missing += 1;
    rows.push(row);
  }
  counts.joinable = counts.already + counts.missing;
  counts.excluded = exclusions.length;

  const contentHash = hash32([
    resultSignature(result),
    rows.map((row) => naturalKeyOf(row)).sort().join(','),
  ].join('@'));

  return {
    ...base,
    status: counts.missing > 0 ? 'READY' : 'COMPLETE',
    reason: null,
    rows,
    expected_keys: expectedKeys,
    exclusions,
    mismatch,
    counts,
    duplicates_merged: duplicatesMerged,
    source: {
      result_ids: [str(result.id)].filter(Boolean),
      entry_ids: (entries || []).map((row) => str(row.id)).filter(Boolean).slice(0, 6),
      content_hash: contentHash,
    },
  };
}

/** 実行上限まで書込み対象を取り出す。残数は次回に回す。 */
export function takeWrites(plans, maxRows = MAX_ROWS_PER_RUN) {
  const writes = [];
  let remaining = 0;
  for (const plan of plans || []) {
    for (const row of plan.rows || []) {
      if (writes.length < maxRows) writes.push({ audit_key: plan.audit_key, row });
      else remaining += 1;
    }
  }
  return { writes, remaining };
}

/** 日次の収集品質。監査表のDAY行として保存する。 */
export function summarizeDay({ date, plans = [], historyRows = [], entryRows = [], weatherRaceKeys = [], runId = null, dryRun = true, appliedRows = 0 } = {}) {
  const countOf = (status) => plans.filter((plan) => plan.status === status).length;
  const expectedSlots = plans.reduce((sum, plan) => sum + (plan.counts?.entries || 0), 0);
  const resultBoats = plans.reduce((sum, plan) => sum + (plan.counts?.result_boats || 0), 0);
  const missingRows = plans.reduce((sum, plan) => sum + (plan.counts?.missing || 0), 0);
  const absentRows = plans.reduce((sum, plan) => sum + (plan.counts?.absent || 0), 0);
  const conflicts = plans.reduce((sum, plan) => sum + (plan.exclusions || []).filter((item) => String(item.reason).includes('CONFLICT') || String(item.reason).includes('MISMATCH')).length, 0);
  const excludedSlots = plans.reduce((sum, plan) => sum + (plan.counts?.excluded || 0), 0);
  const uniqueKeys = new Set(historyRows.map(naturalKeyOf));
  const finishedRaces = plans.filter((plan) => plan.status !== 'PENDING' && plan.status !== 'SKIP').length;
  const weatherCovered = (weatherRaceKeys || []).length;

  return {
    audit_key: `${date}|DAY`,
    kind: 'DAY',
    race_date: date,
    venue_code: null,
    race_number: null,
    revision: BACKFILL_REVISION,
    status: plans.some((plan) => plan.counts?.missing > 0) ? 'READY' : 'COMPLETE',
    races_total: plans.length,
    races_complete: countOf('COMPLETE'),
    races_pending: countOf('PENDING'),
    races_conflict: countOf('CONFLICT'),
    races_skip: countOf('SKIP'),
    races_partial: countOf('PARTIAL'),
    expected_slots: expectedSlots,
    result_boats: resultBoats,
    history_unique: uniqueKeys.size,
    missing_rows: Math.max(0, expectedSlots - uniqueKeys.size),
    absent_rows: absentRows,
    conflicts,
    excluded_slots: excludedSlots,
    applied_rows: appliedRows,
    duplicates_merged: plans.reduce((sum, plan) => sum + (plan.duplicates_merged || 0), 0),
    coverage_pct: expectedSlots ? round((uniqueKeys.size / expectedSlots) * 100, 1) : null,
    missing_items: {
      weather: Math.max(0, finishedRaces - weatherCovered),
      exhibition: (entryRows || []).filter((row) => numOrNull(row.exhibition_time) == null).length,
      race_time: historyRows.filter((row) => numOrNull(row.race_time) == null).length,
      motor: historyRows.filter((row) => numOrNull(row.motor_number) == null).length,
      course: historyRows.filter((row) => numOrNull(row.course) == null).length,
      st: historyRows.filter((row) => numOrNull(row.st) == null).length,
      winning_method: historyRows.filter((row) => Number(row.finish_order) === 1 && !str(row.winning_method)).length,
    },
    dry_run: dryRun,
    run_id: runId,
    last_run_at: new Date().toISOString(),
    built_at: new Date().toISOString(),
  };
}

/** 再確認: 期待キーが実在するか、重複行が無いか。 */
export function verifyPlans(plans, historyRows) {
  const present = new Set(historyRows.map(naturalKeyOf));
  const duplicates = historyRows.length - present.size;
  return plans.map((plan) => {
    const expected = plan.expected_keys || [];
    const found = expected.filter((key) => present.has(key)).length;
    return {
      audit_key: plan.audit_key,
      expected: expected.length,
      found,
      missing_after: Math.max(0, expected.length - found),
      duplicate_rows: duplicates,
      checked_at: new Date().toISOString(),
    };
  });
}
/** 自動補完の省略条件。過去の確定台帳と現在の開催件数が一致する日だけ省く。 */
export function canSkipHistoryDay(rows, races, date, today) {
  const day = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (!day || !Array.isArray(races) || date >= today || races.length === 0
    || day.kind !== 'DAY' || day.audit_key !== date + '|DAY' || day.race_date !== date
    || day.revision !== BACKFILL_REVISION || day.status !== 'COMPLETE' || day.dry_run !== false
    || day.missing_rows !== 0 || day.races_pending !== 0 || day.races_conflict !== 0
    || !Number.isInteger(day.history_unique) || day.history_unique !== day.expected_slots
    || day.races_total !== races.length || day.races_complete !== races.length) return false;
  return races.every(race => race.race_date === date && race.status === 'finished')
    && new Set(races.map(race => race.race_key)).size === races.length;
}

/** 既存結果が無い、締切済・中止/順延でない対象レースのみ。矛盾や重複は保留。 */
export function missingResultTargets(races, results, date, today, nowMs, limit = 4) {
  if (date >= today || !Array.isArray(races) || !Array.isArray(results)) return [];
  const resultIds = new Set(results.map(row => str(row.race_id)));
  return races.filter(race => race.race_date === date && str(race.id)
    && race.race_key === date + '_' + pad(race.venue_code) + '_' + pad(race.race_number)
    && /^(0[1-9]|1[0-9]|2[0-4])$/.test(str(race.venue_code))
    && Number.isInteger(race.race_number) && race.race_number >= 1 && race.race_number <= 12
    && ['scheduled','pre','final','finished'].includes(race.status)
    && !['CANCELLED','POSTPONED'].includes(race.schedule_status)
    && Number.isFinite(Date.parse(race.deadline)) && Date.parse(race.deadline) + 5*60000 <= nowMs
    && !resultIds.has(race.id)
    && races.filter(other => other.id === race.id || other.race_key === race.race_key).length === 1)
    .slice(0, Math.max(0, Math.min(4, limit)));
}
