// Relative strength placement across the six boats, and the environment that was
// actually available before the deadline. Descriptive evidence only: the head
// score, the scenario ranking and the BUY decision are never changed here.
//
// The hierarchy is national -> venue -> venue x conditions -> the six boats'
// relative placement. The racer -> venue prior is already applied once inside
// v8RacerParameters (K=5); this module only falls back to the venue, then the
// national reference, when a racer's own course record is missing. It never
// re-shrinks an adjusted value and never adds a fixed grade bonus.
export const PLACEMENT_REVISION = 'V8_CLASS_PLACEMENT_1';
const CLASS_ORDER = { A1: 4, A2: 3, B1: 2, B2: 1 };
const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = value => finite(value) ? Math.round(value * 1000) / 1000 : null;
const rate = value => finite(value) && value >= 0 && value <= 100 ? value : null;
const courseOf = (boat, stage, complete) => (stage === 'FINAL' && complete ? boat.observed_course : boat.expected_course) ?? null;
const weighted = pairs => {
  const present = pairs.filter(([value]) => finite(value));
  if (!present.length) return null;
  return present.reduce((sum, [value, weight]) => sum + value * weight, 0)
    / present.reduce((sum, [, weight]) => sum + weight, 0);
};

/**
 * Course-specific first-place reference for one boat, taken from evidence that
 * already exists on the boat record. `basis` states which level answered, so a
 * thin racer record is visible instead of silently filled.
 */
export function courseFirstReference({ boat, course, venueProfile }) {
  const parameters = boat?.racer_parameters || {};
  const venueCourse = rate(venueProfile?.courses?.[String(course)]?.first_rate);
  const national = finite(boat?.national_win_rate) ? round(boat.national_win_rate * 10) : null;
  const adjusted = rate(parameters.adjusted?.first_rate);
  const prior = rate(parameters.prior?.first_rate);
  const sample = Number(parameters.sample_size || 0);
  if (adjusted !== null) return { value: adjusted, basis: 'RACER_COURSE', sample_size: sample, venue_course: venueCourse, national };
  if (prior !== null) return { value: prior, basis: 'RACER_PRIOR', sample_size: sample, venue_course: venueCourse, national };
  if (venueCourse !== null) return { value: venueCourse, basis: 'VENUE_COURSE', sample_size: 0, venue_course: venueCourse, national };
  if (national !== null) return { value: national, basis: 'NATIONAL', sample_size: 0, venue_course: venueCourse, national };
  return { value: null, basis: 'UNAVAILABLE', sample_size: 0, venue_course: venueCourse, national };
}

/**
 * Six-boat relative placement. Strength mixes the course first-place reference,
 * the 2nd/3rd-place role figures and the start score that the engine already
 * computed. The grade at race time is carried as context only.
 */
export function buildClassPlacement({ boats = [], stage, exhibitionComplete = false, venueProfile = null, weatherEvidence = null } = {}) {
  const active = (Array.isArray(boats) ? boats : []).filter(boat => boat && boat.active !== false && Number.isInteger(boat.boat_number));
  const rows = active.map(boat => {
    const course = courseOf(boat, stage, exhibitionComplete);
    const reference = courseFirstReference({ boat, course, venueProfile });
    const parameters = boat.racer_parameters || {};
    const top2 = rate(parameters.adjusted?.top2_rate) ?? rate(parameters.prior?.top2_rate) ?? rate(boat.national_2rate);
    const top3 = rate(parameters.adjusted?.top3_rate) ?? rate(parameters.prior?.top3_rate);
    const startScore = finite(boat.start_parameter_score) ? boat.start_parameter_score
      : finite(boat.avg_st) ? Math.max(0, Math.min(100, (.3 - boat.avg_st) / .3 * 100)) : null;
    const strength = weighted([[reference.value, .5], [top2, .3], [startScore, .2]]);
    return {
      boat_number: boat.boat_number, registration_number: boat.registration_number || null,
      course, grade: boat.player_class || null,
      grade_rank: CLASS_ORDER[String(boat.player_class || '').trim()] ?? null,
      course_first_rate: round(reference.value), course_first_basis: reference.basis,
      course_sample_size: reference.sample_size,
      venue_course_first_rate: rate(reference.venue_course), national_reference: rate(reference.national),
      top2_rate: round(top2), top3_rate: round(top3), start_score: round(startScore),
      strength: round(strength),
      score_reference: finite(boat.score) ? round(boat.score) : null,
      missing: [reference.value === null ? 'COURSE_FIRST' : null, top2 === null ? 'TOP2' : null, startScore === null ? 'START_SCORE' : null].filter(Boolean),
    };
  });
  if (!rows.length) return { revision: PLACEMENT_REVISION, status: 'UNAVAILABLE', boats: [], head: [], environment: null, note: '配置を評価できる艇がありません' };
  const ranked = [...rows].filter(row => finite(row.strength)).sort((a, b) => b.strength - a.strength || a.boat_number - b.boat_number);
  const top = ranked[0] || null;
  for (const row of rows) {
    row.order = ranked.findIndex(item => item.boat_number === row.boat_number) + 1 || null;
    row.gap_to_head = finite(row.strength) && finite(top?.strength) ? round(row.strength - top.strength) : null;
    row.gap_to_second = finite(row.strength) && finite(ranked[1]?.strength) ? round(row.strength - ranked[1].strength) : null;
  }
  // The comparison the user asked about: is the third boat actually stronger
  // than the inside pair, and by how much on the same scale.
  const byNumber = new Map(rows.map(row => [row.boat_number, row]));
  const inside = [byNumber.get(1), byNumber.get(2)].filter(row => finite(row?.strength));
  const third = byNumber.get(3);
  const relative = inside.length && finite(third?.strength) ? {
    inside_pair_max: round(Math.max(...inside.map(row => row.strength))),
    third_boat: round(third.strength),
    third_edge_over_inside: round(third.strength - Math.max(...inside.map(row => row.strength))),
    basis: 'STRENGTH_DIFFERENCE_NOT_ADDED_TO_SCORE',
  } : null;
  const environment = weatherEvidence ? {
    status: weatherEvidence.status || null, applied: weatherEvidence.applied === true,
    sample_size: Number(weatherEvidence.sample_size || 0) || null,
    matched_conditions: weatherEvidence.conditions || null,
    note: weatherEvidence.applied === true ? '場×環境の実績は展開評価に反映済み（ここでは再加算しない）'
      : '同条件の実績が不足しているため環境補正は中立',
  } : null;
  return {
    revision: PLACEMENT_REVISION, status: ranked.length === rows.length ? 'READY' : 'PARTIAL',
    boats: rows, head: ranked.slice(0, 3).map(row => ({ boat_number: row.boat_number, strength: row.strength, course: row.course, grade: row.grade })),
    relative, environment,
    grade_used_for_scoring: false, grade_role: 'CONTEXT_ONLY',
    note: '級別は参考表示のみ。加点・除外の条件には使用しません。',
  };
}