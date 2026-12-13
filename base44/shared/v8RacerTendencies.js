// Read existing immutable results only. No external requests or new schedules.
// Actual-course statistics require a separately verified official permutation.
import {readV8Rows, jstDate, dateValid} from './v8Repository.js';
import {utcMs} from './v7FeatureObservation.js';
import {EMPIRICAL_HISTORY_REVISION, emptyEmpiricalTendencies, summarizeEmpiricalRacerRecords} from './v8EmpiricalHistory.js';
export {validatedEmpiricalRacerHistory} from './v8EmpiricalHistory.js';

export const FRAME_TENDENCY_REVISION = 'V8_FRAME_TENDENCIES_1';
export const FRAME_WINDOW_DAYS = 30;
const METHODS = ['逃げ', '差し', 'まくり', 'まくり差し', '抜き', '恵まれ'];
const counts = () => Object.fromEntries(METHODS.map(method => [method, 0]));
const rank = value => Number.isInteger(value) && value >= 1 && value <= 6;
const round = value => Math.round(value * 1000) / 1000;
const readerCache = new WeakMap();
const FRAME_FIELDS=['id','race_id','race_key','race_date','venue_code','race_number','result_trifecta','winner_boat','winner_course','winner_register',
  'winning_method','result_finished_at','captured_at','created_date','updated_date','source.result_id','source.provenance','source.official_result_checked','source.course_provenance','source.evidence_revision','source.supersedes_evidence_ids',
  'boat_results.boat_number','boat_results.registration_number','boat_results.finish','boat_results.entry_known','boat_results.winning_method',
  'boat_results.actual_course','boat_results.course_verified','boat_results.course_source'];
const frameReadRow=row=>({
  ...Object.fromEntries(FRAME_FIELDS.filter(key=>!key.includes('.')).filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]])),
  source:row.source&&typeof row.source==='object'?{result_id:row.source.result_id,provenance:row.source.provenance,official_result_checked:row.source.official_result_checked,course_provenance:row.source.course_provenance,evidence_revision:row.source.evidence_revision,supersedes_evidence_ids:row.source.supersedes_evidence_ids}:row.source,
  boat_results:Array.isArray(row.boat_results)?row.boat_results.map(boat=>boat&&typeof boat==='object'
    ?Object.fromEntries(['boat_number','registration_number','finish','entry_known','winning_method','actual_course','course_verified','course_source'].filter(key=>Object.hasOwn(boat,key)).map(key=>[key,boat[key]])):boat):row.boat_results,
});

export function frameWindow(asOf) {
  const at = utcMs(asOf);
  return at == null ? null : {window_start: jstDate(1 - FRAME_WINDOW_DAYS, at), window_end: jstDate(0, at)};
}

export function emptyFrameTendencies({asOf, status = 'NO_DATA', window = frameWindow(asOf)} = {}) {
  return {
    revision: FRAME_TENDENCY_REVISION, status, as_of: asOf,
    window_start: window?.window_start || null, window_end: window?.window_end || null,
    source: 'V8PatternEvidence', coverage: 'APP_COLLECTED_ONLY', sample_rule: 'SIX_FINISHERS_VERIFIED',
    evidence_count: 0, first_race_date: null, last_race_date: null, latest_source_at: null, source_ids: [],
    used_for_scoring: false,
    empirical_history: {revision: EMPIRICAL_HISTORY_REVISION, source: 'V8PatternEvidence', records: []},
    ...emptyEmpiricalTendencies(),
    frames: Object.fromEntries(Array.from({length: 6}, (_, index) => [String(index + 1), {
      sample_size: 0, first_count: 0, second_count: 0, third_count: 0,
      fourth_count: 0, fifth_count: 0, sixth_count: 0,
      first_rate: null, top2_rate: null, top3_rate: null,
      known_method_wins: 0, winning_methods: counts(), method_known_races: 0,
      opponent_wins_by_method: counts(), one_boat_escape_count: 0,
    }])),
  };
}

