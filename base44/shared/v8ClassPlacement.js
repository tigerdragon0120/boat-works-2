// Six-boat relative placement plus the LEARNED grade correction that feeds the
// scenario scores.
//
// Grade is a learned feature. Its adjustment is the observed top-3 rate of that
// grade at this venue, shrunk to the national grade rate and then to neutral, so
// a thin venue sample cannot invent a bonus. There is no fixed A1 bonus and no
// grade-based exclusion: every boat stays in the evaluation.
//
// Evidence hierarchy: national -> venue -> venue x conditions -> the six boats'
// relative placement. The racer -> venue prior is already applied inside
// v8RacerParameters (K=5); this module only falls back to the venue, then the
// national reference, and never re-shrinks an adjusted value.
//
// A national WIN-RATE POINT is not a first-place rate and is never used as one:
// `national_win_rate` stays in its own unit (`win_rate_point`) and the course
// first-place reference answers UNAVAILABLE when no course rate exists.
export const PLACEMENT_REVISION = 'V8_CLASS_PLACEMENT_2';
export const PLACEMENT_PROFILE_REVISION = 'V8_PLACEMENT_PROFILE_1';
export const GRADE_PRIOR = 40;
export const GRADE_EDGE_SCALE = .25;
export const GRADE_EDGE_CAP = 4;
export const MIN_PROFILE_SAMPLES = 20;
const CLASS_ORDER = { A1: 4, A2: 3, B1: 2, B2: 1 };
const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => finite(value) ? Math.round(value * 1000) / 1000 : null;
const rate = value => finite(value) && value >= 0 && value <= 100 ? value : null;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const time = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const ms = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : value + 'Z');
  return Number.isFinite(ms) ? ms : null;
};
const courseOf = (boat, stage, complete) => (stage === 'FINAL' && complete ? boat.observed_course : boat.expected_course) ?? null;
const gradeKey = value => {
  const text = String(value ?? '').trim().toUpperCase();
  return Object.hasOwn(CLASS_ORDER, text) ? text : null;
};
const weighted = pairs => {
  const present = pairs.filter(([value]) => finite(value));
  if (!present.length) return null;
  return present.reduce((sum, [value, weight]) => sum + value * weight, 0)
    / present.reduce((sum, [, weight]) => sum + weight, 0);
};
const shrunk = (hits, n, prior) => finite(prior) && n + GRADE_PRIOR > 0
  ? round((hits + GRADE_PRIOR * prior / 100) / (n + GRADE_PRIOR) * 100) : null;

/**
 * Empirical grade / venue profile built only from finished races that were
 * already available before `asOf`. Venue rates are shrunk to the venue's own
 * overall rate, which is itself shrunk to the national rate.
 */
