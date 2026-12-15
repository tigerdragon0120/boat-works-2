// 選手研究室の集計ロジック(分母定義・重複排除・日別寄与の置換)のテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyCounters, applyHistoryRow, dedupeHistory, mergeCounters, summarize,
  recentWindows, meetSummary, buildFindings, MIN_REFERENCE,
  compactCounters, dayContentHash, dayContributions, mergeDays,
  toNumber, normalizeCounters, isRefundRow,
} from '../base44/shared/racerLab.js';

const row = (over = {}) => ({
  registration_number: '3900', race_date: '2026-12-15', venue_code: '14', race_number: 4,
  boat_number: 1, course: 1, finish_order: 1, st: 0.18, winning_method: '逃げ', ...over,
});

test('着順が確定した走だけを分母に数える', () => {
  const c = emptyCounters();
  applyHistoryRow(c, row());
  applyHistoryRow(c, row({ race_number: 5, finish_order: 2 }));
  applyHistoryRow(c, row({ race_number: 6, finish_order: null }));
  applyHistoryRow(c, row({ race_number: 7, is_absent: true }));
  applyHistoryRow(c, row({ race_number: 8, is_disqualified: true }));
  applyHistoryRow(c, row({ race_number: 9, finish_status: '返還' }));
  const s = summarize(c);
  assert.equal(s.overall.runs, 2);
  assert.equal(s.overall.wins, 1);
  assert.equal(s.overall.first_rate, 50);
  assert.equal(s.excluded.absent, 1);
  assert.equal(s.excluded.disqualified, 1);
  assert.equal(s.excluded.returned, 1);
  assert.equal(s.excluded.no_finish, 1);
});

test('同じ選手・同じレースは1回だけ数える', () => {
  const rows = [row({ finish_order: 3 }), row({ finish_order: 1, updated_date: '2026-12-15T10:00:00Z' })];
  const { rows: unique, removed } = dedupeHistory(rows);
  assert.equal(unique.length, 1);
  assert.equal(removed, 1);
  assert.equal(unique[0].finish_order, 1);
});

test('枠番と進入コースを読み替えない', () => {
  const c = emptyCounters();
  applyHistoryRow(c, row({ boat_number: 4, course: null }));
  const s = summarize(c);
  assert.equal(s.by_frame.find((r) => r.boat === 4).runs, 1);
  assert.equal(s.by_course.every((r) => r.runs === 0), true);
});

test('決まり手の割合は勝利数を分母にする', () => {
  const c = emptyCounters();
  applyHistoryRow(c, row({ race_number: 1, winning_method: '逃げ' }));
  applyHistoryRow(c, row({ race_number: 2, winning_method: 'まくり' }));
  applyHistoryRow(c, row({ race_number: 3, finish_order: 2, winning_method: '逃げ' }));
  const s = summarize(c);
  assert.equal(s.methods.wins, 2);
  assert.equal(s.methods.items.find((m) => m.key === 'ESCAPE').share, 50);
});

test('気象はRESULT_ACTUALのみ結合し、欠損は分母から外して数える', () => {
  const c = emptyCounters();
  applyHistoryRow(c, row(), { wind_speed: 4, wave_height: 3, water_temp: 18, wind_icon_code: 7 });
  applyHistoryRow(c, row({ race_number: 2 }), null);
  const s = summarize(c);
  assert.equal(s.conditions.joined, 1);
  assert.equal(s.conditions.missing, 1);
  assert.equal(s.conditions.wind[0].key, '7');
  assert.equal(s.conditions.water[0].runs, 1);
});

test('加算マージは日次差分を積み上げても合計が一致する', () => {
  const a = emptyCounters();
  const b = emptyCounters();
  applyHistoryRow(a, row());
  applyHistoryRow(b, row({ race_number: 2, finish_order: 2 }));
  applyHistoryRow(b, row({ race_number: 3, finish_order: 3 }));
  const s = summarize(mergeCounters(a, b));
  assert.equal(s.overall.runs, 3);
  assert.equal(s.overall.wins, 1);
  assert.equal(s.overall.second, 1);
  assert.equal(s.overall.third, 1);
});

