import test from 'node:test';
import assert from 'node:assert/strict';
import {selectRacerDisplay, displayProfileOf, officialTermCandidate, profileCandidate, birthDateOf, activationDates, matchSnapshotRegs} from '../base44/shared/racerDisplayProfile.js';
import {termOrderOf} from '../base44/shared/racerProfileSelect.js';
import {loadLatestRacerDataset, racerDataHash} from '../base44/shared/latestRacerStore.js';

const copy = (value) => JSON.parse(JSON.stringify(value));

// 2026-12-15時点で取得済みの公式スナップショット(実際の行と同じ形)。
const META = {
  dataset_key: '2027_FIRST:14588e0a', term_key: '2027_FIRST',
  term_start_date: '2026-05-01', term_end_date: '2026-10-31',
  activated_at: '2026-11-23T21:21:17.266Z', source_file: 'fan2610.lzh',
};
const OFFICIAL_4166 = {
  registration_number: '4166', racer_name: '吉　田　　拡　郎',
  term_key: '2027_FIRST', term_start_date: '2026-05-01', term_end_date: '2026-10-31',
  player_class: 'A1', prev_class: 'A1', branch_name: '岡山',
  birth_era: 'S', birth_date: '570418', age: 44, height: 169, weight: 56,
  win_rate: 7.55, fukusho_rate: 55.9, first_count: 47, second_count: 33, race_count: 143,
  yushutsu_count: 6, yusho_count: 4, avg_st: 0.12, current_ability_index: 67, training_term: 90,
  f_count: 0, l_count: 0, source_file: 'fan2610.lzh',
};
const SAVED_2026_SECOND = {
  registration_number: '4166', racer_name: '吉田拡郎', term_key: '2026_SECOND',
  term_start_date: '2025-11-01', term_end_date: '2026-04-30',
  player_class: 'A1', branch_name: '岡山', win_rate: 6.86, source_file: '既存取込',
};
const TODAY = '2026-12-15';
const legacyPick = (overrides = {}) => ({
  profile: {
    registration_number: '4166', racer_name: '吉田拡郎', player_class: 'A1', branch_name: '岡山',
    national_win_rate: 7.6, national_2rate: 55.9, age: 40, weight: 55, updated_at: '2026-11-01T00:00:00Z',
    ...overrides.profile,
  },
  basis: overrides.basis || {
    kind: 'TERM', order: termOrderOf('2022_SECOND'), term_key: '2022_SECOND',
    period_from: '2021-11-01', period_to: '2022-04-30', matched_by: 'EXPLICIT_TERM_KEY', observed_at: null,
  },
  source: overrides.source || 'TERM',
});

test('4166は最新の公式期別スナップショット(A1/7.55/複勝率55.9/44歳)を表示値に使う', () => {
  const selection = selectRacerDisplay({
    official: OFFICIAL_4166, officialMeta: META, savedTerm: SAVED_2026_SECOND,
    profilePick: legacyPick(), dataset: {available: true}, today: TODAY,
  });
  const profile = displayProfileOf(selection, '4166');
  assert.equal(profile.source_kind, 'OFFICIAL_TERM');
  assert.equal(profile.verified, true);
  assert.equal(profile.player_class, 'A1');
  assert.equal(profile.prev_class, 'A1');
  assert.equal(profile.win_rate, 7.55);
  assert.equal(profile.fukusho_rate, 55.9);
  assert.equal(profile.avg_st, 0.12);
  assert.equal(profile.age, 44);
  assert.equal(profile.weight, 56);
  assert.equal(profile.birth_date, '1982-04-18');
  assert.equal(profile.race_count, 143);
  assert.equal(profile.term_key, '2027_FIRST');
  assert.equal(profile.period_from, '2026-05-01');
  assert.equal(profile.period_to, '2026-10-31');
  // 取込・有効化日時はアプリ側の日時であり、公式の級別適用開始日ではない
  assert.equal(profile.app_activated_at, '2026-11-23T21:21:17.266Z');
  assert.deepEqual(profile.app_activated_dates, { utc: '2026-11-23', jst: '2026-11-24', same_day: false });
  assert.equal(profile.official_applied_at, null);
  assert.equal(profile.official_applied_known, false);
  assert.match(profile.note, /アプリへの取込・有効化は2026-11-24（JST）／2026-11-23（UTC）/);
  assert.match(profile.note, /公式の級別適用開始日は未確認/);
  // 期別の級別を現行級別と断定しない
  assert.equal(profile.class_scope, 'LATEST_TERM');
  assert.equal(profile.period_relation, 'OBSERVED_PAST');
  assert.match(profile.note, /期別の級別であり、現在の級別とは断定できません/);
  assert.match(profile.note, /観測期間は終了しています/);
  // 原表の定義を維持する(複勝率を2連対率へ変換しない)
  assert.equal('national_2rate' in profile, false);
  assert.equal('national_3rate' in profile, false);
});