function usableEvidence(row, asOf, window) {
  const at = utcMs(asOf), captured = utcMs(row?.captured_at), created = utcMs(row?.created_date);
  const finished = utcMs(row?.result_finished_at), updated = row?.updated_date == null ? created : utcMs(row.updated_date);
  if (at == null || !row?.id || !row.race_id || !dateValid(row.race_date)
    || row.race_date < window.window_start || row.race_date > window.window_end
    || captured == null || created == null || finished == null || updated == null
    || finished > captured || captured > created || created > updated || updated > at
    || finished < Date.parse(row.race_date + 'T00:00:00+09:00')
    || !row.source?.result_id || !(row.source.provenance === 'RACE_RESULT_AND_RACER_HISTORY' || (row.source.provenance === 'OFFICIAL_RESULT_AND_OBSERVED_WEATHER' && row.source.official_result_checked === true))) return null;
  const expectedKey = row.race_date + '_' + String(row.venue_code).padStart(2, '0') + '_' + String(row.race_number).padStart(2, '0');
  if (row.race_key !== expectedKey || !/^\d{4}-\d{2}-\d{2}_\d{2}_\d{2}$/.test(expectedKey)
    || !Number.isInteger(Number(row.venue_code)) || Number(row.venue_code) < 1 || Number(row.venue_code) > 24
    || !Number.isInteger(Number(row.race_number)) || Number(row.race_number) < 1 || Number(row.race_number) > 12
    || !/^[1-6]-[1-6]-[1-6]$/.test(row.result_trifecta || '')) return null;
  // Incomplete 4th–6th places must not selectively discard losses or turn them
  // into zeroes. The first version uses only six identified normal finishers.
  const boats = row.boat_results;
  if (!Array.isArray(boats) || boats.length !== 6
    || boats.some(boat => !rank(boat.boat_number) || !rank(boat.finish)
      || typeof boat.registration_number !== 'string' || !/^\d{4}$/.test(boat.registration_number) || boat.entry_known !== true)
    || new Set(boats.map(boat => boat.boat_number)).size !== 6
    || new Set(boats.map(boat => boat.finish)).size !== 6
    || new Set(boats.map(boat => boat.registration_number)).size !== 6) return null;
  const finishers = [...boats].sort((a, b) => a.finish - b.finish);
  if (finishers.slice(0, 3).map(boat => boat.boat_number).join('-') !== row.result_trifecta
    || row.winner_boat !== finishers[0].boat_number
    || (row.winner_register && row.winner_register !== finishers[0].registration_number)) return null;
  const method = METHODS.includes(row.winning_method) ? row.winning_method : null;
  if (method && finishers[0].winning_method && finishers[0].winning_method !== method) return null;
  return {row, boats, method, available: updated};
}

function verifiedActualCourses(row, boats) {
  if (row.source?.official_result_checked !== true
    || row.source.course_provenance != null && row.source.course_provenance !== 'OFFICIAL_RESULT'
    || boats.some(boat => !rank(boat.actual_course) || boat.course_verified !== true || boat.course_source !== 'OFFICIAL_RESULT')
    || new Set(boats.map(boat => boat.actual_course)).size !== 6) return null;
  const winnerCourse = boats.find(boat => boat.finish === 1).actual_course;
  return row.winner_course != null && row.winner_course !== winnerCourse ? null : winnerCourse;
}

