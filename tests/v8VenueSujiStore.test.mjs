import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {buildVenueSujiProfile, compactVenueSujiProfile, validateVenueSujiProfile, VENUE_SUJI_REVISION} from '../base44/shared/v8VenueSuji.js';
import {loadVenueSujiProfiles, validateStoredVenueSujiProfile} from '../base44/shared/v8VenueSujiStore.js';

const NOW = '2026-11-29T01:00:00.000Z';
const DAY = '2026-11-29';
let moduleId = 0;
const freshStore = () => import('../base44/shared/v8VenueSujiStore.js?storetest=' + ++moduleId);
const clone = value => structuredClone(value);
function clock(t, initial = NOW) {
  const RealDate = globalThis.Date; let at = RealDate.parse(initial);
  class FixedDate extends RealDate {
    constructor(...args) {super(...(args.length ? args : [at]));}
    static now() {return at;}
  }
  globalThis.Date = FixedDate;
  t.after(() => {globalThis.Date = RealDate;});
  return {advance: ms => {at += ms;}};
}
function fixture(index = 0, venue = '07') {
  const day = new Date(Date.parse('2026-11-28T00:00:00Z') - Math.floor(index / 12) * 86400000).toISOString().slice(0, 10);
  const number = index % 12 + 1;
  const race = {id: `${venue}-race-${index}`, race_key: `${day}_${venue}_${String(number).padStart(2, '0')}`,
    venue_code: venue, race_date: day, race_number: number, status: 'finished', created_date: day + 'T00:00:00Z', updated_date: day + 'T09:00:00Z'};
  const finish = [3, 1, 4, 2, 5, 6];
  const result = {id: `${venue}-result-${index}`, race_id: race.id, source: 'BOATCAST', result_status: 'RESULT_FINAL',
    is_finished: true, details_complete: true, result_trifecta: '3-1-4', finish_order: finish, winning_method: 'まくり差し',
    created_date: day + 'T09:00:00Z', updated_date: day + 'T09:01:00Z', details_fetched_at: day + 'T09:00:00Z',
    boats: [1, 2, 3, 4, 5, 6].map(boat => ({boat_number: boat, course: boat, finish_order: finish.indexOf(boat) + 1,
      winning_method: boat === 3 ? 'まくり差し' : null}))};
  return {race, result};
}
function snapshot({venue = '07', day = DAY, asOf = NOW, fixtures = [fixture(0, venue)], id = 'saved-1'} = {}) {
  const profile = buildVenueSujiProfile({races: fixtures.map(row => row.race), results: fixtures.map(row => row.result), venueCode: venue, raceDate: day, asOf});
  assert.ok(profile);
  return {id, revision: VENUE_SUJI_REVISION, record_type: 'PROFILE', status: profile.sample_size ? 'READY' : 'EMPTY',
    snapshot_key: `${VENUE_SUJI_REVISION}:${venue}:${day}:PROFILE`, venue_code: venue, target_race_date: day, source: profile.source,
    period_start: profile.period_start, period_end: profile.period_end, as_of: profile.as_of, available_at: profile.available_at,
    attempted_at: asOf, created_date: asOf, updated_date: asOf, sample_size: profile.sample_size, content_hash: profile.content_hash, profile};
}
function matches(row, query) {
  return Object.entries(query).every(([key, expected]) => expected && typeof expected === 'object' ?
    Object.entries(expected).every(([operator, value]) => operator === '$in' ? value.includes(row[key]) :
      operator === '$gte' ? row[key] >= value : operator === '$lt' ? row[key] < value : false) : row[key] === expected);
}
function platform({fixtures = [], snapshots = [], pageSize = 200, hooks = {}} = {}) {
  const rows = {Race: clone(fixtures.map(row => row.race)), RaceResult: clone(fixtures.map(row => row.result)), V8VenueSujiSnapshot: clone(snapshots)};
  const calls = {reads: [], creates: []};
  const sr = Object.fromEntries(Object.keys(rows).map(name => [name, {
    async filter(query, options = {}) {
      calls.reads.push({name, query: clone(query), options: clone(options)});
      const forced = await hooks.read?.(name, query, options);
      if (forced !== undefined) return forced;
      const selected = rows[name].filter(row => matches(row, query));
      const start = options.cursor ? Number(options.cursor) : 0;
      const size = Math.min(pageSize, options.limit || pageSize), slice = selected.slice(start, start + size);
      const items = slice.map(row => options.fields ? Object.fromEntries(Object.entries(row).filter(([key]) => options.fields.includes(key))) : row);
      const hasMore = start + size < selected.length;
      return {items: clone(items), has_more: hasMore, next_cursor: hasMore ? String(start + size) : null};
    },
    async create(record) {
      calls.creates.push({name, record: clone(record)});
      await hooks.beforeCreate?.(name, record);
      const at = new Date().toISOString();
      const row = {...clone(record), id: 'created-' + calls.creates.length, created_date: at, updated_date: at};
      rows[name].push(row); return clone(row);
    },
  }]));
  return {sr, rows, calls};
}
const options = extra => ({venueCode: '07', raceDate: DAY, now: NOW, ...extra});

