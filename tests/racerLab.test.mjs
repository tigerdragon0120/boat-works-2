// 選手研究室の集計ロジック(分母定義・重複排除・日別寄与の置換)のテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyCounters, applyHistoryRow, dedupeHistory, mergeCounters, summarize,
  recentWindows, meetSummary, buildFindings, MIN_REFERENCE,
  compactCounters, dayContentHash, dayContributions, mergeDays,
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