test('当日の公式出走表で現行級別が確認できるときだけ現行として別項目で返す', () => {
  const same = selectRacerDisplay({
    official: OFFICIAL_4166, officialMeta: META, dataset: {available: true},
    currentClass: {value: 'A1', basis: '公式出走表 24場12R', date: TODAY}, today: TODAY,
  });
  assert.equal(same.class_scope, 'CURRENT');
  assert.equal(same.class_conflict, false);
  assert.equal(same.current_class.value, 'A1');
  assert.equal(same.latest_term_class.value, 'A1');

  const differs = selectRacerDisplay({
    official: OFFICIAL_4166, officialMeta: META, dataset: {available: true},
    currentClass: {value: 'A2', basis: '公式出走表 24場12R', date: TODAY}, today: TODAY,
  });
  // 期別の級別は書き換えず、現行級別と並べて示す
  assert.equal(differs.latest_term_class.value, 'A1');
  assert.equal(differs.current_class.value, 'A2');
  assert.equal(differs.class_conflict, true);
  assert.equal(displayProfileOf(differs, '4166').player_class, 'A1');
  assert.match(differs.note, /現行級別と最新期別の級別が異なります/);
});

test('古いプロフィールしかない場合は時点を明示し、現在の値として扱わない', () => {
  const dated = selectRacerDisplay({official: null, savedTerm: null, profilePick: legacyPick(), dataset: {available: true}, today: TODAY});
  assert.equal(dated.chosen.kind, 'PROFILE_TERM');
  assert.equal(dated.chosen.term_key, '2022_SECOND');
  assert.equal(dated.class_scope, 'LATEST_TERM');
  assert.match(dated.note, /公式の最新スナップショットにこの選手の行がない/);

  const unknown = selectRacerDisplay({
    official: null, savedTerm: null, dataset: {available: true}, today: TODAY,
    profilePick: legacyPick({basis: {kind: 'UNKNOWN', order: -1, term_key: null}, source: 'UNKNOWN'}),
  });
  assert.equal(unknown.chosen.kind, 'PROFILE_UNKNOWN');
  assert.equal(unknown.class_scope, 'UNKNOWN');
  assert.match(unknown.note, /現在の値として扱いません/);
});

test('公式スナップショットが読めないときは保存済み期別成績を出し、読めなかった理由を残す', () => {
  const selection = selectRacerDisplay({
    official: null, savedTerm: SAVED_2026_SECOND, dataset: {available: false, error: 'ACTIVE_RACER_DATASET_MISSING'}, today: TODAY,
  });
  assert.equal(selection.chosen.kind, 'SAVED_TERM');
  assert.equal(selection.chosen.values.win_rate, 6.86);
  assert.equal(selection.dataset_available, false);
  assert.match(selection.note, /読み取れませんでした（ACTIVE_RACER_DATASET_MISSING）/);
  assert.match(selection.note, /現在の値としては扱いません/);

  const missing = selectRacerDisplay({official: null, savedTerm: SAVED_2026_SECOND, dataset: {available: false, error: null}, today: TODAY});
  assert.match(missing.note, /最新スナップショットが未取得/);
});

test('同じ期の候補が食い違う場合は公式スナップショットを採用し、競合として明示する', () => {
  const conflicting = { ...SAVED_2026_SECOND, term_key: '2027_FIRST', term_start_date: '2026-05-01', term_end_date: '2026-10-31', player_class: 'A2', win_rate: 7.55 };
  const selection = selectRacerDisplay({official: OFFICIAL_4166, officialMeta: META, savedTerm: conflicting, dataset: {available: true}, today: TODAY});
  assert.equal(selection.chosen.kind, 'OFFICIAL_TERM');
  assert.equal(selection.chosen.values.player_class, 'A1');
  assert.equal(selection.conflict, true);
});

test('未来の期は順序で優先し、観測期間が未開始であることを明示する', () => {
  const future = { ...OFFICIAL_4166, term_key: '2028_FIRST', term_start_date: '2027-05-01', term_end_date: '2027-10-31', player_class: 'A2' };
  const selection = selectRacerDisplay({
    official: future, officialMeta: { ...META, term_key: '2028_FIRST', term_start_date: '2027-05-01', term_end_date: '2027-10-31' },
    savedTerm: SAVED_2026_SECOND, dataset: {available: true}, today: TODAY,
  });
  assert.equal(selection.chosen.term_key, '2028_FIRST');
  assert.equal(selection.period_relation, 'FUTURE');
  assert.match(selection.note, /まだ始まっていません/);
});

test('旧プロフィールの2連対率を複勝率へ流用しない', () => {
  const candidate = profileCandidate(legacyPick());
  assert.equal(candidate.values.win_rate, 7.6);
  assert.equal(candidate.values.fukusho_rate, null);
  assert.equal(officialTermCandidate(OFFICIAL_4166, META).values.fukusho_rate, 55.9);
  assert.equal(birthDateOf({ birth_era: 'H', birth_date: '010101' }), '1989-01-01');
  assert.equal(birthDateOf({ birth_era: 'S', birth_date: '' }), null);
});