test('one paged batch load serves cached profiles for all requested venues without reading history', async t => {
  clock(t);
  const p = platform({snapshots: [snapshot(), snapshot({venue: '14', id: 'other-venue'})], pageSize: 1});
  const {ensureVenueSujiProfile} = await freshStore();
  const loaded = await loadVenueSujiProfiles(p.sr, {venueCodes: ['07', 14, '07'], raceDate: DAY});
  assert.equal(loaded.status, 'READY'); assert.equal(loaded.byVenueCode.size, 2);
  assert.equal(p.calls.reads.length, 2);
  assert.deepEqual(p.calls.reads[0].query, {venue_code: {$in: ['07', '14']}, target_race_date: DAY});
  const ready = await ensureVenueSujiProfile(p.sr, options({loaded, allowBuild: false}));
  assert.equal(ready.status, 'READY'); assert.equal(ready.profile.sample_size, 1);
  assert.equal(p.calls.reads.length, 2); assert.equal(p.calls.creates.length, 0);
  assert.ok(Object.isFrozen(ready.profile)); assert.equal(ready.profile.snapshot_id, undefined);
});

test('complete race pages and bounded race-id chunks are required before a 90-day profile is saved', async t => {
  clock(t);
  const fixtures = Array.from({length: 221}, (_, index) => fixture(index));
  const p = platform({fixtures, pageSize: 60}), {ensureVenueSujiProfile} = await freshStore();
  const saved = await ensureVenueSujiProfile(p.sr, options());
  assert.equal(saved.status, 'READY'); assert.equal(saved.profile.sample_size, 221);
  assert.deepEqual(saved.profile.period_start, '2026-08-31'); assert.deepEqual(saved.profile.period_end, '2026-11-28');
  const raceReads = p.calls.reads.filter(row => row.name === 'Race');
  assert.equal(raceReads.length, 4);
  assert.deepEqual(raceReads[0].query, {venue_code: '07', race_date: {$gte: '2026-08-31', $lt: DAY}});
  const resultReads = p.calls.reads.filter(row => row.name === 'RaceResult');
  assert.ok(resultReads.length > 3);
  assert.ok(resultReads.every(row => row.query.race_id.$in.length <= 100 && !('result_status' in row.query)));
  const firstPages = resultReads.filter(row => !row.options.cursor);
  assert.equal(firstPages.length, 3); assert.equal(new Set(firstPages.flatMap(row => row.query.race_id.$in)).size, 221);
  assert.equal(p.calls.creates.filter(row => row.record.record_type === 'PROFILE').length, 1);
  assert.equal(saved.profile.content_hash, saved.snapshot.content_hash);
});

