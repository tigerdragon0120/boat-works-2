// 選手研究室の「表示用プロフィール」を選ぶ純粋関数。
// 守る規則(全選手共通):
//  - 出典と観測日が確認できる現行公式プロフィールを最優先
//  - 次に公式の最新期別スナップショット(RacerStatsPage) → 保存済み期別成績(RacerTermStats)
//    → 対象期を特定できた旧プロフィール。期の記録が無い旧プロフィールは現在値として扱わない
//  - 期別の級別を「現在の級別」と断定しない。現行の根拠(当日・直近の公式出走表)があるときだけ
//    current_class を別項目として返す
//  - 原表の定義を維持する。複勝率を2連対率へ変換しない
//  - 取得できていない・読めていない場合は、古い値を現在と偽らずに理由を返す
import { termOrderOf } from './racerProfileSelect.js';

export const RACER_DISPLAY_REVISION = 'RACER_DISPLAY_1';
// 選手プロフィール応答の契約revision。フロントはこの値が一致しない応答を
// 現行プロフィールとして表示しない(旧配備・旧キャッシュの応答を検出するため)。
export const RACER_PROFILE_CONTRACT = 'RACER_PROFILE_V3';

const numOrNull = (value) => {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

// アプリへの取込・有効化日時は「公式の級別適用開始日」ではない。
// JSTとUTCで日付が変わるため、両方を返して画面で区別できるようにする。
export function activationDates(value) {
  if (!value) return null;
  const iso = String(value).trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
  const zoned = /[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`;
  const ms = Date.parse(zoned);
  if (!Number.isFinite(ms)) return null;
  const utc = new Date(ms).toISOString().slice(0, 10);
  const jst = new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10);
  return { utc, jst, same_day: utc === jst };
}

/** 取得済みスナップショットから検索一致の登録番号を返す。新しい取得は行わない。 */
export function matchSnapshotRegs(records, query) {
  const q = String(query ?? '').trim();
  if (!q) return [];
  const compact = (value) => String(value ?? '').replace(/[\s\u3000]/g, '');
  const isNumber = /^\d{3,5}$/.test(q);
  const needle = compact(q);
  return (records || []).filter((record) => {
    const reg = String(record?.registration_number ?? '');
    if (!reg) return false;
    return isNumber ? reg === q : needle.length > 0 && compact(record?.racer_name).includes(needle);
  }).map((record) => String(record.registration_number));
}

// 同じ期の候補が複数あるときの採用順(小さいほど優先)。
const SOURCE_RANK = { OFFICIAL_CURRENT: 0, OFFICIAL_TERM: 1, SAVED_TERM: 2, PROFILE_TERM: 3, PROFILE_UNKNOWN: 4 };

const eraYear = (era, yy) => {
  const year = Number(yy);
  if (!Number.isFinite(year)) return null;
  if (String(era).toUpperCase() === 'H') return 1988 + year;
  if (String(era).toUpperCase() === 'S') return 1925 + year;
  return null;
};

/** 公式の生年月日(S57/570418形式)を YYYY-MM-DD にする。推定はしない。 */
export function birthDateOf(record) {
  const digits = String(record?.birth_date ?? '').replace(/\D/g, '');
  if (digits.length !== 6) return null;
  const year = eraYear(record?.birth_era, digits.slice(0, 2));
  const month = Number(digits.slice(2, 4));
  const day = Number(digits.slice(4, 6));
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** 公式スナップショット(RacerStatsPageの1行)から候補を作る。 */
export function officialTermCandidate(record, meta = null) {
  if (!record) return null;
  const termKey = record.term_key || meta?.term_key || null;
  return {
    kind: 'OFFICIAL_TERM',
    term_key: termKey,
    term_order: termOrderOf(termKey),
    period_from: record.term_start_date || meta?.term_start_date || null,
    period_to: record.term_end_date || meta?.term_end_date || null,
    // アプリへの取込・有効化日時。公式の級別適用開始日ではない(未確認)。
    app_activated_at: meta?.activated_at || null,
    observed_at: null,
    applied_at: null,
    source: `公式選手成績（${meta?.source_file || record.source_file || '出典不明'}）`,
    verified: true,
    metric_source: 'official_dataset',
    values: {
      racer_name: record.racer_name || null,
      player_class: record.player_class || null,
      prev_class: record.prev_class || null,
      branch_name: record.branch_name || null,
      age: numOrNull(record.age),
      weight: numOrNull(record.weight),
      height: numOrNull(record.height),
      birth_date: birthDateOf(record),
      win_rate: numOrNull(record.win_rate),
      // 原表の複勝率。2連対率へは変換しない。
      fukusho_rate: numOrNull(record.fukusho_rate),
      avg_st: numOrNull(record.avg_st),
      race_count: numOrNull(record.race_count),
      first_count: numOrNull(record.first_count),
      second_count: numOrNull(record.second_count),
      yusho_count: numOrNull(record.yusho_count),
      yushutsu_count: numOrNull(record.yushutsu_count),
      f_count: numOrNull(record.f_count),
      l_count: numOrNull(record.l_count),
      ability_index: numOrNull(record.current_ability_index),
      training_term: numOrNull(record.training_term),
    },
  };
}

/** 保存済み期別成績(RacerTermStats)から候補を作る。 */
export function savedTermCandidate(term) {
  if (!term) return null;
  const termKey = term.term_key || null;
  return {
    kind: 'SAVED_TERM',
    term_key: termKey,
    term_order: termOrderOf(termKey),
    period_from: term.term_start_date || null,
    period_to: term.term_end_date || null,
    app_activated_at: null,
    observed_at: null,
    applied_at: null,
    source: `期別成績取込（${term.source_file || '既存取込'}）`,
    verified: false,
    metric_source: 'term_stats',
    values: {
      racer_name: term.racer_name || null,
      player_class: term.player_class || null,
      prev_class: null,
      branch_name: term.branch_name || null,
      age: null, weight: null, height: null, birth_date: null,
      win_rate: numOrNull(term.win_rate),
      fukusho_rate: numOrNull(term.fukusho_rate),
      avg_st: numOrNull(term.avg_st),
      race_count: numOrNull(term.race_count),
      first_count: numOrNull(term.first_count),
      second_count: numOrNull(term.second_count),
      yusho_count: numOrNull(term.yusho_count),
      yushutsu_count: null,
      f_count: null, l_count: null,
      ability_index: null, training_term: null,
    },
  };
}

/** 旧プロフィール(selectProfileの結果)から候補を作る。期不明は最下位。 */
export function profileCandidate(pick) {
  const profile = pick?.profile;
  if (!profile) return null;
  const basis = pick?.basis || null;
  const kind = basis?.kind === 'OFFICIAL_CURRENT' ? 'OFFICIAL_CURRENT'
    : basis?.kind === 'TERM' ? 'PROFILE_TERM' : 'PROFILE_UNKNOWN';
  return {
    kind,
    term_key: basis?.term_key || null,
    term_order: basis?.kind === 'TERM' ? basis.order : -1,
    period_from: basis?.period_from || null,
    period_to: basis?.period_to || null,
    app_activated_at: null,
    observed_at: basis?.observed_at || null,
    applied_at: null,
    source: 'RacerProfile(既存プロフィール)',
    verified: false,
    metric_source: 'legacy_profile',
    values: {
      racer_name: profile.racer_name || profile.player_name || null,
      player_class: profile.player_class || profile.grade_class || null,
      prev_class: null,
      branch_name: profile.branch_name || null,
      age: numOrNull(profile.age),
      weight: numOrNull(profile.weight),
      height: null,
      birth_date: profile.birth_date || null,
      win_rate: numOrNull(profile.national_win_rate),
      // 旧プロフィールの2連対率は原表の複勝率と定義が違うため、複勝率へ流用しない。
      fukusho_rate: null,
      avg_st: numOrNull(profile.avg_st),
      race_count: null, first_count: null, second_count: null,
      yusho_count: null, yushutsu_count: null,
      f_count: numOrNull(profile.f_count),
      l_count: numOrNull(profile.l_count),
      ability_index: null, training_term: null,
    },
  };
}

const sameTermConflict = (chosen, candidates) => {
  if (!chosen || chosen.term_order < 0) return false;
  const peers = candidates.filter((c) => c !== chosen && c.term_order === chosen.term_order && c.kind !== 'OFFICIAL_CURRENT');
  if (!peers.length) return false;
  return peers.some((c) => (c.values.player_class || null) !== (chosen.values.player_class || null)
    || (numOrNull(c.values.win_rate) !== numOrNull(chosen.values.win_rate)));
};

/**
 * 表示に使う1件を選ぶ。
 * dataset は {available, error} を受け取り、読めなかった理由を注記に残す。
 */
export function selectRacerDisplay({ official = null, officialMeta = null, savedTerm = null, profilePick = null, currentClass = null, dataset = {}, today = null } = {}) {
  const candidates = [officialTermCandidate(official, officialMeta), savedTermCandidate(savedTerm), profileCandidate(profilePick)].filter(Boolean);
  const currentProfiles = candidates.filter((c) => c.kind === 'OFFICIAL_CURRENT')
    .sort((a, b) => String(b.observed_at || '').localeCompare(String(a.observed_at || '')));
  const dated = candidates.filter((c) => c.kind !== 'OFFICIAL_CURRENT' && c.term_order >= 0)
    .sort((a, b) => b.term_order - a.term_order || SOURCE_RANK[a.kind] - SOURCE_RANK[b.kind]);
  const unknown = candidates.filter((c) => c.kind === 'PROFILE_UNKNOWN');
  const chosen = currentProfiles[0] || dated[0] || unknown[0] || null;

  const latestTermClass = chosen && chosen.term_order >= 0 ? {
    value: chosen.values.player_class || null,
    term_key: chosen.term_key,
    period_from: chosen.period_from,
    period_to: chosen.period_to,
    // アプリ取込・有効化日時(公式の適用開始日ではない)
    app_activated_at: chosen.app_activated_at || null,
    activation: activationDates(chosen.app_activated_at),
    observed_at: chosen.observed_at || null,
    official_applied_at: null,
    source: chosen.source,
    kind: chosen.kind,
    verified: chosen.verified === true,
  } : null;
  const currentView = currentClass?.value ? {
    value: currentClass.value,
    basis: currentClass.basis || null,
    date: currentClass.date || null,
    is_today: currentClass.is_today === true,
  } : null;
  const classConflict = !!(latestTermClass?.value && currentView?.value && latestTermClass.value !== currentView.value);
  const classScope = currentView ? 'CURRENT' : latestTermClass ? 'LATEST_TERM' : 'UNKNOWN';

  const day = today ? String(today).slice(0, 10) : null;
  const periodRelation = !latestTermClass || !day ? null
    : latestTermClass.period_to && String(latestTermClass.period_to) < day ? 'OBSERVED_PAST'
    : latestTermClass.period_from && String(latestTermClass.period_from) > day ? 'FUTURE'
    : 'IN_PROGRESS';

  const available = dataset?.available === true;
  const notes = [];
  if (chosen?.kind === 'OFFICIAL_CURRENT') {
    notes.push(`公式の現行プロフィールを表示しています${chosen.observed_at ? `（観測 ${String(chosen.observed_at).slice(0, 10)}）` : ''}。`);
  }
  if (latestTermClass) {
    const observed = latestTermClass.period_from || latestTermClass.period_to
      ? `観測期間 ${latestTermClass.period_from || '不明'}〜${latestTermClass.period_to || '不明'}` : '観測期間 不明';
    notes.push(`${latestTermClass.term_key}の期別値です（${observed}）。期別の級別であり、現在の級別とは断定できません。`);
    const activation = latestTermClass.activation;
    notes.push(activation
      ? `アプリへの取込・有効化は${activation.jst}（JST）／${activation.utc}（UTC）です。公式の級別適用開始日は未確認です。`
      : '公式の級別適用開始日は未確認です。');
    if (periodRelation === 'OBSERVED_PAST') notes.push('観測期間は終了しています。');
    if (periodRelation === 'FUTURE') notes.push('観測期間はまだ始まっていません。');
  }
  if (currentView) {
    const day = currentView.date ? ` ${currentView.date}${currentView.is_today ? '・当日' : '・当日ではありません'}` : '';
    notes.push(`現行の級別は${currentView.value}です（${currentView.basis || '出典不明'}${day}）。`);
  }
  if (currentClass?.conflict) {
    notes.push(`現行の級別は同じ日の公式出走表で値が一致しないため未確認です（${currentClass.basis || '出典不明'}${currentClass.date ? ` ${currentClass.date}` : ''}）。`);
  }
  if (classConflict) {
    notes.push('現行級別と最新期別の級別が異なります。どちらも書き換えず、別項目として表示しています。');
  }
  if (!chosen) {
    notes.push('この選手の表示に使えるプロフィール・期別データがありません。');
  } else if (chosen.kind === 'PROFILE_UNKNOWN') {
    notes.push('対象期を特定できる根拠がないため、この値は現在の値として扱いません。');
  }
  if (!available) {
    notes.push(dataset?.error
      ? `公式の最新スナップショットを読み取れませんでした（${dataset.error}）。保存済みデータを表示しており、現在の値としては扱いません。`
      : '公式の最新スナップショットが未取得のため、保存済みデータを表示しています。現在の値としては扱いません。');
  } else if (!official && chosen && chosen.kind !== 'OFFICIAL_CURRENT') {
    notes.push('公式の最新スナップショットにこの選手の行がないため、保存済みデータを表示しています。');
  }

  const values = chosen?.values || {};
  const metrics = [
    { key: 'win_rate', label: '勝率', value: values.win_rate ?? null, digits: 2 },
    { key: 'fukusho_rate', label: '複勝率', value: values.fukusho_rate ?? null, digits: 1 },
    { key: 'avg_st', label: '平均ST', value: values.avg_st ?? null, digits: 2 },
  ].filter((row) => row.value != null);

  return {
    chosen,
    class_scope: classScope,
    latest_term_class: latestTermClass,
    current_class: currentView,
    current_class_conflict: currentClass?.conflict === true,
    class_conflict: classConflict,
    conflict: sameTermConflict(chosen, candidates),
    period_relation: periodRelation,
    dataset_available: available,
    dataset_error: dataset?.error || null,
    metrics,
    note: notes.join(' '),
    candidate_kinds: candidates.map((c) => c.kind),
  };
}

/** API・画面で共通に使う平坦な形へ変換する。 */
export function displayProfileOf(selection, registrationNumber) {
  const chosen = selection?.chosen;
  if (!chosen) return null;
  const v = chosen.values || {};
  return {
    registration_number: registrationNumber,
    racer_name: v.racer_name || null,
    player_class: v.player_class || null,
    prev_class: v.prev_class || null,
    branch_name: v.branch_name || null,
    age: v.age ?? null, weight: v.weight ?? null, height: v.height ?? null, birth_date: v.birth_date || null,
    win_rate: v.win_rate ?? null,
    fukusho_rate: v.fukusho_rate ?? null,
    avg_st: v.avg_st ?? null,
    race_count: v.race_count ?? null, first_count: v.first_count ?? null, second_count: v.second_count ?? null,
    yusho_count: v.yusho_count ?? null, yushutsu_count: v.yushutsu_count ?? null,
    f_count: v.f_count ?? null, l_count: v.l_count ?? null,
    ability_index: v.ability_index ?? null, training_term: v.training_term ?? null,
    // 既存画面との互換。意味は原表の勝率。
    national_win_rate: v.win_rate ?? null,
    source_kind: chosen.kind,
    metric_source: chosen.metric_source,
    source: chosen.source,
    verified: chosen.verified === true,
    // アプリ取込・有効化日時。公式の級別適用開始日は未確認のため推定値は返さない。
    app_activated_at: chosen.app_activated_at || null,
    app_activated_dates: activationDates(chosen.app_activated_at),
    observed_at: chosen.observed_at || null,
    official_applied_at: null,
    official_applied_known: false,
    term_key: chosen.term_key || null,
    period_from: chosen.period_from || null,
    period_to: chosen.period_to || null,
    class_scope: selection.class_scope,
    latest_term_class: selection.latest_term_class,
    current_class: selection.current_class,
    current_class_conflict: selection.current_class_conflict,
    class_conflict: selection.class_conflict,
    conflict: selection.conflict,
    period_relation: selection.period_relation,
    dataset_available: selection.dataset_available,
    dataset_error: selection.dataset_error,
    metrics: selection.metrics,
    note: selection.note,
  };
}