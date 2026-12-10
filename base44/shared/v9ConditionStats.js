// V9 condition statistics: daily incremental counters over learning samples.
// Rows are tiny (one per GLOBAL / venue / payout band) so a screen or a learning
// run never re-reads every past race. Counts only; no invented percentages.
import {BAND_KEYS, BAND_LABELS, METHOD_LABELS} from './v9RaceSample.js';

export const V9_STAT_REVISION = 'V9_CONDITION_STAT_1';
const finite = value => typeof value === 'number' && Number.isFinite(value);
const bump = (map, key) => {
  if (key === null || key === undefined || key === '') return;
  map[key] = (map[key] || 0) + 1;
};
const counters = () => ({
  races: 0, payout_sum: 0, band_counts: {}, head_course_counts: {}, method_counts: {},
  outside_win: 0, refunds: 0, venue_counts: {}, wind: {}, course: {}, grade: {}, role: {},
});

function applySample(row, sample) {
  const band = sample.payout_band || null;
  const head = sample.head_course ? String(sample.head_course) : null;
  const method = sample.winning_method || 'UNKNOWN';
  row.races += 1;
  row.payout_sum += finite(sample.payout) ? sample.payout : 0;
  bump(row.band_counts, band);
  bump(row.head_course_counts, head);
  bump(row.method_counts, head ? head + '_' + method : method);
  if (sample.head_course >= 3) row.outside_win += 1;
  if (sample.refund) row.refunds += 1;
  bump(row.grade, sample.grade || 'UNKNOWN');
  bump(row.role, sample.program_role || 'UNKNOWN');
  bump(row.venue_counts, sample.venue_code);

  const windKey = sample.environment?.wind_key
    ? sample.environment.wind_key + '|' + (sample.environment.wind_speed_band || 'NA') : 'MISSING';
  const wind = row.wind[windKey] || (row.wind[windKey] = {races: 0, band_counts: {}, head_course_counts: {}, outside_win: 0});
  wind.races += 1;
  bump(wind.band_counts, band);
  bump(wind.head_course_counts, head);
  if (sample.head_course >= 3) wind.outside_win += 1;

  if (head) {
    const courseRow = row.course[head] || (row.course[head] = {races: 0, band_counts: {}, method_counts: {}, outside_win: 0});
    courseRow.races += 1;
    bump(courseRow.band_counts, band);
    bump(courseRow.method_counts, method);
    if (sample.head_course >= 3) courseRow.outside_win += 1;
  }
}

export function statKeysFor(sample) {
  const venue = String(sample.venue_code || '').padStart(2, '0');
  const keys = [['GLOBAL', 'GLOBAL', null]];
  if (venue) keys.push(['VENUE|' + venue, 'VENUE', venue]);
  if (sample.payout_band) keys.push(['BAND|' + sample.payout_band, 'BAND', null]);
  return keys;
}

/** Merge one sample into an in-memory stat map (key -> row). Mutates the map. */
export function mergeSample(stats, sample) {
  for (const [key, type, venue] of statKeysFor(sample)) {
    const row = stats.get(key) || {stat_key: key, stat_type: type, venue_code: venue, ...counters()};
    applySample(row, sample);
    stats.set(key, row);
  }
  return stats;
}

export function statsFromRows(rows = []) {
  const map = new Map();
  for (const row of rows) if (row?.stat_key) map.set(row.stat_key, {...counters(), ...row});
  return map;
}

const share = (count, total) => (total > 0 ? Math.round(count / total * 10000) / 100 : 0);
const bandRow = (counts = {}, total) => BAND_KEYS.map(key => ({
  band: key, label: BAND_LABELS[key], races: counts[key] || 0, share: share(counts[key] || 0, total),
}));

/** Descriptive summary of the stored counters. Percentages are observed shares. */
export function summarizeStats(rows = []) {
  const map = statsFromRows(rows);
  const global = map.get('GLOBAL') || null;
  const total = global?.races || 0;
  const headTotal = Object.values(global?.head_course_counts || {}).reduce((sum, value) => sum + value, 0);
  const venues = [...map.values()].filter(row => row.stat_type === 'VENUE')
    .map(row => ({
      venue_code: row.venue_code,
      races: row.races || 0,
      avg_payout: row.races ? Math.round((row.payout_sum || 0) / row.races) : null,
      high_payout_rate: share((row.band_counts?.['10000_29999'] || 0) + (row.band_counts?.['30000_99999'] || 0)
        + (row.band_counts?.GE100000 || 0), row.races),
      outside_win_rate: share(row.outside_win || 0, row.races),
      head_course: Object.entries(row.head_course_counts || {}).map(([course, races]) => ({course: Number(course), races})),
      band_counts: row.band_counts || {},
    }))
    .sort((a, b) => b.races - a.races);
  const wind = Object.entries(global?.wind || {}).map(([key, value]) => ({
    key, races: value.races || 0,
    outside_win_rate: share(value.outside_win || 0, value.races),
    head_course_one_rate: share(value.head_course_counts?.['1'] || 0, value.races),
    high_payout_rate: share((value.band_counts?.['10000_29999'] || 0) + (value.band_counts?.['30000_99999'] || 0)
      + (value.band_counts?.GE100000 || 0), value.races),
  })).sort((a, b) => b.races - a.races);
  return {
    revision: V9_STAT_REVISION,
    races: total,
    avg_payout: total ? Math.round((global.payout_sum || 0) / total) : null,
    bands: bandRow(global?.band_counts, total),
    head_course: Object.entries(global?.head_course_counts || {})
      .map(([course, races]) => ({course: Number(course), races, share: share(races, headTotal)}))
      .sort((a, b) => a.course - b.course),
    methods: Object.entries(global?.method_counts || {}).map(([key, races]) => {
      const [headPart, ...rest] = key.split('_');
      const methodKey = rest.join('_');
      return {
        key, races,
        head_course: /^[1-6]$/.test(headPart) ? Number(headPart) : null,
        method: METHOD_LABELS[methodKey] || methodKey,
        share: share(races, total),
      };
    }).sort((a, b) => b.races - a.races),
    outside_win_rate: share(global?.outside_win || 0, total),
    high_payout_rate: share((global?.band_counts?.['10000_29999'] || 0)
      + (global?.band_counts?.['30000_99999'] || 0) + (global?.band_counts?.GE100000 || 0), total),
    refunds: global?.refunds || 0,
    venues,
    wind,
    grades: global?.grade || {},
    roles: global?.role || {},
  };
}