test('a broken later Race page discards the entire cohort and never reads RaceResult', async t => {
  clock(t);
  const p = platform({fixtures: [fixture(0), fixture(1)], pageSize: 1, hooks: {
    read: (name, query, options) => name === 'Race' && options.cursor ? {items: [], has_more: true, next_cursor: options.cursor} : undefined,
  }});
  const {ensureVenueSujiProfile} = await freshStore();
  const held = await ensureVenueSujiProfile(p.sr, options());
  assert.equal(held.status, 'READ_FAILED'); assert.equal(held.profile, null);
  assert.equal(p.calls.reads.filter(row => row.name === 'RaceResult').length, 0);
  assert.equal(p.calls.creates.length, 1); assert.equal(p.calls.creates[0].record.record_type, 'REFRESH');
});

test('one incomplete result chunk prevents a profile and persisted cooldown survives a fresh module', async t => {
  clock(t);
  const p = platform({fixtures: Array.from({length: 101}, (_, index) => fixture(index)), hooks: {
    read: (name, query) => name === 'RaceResult' && query.race_id.$in.includes('07-race-100') ? [] : undefined,
  }});
  let store = await freshStore();
  const first = await store.ensureVenueSujiProfile(p.sr, options());
  assert.equal(first.status, 'READ_FAILED'); assert.equal(first.profile, null);
  assert.equal(p.calls.creates.filter(row => row.record.record_type === 'PROFILE').length, 0);
  const historyReads = p.calls.reads.filter(row => row.name !== 'V8VenueSujiSnapshot').length;
  store = await freshStore();
  const second = await store.ensureVenueSujiProfile(p.sr, options());
  assert.equal(second.status, 'COOLDOWN');
  assert.equal(p.calls.reads.filter(row => row.name !== 'V8VenueSujiSnapshot').length, historyReads);
  assert.equal(p.calls.creates.length, 1);
});

test('legacy array snapshot reads are incomplete and never authorize builds', async t => {
  clock(t);
  const p = platform({fixtures: [fixture()], hooks: {read: name => name === 'V8VenueSujiSnapshot' ? [] : undefined}});
  const loaded = await loadVenueSujiProfiles(p.sr, {venueCodes: ['07'], raceDate: DAY});
  assert.equal(loaded.status, 'READ_FAILED'); assert.equal(loaded.rows.length, 0); assert.equal(loaded.byVenueCode.size, 0);
  const {ensureVenueSujiProfile} = await freshStore();
  const result = await ensureVenueSujiProfile(p.sr, options({loaded}));
  assert.equal(result.profile, null); assert.equal(p.calls.reads.length, 1); assert.equal(p.calls.creates.length, 0);
});

test('EMPTY is an immutable daily outcome, while the following target date can build anew', async t => {
  const time = clock(t), p = platform();
  let store = await freshStore();
  const first = await store.ensureVenueSujiProfile(p.sr, options());
  assert.equal(first.status, 'EMPTY'); assert.equal(first.profile, null); assert.equal(first.snapshot.profile.sample_size, 0);
  const added = fixture(); p.rows.Race.push(added.race); p.rows.RaceResult.push(added.result);
  store = await freshStore();
  const second = await store.ensureVenueSujiProfile(p.sr, options());
  assert.equal(second.status, 'EMPTY'); assert.equal(p.calls.reads.filter(row => row.name === 'Race').length, 1);
  time.advance(86400000);
  const tomorrow = await store.ensureVenueSujiProfile(p.sr, options({raceDate: '2026-11-30', now: new Date().toISOString()}));
  assert.equal(tomorrow.status, 'READY'); assert.equal(tomorrow.profile.sample_size, 1);
  assert.equal(p.rows.V8VenueSujiSnapshot.filter(row => row.record_type === 'PROFILE').length, 2);
});

