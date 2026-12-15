// 選手プロフィール(RacerProfile)の採用根拠を決める純粋関数。
// 守る規則(全選手共通):
//  - 取込日時(updated_at)は「数値が新しい」根拠にしない。根拠は「どの期の値か」
//  - 公式の現行プロフィール(OFFICIAL_CURRENT) > 期別成績に一致した最新期 > 期不明
//  - 対象期が分からない行は、期が分かる行より新しい採用候補にしない
//  - 同じ期の候補が複数あり内容が違う場合は conflict を立て、黙って混ぜない
//  - 期別成績に一致する期が1つも無ければ推測で埋めず UNKNOWN とする

const numOrNull = (value) => {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const round2 = (value) => {
  const n = numOrNull(value);
  return n == null ? null : Math.round(n * 100) / 100;
};
const klass = (value) => String(value ?? '').trim().toUpperCase();

/** 期キー(2026_SECOND)の順序。未知の期は -1(根拠にしない)。 */
export function termOrderOf(termKey) {
  const m = /^(\d{4})_(FIRST|SECOND)$/.exec(String(termKey ?? '').trim());
  return m ? Number(m[1]) * 2 + (m[2] === 'SECOND' ? 1 : 0) : -1;
}

/**
 * 期間開始日から期の順序を導く。このアプリの期は前期=5/1開始、後期=11/1開始で、
 * 後期は前年11月開始のため期の年は開始年+1になる(例 2025-11-01 → 2026_SECOND)。
 */
export function termOrderFromDate(value) {
  const m = /^(\d{4})-(\d{2})/.exec(String(value ?? ''));
  if (!m) return -1;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month >= 11) return (year + 1) * 2 + 1;
  if (month >= 5) return year * 2;
  return -1;
}

const termKeyOfOrder = (order) => (order < 0 ? null
  : order % 2 === 1 ? `${(order - 1) / 2}_SECOND` : `${order / 2}_FIRST`);

const unknownBasis = (observedAt = null) => ({
  kind: 'UNKNOWN', order: -1, term_key: null, period_from: null, period_to: null,
  matched_by: null, ambiguous: false, observed_at: observedAt,
});

/**
 * 1件のプロフィールが「どの期の値か」を決める。
 * terms は同一選手の期別成績(RacerTermStats)。期の記録が無い既存行は、
 * 勝率・級別・年齢が一致する期を根拠にする(一致しなければ UNKNOWN)。
 */
export function resolveProfileBasis(profile, terms = []) {
  if (!profile) return null;
  const observedAt = profile.observed_at || null;

  // 1) 公式の現行プロフィールとして取り込まれた行(現状は該当なし)
  if (String(profile.profile_basis || '') === 'OFFICIAL_CURRENT') {
    const order = termOrderOf(profile.term_key);
    return {
      kind: 'OFFICIAL_CURRENT', order, term_key: order >= 0 ? String(profile.term_key) : null,
      period_from: profile.term_start_date || null, period_to: profile.term_end_date || null,
      matched_by: 'OFFICIAL_CURRENT', ambiguous: false, observed_at: observedAt,
    };
  }

  // 2) 対象期が明示されている行
  const explicitOrder = termOrderOf(profile.term_key);
  if (explicitOrder >= 0) {
    const hit = (terms || []).find((t) => String(t?.term_key) === String(profile.term_key));
    return {
      kind: 'TERM', order: explicitOrder, term_key: String(profile.term_key),
      period_from: profile.term_start_date || hit?.term_start_date || null,
      period_to: profile.term_end_date || hit?.term_end_date || null,
      matched_by: 'EXPLICIT_TERM_KEY', ambiguous: false, observed_at: observedAt,
    };
  }

  // 3) 対象期間が明示されている行(期キーは期間開始日から導く)
  const derived = termOrderFromDate(profile.term_start_date || profile.data_period_from);
  if (derived >= 0) {
    return {
      kind: 'TERM', order: derived, term_key: termKeyOfOrder(derived),
      period_from: profile.term_start_date || profile.data_period_from || null,
      period_to: profile.term_end_date || profile.data_period_to || null,
      matched_by: 'DERIVED_PERIOD', ambiguous: false, observed_at: observedAt,
    };
  }

  // 4) 期の記録が無い既存行: 期別成績と数値が一致する期を根拠にする
  const rate = round2(profile.national_win_rate);
  const profileClass = klass(profile.player_class || profile.grade_class);
  const age = numOrNull(profile.age);
  if (rate == null || !profileClass) return unknownBasis(observedAt);
  const matches = (terms || []).filter((t) => {
    if (round2(t?.win_rate) !== rate) return false;
    if (klass(t?.player_class) !== profileClass) return false;
    const termAge = numOrNull(t?.age);
    return age == null || termAge == null || termAge === age;
  });
  if (!matches.length) return unknownBasis(observedAt);
  const best = matches.slice().sort((a, b) => termOrderOf(b.term_key) - termOrderOf(a.term_key))[0];
  const order = termOrderOf(best.term_key);
  if (order < 0) return unknownBasis(observedAt);
  return {
    kind: 'TERM', order, term_key: best.term_key,
    period_from: best.term_start_date || null, period_to: best.term_end_date || null,
    matched_by: matches.length > 1 ? 'TERM_MATCH_AMBIGUOUS' : 'TERM_MATCH',
    ambiguous: matches.length > 1, observed_at: observedAt,
  };
}

