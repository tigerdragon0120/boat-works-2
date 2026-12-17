// 研究専用の節間評価: 対象日より前の確定結果だけを使い、未来情報・開催混同を作らない。
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildResearchRows, researchCoverage, researchCutoff, MEET_RESEARCH_REVISION} from '../base44/shared/meetResearch.js';

const D = '2026-12-16';
const PREV = '2026-12-15';

const race = (date, venue, number) => ({
  id: `r-${date}-${venue}-${number}`, race_key: `${date}_${venue}_${String(number).padStart(2, '0')}`,
  race_date: date, venue_code: venue, venue_name: `場${venue}`, race_number: number,
  series_name: 'テスト杯', series_start_date: PREV, water_temp: 18, wind_dir: '北',
});
const entry = (row, boat) => ({
  race_id: row.id, boat_number: boat, registration_number: String(4000 + boat), racer_name: `選手${boat}`,
  motor_number: boat, exhibition_time: 6.8,
});
const result = (row) => ({
  race_id: row.id, is_finished: true, result_status: 'RESULT_FINAL', finished_at: `${row.race_date}T06:00:00Z`,
  conditions: {wind_speed: 3, wave_height: 2},
  boats: [1, 2, 3, 4, 5, 6].map((boat) => ({
    boat_number: boat, registration_number: String(4000 + boat), racer_name: `選手${boat}`,
    finish_order: boat, course: boat, st: 0.15, race_time: `1'5${boat}"0`,
  })),
});

function meet(venue, dates = [PREV, D], count = 3) {
  const races = dates.flatMap((date) => Array.from({length: count}, (_, index) => race(date, venue, index + 1)));
  return {
    races,
    entries: races.flatMap((row) => [1, 2, 3, 4, 5, 6].map((boat) => entry(row, boat))),
    results: races.map(result),
  };
}
const build = (overrides = {}) => {
  const rows = meet('08');
  return buildResearchRows({
    races: rows.races, entries: rows.entries, results: rows.results, raceDate: D,
    venueCode: '08', venueName: '場08', meetKey: '08|2026-12-15|x', meetIdentity: 'VERIFIED',
    seriesName: 'テスト杯', meetStart: PREV, builtAt: '2026-12-16T00:00:00.000Z', ...overrides,
  });
};

test('対象日より前の確定結果だけで評価し、実測範囲を記録する', () => {
  const out = build();
  assert.equal(out.coverage.cutoff, researchCutoff(D));
  assert.equal(out.coverage.cutoff, `${PREV}T23:59:59.999+09:00`, '確定前日までのカットオフ');
  assert.equal(out.rows.length, 6);
  assert.equal(out.coverage.measured_to, PREV);
  for (const row of out.rows) {
    assert.equal(row.revision, MEET_RESEARCH_REVISION);
    assert.equal(row.race_date, D);
    assert.equal(row.research_key, `${D}|08|${row.registration_number}`);
    assert.equal(row.measured_to, PREV);
    assert.ok(row.evidence.every((item) => String(item.race_date) < D), '対象日以降の実測を含めない');
    assert.equal(row.provenance.future_excluded, true);
    assert.equal(row.status, 'READY');
    assert.ok(row.condition_score != null);
  }
  assert.equal(out.coverage.ready, 6);
});

test('対象日当日の結果を差し替えても、評価の数値は動かない', () => {
  const rows = meet('08');
  const base = buildResearchRows({
    races: rows.races, entries: rows.entries, results: rows.results, raceDate: D,
    venueCode: '08', meetKey: '08|2026-12-15|x', meetIdentity: 'VERIFIED', builtAt: '2026-12-16T00:00:00.000Z',
  });
  // 当日ぶんの着順を反転させても、カットオフ(前日23:59:59)より後なので評価に影響しない。
  const flipped = rows.results.map((row) => (row.finished_at >= `${D}`
    ? {...row, boats: row.boats.map((boat) => ({...boat, finish_order: 7 - boat.boat_number}))}
    : row));
  const changed = buildResearchRows({
    races: rows.races, entries: rows.entries, results: flipped, raceDate: D,
    venueCode: '08', meetKey: '08|2026-12-15|x', meetIdentity: 'VERIFIED', builtAt: '2026-12-16T00:00:00.000Z',
  });
  assert.equal(base.coverage.measured_to, PREV);
  assert.ok(base.rows.every((row) => row.measured_to < D));
  assert.deepEqual(changed.rows.map((row) => [row.registration_number, row.races_observed, row.condition_score]),
    base.rows.map((row) => [row.registration_number, row.races_observed, row.condition_score]));
});

