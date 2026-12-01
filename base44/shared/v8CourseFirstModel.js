// Course-specific first-place evidence and the current/improved scenario
// comparison. Every value here is a comparison index, never a calibrated
// probability or an expected return.
export const COURSE_FIRST_MODEL_REVISION = 'V8_COURSE_FIRST_MODEL_1';
export const RECENT_FORM_WINDOW = 10;
export const RECENT_FORM_PRIOR = 20;
export const METHOD_PRIOR_STRENGTH = 10;
// Weight of the course-specific first-place index inside the boat head score.
// The previous rule used .6/.4 (overall quality / course first rate).
export const COURSE_FIRST_WEIGHT = .55;
export const QUALITY_WEIGHT = .45;
export const METHOD_SHARE_SCALE = 30;
export const METHOD_SHARE_CAP = 12;

const METHODS = {ESCAPE:'逃げ',SASHI:'差し',MAKURI:'まくり',MAKURISASHI:'まくり差し'};
const METHOD_KEYS = Object.keys(METHODS);
const METHOD_BY_TEXT = Object.fromEntries(METHOD_KEYS.map(key => [METHODS[key], key]));
const finite = value => typeof value === 'number' && Number.isFinite(value);
const rate = value => finite(value) && value >= 0 && value <= 100 ? value : null;
const round = value => finite(value) ? Math.round(value * 1000) / 1000 : null;
const clamp = value => Math.max(0, Math.min(100, value));
const time = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const ms = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : value + 'Z');
  return Number.isFinite(ms) ? ms : null;
};

/**
 * The last ten officially finished races: finishing positions, entry courses,
 * and the winning method of the races this racer won. Absences and unknown
 * finishes are not invented.
 */
export function summarizeRecentForm(records, window = RECENT_FORM_WINDOW) {
  const list = (Array.isArray(records) ? records : [])
    .filter(row => Number.isInteger(row?.finish) && row.finish >= 1 && row.finish <= 6)
    .sort((a, b) => (time(b.result_finished_at) ?? 0) - (time(a.result_finished_at) ?? 0))
    .slice(0, window);
  const finishes = [0, 0, 0, 0, 0, 0];
  const entryCourses = [];
  const winningMethods = Object.fromEntries(METHOD_KEYS.map(key => [key, 0]));
  // A winning method only describes the course it was actually achieved from,
  // so the last-ten wins are also kept per entry course and never pooled across
  // courses.
  const winningMethodsByCourse = Object.fromEntries(Array.from({length: 6}, (_, index) =>
    [String(index + 1), Object.fromEntries(METHOD_KEYS.map(key => [key, 0]))]));
  for (const row of list) {
    finishes[row.finish - 1] += 1;
    const course = Number.isInteger(row.actual_course) && row.actual_course >= 1 && row.actual_course <= 6
      ? row.actual_course : null;
    if (course !== null) entryCourses.push(course);
    if (row.finish === 1) {
      const key = METHOD_BY_TEXT[String(row.race_winning_method || '').trim()];
      if (key) {
        winningMethods[key] += 1;
        if (course !== null) winningMethodsByCourse[String(course)][key] += 1;
      }
    }
  }
  const n = list.length;
  const pct = count => n ? round(count / n * 100) : null;
  return {
    sample_size: n, window, basis: n ? 'OFFICIAL_RESULT_HISTORY' : 'UNAVAILABLE',
    finishes, first_count: finishes[0],
    first_rate: pct(finishes[0]), second_rate: pct(finishes[1]), third_rate: pct(finishes[2]),
    top2_rate: pct(finishes[0] + finishes[1]), top3_rate: pct(finishes[0] + finishes[1] + finishes[2]),
    entry_courses: entryCourses, winning_methods: winningMethods,
    winning_methods_by_course: winningMethodsByCourse,
    winning_method_sample: Object.values(winningMethods).reduce((sum, value) => sum + value, 0),
  };
}

/**
 * Course first-place index. `adjustedFirstRate` is the statistically shrunk
 * rate. The empirical head score removes the course-finish term from quality
 * before adding this value, so the course first-place rate is counted once.
 * Both the pre-adjustment (raw) and post-adjustment rates are kept for audit.
 */