export function buildPlacementProfile({ rows = [], asOf = null, minSamples = MIN_PROFILE_SAMPLES } = {}) {
  const cutoff = time(asOf);
  const cells = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || row.coverage?.has_result !== true) continue;
    const finished = time(row.snapshot?.result_finished_at) ?? time(row.snapshot?.available_at);
    // Only results that existed strictly before the prediction time.
    if (finished == null || cutoff == null || finished >= cutoff) continue;
    const venue = String(row.venue_code ?? '').padStart(2, '0');
    for (const boat of Array.isArray(row.boats) ? row.boats : []) {
      const grade = gradeKey(boat?.grade);
      const finish = Number(boat?.finish);
      if (!grade || !Number.isInteger(finish) || finish < 1 || finish > 6) continue;
      cells.push({ grade, venue, top3: finish <= 3 ? 1 : 0 });
    }
  }
  const overall = cells.length ? cells.filter(cell => cell.top3).length / cells.length * 100 : null;
  if (!cells.length) {
    return { revision: PLACEMENT_PROFILE_REVISION, status: 'UNAVAILABLE', as_of: asOf,
      min_samples: minSamples, sample_size: 0, national_top3_rate: null, grades: {}, venues: {},
      reasons: ['NO_FINISHED_RACES_BEFORE_AS_OF'] };
  }
  const gradeRows = {}, venueRows = {};
  for (const cell of cells) {
    const g = gradeRows[cell.grade] || (gradeRows[cell.grade] = { n: 0, hits: 0 });
    g.n += 1; g.hits += cell.top3;
    const v = venueRows[cell.venue] || (venueRows[cell.venue] = { n: 0, hits: 0, grades: {} });
    v.n += 1; v.hits += cell.top3;
    const vg = v.grades[cell.grade] || (v.grades[cell.grade] = { n: 0, hits: 0 });
    vg.n += 1; vg.hits += cell.top3;
  }
  const grades = Object.fromEntries(Object.entries(gradeRows).map(([key, value]) => [key,
    { sample_size: value.n, top3_rate: shrunk(value.hits, value.n, overall) }]));
  const venues = {};
  for (const [code, value] of Object.entries(venueRows)) {
    const venueRate = value.n ? value.hits / value.n * 100 : null;
    venues[code] = {
      sample_size: value.n, top3_rate: finite(venueRate) ? round(venueRate) : null,
      grades: Object.fromEntries(Object.entries(value.grades).map(([key, cell]) => [key,
        { sample_size: cell.n, top3_rate: shrunk(cell.hits, cell.n, venueRate ?? overall) }])),
    };
  }
  const usable = cells.length >= minSamples;
  return {
    revision: PLACEMENT_PROFILE_REVISION,
    status: usable ? 'READY' : 'INSUFFICIENT_SAMPLE',
    as_of: asOf, min_samples: minSamples, sample_size: cells.length,
    national_top3_rate: round(overall), grades, venues,
    reasons: usable ? [] : ['SAMPLE_BELOW_MINIMUM'],
    note: '級別は実績から学習した補正として使用。一律の加点・除外は行いません。',
  };
}

/** A saved profile is reusable only when it existed before the prediction time. */
export function validatePlacementProfile(profile, { asOf = null } = {}) {
  const reasons = [];
  if (!profile || typeof profile !== 'object') reasons.push('PROFILE_MISSING');
  else {
    if (profile.revision !== PLACEMENT_PROFILE_REVISION) reasons.push('PROFILE_REVISION_MISMATCH');
    if (profile.status !== 'READY') reasons.push('PROFILE_NOT_READY');
    if (!finite(profile.national_top3_rate)) reasons.push('PROFILE_NATIONAL_RATE_MISSING');
    const available = time(profile.available_at ?? profile.as_of);
    const now = time(asOf);
    if (available == null) reasons.push('PROFILE_AVAILABLE_AT_UNKNOWN');
    else if (now != null && available > now) reasons.push('PROFILE_FROM_FUTURE');
  }
  return { ok: reasons.length === 0, reasons };
}

/**
 * Grade edge in score points: how far this grade's observed top-3 rate sits above
 * or below the field's own rate, at this venue when its sample suffices, else
 * nationally, else neutral.
 */
export function placementGradeAdjustment({ profile = null, grade = null, venueCode = null, asOf = null } = {}) {
  const key = gradeKey(grade);
  const neutral = { points: 0, basis: 'NEUTRAL', grade: key, sample_size: 0, observed_rate: null, reference_rate: null };
  if (!key) return { ...neutral, basis: 'GRADE_UNKNOWN' };
  // A profile finalised after the forecast time is not evidence for it.
  const validation = validatePlacementProfile(profile, { asOf: asOf ?? profile?.available_at ?? profile?.as_of ?? null });
  if (!validation.ok) return { ...neutral, basis: 'PROFILE_UNAVAILABLE', reasons: validation.reasons };
  const reference = rate(profile.national_top3_rate);
  const venue = profile.venues?.[String(venueCode ?? '').padStart(2, '0')]?.grades?.[key];
  const national = profile.grades?.[key];
  const cell = finite(venue?.sample_size) && venue.sample_size >= Number(profile.min_samples ?? MIN_PROFILE_SAMPLES)
    ? { ...venue, basis: 'VENUE_GRADE' } : national ? { ...national, basis: 'NATIONAL_GRADE' } : null;
  const observed = rate(cell?.top3_rate);
  if (observed == null || reference == null) return { ...neutral, basis: 'GRADE_SAMPLE_INSUFFICIENT', grade: key };
  return {
    points: round(clamp((observed - reference) * GRADE_EDGE_SCALE, -GRADE_EDGE_CAP, GRADE_EDGE_CAP)),
    basis: cell.basis, grade: key, sample_size: Number(cell.sample_size || 0),
    observed_rate: observed, reference_rate: reference,
  };
}