// A declared append-only repair may enrich missing weather/courses, while an
// arbitrary duplicate or conflicting known outcome remains an ambiguity.
function declaredRepair(group) {
  const roots=group.filter(row=>row.source?.evidence_revision==='V8_EVIDENCE_3_WEATHER'
    &&Array.isArray(row.source.supersedes_evidence_ids)
    &&group.every(other=>other.id===row.id||row.source.supersedes_evidence_ids.includes(other.id)));
  if(roots.length!==1)return false;
  const current=roots[0],newBoats=new Map((current.boat_results||[]).map(b=>[b.boat_number,b]));
  return group.every(other=>other.id===current.id||(other.race_id===current.race_id
    &&other.result_trifecta===current.result_trifecta&&other.winner_boat===current.winner_boat
    &&utcMs(other.created_date)<=utcMs(current.created_date)
    &&(!other.winning_method||!current.winning_method||other.winning_method===current.winning_method)
    &&(other.boat_results||[]).every(boat=>{const next=newBoats.get(boat.boat_number);return next
      &&(boat.finish==null||next.finish==null||boat.finish===next.finish)
      &&(!boat.registration_number||!next.registration_number||boat.registration_number===next.registration_number)
      &&(!(boat.course_verified===true&&next.course_verified===true&&rank(boat.actual_course)&&rank(next.actual_course))||boat.actual_course===next.actual_course);})));
}

export function buildRacerFrameTendencies({rows = [], asOf, status = 'READY'} = {}) {
  const window = frameWindow(asOf), profiles = new Map();
  const summary = {status, read_count: Array.isArray(rows)?rows.length:0, accepted_races: 0, rejected_races: 0, duplicate_races: 0,
    verified_course_races: 0, unverified_course_races: 0,
    as_of: asOf, ...window, source: 'V8PatternEvidence'};
  if (!window || status !== 'READY' || !Array.isArray(rows)) return {profiles, summary};
  const byRace = new Map();
  for (const row of rows) {
    // A future duplicate must not change a forecast's earlier observable sample.
    if ([row?.captured_at,row?.created_date,row?.updated_date,row?.result_finished_at].some(value => utcMs(value)>utcMs(asOf))) continue;
    const group = byRace.get(row?.race_key) || [];
    group.push(row); byRace.set(row?.race_key, group);
  }
  for (const group of byRace.values()) {
    // Duplicate race evidence is not selected by its eventual preferred outcome.
    if (group.length !== 1 && !declaredRepair(group)) {summary.duplicate_races++; continue;}
    const usable = [...group].sort((a,b)=>(utcMs(b.created_date)||0)-(utcMs(a.created_date)||0)).map(row=>usableEvidence(row,asOf,window)).filter(Boolean);
    const evidence = usable[0];
    if (!evidence) {summary.rejected_races++; continue;}
    summary.accepted_races++;
    const {row, boats, method, available} = evidence;
    // A later partial repair cannot erase a previously verified course sample.
    // Retain that sample's own source and availability, without combining rows.
    const courseEvidence = usable.find(item => verifiedActualCourses(item.row, item.boats) != null);
    const winnerCourse = courseEvidence ? verifiedActualCourses(courseEvidence.row, courseEvidence.boats) : null;
    summary[winnerCourse == null ? 'unverified_course_races' : 'verified_course_races']++;
    for (const boat of boats) {
      let profile = profiles.get(boat.registration_number);
      if (!profile) {
        profile = {...emptyFrameTendencies({asOf, status: 'READY', window}), registration_number: boat.registration_number};
        profiles.set(boat.registration_number, profile);
      }
      profile.evidence_count++;
      profile.source_ids.push(row.id);
      if (!profile.latest_source_at || available>utcMs(profile.latest_source_at)) profile.latest_source_at=new Date(available).toISOString();
      profile.first_race_date = !profile.first_race_date || row.race_date < profile.first_race_date ? row.race_date : profile.first_race_date;
      profile.last_race_date = !profile.last_race_date || row.race_date > profile.last_race_date ? row.race_date : profile.last_race_date;
      const frame = profile.frames[String(boat.boat_number)];
      frame.sample_size++;
      frame[['first_count', 'second_count', 'third_count', 'fourth_count', 'fifth_count', 'sixth_count'][boat.finish - 1]]++;
      if (method) {
        frame.method_known_races++;
        if (boat.finish === 1) {frame.known_method_wins++; frame.winning_methods[method]++;}
        else frame.opponent_wins_by_method[method]++;
        if (row.winner_boat === 1 && method === '逃げ') frame.one_boat_escape_count++;
      }
      if (winnerCourse != null) {
        const {row: courseRow, available: courseAvailable, method: courseMethod} = courseEvidence;
        const courseBoat = courseEvidence.boats.find(item => item.registration_number === boat.registration_number);
        profile.empirical_history.records.push({
          evidence_id: courseRow.id, race_id: courseRow.race_id, race_key: courseRow.race_key, race_date: courseRow.race_date,
          venue_code: String(courseRow.venue_code).padStart(2, '0'), registration_number: boat.registration_number,
          result_finished_at: new Date(utcMs(courseRow.result_finished_at)).toISOString(),
          captured_at: new Date(utcMs(courseRow.captured_at)).toISOString(), available_at: new Date(courseAvailable).toISOString(),
          boat_number: courseBoat.boat_number, actual_course: courseBoat.actual_course,
          course_verified: true, course_source: 'OFFICIAL_RESULT', finish: courseBoat.finish,
          winner_boat: courseRow.winner_boat, winner_course: winnerCourse,
          winning_method: courseBoat.finish === 1 ? courseMethod : null, race_winning_method: courseMethod,
        });
      }
    }
  }
  for (const profile of profiles.values()) {
    profile.source_ids.sort();
    profile.empirical_history.records.sort((a, b) => utcMs(a.result_finished_at) - utcMs(b.result_finished_at) || a.race_key.localeCompare(b.race_key));
    Object.assign(profile, summarizeEmpiricalRacerRecords(profile.empirical_history.records));
    for (const frame of Object.values(profile.frames)) {
      if (!frame.sample_size) continue;
      frame.first_rate = round(frame.first_count / frame.sample_size * 100);
      frame.top2_rate = round((frame.first_count + frame.second_count) / frame.sample_size * 100);
      frame.top3_rate = round((frame.first_count + frame.second_count + frame.third_count) / frame.sample_size * 100);
    }
  }
  return {profiles, summary};
}