test('snapshot timestamps, payload hash and target identity all constrain point-in-time use', async () => {
  const row = snapshot(), context = {venueCode: '07', raceDate: DAY, asOf: NOW};
  assert.ok(validateStoredVenueSujiProfile(row, context));
  for (const key of ['created_date', 'updated_date', 'available_at']) {
    const future = clone(row); future[key] = '2026-11-29T01:00:01Z';
    assert.equal(validateStoredVenueSujiProfile(future, context), null, key);
  }
  const changed = clone(row); changed.profile.groups['3_MAKURISASHI'].pair_counts['1-4']++;
  assert.equal(validateStoredVenueSujiProfile(changed, context), null);
  assert.equal(validateStoredVenueSujiProfile(row, {...context, raceDate: '2026-11-30'}), null);
  assert.equal(validateStoredVenueSujiProfile(row, {...context, venueCode: '14'}), null);
  assert.equal(validateStoredVenueSujiProfile({...row, created_date: '2026-02-30T01:00:00Z'}, context), null);
  assert.equal(row.profile.snapshot_id, undefined);
});

test('database PROFILE requires full source references even when a compact profile has valid timing and hash', async t => {
  clock(t);
  const row = snapshot(), context = {venueCode: '07', raceDate: DAY, asOf: NOW};
  const compact = compactVenueSujiProfile(row.profile);
  assert.equal(compact.representation, 'COUNTS_ONLY');
  assert.ok(validateVenueSujiProfile(compact, context));
  const compactRow = {...row, profile: compact, content_hash: compact.content_hash};
  assert.equal(validateStoredVenueSujiProfile(compactRow, context), null);
  assert.equal(validateStoredVenueSujiProfile({...compactRow, profile: {...compact, source_refs: []}}, context), null);
  const missingRefs = clone(row); delete missingRefs.profile.source_refs;
  assert.equal(validateStoredVenueSujiProfile(missingRefs, context), null);
  const p = platform({snapshots: [compactRow]}), {ensureVenueSujiProfile} = await freshStore();
  const held = await ensureVenueSujiProfile(p.sr, options({allowBuild: false}));
  assert.equal(held.status, 'INVALID'); assert.equal(held.reason, 'VENUE_SUJI_PROFILE_INVALID');
  assert.equal(held.profile, null); assert.equal(p.calls.creates.length, 0);
  assert.ok(validateStoredVenueSujiProfile(row, context));
});

test('a new snapshot after caller asOf is saved, reported and applied only on a later capture', async t => {
  const time = clock(t);
  const p = platform({fixtures: [fixture()], hooks: {beforeCreate: () => time.advance(10)}});
  const {ensureVenueSujiProfile} = await freshStore();
  const first = await ensureVenueSujiProfile(p.sr, options());
  assert.equal(first.status, 'UNAVAILABLE'); assert.equal(first.reason, 'VENUE_SUJI_SAVED_AFTER_AS_OF');
  assert.equal(first.profile, null); assert.ok(first.snapshot.id); assert.equal(first.snapshot.profile.available_at, NOW);
  const next = await ensureVenueSujiProfile(p.sr, options({now: new Date().toISOString(), allowBuild: false}));
  assert.equal(next.status, 'READY'); assert.equal(next.snapshot.id, first.snapshot.id);
  assert.equal(p.calls.reads.filter(row => row.name === 'Race').length, 1);
});

test('future saved profiles and duplicate daily profiles cannot cause a replacement build', async t => {
  clock(t);
  const future = snapshot(); future.created_date = future.updated_date = '2026-11-29T01:00:01Z';
  const p = platform({fixtures: [fixture()], snapshots: [future]});
  const {ensureVenueSujiProfile} = await freshStore();
  const unavailable = await ensureVenueSujiProfile(p.sr, options());
  assert.equal(unavailable.status, 'UNAVAILABLE'); assert.equal(unavailable.profile, null);
  p.rows.V8VenueSujiSnapshot = [snapshot(), snapshot({id: 'duplicate'})];
  const duplicate = await ensureVenueSujiProfile(p.sr, options());
  assert.equal(duplicate.status, 'CONFLICT'); assert.equal(duplicate.profile, null);
  assert.equal(p.calls.reads.filter(row => row.name === 'Race').length, 0); assert.equal(p.calls.creates.length, 0);
});