/**
 * Course-specific first-place reference for one boat, from evidence that already
 * exists on the boat record. `basis` states which level answered, so a thin
 * racer record is visible instead of silently filled.
 */
export function courseFirstReference({ boat, course, venueProfile }) {
  const parameters = boat?.racer_parameters || {};
  const venueCourse = rate(venueProfile?.courses?.[String(course)]?.first_rate);
  // An official course first-place rate may exist on the boat; a national win
  // rate may not be substituted for it.
  const nationalCourse = rate(boat?.course_win_percent);
  const adjusted = rate(parameters.adjusted?.first_rate);
  const prior = rate(parameters.prior?.first_rate);
  const base = { venue_course: venueCourse, national_course: nationalCourse,
    win_rate_point: finite(boat?.national_win_rate) ? round(boat.national_win_rate) : null };
  const sample = Number(parameters.sample_size || 0);
  if (adjusted !== null) return { ...base, value: adjusted, basis: 'RACER_COURSE', sample_size: sample };
  if (prior !== null) return { ...base, value: prior, basis: 'RACER_PRIOR', sample_size: sample };
  if (venueCourse !== null) return { ...base, value: venueCourse, basis: 'VENUE_COURSE', sample_size: 0 };
  if (nationalCourse !== null) return { ...base, value: nationalCourse, basis: 'NATIONAL_COURSE', sample_size: 0 };
  return { ...base, value: null, basis: 'UNAVAILABLE', sample_size: 0 };
}

/**
 * Six-boat relative placement. `strength` is a display comparison; only the
 * learned `grade_adjustment` is applied to the scenario scores, exactly once.
 */
