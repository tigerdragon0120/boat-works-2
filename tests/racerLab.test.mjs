// 選手研究室の集計ロジック(分母定義・重複排除・加算マージ)のテスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyCounters, applyHistoryRow, dedupeHistory, mergeCounters, summarize,
  recentWindows, meetSummary, buildFindings, MIN_REFERENCE,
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
  // 着順が入っている行を採用する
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
  assert.equal(s.conditions.wind[0].runs, 1);
  assert.equal(s.conditions.water[0].runs, 1);
});

test('加算マージは日次差分を積み上げても合計が一致する', () => {
  const a = emptyCounters();
  const b = emptyCounters();
  applyHistoryRow(a, row());
  applyHistoryRow(b, row({ race_number: 2, finish_order: 2 }));
  applyHistoryRow(b, row({ race_number: 3, finish_order: 3 }));
  const merged = mergeCounters(a, b);
  const s = summarize(merged);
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
  // シリーズ情報が無ければ開催を断定しない
  assert.equal(meetSummary(rows, []), null);
});

test('小標本の特徴は表示しない(母数10件未満)', () => {
  const c = emptyCounters();
  for (let i = 0; i < 3; i += 1) applyHistoryRow(c, row({ race_number: i + 1 }));
  const findings = buildFindings(summarize(c));
  assert.equal(findings.some((f) => f.sample < MIN_REFERENCE), false);
});

test('分母0は0%ではなくnullを返す', () => {
  const s = summarize(emptyCounters());
  assert.equal(s.overall.first_rate, null);
  assert.equal(s.overall.avg_st, null);
  assert.equal(s.by_course[0].first_rate, null);
});