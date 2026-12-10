// V9 similar-race analysis: compare a race's conditions with settled samples,
// score the similarity, and summarise what actually happened in the close ones.
// Samples are read from the compact V9RaceSample store, never from every past race.
import {BAND_KEYS, BAND_LABELS, METHOD_LABELS} from './v9RaceSample.js';

export const V9_SIMILAR_REVISION = 'V9_SIMILAR_1';
const finite = value => typeof value === 'number' && Number.isFinite(value);
const share = (count, total) => (total > 0 ? Math.round(count / total * 1000) / 10 : 0);

function pearson(a, b) {
  const pairs = a.map((value, i) => [value, b[i]]).filter(([x, y]) => finite(x) && finite(y));
  if (pairs.length < 4) return null;
  const meanX = pairs.reduce((sum, [x]) => sum + x, 0) / pairs.length;
  const meanY = pairs.reduce((sum, [, y]) => sum + y, 0) / pairs.length;
  let cov = 0, varX = 0, varY = 0;
  for (const [x, y] of pairs) {
    cov += (x - meanX) * (y - meanY);
    varX += (x - meanX) ** 2;
    varY += (y - meanY) ** 2;
  }
  if (varX <= 1e-9 || varY <= 1e-9) return null;
  return cov / Math.sqrt(varX * varY);
}

/** A comparable condition descriptor; courses are used, never boat numbers. */
export function conditionOf({venue_code, grade, is_womens, environment, boats, series_day, program_role} = {}) {
  const winByCourse = Array(6).fill(null);
  const stByCourse = Array(6).fill(null);
  for (const boat of boats || []) {
    const course = Number(boat?.course);
    if (!Number.isInteger(course) || course < 1 || course > 6) continue;
    winByCourse[course - 1] = finite(boat.national_win_rate) ? boat.national_win_rate : winByCourse[course - 1];
    stByCourse[course - 1] = finite(boat.avg_st) ? boat.avg_st : stByCourse[course - 1];
  }
  return {
    venue_code: String(venue_code ?? '').padStart(2, '0'),
    grade: grade || null,
    is_womens: is_womens === true,
    wind_key: environment?.wind_key || 'MISSING',
    wind_speed_band: environment?.wind_speed_band || null,
    wave_height_band: environment?.wave_height_band || null,
    series_day: finite(series_day) ? series_day : null,
    program_role: program_role || null,
    win_by_course: winByCourse,
    st_by_course: stByCourse,
  };
}

export function similarity(target, candidate) {
  let score = 0, weight = 0;
  const add = (value, w) => { if (value !== null && value !== undefined) { score += value * w; weight += w; } };
  add(target.venue_code === candidate.venue_code ? 1 : 0, 0.22);
  add(target.grade === candidate.grade ? 1 : 0, 0.08);
  add(target.is_womens === candidate.is_womens ? 1 : 0, 0.10);
  // A missing weather record is not a matching condition.
  add(target.wind_key && target.wind_key !== 'MISSING' && target.wind_key === candidate.wind_key ? 1 : null, 0.16);
  add(target.wind_speed_band && target.wind_speed_band === candidate.wind_speed_band ? 1 : 0, 0.10);
  add(target.wave_height_band && target.wave_height_band === candidate.wave_height_band ? 1 : 0, 0.06);
  const winCorrelation = pearson(target.win_by_course, candidate.win_by_course);
  add(winCorrelation === null ? null : (winCorrelation + 1) / 2, 0.18);
  const stCorrelation = pearson(target.st_by_course, candidate.st_by_course);
  add(stCorrelation === null ? null : (stCorrelation + 1) / 2, 0.10);
  add(target.series_day !== null && candidate.series_day !== null
    ? 1 - Math.min(Math.abs(target.series_day - candidate.series_day), 6) / 6 : null, 0.06);
  add(target.program_role && target.program_role === candidate.program_role ? 1 : 0, 0.04);
  return weight > 0 ? Math.round(score / weight * 1000) / 1000 : 0;
}

export function summarizeSimilar(samples = []) {
  const total = samples.length;
  const bandCounts = {}, headCounts = {}, methodCounts = {};
  let payoutSum = 0, high = 0;
  for (const sample of samples) {
    if (sample.payout_band) bandCounts[sample.payout_band] = (bandCounts[sample.payout_band] || 0) + 1;
    if (sample.head_course) headCounts[sample.head_course] = (headCounts[sample.head_course] || 0) + 1;
    const method = sample.winning_method || 'UNKNOWN';
    methodCounts[method] = (methodCounts[method] || 0) + 1;
    if (finite(sample.payout)) payoutSum += sample.payout;
    if (['10000_29999', '30000_99999', 'GE100000'].includes(sample.payout_band)) high += 1;
  }
  return {
    races: total,
    avg_payout: total ? Math.round(payoutSum / total) : null,
    high_payout_rate: share(high, total),
    bands: BAND_KEYS.map(key => ({band: key, label: BAND_LABELS[key], races: bandCounts[key] || 0,
      share: share(bandCounts[key] || 0, total)})),
    head_course: Object.entries(headCounts).map(([course, races]) => ({course: Number(course), races,
      share: share(races, total)})).sort((a, b) => a.course - b.course),
    methods: Object.entries(methodCounts).map(([method, races]) => ({method: METHOD_LABELS[method] || method,
      races, share: share(races, total)})).sort((a, b) => b.races - a.races),
  };
}

/**
 * Tiered retrieval: the same venue with close conditions first, then the same
 * venue, then any venue. The first tier holding enough samples is reported, and
 * the tier actually used is always stated.
 */
export function similarAnalysis({target, samples = [], excludeKey = null, minSample = 12, limit = 40} = {}) {
  const scored = samples
    .filter(sample => sample.sample_key !== excludeKey && sample.race_key !== excludeKey)
    .map(sample => ({sample, score: similarity(target, conditionOf(sample))}))
    .sort((a, b) => b.score - a.score || String(a.sample.race_key).localeCompare(String(b.sample.race_key)));
  const tiers = [
    {tier: 'SAME_VENUE_CLOSE_CONDITIONS', rows: scored.filter(row => row.score >= 0.75
      && row.sample.venue_code === target.venue_code)},
    {tier: 'SAME_VENUE', rows: scored.filter(row => row.sample.venue_code === target.venue_code)},
    {tier: 'ALL_VENUES', rows: scored},
  ];
  const chosen = tiers.find(row => row.rows.length >= minSample) || tiers[tiers.length - 1];
  const used = chosen.rows.slice(0, limit);
  return {
    revision: V9_SIMILAR_REVISION,
    tier: chosen.tier,
    candidates: chosen.rows.length,
    summary: summarizeSimilar(used.map(row => row.sample)),
    rows: used.map(row => ({
      race_key: row.sample.race_key, race_date: row.sample.race_date, venue_code: row.sample.venue_code,
      score: row.score, payout: row.sample.payout ?? null, payout_band: row.sample.payout_band || null,
      head_course: row.sample.head_course ?? null, winning_method: row.sample.winning_method || null,
      wind_key: row.sample.environment?.wind_key || null, wind_speed_band: row.sample.environment?.wind_speed_band || null,
    })),
  };
}