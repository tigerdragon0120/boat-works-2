import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {buildVenueWeatherProfile, compactVenueWeatherProfile, VENUE_WEATHER_REVISION} from '../base44/shared/v8VenueWeather.js';
import {loadVenueWeatherProfiles, validateStoredVenueWeatherProfile} from '../base44/shared/v8VenueWeatherStore.js';
const NOW = '2026-11-30T01:00:00.000Z', DAY = '2026-11-30';
let moduleId = 0;
const fresh = () => import('../base44/shared/v8VenueWeatherStore.js?test=' + ++moduleId);
const clone = value => structuredClone(value);
function clock(t) {
  const RealDate = globalThis.Date; let at = RealDate.parse(NOW);
  class FixedDate extends RealDate {
    constructor(...args) {super(...(args.length ? args : [at]));}
    static now() {return at;}
  }
  globalThis.Date = FixedDate;
  t.after(() => {globalThis.Date = RealDate;});
  return {advance: ms => {at += ms;}, now: () => new Date().toISOString()};
}
function fixture(index = 0, venue = '07') {
  const day = new Date(Date.parse('2026-11-29T00:00:00Z') - Math.floor(index / 12) * 86400000).toISOString().slice(0, 10);
  const n = index % 12 + 1;
  return {id: venue + '-evidence-' + index, race_id: venue + '-race-' + index,
    race_key: day + '_' + venue + '_' + String(n).padStart(2, '0'), race_date: day, venue_code: venue, race_number: n,
    result_trifecta: '1-3-4', winner_boat: 1, winner_course: 1, winning_method: '逃げ',
    created_date: day + 'T09:02:00Z', updated_date: day + 'T09:02:00Z', captured_at: day + 'T09:01:00Z',
    result_finished_at: day + 'T09:00:00Z', weather_kind: 'RESULT_ACTUAL', weather_source_scope: 'RESULT_PAGE_OWN_RACE',
    weather_quality: 'COMPLETE', weather_observed_at: day + 'T09:00:30Z', wind_speed: 4, wind_icon_code: 3, wave_height: 3,
    source: {result_id: venue + '-result-' + index, course_provenance: 'OFFICIAL_RESULT'},
    boat_results: [{boat_number: 1, actual_course: 1, course_verified: true}]};
}
function snapshot({records = [fixture()], venue = '07', at = NOW, id = 'saved'} = {}) {
  const profile = buildVenueWeatherProfile({records, venueCode: venue, raceDate: DAY, asOf: at});
  return {id, revision: VENUE_WEATHER_REVISION, record_type: 'PROFILE', status: profile.weather_sample_size ? 'READY' : 'EMPTY',
    source: profile.source, snapshot_key: VENUE_WEATHER_REVISION + ':' + venue + ':' + DAY + ':PROFILE:' + profile.content_hash,
    venue_code: venue, target_race_date: DAY, as_of: at, available_at: at, attempted_at: at,
    created_date: at, updated_date: at, next_retry_at: new Date(Date.parse(at) + 3600000).toISOString(),
    period_start: profile.period_start, period_end: profile.period_end, content_hash: profile.content_hash,
    sample_size: profile.sample_size, weather_sample_size: profile.weather_sample_size, profile};
}
function matches(row, query) {
  return Object.entries(query).every(([key, expected]) => expected && typeof expected === 'object'
    ? Object.entries(expected).every(([op, value]) => op === '$in' ? value.includes(row[key]) :
      op === '$gte' ? row[key] >= value : op === '$lt' ? row[key] < value : false) : row[key] === expected);
}
function platform({records = [], snapshots = [], pageSize = 200, hooks = {}} = {}) {
  const rows = {V8PatternEvidence: clone(records), V8VenueWeatherSnapshot: clone(snapshots)};
  const calls = {reads: [], creates: []};
  const sr = Object.fromEntries(Object.keys(rows).map(name => [name, {
    async filter(query, options = {}) {
      calls.reads.push({name, query: clone(query), options: clone(options)});
      const forced = await hooks.read?.(name, query, options);
      if (forced !== undefined) return forced;
      const selected = rows[name].filter(row => matches(row, query));
      const offset = options.cursor ? Number(options.cursor) : 0, size = Math.min(pageSize, options.limit || pageSize);
      const items = selected.slice(offset, offset + size).map(row => options.fields
        ? Object.fromEntries(Object.entries(row).filter(([key]) => options.fields.includes(key))) : row);
      const more = offset + size < selected.length;
      return {items: clone(items), has_more: more, next_cursor: more ? String(offset + size) : null};
    },
    async create(record) {
      calls.creates.push({name, record: clone(record)}); await hooks.beforeCreate?.(name, record);
      const at = new Date().toISOString();
      const row = {...clone(record), id: 'created-' + calls.creates.length, created_date: at, updated_date: at};
      rows[name].push(row); return clone(row);
    },
  }]));
  return {sr, rows, calls};
}
const options = extra => ({venueCode: '07', raceDate: DAY, now: NOW, ...extra});