test('実走が足りない時はINSUFFICIENTとして残す(0件と混同しない)', () => {
  // 対象日は3レース、前日は1レースだけ確定している状態。
  const races = [race(PREV, '08', 1), ...[1, 2, 3].map((number) => race(D, '08', number))];
  const out = buildResearchRows({
    races,
    entries: races.flatMap((row) => [1, 2, 3, 4, 5, 6].map((boat) => entry(row, boat))),
    results: races.map(result),
    raceDate: D, venueCode: '08', meetKey: '08|2026-12-15|x', meetIdentity: 'VERIFIED', builtAt: '2026-12-16T00:00:00.000Z',
  });
  assert.equal(out.rows.length, 6);
  assert.ok(out.rows.every((row) => row.status === 'INSUFFICIENT' && row.condition_score == null));
  assert.equal(out.coverage.ready, 0);
});

test('開催の異なる実測を混ぜない', () => {
  const rows = meet('08');
  const other = meet('09');
  const out = buildResearchRows({
    races: rows.races, entries: rows.entries, results: rows.results, raceDate: D,
    venueCode: '08', meetKey: '08|2026-12-15|x', meetIdentity: 'VERIFIED', builtAt: '2026-12-16T00:00:00.000Z',
  });
  assert.ok(out.rows.every((row) => row.venue_code === '08'));
  assert.ok(out.rows.every((row) => row.meet_key === '08|2026-12-15|x'));
  const mixed = buildResearchRows({
    races: [...rows.races, ...other.races], entries: [...rows.entries, ...other.entries],
    results: [...rows.results, ...other.results], raceDate: D, venueCode: '08',
    meetKey: '08|2026-12-15|x', meetIdentity: 'VERIFIED', builtAt: '2026-12-16T00:00:00.000Z',
  });
  assert.ok(mixed.rows.every((row) => row.venue_code === '08'), '場をまたいだ行を作らない');
});

test('日別暫定(開始日なし)は前日の実測を借りず、当日だけを範囲にする', () => {
  const rows = meet('08');
  const noStart = rows.races.map((row) => ({...row, series_start_date: null}));
  const out = buildResearchRows({
    races: noStart, entries: rows.entries, results: rows.results, raceDate: D, venueCode: '08',
    meetKey: '08|2026-12-16|noseries', meetIdentity: 'DATE_ONLY_NO_SERIES', builtAt: '2026-12-16T00:00:00.000Z',
  });
  // 開始日が無い日は同一節と推測して結合しないため、前日実測は使わず未取得(null)になる。
  assert.equal(out.rows.length, 0);
  assert.equal(out.coverage.measured_to, null);
  assert.equal(out.coverage.ready, 0);
});

test('researchCoverage は実測範囲・母数・対象場をまとめる', () => {
  const out = build();
  const coverage = researchCoverage(out.rows);
  assert.equal(coverage.rows, 6);
  assert.equal(coverage.ready, 6);
  assert.deepEqual(coverage.venues, ['08']);
  assert.equal(coverage.measured_from, PREV);
  assert.equal(coverage.measured_to, PREV);
  assert.equal(coverage.observed_races, 18);
  assert.deepEqual(researchCoverage([]), {rows: 0, ready: 0, venues: [], measured_from: null, measured_to: null, observed_races: 0});
});