// 研究専用の節間評価。予想用の校正・activation・保存済み予想には書き込まない。
//  - 対象日Dの評価は、D-1 23:59:59(JST)までに確定した保存結果と気象だけを使う
//  - 同一開催(場+開始日+シリーズ名)の実走だけを対象にし、開始日が無い日別暫定は当日だけ
//  - 評価式は V9 の純粋関数(buildMeetConditionProfiles)を再利用し、書込先だけを分ける
//  - 対象日以降の実測が混ざった行は採用しない(未来情報の混入を防ぐ)
import {buildMeetConditionProfiles} from './v9MeetCondition.js';

export const MEET_RESEARCH_REVISION = 'MEET_CONDITION_RESEARCH_1';
export const RESEARCH_ROW_CAP = 60;

const dateOf = (value) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);

/** 日付文字列(YYYY-MM-DD)を日単位で加減する(研究室共通の扱いと同じ)。 */
export function shiftDate(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** 対象日Dの評価カットオフ(確定済みの前日まで)。 */
export function researchCutoff(raceDate) {
  return `${shiftDate(raceDate, -1)}T23:59:59.999+09:00`;
}

/**
 * 1開催×1対象日ぶんの研究用節間評価を作る。
 * races/results/entries は既に読み込み済みの行を渡す(この関数は外部取得をしない)。
 */
export function buildResearchRows({
  races = [], results = [], entries = [], observationsByRace = new Map(),
  raceDate, venueCode, venueName = null, meetKey = null, meetIdentity = null,
  seriesName = null, meetStart = null, builtAt, limit = RESEARCH_ROW_CAP,
} = {}) {
  const cutoff = researchCutoff(raceDate);
  const built = buildMeetConditionProfiles({
    races, results, entries, observationsByRace, raceDate, asOf: cutoff, revision: MEET_RESEARCH_REVISION,
  });
  const rows = [];
  let futureExcluded = 0;
  for (const profile of built.profiles || []) {
    const registration = String(profile?.registration_number || '').trim();
    if (!/^\d{4,5}$/.test(registration)) continue;
    const evidence = (profile.evidence || []).filter((row) => dateOf(row?.race_date));
    // 対象日以降の実測が入った行は採用しない(研究用でも例外なし)。
    if (evidence.some((row) => String(row.race_date) >= raceDate)) { futureExcluded += 1; continue; }
    const dates = evidence.map((row) => String(row.race_date)).sort();
    rows.push({
      research_key: `${raceDate}|${venueCode}|${registration}`,
      race_date: raceDate,
      venue_code: venueCode,
      venue_name: venueName || null,
      registration_number: registration,
      racer_name: profile.racer_name || null,
      meet_key: meetKey || profile.venue_code || null,
      meet_identity: meetIdentity || null,
      series_name: seriesName || null,
      meet_start: meetStart || null,
      revision: MEET_RESEARCH_REVISION,
      as_of: profile.as_of,
      cutoff,
      measured_from: dates[0] || null,
      measured_to: dates[dates.length - 1] || null,
      races_observed: Number(profile.races_observed) || 0,
      races_scored: Number(profile.races_scored) || 0,
      last_race_number: profile.last_race_number ?? null,
      raw: profile.raw || {},
      adjusted: profile.adjusted || {},
      environment: profile.environment || {},
      motor_trend: profile.motor_trend || {},
      start_stability: profile.start_stability || {},
      condition_score: profile.condition_score ?? null,
      confidence: profile.confidence ?? null,
      status: profile.status === 'READY' ? 'READY' : 'INSUFFICIENT',
      evidence: evidence.slice(-8),
      provenance: {
        source: 'MOTOR_LAB_AGGREGATE',
        meet_key: meetKey || null,
        meet_identity: meetIdentity || null,
        cutoff,
        future_excluded: true,
        no_imputation: true,
        observed_races: built.coverage?.completed_races ?? null,
        // 同一開催で最後に結果が確定した時刻(対象日より後の結果は含めない)。
        result_finished_at: profile.provenance?.last_result_at || null,
        result_ids: (profile.provenance?.result_ids || []).slice(0, 24),
      },
      built_at: builtAt,
    });
  }
  // 参照に使える行を優先し、次に実走数が多い行を残す(上限で切り捨てる時もREADYを落とさない)。
  rows.sort((a, b) => (a.status === b.status ? b.races_scored - a.races_scored : a.status === 'READY' ? -1 : 1)
    || a.registration_number.localeCompare(b.registration_number));
  const kept = rows.slice(0, limit);
  const measured = rows.map((row) => row.measured_to).filter(Boolean).sort();
  return {
    rows: kept,
    coverage: {
      race_date: raceDate, venue_code: venueCode, meet_key: meetKey || null,
      rows: kept.length, ready: kept.filter((row) => row.status === 'READY').length,
      capped: rows.length > limit, excluded_future: futureExcluded,
      cutoff, measured_from: measured[0] || null, measured_to: measured[measured.length - 1] || null,
      observed_races: built.coverage?.completed_races ?? null,
    },
  };
}

/** 保存済み研究行から、AI研究室が使う範囲(実測日・母数)をまとめる。 */
export function researchCoverage(rows = []) {
  const usable = (rows || []).filter((row) => row && row.race_date);
  const measured = usable.map((row) => row.measured_to).filter(Boolean).sort();
  return {
    rows: usable.length,
    ready: usable.filter((row) => row.status === 'READY').length,
    venues: [...new Set(usable.map((row) => String(row.venue_code || '')).filter(Boolean))].sort(),
    measured_from: measured[0] || null,
    measured_to: measured[measured.length - 1] || null,
    observed_races: usable.reduce((sum, row) => sum + (Number(row.races_observed) || 0), 0),
  };
}