test('batch reads warm profiles once and no-build mode never queries history or writes', async t => {
  clock(t);
  const p = platform({snapshots: [snapshot(), snapshot({records: [fixture(0, '14')], venue: '14', id: 'other'})], pageSize: 1});
  const loaded = await loadVenueWeatherProfiles(p.sr, {venueCodes: ['07', 14, '07'], raceDate: DAY});
  assert.equal(loaded.status, 'READY'); assert.equal(loaded.byVenueCode.size, 2);
  const store = await fresh(), before = p.calls.reads.length;
  const value = await store.ensureVenueWeatherProfile(p.sr, options({loaded, allowBuild: false}));
  assert.equal(value.status, 'READY'); assert.equal(value.profile.weather_sample_size, 1);
  assert.equal(p.calls.reads.length, before); assert.equal(p.calls.creates.length, 0);
});
test('complete history pages are collected once per venue and latest 90-day prior period is applied', async t => {
  clock(t);
  const p = platform({records: Array.from({length: 221}, (_, i) => fixture(i)), pageSize: 60});
  const store = await fresh(), saved = await store.ensureVenueWeatherProfile(p.sr, options());
  assert.equal(saved.status, 'READY'); assert.equal(saved.profile.weather_sample_size, 221);
  const reads = p.calls.reads.filter(row => row.name === 'V8PatternEvidence');
  assert.equal(reads.length, 4);
  assert.deepEqual(reads[0].query, {venue_code: '07', race_date: {$gte: '2026-09-01', $lt: DAY}});
  assert.ok(reads.every(row => row.options.fields.includes('winner_course') && row.options.fields.includes('weather_kind')));
  assert.equal(p.calls.creates.length, 1);
  assert.equal(saved.snapshot.profile.representation, 'FULL');
});
test('failed later pages never become a partial profile; persisted short cooldown prevents immediate repeats', async t => {
  clock(t);
  const p = platform({records: [fixture(0), fixture(1)], pageSize: 1, hooks: {
    read: (name, query, options) => name === 'V8PatternEvidence' && options.cursor
      ? {items: [], has_more: true, next_cursor: options.cursor} : undefined,
  }});
  let store = await fresh();
  const failed = await store.ensureVenueWeatherProfile(p.sr, options());
  assert.equal(failed.status, 'READ_FAILED'); assert.equal(failed.profile, null);
  assert.equal(p.calls.creates[0].record.record_type, 'REFRESH');
  assert.equal(Date.parse(p.calls.creates[0].record.next_retry_at) - Date.parse(NOW), 300000);
  const historyCount = p.calls.reads.filter(row => row.name === 'V8PatternEvidence').length;
  store = await fresh();
  const held = await store.ensureVenueWeatherProfile(p.sr, options());
  assert.equal(held.status, 'COOLDOWN');
  assert.equal(p.calls.reads.filter(row => row.name === 'V8PatternEvidence').length, historyCount);
});
test('empty cohorts retry after five minutes and append new evidence without rewriting the prior snapshot', async t => {
  const c = clock(t), p = platform(), store = await fresh();
  const first = await store.ensureVenueWeatherProfile(p.sr, options());
  assert.equal(first.status, 'EMPTY');
  const original = clone(first.snapshot);
  c.advance(300001); p.rows.V8PatternEvidence.push(fixture());
  const second = await store.ensureVenueWeatherProfile(p.sr, options({now: c.now()}));
  assert.equal(second.status, 'READY'); assert.equal(second.profile.sample_size, 1);
  assert.notEqual(second.snapshot.snapshot_key, original.snapshot_key);
  assert.deepEqual(p.rows.V8VenueWeatherSnapshot.find(row => row.id === original.id), original);
  assert.equal(p.rows.V8VenueWeatherSnapshot.filter(row => row.record_type === 'PROFILE').length, 2);
});
test('ready cohorts avoid repeated scans inside one hour then refresh when more historical data arrives', async t => {
  const c = clock(t), p = platform({records: [fixture()]}), store = await fresh();
  const initial = await store.ensureVenueWeatherProfile(p.sr, options());
  const historyCount = p.calls.reads.filter(row => row.name === 'V8PatternEvidence').length;
  c.advance(300000); p.rows.V8PatternEvidence.push(fixture(1));
  const warm = await store.ensureVenueWeatherProfile(p.sr, options({now: c.now()}));
  assert.equal(warm.profile.sample_size, 1);
  assert.equal(p.calls.reads.filter(row => row.name === 'V8PatternEvidence').length, historyCount);
  c.advance(3300001);
  const refreshed = await store.ensureVenueWeatherProfile(p.sr, options({now: c.now()}));
  assert.equal(refreshed.profile.sample_size, 2);
  assert.notEqual(refreshed.snapshot.id, initial.snapshot.id);
});
test('a failed refresh retains an already validated prior profile while reporting the failure', async t => {
  const c = clock(t), saved = snapshot();
  c.advance(3600001);
  const p = platform({snapshots: [saved], hooks: {read: name => name === 'V8PatternEvidence' ? [] : undefined}});
  const store = await fresh(), value = await store.ensureVenueWeatherProfile(p.sr, options({now: c.now()}));
  assert.equal(value.status, 'READY');
  assert.equal(value.profile.content_hash, saved.content_hash);
  assert.equal(value.refresh_status, 'READ_FAILED');
  assert.equal(p.rows.V8VenueWeatherSnapshot.filter(row => row.record_type === 'PROFILE').length, 1);
});
test('writes after the frozen asOf only become usable on the next capture', async t => {
  const c = clock(t), p = platform({records: [fixture()], hooks: {beforeCreate: () => c.advance(1)}});
  const store = await fresh(), value = await store.ensureVenueWeatherProfile(p.sr, options());
  assert.equal(value.status, 'UNAVAILABLE'); assert.equal(value.profile, null);
  const next = await store.ensureVenueWeatherProfile(p.sr, options({now: c.now(), allowBuild: false}));
  assert.equal(next.status, 'READY'); assert.equal(next.profile.sample_size, 1);
});
test('DB snapshot identity/times/full representation and content hash are mandatory', () => {
  const original = snapshot();
  assert.ok(validateStoredVenueWeatherProfile(original, {venueCode: '07', raceDate: DAY, asOf: NOW}));
  for (const alter of [
    row => {row.profile = compactVenueWeatherProfile(row.profile);},
    row => {row.created_date = '2026-11-30T01:00:01Z';},
    row => {row.updated_date = '2026-11-30T01:00:01Z';},
    row => {row.sample_size = 9;},
    row => {row.snapshot_key = 'wrong';},
    row => {row.profile.baseline.course_counts['1']++;},
  ]) {
    const changed = clone(original); alter(changed);
    assert.equal(validateStoredVenueWeatherProfile(changed, {venueCode: '07', raceDate: DAY, asOf: NOW}), null);
  }
});
test('concurrent same-worker builds share one immutable write; tiny budgets perform no historical work', async t => {
  clock(t);
  const p = platform({records: [fixture()]}), store = await fresh();
  const [a, b] = await Promise.all([store.ensureVenueWeatherProfile(p.sr, options()), store.ensureVenueWeatherProfile(p.sr, options())]);
  assert.equal(a.profile.content_hash, b.profile.content_hash);
  assert.equal(p.calls.creates.filter(row => row.record.record_type === 'PROFILE').length, 1);
  const limited = platform({records: [fixture()]}), other = await fresh();
  const held = await other.ensureVenueWeatherProfile(limited.sr, options({budget: Date.now() + 500}));
  assert.equal(held.status, 'BUDGET');
  assert.equal(limited.calls.reads.filter(row => row.name === 'V8PatternEvidence').length, 0);
  assert.equal(limited.calls.creates.length, 0);
});
test('schema uses append-only service-owned creation and optional failures do not throw', async t => {
  clock(t);
  const schema = JSON.parse(fs.readFileSync(new URL('../base44/entities/V8VenueWeatherSnapshot.jsonc', import.meta.url)));
  for (const operation of ['create', 'update', 'delete']) assert.deepEqual(schema.rls[operation], {user_condition: {role: 'none'}});
  const store = await fresh();
  assert.equal((await store.ensureVenueWeatherProfile({}, options())).status, 'UNAVAILABLE');
  assert.equal((await store.ensureVenueWeatherProfile({}, options({raceDate: 'invalid'}))).status, 'INVALID');
});