export function buildClassPlacement({ boats = [], stage, exhibitionComplete = false, venueProfile = null, weatherEvidence = null, profile = null, asOf = null } = {}) {
  const active = (Array.isArray(boats) ? boats : []).filter(boat => boat && boat.active !== false && Number.isInteger(boat.boat_number));
  const rows = active.map(boat => {
    const course = courseOf(boat, stage, exhibitionComplete);
    const reference = courseFirstReference({ boat, course, venueProfile });
    const parameters = boat.racer_parameters || {};
    const top2 = rate(parameters.adjusted?.top2_rate) ?? rate(parameters.prior?.top2_rate) ?? rate(boat.national_2rate);
    const top3 = rate(parameters.adjusted?.top3_rate) ?? rate(parameters.prior?.top3_rate);
    const startScore = finite(boat.start_parameter_score) ? boat.start_parameter_score
      : finite(boat.avg_st) ? clamp((.3 - boat.avg_st) / .3 * 100, 0, 100) : null;
    const grade = placementGradeAdjustment({ profile, grade: boat.player_class,
      venueCode: boat.venue_code ?? venueProfile?.venue_code, asOf });
    const strength = weighted([[reference.value, .45], [top2, .3], [startScore, .2],
      [finite(grade.points) ? 50 + grade.points : null, .05]]);
    return {
      boat_number: boat.boat_number, registration_number: boat.registration_number || null,
      course, grade: boat.player_class || null,
      grade_rank: CLASS_ORDER[gradeKey(boat.player_class)] ?? null,
      grade_adjustment: grade.points, grade_adjustment_basis: grade.basis,
      grade_sample_size: grade.sample_size || 0, grade_observed_rate: grade.observed_rate,
      grade_reference_rate: grade.reference_rate,
      course_first_rate: round(reference.value), course_first_basis: reference.basis,
      course_sample_size: reference.sample_size,
      venue_course_first_rate: rate(reference.venue_course),
      national_course_first_rate: rate(reference.national_course),
      win_rate_point: reference.win_rate_point,
      top2_rate: round(top2), top3_rate: round(top3), start_score: round(startScore),
      strength: round(strength),
      score_reference: finite(boat.score) ? round(boat.score) : null,
      missing: [reference.value === null ? 'COURSE_FIRST' : null, top2 === null ? 'TOP2' : null,
        startScore === null ? 'START_SCORE' : null, grade.basis === 'PROFILE_UNAVAILABLE' ? 'GRADE_PROFILE' : null].filter(Boolean),
    };
  });
  const profileStatus = profile
    ? validatePlacementProfile(profile, { asOf: asOf ?? profile.available_at ?? profile.as_of ?? null })
    : { ok: false, reasons: ['PROFILE_NOT_PROVIDED'] };
  if (!rows.length) {
    return { revision: PLACEMENT_REVISION, status: 'UNAVAILABLE', boats: [], head: [], relative: null, environment: null,
      grade_used_for_scoring: false, profile: { status: profile?.status || 'UNAVAILABLE', reasons: profileStatus.reasons },
      note: '配置を評価できる艇がありません' };
  }
  const ranked = [...rows].filter(row => finite(row.strength)).sort((a, b) => b.strength - a.strength || a.boat_number - b.boat_number);
  const top = ranked[0] || null;
  for (const row of rows) {
    row.order = ranked.findIndex(item => item.boat_number === row.boat_number) + 1 || null;
    row.gap_to_head = finite(row.strength) && finite(top?.strength) ? round(row.strength - top.strength) : null;
    row.gap_to_second = finite(row.strength) && finite(ranked[1]?.strength) ? round(row.strength - ranked[1].strength) : null;
  }
  // The comparison uses the ACTUAL courses: the boat attacking from course 3 (or,
  // when nobody takes course 3, the strongest boat) against the boats that start
  // inside its course. Boat number and course are never interchanged.
  const attacker = rows.find(row => row.course === 3) || ranked[0] || null;
  const inside = attacker ? rows.filter(row => finite(row.course) && row.course < attacker.course && finite(row.strength)) : [];
  const relative = attacker && finite(attacker.strength) ? {
    attacker_boat: attacker.boat_number, attacker_course: attacker.course,
    inside_boats: inside.map(row => row.boat_number).sort((a, b) => a - b),
    inside_courses: inside.map(row => row.course).sort((a, b) => a - b),
    inside_pair_max: inside.length ? round(Math.max(...inside.map(row => row.strength))) : null,
    attacker_strength: round(attacker.strength),
    attacker_edge_over_inside: inside.length ? round(attacker.strength - Math.max(...inside.map(row => row.strength))) : null,
    basis: 'ACTUAL_COURSE_COMPARISON_NOT_ADDED_TO_SCORE',
  } : null;
  const environment = weatherEvidence ? {
    status: weatherEvidence.status || null, applied: weatherEvidence.applied === true,
    sample_size: Number(weatherEvidence.sample_size || 0) || null,
    matched_conditions: weatherEvidence.conditions || null,
    note: weatherEvidence.applied === true ? '場×環境の実績は展開評価に反映済み（ここでは再加算しない）'
      : weatherEvidence.status ? `環境補正は中立（理由: ${weatherEvidence.status}）`
        : '環境補正は中立（同条件の実績を確認できず）',
  } : null;
  return {
    revision: PLACEMENT_REVISION, status: ranked.length === rows.length ? 'READY' : 'PARTIAL',
    boats: rows, head: ranked.slice(0, 3).map(row => ({ boat_number: row.boat_number, strength: row.strength, course: row.course, grade: row.grade, grade_adjustment: row.grade_adjustment })),
    relative, environment,
    grade_used_for_scoring: rows.some(row => finite(row.grade_adjustment) && row.grade_adjustment !== 0),
    grade_role: 'LEARNED_FEATURE_SHRUNK_TO_NEUTRAL',
    profile: { revision: profile?.revision || null, status: profile?.status || 'UNAVAILABLE',
      sample_size: Number(profile?.sample_size || 0) || null, as_of: profile?.as_of || null,
      valid: profileStatus.ok, reasons: profileStatus.reasons },
    note: '級別は実績から学習した補正。一律の加点・除外は行わず、強度は表示用で展開スコアへは二重加算しません。',
  };
}