test('a conflicting profile appearing during the write is held after the complete read-back', async t => {
  clock(t);
  const p = platform({fixtures: [fixture()], hooks: {beforeCreate: (name, record) => {
    if (record.record_type === 'PROFILE') p.rows[name].push({...clone(record), id: 'another-worker', created_date: NOW, updated_date: NOW});
  }}});
  const {ensureVenueSujiProfile} = await freshStore();
  const result = await ensureVenueSujiProfile(p.sr, options());
  assert.equal(result.status, 'CONFLICT'); assert.equal(result.profile, null);
  const next = await ensureVenueSujiProfile(p.sr, options({allowBuild: false}));
  assert.equal(next.status, 'CONFLICT'); assert.equal(next.profile, null);
  assert.equal(p.calls.creates.length, 1);
});

test('lost write acknowledgement never exposes an unconfirmed profile or repeats the write', async t => {
  clock(t);
  const p = platform({fixtures: [fixture()], hooks: {beforeCreate: (name, record) => {
    if (record.record_type === 'PROFILE') {
      p.rows[name].push({...clone(record), id: 'committed-remotely', created_date: NOW, updated_date: NOW});
      throw new Error('acknowledgement lost');
    }
  }}});
  const {ensureVenueSujiProfile} = await freshStore();
  const loaded = await loadVenueSujiProfiles(p.sr, {venueCodes: ['07'], raceDate: DAY});
  const unconfirmed = await ensureVenueSujiProfile(p.sr, options({loaded}));
  assert.equal(unconfirmed.status, 'WRITE_FAILED'); assert.equal(unconfirmed.profile, null);
  const held = await ensureVenueSujiProfile(p.sr, options({loaded}));
  assert.equal(held.status, 'COOLDOWN'); assert.equal(p.calls.creates.length, 1);
  const confirmed = await ensureVenueSujiProfile(p.sr, options({allowBuild: false}));
  assert.equal(confirmed.status, 'READY'); assert.equal(confirmed.snapshot.id, 'committed-remotely');
  assert.equal(p.calls.creates.length, 1);
});

test('concurrent same-venue callers share one build; another date and read-only capture do not start or await one', async t => {
  clock(t);
  let release, entered;
  const gate = new Promise(resolve => {release = resolve;}), started = new Promise(resolve => {entered = resolve;});
  const p = platform({fixtures: [fixture()], hooks: {read: async name => {if (name === 'Race') {entered(); await gate;}}}});
  const {ensureVenueSujiProfile} = await freshStore();
  const loaded = await loadVenueSujiProfiles(p.sr, {venueCodes: ['07'], raceDate: DAY});
  const first = ensureVenueSujiProfile(p.sr, options({loaded})); await started;
  const same = ensureVenueSujiProfile(p.sr, options({loaded}));
  const busy = await ensureVenueSujiProfile(p.sr, options({raceDate: '2026-11-30'}));
  assert.equal(busy.status, 'BUSY');
  const readOnly = await ensureVenueSujiProfile(p.sr, options({loaded, allowBuild: false}));
  assert.equal(readOnly.status, 'ABSENT'); assert.equal(readOnly.reason, 'BUILD_DEFERRED');
  release();
  const [a, b] = await Promise.all([first, same]);
  assert.equal(a.status, 'READY'); assert.equal(b.status, 'READY'); assert.equal(a.snapshot.id, b.snapshot.id);
  assert.equal(p.calls.reads.filter(row => row.name === 'Race').length, 1); assert.equal(p.calls.creates.length, 1);
});

test('read-only capture and exhausted budgets perform no history read or cooldown write', async t => {
  clock(t); const p = platform({fixtures: [fixture()]}), {ensureVenueSujiProfile} = await freshStore();
  const loaded = await loadVenueSujiProfiles(p.sr, {venueCodes: ['07'], raceDate: DAY});
  const deferred = await ensureVenueSujiProfile(p.sr, options({loaded, allowBuild: false}));
  assert.equal(deferred.status, 'ABSENT'); assert.equal(deferred.reason, 'BUILD_DEFERRED');
  const exhausted = await ensureVenueSujiProfile(p.sr, options({loaded, budget: Date.now() + 100}));
  assert.equal(exhausted.status, 'BUDGET'); assert.equal(p.calls.reads.length, 1); assert.equal(p.calls.creates.length, 0);
});

