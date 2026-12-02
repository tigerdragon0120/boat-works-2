// Relative field evidence and the residual of the frozen pre-placement model.
// Course/racer strength is already scored upstream; no unconditional grade bonus
// and no class-based exclusion is added here.
import {buildPlacementContextProfile,evaluatePlacementContext,CONTEXT_PROFILE_REVISION,
  PLACEMENT_BASELINE_REVISION} from './v8PlacementContext.js';
export const PLACEMENT_REVISION='V8_CLASS_PLACEMENT_3_CONTEXT';
export const PLACEMENT_PROFILE_REVISION=CONTEXT_PROFILE_REVISION;
export const MIN_PROFILE_SAMPLES=20;
export const buildPlacementProfile=buildPlacementContextProfile;
const CLASS_ORDER={A1:4,A2:3,B1:2,B2:1};
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const round=value=>finite(value)?Math.round(value*1000)/1000:null;
const rate=value=>finite(value)&&value>=0&&value<=100?value:null;
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v));
const time=value=>typeof value==='string'&&/(?:Z|[+-]\d{2}:?\d{2})$/.test(value)&&Number.isFinite(Date.parse(value))?Date.parse(value):null;
const courseOf=(boat,stage,complete)=>(stage==='FINAL'&&complete?boat.observed_course:boat.expected_course)??null;
const gradeKey=value=>Object.hasOwn(CLASS_ORDER,String(value??'').trim().toUpperCase())?String(value).trim().toUpperCase():null;
const weighted=pairs=>{const present=pairs.filter(([v])=>finite(v));return present.length?present.reduce((s,[v,w])=>s+v*w,0)/present.reduce((s,[,w])=>s+w,0):null;};
export function validatePlacementProfile(profile,{asOf=null,stage=null}={}){
  const reasons=[]; const now=time(asOf);
  if(!profile||profile.revision!==CONTEXT_PROFILE_REVISION)reasons.push('PROFILE_REVISION_MISMATCH');
  else {
    if(profile.status!=='READY')reasons.push('PROFILE_NOT_READY');
    if(profile.baseline_revision!==PLACEMENT_BASELINE_REVISION)reasons.push('PROFILE_BASELINE_MISMATCH');
    if(stage&&profile.stage!==stage)reasons.push('PROFILE_STAGE_MISMATCH');
    const available=time(profile.available_at),trained=time(profile.trained_until);
    if(now===null||available===null||trained===null)reasons.push('PROFILE_TIMESTAMPS_MISSING');
    else if(available>now||trained>=now||trained>available)reasons.push('PROFILE_FROM_FUTURE');
    if(!profile.cells||!profile.sample_key)reasons.push('PROFILE_CONTENT_MISSING');
  }
  return {ok:!reasons.length,reasons};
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
 * learned context residual is applied to the scenario scores, exactly once.
 */
export function buildClassPlacement({ boats = [], stage, exhibitionComplete = false, venueProfile = null, weatherEvidence = null, profile = null, asOf = null, baseHead = null, venueCode = null } = {}) {
  const active = (Array.isArray(boats) ? boats : []).filter(boat => boat && boat.active !== false && Number.isInteger(boat.boat_number));
  const acceptedProfile=validatePlacementProfile(profile,{asOf,stage});
  const context=evaluatePlacementContext({boats:active,profile:acceptedProfile.ok?profile:null,venueCode:venueCode??venueProfile?.venue_code,stage,exhibitionComplete,weatherEvidence,asOf,baseHead});
  const contextByBoat=new Map(context.boats.map(row=>[row.boat_number,row]));
  const rows = active.map(boat => {
    const course = courseOf(boat, stage, exhibitionComplete);
    const reference = courseFirstReference({ boat, course, venueProfile });
    const parameters = boat.racer_parameters || {};
    const top2 = rate(parameters.adjusted?.top2_rate) ?? rate(parameters.prior?.top2_rate) ?? rate(boat.national_2rate);
    const top3 = rate(parameters.adjusted?.top3_rate) ?? rate(parameters.prior?.top3_rate);
    const startScore = finite(boat.start_parameter_score) ? boat.start_parameter_score
      : finite(boat.avg_st) ? clamp((.3 - boat.avg_st) / .3 * 100, 0, 100) : null;
    const effect=contextByBoat.get(boat.boat_number);
    const grade={points:effect?.score_adjustment??0,basis:effect?.basis||'NEUTRAL',
      sample_size:effect?.sample_size||0,observed_rate:effect?.observed_rate??null,reference_rate:effect?.expected_rate??null};
    const strength=weighted([[reference.value,.45],[top2,.3],[startScore,.2]]);
    return {
      boat_number: boat.boat_number, registration_number: boat.registration_number || null,
      course, grade: boat.player_class || null,
      grade_rank: CLASS_ORDER[gradeKey(boat.player_class)] ?? null,
      placement_adjustment:grade.points, placement_adjustment_basis:grade.basis, context_evidence:effect||null,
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
    ? validatePlacementProfile(profile, { asOf, stage })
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
    relative, environment, context, context_used_for_scoring:context.applied===true,
    grade_used_for_scoring: rows.some(row => finite(row.grade_adjustment) && row.grade_adjustment !== 0),
    grade_role: 'RELATIVE_CONTEXT_RESIDUAL_APPLIED_ONCE',
    profile: { profile_id:profile?.profile_id||null,sample_key:profile?.sample_key||null, revision: profile?.revision || null, status: profile?.status || 'UNAVAILABLE',
      sample_size: Number(profile?.sample_size || 0) || null, as_of: profile?.as_of || null,
      valid: profileStatus.ok, reasons: profileStatus.reasons },
    note: '同じ進入・相手配置での予想誤差を実績から1回補正。級別による一律の加点・除外は行いません。',
  };
}