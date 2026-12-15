// プロフィール採用根拠のテスト。
// 実データ(登録番号4166)と同じ形: 取込日時が新しい行ほど古い期の値になっている。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  selectProfile, resolveProfileBasis, profileWriteDecision, termOrderOf, termOrderFromDate,
} from '../base44/shared/racerProfileSelect.js';

const profile = (over = {}) => ({ registration_number: '4166', racer_name: '吉田拡郎', ...over });
const term = (term_key, term_start_date, player_class, win_rate, age) => ({ term_key, term_start_date, player_class, win_rate, age });

const terms = [
  term('2003_FIRST', '2002-05-01', 'B2', 3.24, 20),
  term('2014_SECOND', '2013-11-01', 'A1', 7.53, 32),
  term('2022_SECOND', '2021-11-01', 'A1', 7.6, 40),
  term('2026_SECOND', '2025-11-01', 'A1', 6.86, 44),
];

// 期の記録が無い既存行。updated_at は 2026-09-10 の取込順で、最新が B2・20歳(2003_FIRST相当)。
const legacyRows = [
  profile({ id: 'old-b2', updated_at: '2026-09-10T08:53:47.969Z', player_class: 'B2', age: 20, national_win_rate: 3.24 }),
  profile({ id: 'mid-a1', updated_at: '2026-09-10T08:43:57.013Z', player_class: 'A1', age: 32, national_win_rate: 7.53 }),
  profile({ id: 'late-a1', updated_at: '2026-09-10T03:32:17.860Z', player_class: 'A1', age: 40, national_win_rate: 7.6 }),
];

test('取込日時ではなく対象期でプロフィールを選ぶ(4166の実データ形)', () => {
  const picked = selectProfile(legacyRows, terms);
  assert.equal(picked.profile.id, 'late-a1');
  assert.equal(picked.basis.kind, 'TERM');
  assert.equal(picked.basis.term_key, '2022_SECOND');
  assert.equal(picked.basis.matched_by, 'TERM_MATCH');
  // 最新の取込行(B2・20歳)は採用しない
  assert.notEqual(picked.profile.id, 'old-b2');
});

test('取込順が逆でも同じプロフィールを選ぶ', () => {
  const reversed = legacyRows.slice().reverse().map((row, index) => ({ ...row, updated_at: `2026-09-1${index}T00:00:00.000Z` }));
  const picked = selectProfile(reversed, terms);
  assert.equal(picked.profile.id, 'late-a1');
  assert.equal(picked.basis.term_key, '2022_SECOND');
});

test('期が明示された行は期別成績との照合より優先する', () => {
  const row = profile({ id: 'explicit', player_class: 'A1', age: 40, national_win_rate: 7.6, term_key: '2014_SECOND', updated_at: '2026-09-10T09:00:00Z' });
  const basis = resolveProfileBasis(row, terms);
  assert.equal(basis.term_key, '2014_SECOND');
  assert.equal(basis.matched_by, 'EXPLICIT_TERM_KEY');
  assert.equal(basis.period_from, '2013-11-01');
});

test('期が分からない行は、期が分かる行に勝たない', () => {
  const unknown = profile({ id: 'unknown', player_class: 'A1', age: 20, national_win_rate: 9.99, updated_at: '2026-12-15T00:00:00Z' });
  const picked = selectProfile([unknown, ...legacyRows], terms);
  assert.equal(picked.profile.id, 'late-a1');
  assert.equal(picked.source, 'TERM');
});

test('期が分かる行が1件も無ければ UNKNOWN として返し、最新と主張しない', () => {
  const unknown = profile({ id: 'unknown', player_class: 'A1', age: 20, national_win_rate: 9.99, updated_at: '2026-12-15T00:00:00Z' });
  const picked = selectProfile([unknown], terms);
  assert.equal(picked.profile.id, 'unknown');
  assert.equal(picked.basis.kind, 'UNKNOWN');
  assert.equal(picked.basis.term_key, null);
});

test('同じ期に内容の違う候補が複数あれば conflict を立てる', () => {
  const rows = [
    profile({ id: 'a', term_key: '2022_SECOND', player_class: 'A1', national_win_rate: 7.6, updated_at: '2026-09-10T00:00:00Z' }),
    profile({ id: 'b', term_key: '2022_SECOND', player_class: 'A1', national_win_rate: 7.6, weight: 52, updated_at: '2026-09-10T01:00:00Z' }),
  ];
  const picked = selectProfile(rows, terms);
  assert.equal(picked.basis.term_key, '2022_SECOND');
  assert.equal(picked.conflict, true);
  assert.equal(picked.same_term_count, 2);
});

test('公式の現行プロフィールが確認できれば期より優先する', () => {
  const official = profile({ id: 'official', profile_basis: 'OFFICIAL_CURRENT', player_class: 'A1', national_win_rate: 6.86, updated_at: '2026-09-10T00:00:00Z', observed_at: '2026-12-14T00:00:00Z' });
  const picked = selectProfile([official, ...legacyRows], terms);
  assert.equal(picked.profile.id, 'official');
  assert.equal(picked.source, 'OFFICIAL_CURRENT');
});

test('期の順序と期間開始日の対応', () => {
  assert.equal(termOrderOf('2026_SECOND'), 4053);
  assert.equal(termOrderOf('2026_FIRST'), 4052);
  assert.equal(termOrderOf('unknown'), -1);
  assert.equal(termOrderFromDate('2025-11-01'), 4053);
  assert.equal(termOrderFromDate('2025-05-01'), 4050);
  assert.equal(termOrderFromDate(''), -1);
});

test('過去期の取込で最新プロフィールを古くしない', () => {
  // 既存プロフィールが2026_SECONDの値
  assert.equal(profileWriteDecision({ incomingTermKey: '2003_FIRST', storedTermKey: '2026_SECOND' }).write, false);
  assert.equal(profileWriteDecision({ incomingTermKey: '2026_SECOND', storedTermKey: '2026_SECOND' }).write, true);
  assert.equal(profileWriteDecision({ incomingTermKey: '2026_FIRST', storedTermKey: '2026_SECOND' }).write, false);
  // 期の記録が無い既存行は「保存済み最新期」を下限にする
  assert.equal(profileWriteDecision({ incomingTermKey: '2003_FIRST', storedTermKey: null, latestSavedTermKey: '2026_SECOND' }).write, false);
  assert.equal(profileWriteDecision({ incomingTermKey: '2026_SECOND', storedTermKey: null, latestSavedTermKey: '2026_SECOND' }).write, true);
  // 未知期・根拠なしは書かない
  assert.equal(profileWriteDecision({ incomingTermKey: null, storedTermKey: '2026_SECOND' }).write, false);
  assert.equal(profileWriteDecision({ incomingTermKey: 'unknown', storedTermKey: null, latestSavedTermKey: null }).write, false);
});