test('直近N走は保存済みの着順行から数え、除外を明示する', () => {
  const rows = [row({ race_date: '2026-12-15' }), row({ race_date: '2026-12-14', finish_order: 2 }), row({ race_date: '2026-12-13', is_absent: true })];
  const w = recentWindows(rows);
  assert.equal(w.d10.runs, 2);
  assert.equal(w.d10.excluded, 1);
  assert.equal(w.d10.first_rate, 50);
  assert.equal(w.d10.period_to, '2026-12-15');
});

test('同一開催はseries_nameで判定し、推測しない', () => {
  const rows = [row({ race_date: '2026-12-15', race_number: 4 }), row({ race_date: '2026-12-14', race_number: 8, finish_order: 2 })];
  const races = [
    { race_key: '2026-12-15_14_04', series_name: '鳴門男女W優勝戦' },
    { race_key: '2026-12-14_14_08', series_name: '鳴門男女W優勝戦' },
    { race_key: '2026-12-13_14_01', series_name: '別の開催' },
  ];
  const meet = meetSummary(rows, races);
  assert.equal(meet.series_name, '鳴門男女W優勝戦');
  assert.equal(meet.races, 2);
  assert.equal(meetSummary(rows, []), null);
});

test('小標本の特徴は表示しない(母数10件未満)', () => {
  const c = emptyCounters();
  for (let i = 0; i < 3; i += 1) applyHistoryRow(c, row({ race_number: i + 1 }));
  assert.equal(buildFindings(summarize(c)).some((f) => f.sample < MIN_REFERENCE), false);
});

test('分母0は0%ではなくnullを返す', () => {
  const s = summarize(emptyCounters());
  assert.equal(s.overall.first_rate, null);
  assert.equal(s.overall.avg_st, null);
  assert.equal(s.by_course[0].first_rate, null);
});

// ---- 第4段階: 日別寄与 ----

test('日付の内容ハッシュは追加・訂正で変わり、同じ内容なら変わらない', () => {
  const base = [row({ race_number: 1 }), row({ race_number: 2, registration_number: '4000', finish_order: 2 })];
  const h1 = dayContentHash(base);
  assert.equal(h1, dayContentHash([...base].reverse()));
  // 当日の後続レース追加
  assert.notEqual(h1, dayContentHash([...base, row({ race_number: 3, registration_number: '4100', finish_order: 3 })]));
  // 後日の訂正(着順変更)
  const corrected = [row({ race_number: 1 }), row({ race_number: 2, registration_number: '4000', finish_order: 3 })];
  assert.notEqual(h1, dayContentHash(corrected));
  // STの訂正
  const stFixed = [row({ race_number: 1, st: 0.05 }), base[1]];
  assert.notEqual(h1, dayContentHash(stFixed));
});

test('同じ日を2回適用しても二重加算しない(置換)', () => {
  const day = dayContributions([row()]);
  const days = { '2026-12-15': compactCounters(day.get('3900')) };
  const first = summarize(mergeDays(days));
  // 同じ寄与をもう一度入れ直す
  days['2026-12-15'] = compactCounters(day.get('3900'));
  const second = summarize(mergeDays(days));
  assert.equal(first.overall.runs, 1);
  assert.equal(second.overall.runs, 1);
});

test('当日の後続結果を足すと合計が増え、訂正は置換で反映される', () => {
  const day1 = dayContributions([row({ race_number: 1, finish_order: 1 })]);
  const days = { '2026-12-15': compactCounters(day1.get('3900')) };
  const day2 = dayContributions([row({ race_number: 1, finish_order: 1 }), row({ race_number: 6, finish_order: 2 })]);
  days['2026-12-15'] = compactCounters(day2.get('3900'));
  const s = summarize(mergeDays(days));
  assert.equal(s.overall.runs, 2);
  assert.equal(s.overall.wins, 1);
  assert.equal(s.overall.second, 1);

  // 1着→3着へ訂正
  const corrected = dayContributions([row({ race_number: 1, finish_order: 3 }), row({ race_number: 6, finish_order: 2 })]);
  days['2026-12-15'] = compactCounters(corrected.get('3900'));
  const after = summarize(mergeDays(days));
  assert.equal(after.overall.runs, 2);
  assert.equal(after.overall.wins, 0);
  assert.equal(after.overall.third, 1);
});