test('取得済みスナップショットはキャッシュを再利用し、ページを読み直さない', async () => {
  const records = [
    { ...OFFICIAL_4166, course_stats: {} },
    { ...OFFICIAL_4166, registration_number: '4167', racer_name: '別　の　選　手', player_class: 'B1', course_stats: {} },
  ];
  const datasetKey = `2027_FIRST:${'f'.repeat(64)}`;
  const counts = { RacerStatsPage: 0 };
  const store = {
    RacerStatsSync: [{ id: '1', state_key: 'official_latest', status: 'ready', active_dataset_key: datasetKey, created_date: '2026-11-23T00:00:00Z' }],
    RacerStatsDataset: [{
      id: '2', dataset_key: datasetKey, status: 'ready', term_key: '2027_FIRST',
      term_start_date: '2026-05-01', term_end_date: '2026-10-31', source_file: 'fan2610.lzh',
      activated_at: '2026-11-23T21:21:17.266Z', record_count: records.length, page_count: 1,
      records_hash: await racerDataHash(records), created_date: '2026-11-23T00:00:00Z',
    }],
    RacerStatsPage: [{
      id: '3', dataset_key: datasetKey, page_index: 0, record_count: records.length,
      records, content_hash: await racerDataHash(records), created_date: '2026-11-23T00:00:00Z',
    }],
  };
  const entities = new Proxy({}, {
    get(_, name) {
      return {
        filter: async (query) => {
          if (name === 'RacerStatsPage') counts.RacerStatsPage += 1;
          return { items: copy((store[name] || []).filter((row) => Object.entries(query).every(([key, value]) => row[key] === value))), has_more: false, next_cursor: null };
        },
      };
    },
  });
  const first = await loadLatestRacerDataset(entities);
  assert.equal(first.records.length, 2);
  assert.equal(first.metadata.term_key, '2027_FIRST');
  const pageReads = counts.RacerStatsPage;
  const second = await loadLatestRacerDataset(entities);
  assert.equal(second.records.length, 2);
  assert.equal(counts.RacerStatsPage, pageReads);
});

test('公式スナップショットにしか行が無い選手も検索候補に入る(空白を除いた氏名の部分一致)', () => {
  const records = [
    { registration_number: '4166', racer_name: '吉　田　　拡　郎' },
    { registration_number: '5100', racer_name: '新　井　　太　郎' },
  ];
  // 登録番号は完全一致
  assert.deepEqual(matchSnapshotRegs(records, '5100'), ['5100']);
  // 氏名は空白を除いた部分一致(全角スペース入りの保存名でも当たる)
  assert.deepEqual(matchSnapshotRegs(records, '新井太郎'), ['5100']);
  assert.deepEqual(matchSnapshotRegs(records, '新井'), ['5100']);
  assert.deepEqual(matchSnapshotRegs(records, '416'), []);
  assert.deepEqual(matchSnapshotRegs(records, '存在しない'), []);
  assert.deepEqual(matchSnapshotRegs(records, '   '), []);
});

test('取込・有効化日時はJSTとUTCを区別し、公式適用開始日は未確認として返す', () => {
  assert.deepEqual(activationDates('2026-11-23T21:21:17.266000Z'), { utc: '2026-11-23', jst: '2026-11-24', same_day: false });
  assert.deepEqual(activationDates('2026-11-23T05:00:00Z'), { utc: '2026-11-23', jst: '2026-11-23', same_day: true });
  assert.equal(activationDates(null), null);
  const profile = displayProfileOf(selectRacerDisplay({
    official: OFFICIAL_4166, officialMeta: META, dataset: { available: true }, today: TODAY,
  }), '4166');
  assert.equal(profile.official_applied_at, null);
  assert.match(profile.note, /公式の級別適用開始日は未確認/);
  // 期別の「適用日」として activated_at を出さない
  assert.equal('applied_at' in profile, false);
});

test('同じ日の出走表で級別が食い違うときは現行級別を未確認として返す', () => {
  const selection = selectRacerDisplay({
    official: OFFICIAL_4166, officialMeta: META, dataset: { available: true }, today: TODAY,
    currentClass: { value: null, conflict: true, basis: '公式出走表 24場12R', date: TODAY, is_today: true },
  });
  assert.equal(selection.current_class, null);
  assert.equal(selection.current_class_conflict, true);
  assert.equal(selection.class_scope, 'LATEST_TERM');
  assert.match(selection.note, /同じ日の公式出走表で値が一致しないため未確認/);
});

test('直近の出走表は当日と区別して注記する', () => {
  const selection = selectRacerDisplay({
    official: OFFICIAL_4166, officialMeta: META, dataset: { available: true }, today: TODAY,
    currentClass: { value: 'A1', basis: '公式出走表 24場12R', date: '2026-12-14', is_today: false },
  });
  assert.equal(selection.current_class.is_today, false);
  assert.match(selection.note, /2026-12-14・当日ではありません/);
});