export function courseFirstIndex({adjustedFirstRate, rawFirstRate, venueCourseFirstRate, recentForm, recentFormWeight} = {}) {
  const adjusted = rate(adjustedFirstRate);
  const recent = rate(recentForm?.first_rate);
  const weight = finite(recentFormWeight) && recentFormWeight > 0 ? Math.min(1, recentFormWeight) : 0;
  const blended = adjusted !== null && recent !== null ? adjusted * (1 - weight * .4) + recent * (weight * .4)
    : adjusted !== null ? adjusted : recent;
  if (blended === null) {
    return {score:null, before:rate(rawFirstRate), after:null, edge:null,
      basis:'UNAVAILABLE', recent_weight:round(weight)};
  }
  const venue = rate(venueCourseFirstRate);
  return {score:round(clamp(blended)), before:rate(rawFirstRate), after:round(blended),
    edge:venue !== null ? round(blended - venue) : null, venue_course_first_rate:venue,
    recent_weight:round(weight), basis:'STATISTICALLY_ADJUSTED_COURSE_FIRST_RATE'};
}

/**
 * Share of this racer's course wins by winning method, blended with the venue's
 * method mix among course winners. Real observations only; not a race probability.
 */
export function methodShares({stats, venueCourse, methods = METHOD_KEYS} = {}) {
  const own = stats?.known_method_wins || 0;
  const out = {};
  for (const method of methods) {
    const ownCount = stats?.winning_methods?.[METHODS[method]] || 0;
    const venuePercent = rate(venueCourse?.winning_methods?.[METHODS[method]]);
    const prior = venuePercent !== null ? venuePercent / 100 : 1 / methods.length;
    out[method] = round((ownCount + METHOD_PRIOR_STRENGTH * prior) / (own + METHOD_PRIOR_STRENGTH));
  }
  return out;
}

/**
 * Observed method edge: how far this boat's winning-method share sits above the
 * share already expected at this course (the venue's method mix, or an even
 * split when unavailable). A boat without its own method history matches the
 * reference exactly, so the venue's own inside-course tendency is not added a
 * second time; only the boat's observed deviation moves its scenarios.
 */
export function methodEdgeAdjustment({share, reference} = {}) {
  if (!finite(share) || !finite(reference)) return 0;
  return round(Math.max(-METHOD_SHARE_CAP, Math.min(METHOD_SHARE_CAP, (share - reference) * METHOD_SHARE_SCALE)));
}

/** Absolute method adjustment: above-uniform shares raise outer-course wins. */
export function methodAdjustment(share, methodCount) {
  if (!finite(share) || !Number.isInteger(methodCount) || methodCount < 1) return 0;
  const uniform = 1 / methodCount;
  return round(Math.max(-METHOD_SHARE_CAP, Math.min(METHOD_SHARE_CAP, (share - uniform) * METHOD_SHARE_SCALE)));
}