test('日別寄与の合算は日付キーの和集合で決まる(別日は加算される)', () => {
  const d1 = dayContributions([row({ race_date: '2026-12-14' })]);
  const d2 = dayContributions([row({ race_date: '2026-12-15', race_number: 9, finish_order: 2 })]);
  const days = {
    '2026-12-14': compactCounters(d1.get('3900')),
    '2026-12-15': compactCounters(d2.get('3900')),
  };
  const s = summarize(mergeDays(days));
  assert.equal(s.overall.runs, 2);
  assert.equal(s.overall.wins, 1);
  assert.equal(s.overall.second, 1);
});

test('compactCounters は0と空バケツを落としても合計を変えない', () => {
  const c = emptyCounters();
  applyHistoryRow(c, row());
  const compact = compactCounters(c);
  assert.equal(compact.wins, 1);
  assert.equal(compact.absent, undefined);
  assert.equal(compact.course['2'], undefined);
  assert.deepEqual(summarize(mergeDays({ d: compact })).overall, summarize(c).overall);
});

test('その日から居なくなった選手の寄与は削除で取り消せる', () => {
  const day = dayContributions([row(), row({ registration_number: '4000', race_number: 5, finish_order: 2 })]);
  const days = { '2026-12-15': compactCounters(day.get('4000')) };
  assert.equal(summarize(mergeDays(days)).overall.runs, 1);
  delete days['2026-12-15'];
  assert.equal(summarize(mergeDays(days)).overall.runs, 0);
});

// ---- 保存済みカウンタの欠損キー復元(実データ形: 14走/6勝/2着4/3着は省略) ----

const compacted4166 = () => ({
  runs: 14, wins: 6, second: 4, st_sum: 1.53, st_n: 14, weather_joined: 3, weather_missing: 11,
  venue: { '16': { runs: 8, wins: 4, second: 3, st_sum: 0.81, st_n: 8 }, '10': { runs: 3, wins: 1, st_sum: 0.34, st_n: 3 } },
  course: {
    '1': { runs: 5, wins: 4, second: 1, st_sum: 0.54, st_n: 5 },
    '2': { runs: 1, second: 1, st_sum: 0.01, st_n: 1 },
    '3': { runs: 2, wins: 1, second: 1, st_sum: 0.23, st_n: 2 },
    '4': { runs: 2, st_sum: 0.3, st_n: 2 },
    '5': { runs: 2, wins: 1, second: 1, st_sum: 0.2, st_n: 2 },
    '6': { runs: 2, st_sum: 0.25, st_n: 2 },
  },
  frame: { '1': { runs: 5, wins: 4, second: 1, st_sum: 0.54, st_n: 5 } },
  methods: { UNKNOWN: 5, ESCAPE: 1 },
  wind: { '0': { runs: 3, wins: 1, second: 1, st_sum: 0.38, st_n: 3 } },
  wind_speed: { '0〜2m': { runs: 3, wins: 1, second: 1, st_sum: 0.38, st_n: 3 } },
  wave: { '0〜2cm': { runs: 3, wins: 1, second: 1, st_sum: 0.38, st_n: 3 } },
  water: { '15℃未満': { runs: 3, wins: 1, second: 1, st_sum: 0.38, st_n: 3 } },
});

test('保存時に落とされた0を復元し、3連対率をNaNにしない', () => {
  const s = summarize(compacted4166());
  assert.equal(s.overall.runs, 14);
  assert.equal(s.overall.first_rate, 42.9);
  assert.equal(s.overall.top2_rate, 71.4);
  assert.equal(s.overall.top3_rate, 71.4);
  assert.equal(s.by_course.find((r) => r.course === 1).top3_rate, 100);
  assert.equal(s.by_course.find((r) => r.course === 4).top3_rate, 0);
  const rows = [s.overall, ...s.by_course, ...s.by_frame, ...s.by_venue, s.outside,
    ...s.conditions.wind, ...s.conditions.wind_speed, ...s.conditions.wave, ...s.conditions.water];
  for (const r of rows) {
    for (const key of ['first_rate', 'top2_rate', 'top3_rate']) {
      if (key in r) assert.equal(Number.isNaN(r[key]), false, `${key} が NaN になっています`);
    }
  }
});