test('cache from a different date and historical unsaved acquisition cannot be used as live evidence', async t => {
  clock(t); const p = platform(), {ensureVenueSujiProfile} = await freshStore();
  const loaded = await loadVenueSujiProfiles(p.sr, {venueCodes: ['07'], raceDate: '2026-11-28'});
  assert.equal((await ensureVenueSujiProfile(p.sr, options({loaded}))).reason, 'VENUE_SUJI_CACHE_INVALID');
  const historical = await ensureVenueSujiProfile(p.sr, options({now: '2026-11-28T01:00:00Z'}));
  assert.equal(historical.reason, 'VENUE_SUJI_LIVE_BUILD_ONLY');
  const future = await ensureVenueSujiProfile(p.sr, options({now: '2026-11-29T01:00:01Z'}));
  assert.equal(future.reason, 'VENUE_SUJI_FUTURE_BUILD_TIME');
  assert.equal(p.calls.reads.filter(row => row.name === 'Race').length, 0); assert.equal(p.calls.creates.length, 0);
});

test('future result updates survive projection and are excluded rather than learned retrospectively', async t => {
  clock(t);
  const a = fixture(0), b = fixture(1); b.result.updated_date = '2026-11-29T01:00:01Z';
  const p = platform({fixtures: [a, b]}), {ensureVenueSujiProfile} = await freshStore();
  const result = await ensureVenueSujiProfile(p.sr, options());
  assert.equal(result.profile.sample_size, 1); assert.equal(result.profile.exclusions.RESULT_UNAVAILABLE_AS_OF, 1);
  assert.equal(result.profile.source_refs[0].race_id, a.race.id);
});

test('expired REFRESH is append-only, and never rewrites a previous failure or profile', async t => {
  const time = clock(t);
  let fail = true;
  const p = platform({fixtures: [fixture()], hooks: {read: name => name === 'Race' && fail ? [] : undefined}});
  const {ensureVenueSujiProfile} = await freshStore();
  await ensureVenueSujiProfile(p.sr, options());
  const failedRow = clone(p.rows.V8VenueSujiSnapshot[0]);
  fail = false; time.advance(86400000 + 1);
  const ready = await ensureVenueSujiProfile(p.sr, options({now: new Date().toISOString()}));
  assert.equal(ready.status, 'READY'); assert.deepEqual(p.rows.V8VenueSujiSnapshot[0], failedRow);
  assert.deepEqual(p.calls.creates.map(row => row.record.record_type), ['REFRESH', 'PROFILE']);
});

test('late history responses cannot continue into a profile write after the read budget expires', async () => {
  let release;
  const gate = new Promise(resolve => {release = resolve;});
  const p = platform({fixtures: [fixture()], hooks: {read: async name => {if (name === 'Race') await gate;}}});
  const {ensureVenueSujiProfile} = await freshStore();
  const now = new Date().toISOString();
  const result = await ensureVenueSujiProfile(p.sr, options({now, budget: Date.now() + 1550}));
  assert.equal(result.status, 'READ_FAILED'); assert.equal(result.profile, null);
  release(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.calls.creates.filter(row => row.record.record_type === 'PROFILE').length, 0);
  assert.equal(p.calls.reads.filter(row => row.name === 'RaceResult').length, 0);
});

test('missing optional entity never throws and immutable schema disallows ordinary client writes', async () => {
  const {ensureVenueSujiProfile} = await freshStore();
  assert.equal((await ensureVenueSujiProfile({}, options())).status, 'UNAVAILABLE');
  const schema = JSON.parse(fs.readFileSync(new URL('../base44/entities/V8VenueSujiSnapshot.jsonc', import.meta.url), 'utf8'));
  for (const operation of ['create', 'update', 'delete']) assert.deepEqual(schema.rls[operation], {user_condition: {role: 'none'}});
});