/** Compare the operative (improved) scenario order with the previous rule. */
export function buildScenarioModelComparison({scenarios = [], venueEvidence = null} = {}) {
  const rows = scenarios.map(scenario => {
    const improved = finite(scenario?.score) ? scenario.score : null;
    const current = finite(scenario?.current_model_score) ? scenario.current_model_score : improved;
    return {
      key: scenario?.key || null, label: scenario?.label || scenario?.key || null,
      leader: Number(scenario?.leader) || null, method: scenario?.method || null,
      current_score: round(current), improved_score: round(improved),
      delta: current !== null && improved !== null ? round(improved - current) : null,
    };
  }).filter(row => row.key);
  if (!rows.length) return null;
  const order = key => (a, b) => (b[key] ?? -1) - (a[key] ?? -1) || String(a.key).localeCompare(String(b.key));
  const currentOrder = [...rows].sort(order('current_score'));
  const improvedOrder = [...rows].sort(order('improved_score'));
  currentOrder.forEach((row, index) => { row.current_rank = index + 1; });
  improvedOrder.forEach((row, index) => { row.improved_rank = index + 1; });
  const topCurrent = currentOrder[0], topImproved = improvedOrder[0];
  return {
    revision: COURSE_FIRST_MODEL_REVISION,
    score_type: 'UNCALIBRATED_SCENARIO_COMPARISON', probability_calibrated: false,
    current: {scenario_key: topCurrent.key, leader: topCurrent.leader, method: topCurrent.method, score: topCurrent.current_score},
    improved: {scenario_key: topImproved.key, leader: topImproved.leader, method: topImproved.method, score: topImproved.improved_score},
    leader_changed: topCurrent.leader !== topImproved.leader,
    scenario_changed: topCurrent.key !== topImproved.key,
    changed_count: rows.filter(row => row.current_rank !== row.improved_rank).length,
    inside_advantage: {
      rule: 'COURSE_EFFECT_APPLIED_ONCE',
      venue_course_first_rate: rate(venueEvidence?.profile?.courses?.['1']?.first_rate),
      applied_once_at: 'EMPIRICAL_HEAD_SCORE',
      deduped: ['COURSE_FINISH_TERM_REMOVED_FROM_QUALITY','COURSE_WIN_FEATURE_REMOVED_FROM_QUALITY'],
    },
    // Every adjustment basis and where it is applied, so a second application of
    // the same evidence is visible. Independent evidence is kept as it is.
    dedup_audit: [
      {basis:'COURSE_FINISH_RATE',applied_at:'EMPIRICAL_HEAD_SCORE',removed_from:['QUALITY_COURSE_FINISH_TERM'],status:'DEDUPED'},
      {basis:'COURSE_WIN_RATE',applied_at:'EMPIRICAL_HEAD_SCORE',removed_from:['QUALITY_COURSE_WIN_FEATURE'],status:'DEDUPED'},
      {basis:'WINNING_METHOD_SHARE',applied_at:'SCENARIO_METHOD_ADJUSTMENT',removed_from:['VENUE_METHOD_PRIOR_IN_IMPROVED_SCORE'],status:'DEDUPED'},
      {basis:'HEAD_COURSE_ADVANTAGE',applied_at:'SCENARIO_HEAD_SCORE',removed_from:['CONDITIONAL_TICKET_HEAD'],status:'APPLIED_ONCE'},
      {basis:'COURSE_SECOND_THIRD_RATE',applied_at:'CONDITIONAL_TICKET_STEP',removed_from:[],status:'APPLIED_ONCE_INDEPENDENT'},
      {basis:'VENUE_COURSE_BASELINE',applied_at:'COURSE_PRIOR',removed_from:['VENUE_COMPARISON_STEP','TICKET_ROLE_VENUE_RATE'],status:'APPLIED_ONCE'},
      {basis:'NATIONAL_COURSE_AVERAGE',applied_at:'COURSE_PRIOR_FALLBACK',removed_from:[],status:'FALLBACK_ONLY'},
      {basis:'VENUE_METHOD_RATE',applied_at:'VENUE_COMPARISON_STEP',removed_from:[],status:'PREVIOUS_MODEL_ONLY'},
      {basis:'VENUE_WEATHER_OUTCOME',applied_at:'WEATHER_STEP',removed_from:[],status:'APPLIED_ONCE_INDEPENDENT'},
      {basis:'VENUE_SUJI_TRIFECTA',applied_at:'CONDITIONAL_TICKET_STEP',removed_from:[],status:'APPLIED_ONCE_INDEPENDENT'},
      {basis:'RACER_SECOND_THIRD_RATE',applied_at:'CONDITIONAL_TICKET_STEP',removed_from:[],status:'APPLIED_ONCE_INDEPENDENT'},
    ],
    rows: improvedOrder,
  };
}

/**
 * Candidate trifecta sets of both models, recorded on the forecast so the later
 * result comparison can check the top six and top twelve of each.
 */
export function modelTicketEvidence(rankings = {}) {
  const set = rows => {
    const list = (Array.isArray(rows) ? rows : []).map(row => row?.ticket).filter(Boolean);
    return {top6: list.slice(0, 6), top12: list.slice(0, 12)};
  };
  return {improved: set(rankings.improved), current: set(rankings.current),
    score_type: 'UNCALIBRATED_RESEARCH_TICKET_SCORE', probability_calibrated: false};
}