test('率は1着率<=2連対率<=3連対率<=100の順序を守る', () => {
  const c = emptyCounters();
  applyHistoryRow(c, row({ race_number: 1, finish_order: 1 }));
  applyHistoryRow(c, row({ race_number: 2, finish_order: 2 }));
  applyHistoryRow(c, row({ race_number: 3, finish_order: 4 }));
  const s = summarize(c);
  assert.equal(s.overall.first_rate, 33.3);
  assert.equal(s.overall.top2_rate, 66.7);
  assert.equal(s.overall.top3_rate, 66.7);
  // 保存値が母数を超える場合は、100%で頭打ちにせず率を出さずに不整合として示す
  const broken = summarize({ ...compactCounters(c), runs: 1, wins: 5, second: 5, third: 5 });
  assert.equal(broken.overall.top3_rate, null);
  assert.equal(broken.overall.first_rate, null);
  assert.equal(broken.overall.inconsistent, true);
  assert.equal(broken.data_quality.consistent, false);
  // compactで落ちた0の復元は不整合と区別する(正常な保存値は率を出す)
  const restored = summarize(compactCounters(c));
  assert.equal(restored.data_quality.consistent, true);
  assert.equal(restored.overall.top3_rate, 66.7);
});

test('0走は率null、欠損キーは0として復元する', () => {
  const s = summarize(compactCounters(emptyCounters()));
  assert.equal(s.overall.runs, 0);
  assert.equal(s.overall.first_rate, null);
  assert.equal(s.overall.top3_rate, null);
  assert.equal(s.outside.first_rate, null);
  assert.equal(s.overall.st_n, 0);
  assert.equal(s.overall.avg_st, null);
  assert.equal(normalizeCounters({ runs: 1 }).wins, 0);
  assert.equal(normalizeCounters({ runs: 1 }).course['3'], undefined);
});

test('null/空文字を0として数えない', () => {
  assert.equal(toNumber(null), null);
  assert.equal(toNumber(''), null);
  assert.equal(toNumber(undefined), null);
  assert.equal(toNumber(0), 0);
  assert.equal(toNumber('0.15'), 0.15);
});

test('STが欠損の走を平均STの分母に入れない', () => {
  const c = emptyCounters();
  applyHistoryRow(c, row({ race_number: 1, st: null }));
  applyHistoryRow(c, row({ race_number: 2, st: '' }));
  applyHistoryRow(c, row({ race_number: 3, st: '0.2' }));
  const s = summarize(c);
  assert.equal(s.overall.runs, 3);
  assert.equal(s.overall.st_n, 1);
  assert.equal(s.overall.avg_st, 0.2);
});

test('気象の欠損(null/空文字)を0m・0cmとして結合しない', () => {
  const c = emptyCounters();
  applyHistoryRow(c, row(), { wind_speed: null, wave_height: '', water_temp: null, wind_icon_code: null });
  const s = summarize(c);
  assert.equal(s.conditions.joined, 0);
  assert.equal(s.conditions.missing, 1);
  assert.equal(s.conditions.wind_speed.length, 0);
  assert.equal(s.conditions.wave.length, 0);
});

test('直近N走の率から返還を外し、除外件数として残す', () => {
  const rows = [row({ race_number: 1 }), row({ race_number: 2, finish_order: 2, finish_status: '返還' })];
  const w = recentWindows(rows);
  assert.equal(w.d10.runs, 1);
  assert.equal(w.d10.wins, 1);
  assert.equal(w.d10.excluded, 1);
  assert.equal(isRefundRow(rows[1]), true);
  assert.equal(isRefundRow(rows[0]), false);
});