export async function loadRacerFrameTendencies(sr, {asOf = new Date().toISOString(), budget = Date.now() + 25000, registrationNumbers = null} = {}) {
  const window = frameWindow(asOf), entity = sr?.V8PatternEvidence;
  const unavailable = status => buildRacerFrameTendencies({asOf, rows: [], status});
  if (!window || !entity?.filter) return unavailable('UNAVAILABLE');
  const registrations=registrationNumbers==null?null:[...new Set(registrationNumbers.filter(value=>typeof value==='string'&&/^\d{4}$/.test(value)))].sort();
  if(registrations&&!registrations.length)return unavailable('NO_DATA');
  const key = window.window_start + ':' + window.window_end + ':' + (registrations?.join(',')||'ALL');
  const cached = readerCache.get(entity);
  let rows;
  if (cached?.key === key && cached.until > Date.now() && cached.read_at <= utcMs(asOf)) rows = cached.rows;
  else {
    try {
      // 30 days across all 24 venues has at most 8,640 standard races. Pagination
      // must complete; a truncated ledger is never presented as a full sample.
      rows = await readV8Rows(entity, {race_date: {$gte: window.window_start, $lte: window.window_end},
        ...(registrations?{'boat_results.registration_number':{$in:registrations}}:{})},
        {budget, maxPages: 60, sort: '-race_date',fields:FRAME_FIELDS}).then(rows=>rows.map(frameReadRow));
      readerCache.set(entity, {key, rows, read_at: utcMs(asOf), until: Date.now() + 15 * 60000});
    } catch {
      return unavailable('READ_FAILED');
    }
  }
  return buildRacerFrameTendencies({rows, asOf});
}