const signature = (profile) => [
  round2(profile?.national_win_rate), klass(profile?.player_class || profile?.grade_class),
  numOrNull(profile?.age), numOrNull(profile?.weight), klass(profile?.branch_name),
].join('|');
const byUpdated = (a, b) => String(b.profile?.updated_at || '').localeCompare(String(a.profile?.updated_at || ''));
const stampOf = (candidate) => String(candidate?.basis?.observed_at || candidate?.profile?.observed_at || candidate?.profile?.updated_at || '');

/**
 * 同一選手の複数プロフィール行から1件を選ぶ。
 * 公式現行 → 期が新しい → 期不明、の順。期不明は期が分かる行に勝たない。
 */
export function selectProfile(profiles = [], terms = []) {
  const candidates = (profiles || []).filter(Boolean)
    .map((profile) => ({ profile, basis: resolveProfileBasis(profile, terms) }));
  if (!candidates.length) return null;
  const official = candidates.filter((c) => c.basis?.kind === 'OFFICIAL_CURRENT')
    .sort((a, b) => stampOf(b).localeCompare(stampOf(a)));
  const term = candidates.filter((c) => c.basis?.kind === 'TERM')
    .sort((a, b) => b.basis.order - a.basis.order || byUpdated(a, b));
  const unknown = candidates.filter((c) => !c.basis || c.basis.kind === 'UNKNOWN').sort(byUpdated);
  const chosen = official[0] || term[0] || unknown[0];
  const sameTerm = chosen.basis?.kind === 'TERM' ? term.filter((c) => c.basis.order === chosen.basis.order) : [];
  return {
    profile: chosen.profile,
    basis: chosen.basis || unknownBasis(),
    source: chosen.basis?.kind || 'UNKNOWN',
    conflict: sameTerm.length > 1 && new Set(sameTerm.map((c) => signature(c.profile))).size > 1,
    candidate_count: candidates.length,
    same_term_count: sameTerm.length,
  };
}

/**
 * 過去期の取込で最新プロフィールを古くしないための判定。
 * 期が読めない取込(未知期)は根拠にできないので書かない。
 * 期の記録が無い既存プロフィールは「保存済み最新期」を下限として扱う。
 */
export function profileWriteDecision({ incomingTermKey = null, storedTermKey = null, latestSavedTermKey = null } = {}) {
  const incoming = termOrderOf(incomingTermKey);
  if (incoming < 0) return { write: false, reason: 'UNKNOWN_TERM' };
  const stored = termOrderOf(storedTermKey);
  if (stored >= 0) {
    return incoming >= stored
      ? { write: true, reason: 'NOT_OLDER_THAN_PROFILE_TERM' }
      : { write: false, reason: 'OLDER_THAN_PROFILE_TERM' };
  }
  const saved = termOrderOf(latestSavedTermKey);
  if (saved >= 0) {
    return incoming >= saved
      ? { write: true, reason: 'NOT_OLDER_THAN_LATEST_SAVED_TERM' }
      : { write: false, reason: 'OLDER_THAN_LATEST_SAVED_TERM' };
  }
  return { write: false, reason: 'NO_TERM_BASIS' };
}