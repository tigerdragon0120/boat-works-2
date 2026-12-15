// 24場研究室の参照表を、既存の確定結果サンプルから作り直して保存する。
// 公開画面は VenueLabStat(24行) だけを読み、ここでしか全レースを走査しない。
import {readV8Rows, groupBy, jstDate} from './v8Repository.js';
import {VENUE_LIST, VENUE_LAB_REVISION, buildVenueLabRows} from './venueLab.js';

export const SAMPLE_FIELDS = [
  'venue_code', 'venue_name', 'race_date', 'race_key', 'sample_key', 'built_at',
  'head_course', 'second_course', 'third_course', 'winning_method', 'payout', 'payout_band', 'refund',
  'boats.boat_number', 'boats.finish', 'boats.result_course', 'boats.course',
];
const WEATHER_FIELDS = ['race_key', 'race_date', 'venue_code', 'kind', 'quality', 'observed_at', 'water_temp', 'air_temp'];
const PROFILE_FIELDS = [
  'venue_code', 'as_of', 'sample_size', 'weather_sample_size', 'period_start', 'period_end',
  'profile.groups', 'profile.baseline', 'profile.exclusions', 'profile.diagnostics',
];

/** Settled race samples inside the window. Bounded: the whole ledger is ~1.7k rows. */
export function readSamples(sr, {days = 120, budget = Date.now() + 30000} = {}) {
  const since = jstDate(-Math.max(1, Math.min(400, Number(days) || 120)));
  return readV8Rows(sr.V9RaceSample, {race_date: {$gte: since}}, {fields: SAMPLE_FIELDS, budget, maxPages: 14});
}

/**
 * Same-race measured weather (RESULT_ACTUAL only). A pre-race reference value
 * belongs to another race and is never used as this race's measurement.
 * One observation per race_key; incomplete duplicates never override COMPLETE.
 */
export async function readWeatherTemps(sr, {since = null, days = 120, budget = Date.now() + 20000} = {}) {
  const from = since || jstDate(-Math.max(1, Math.min(400, Number(days) || 120)));
  const rows = await readV8Rows(sr.V7WeatherObservation,
    {race_date: {$gte: from}, kind: 'RESULT_ACTUAL'},
    {fields: WEATHER_FIELDS, budget, maxPages: 14, sort: '-observed_at'});
  const picked = new Map();
  for (const row of rows) {
    if (!row?.race_key) continue;
    const current = picked.get(row.race_key);
    const better = !current
      || (row.quality === 'COMPLETE' && current.quality !== 'COMPLETE')
      || (row.quality === current.quality && String(row.observed_at || '') > String(current.observed_at || ''));
    if (better) picked.set(row.race_key, row);
  }
  return picked;
}

/** Latest READY weather profile per venue (already aggregated, 90-day window). */
export async function readWeatherProfiles(sr, {budget = Date.now() + 15000} = {}) {
  // 一度の取得で最新版だけを選ぶ(ページ送りはこの並び順では終端しない)。
  const page = await sr.V8VenueWeatherSnapshot.filter({record_type: 'PROFILE', status: 'READY'},
    {sort: '-as_of', limit: 200, fields: PROFILE_FIELDS});
  const rows = Array.isArray(page) ? page : page?.items || [];
  const latest = new Map();
  for (const row of rows) {
    const code = String(row.venue_code).padStart(2, '0');
    const current = latest.get(code);
    if (!current || String(row.as_of || '') > String(current.as_of || '')) latest.set(code, row);
  }
  return latest;
}

/** Rebuild and save the 24 rows. Writes are one per venue (24), twice a day. */
export async function refreshVenueLabStats(client, {days = 120, budgetMs = 60000} = {}) {
  const sr = client.asServiceRole.entities;
  const deadline = Date.now() + Math.max(10000, Number(budgetMs) || 60000);
  // Reads run one after another: three large concurrent reads hit the shared
  // read quota and would silently lose the optional weather sections.
  const samples = await readSamples(sr, {days, budget: Math.min(deadline, Date.now() + 30000)});
  const since = samples.map(row => String(row.race_date || '')).filter(Boolean).sort()[0] || null;
  let tempError = null, profileError = null;
  const temps = await readWeatherTemps(sr, {since, budget: Math.min(deadline, Date.now() + 20000)})
    .catch(error => { tempError = String(error?.message || error).slice(0, 120); return new Map(); });
  const profiles = await readWeatherProfiles(sr, {budget: Math.min(deadline, Date.now() + 15000)})
    .catch(error => { profileError = String(error?.message || error).slice(0, 120); return new Map(); });
  const builtAt = new Date().toISOString();
  const rows = buildVenueLabRows({samples, temps, profiles, builtAt});
  const existing = await readV8Rows(sr.VenueLabStat, {}, {budget: Math.min(deadline, Date.now() + 8000), maxPages: 2});
  const byCode = groupBy(existing, row => String(row.venue_code).padStart(2, '0'));
  let created = 0, updated = 0;
  for (const row of rows) {
    const group = byCode.get(row.venue_code) || [];
    const current = group.find(item => item.revision === VENUE_LAB_REVISION) || group[0] || null;
    if (current?.id) {
      await sr.VenueLabStat.update(current.id, row);
      updated += 1;
    } else {
      await sr.VenueLabStat.create(row);
      created += 1;
    }
  }
  return {
    ok: true,
    revision: VENUE_LAB_REVISION,
    built_at: builtAt,
    samples_read: samples.length,
    races_counted: rows.reduce((sum, row) => sum + row.samples.races, 0),
    venues_with_data: rows.filter(row => row.data_status === 'READY').length,
    weather_venues: rows.filter(row => row.weather.status === 'READY').length,
    temperature_races: rows.reduce((sum, row) => sum + row.temperature.water_samples, 0),
    created, updated, temp_error: tempError, profile_error: profileError,
  };
}

/** Public list: only what the index screen needs. */
export function compactVenueRow(row) {
  return {
    venue_code: row.venue_code,
    venue_name: row.venue_name,
    data_status: row.data_status,
    samples: row.samples,
    head1_rate: row.course?.[0]?.first_rate ?? null,
    head1_runs: row.course?.[0]?.runs ?? 0,
    outside_rate: row.outside?.rate ?? null,
    manzou_rate: row.payouts?.manzou_rate ?? null,
    payout_races: row.payouts?.races ?? 0,
    built_at: row.built_at,
    weather_status: row.weather?.status || 'NO_SOURCE',
  };
}