// 直接URLのレース画面(/race/:id)が、出走表と結果を独立に読むことの回帰テスト。
// 遅い結果・読取失敗・レース切替・非表示タブ・匿名/管理者の取得範囲を固定する。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('../src/pages/RaceDetail.jsx', import.meta.url), 'utf8');
const marker = 'export default function RaceDetail() {';
const start = source.indexOf(marker);
const end = source.indexOf('  if (loading && !race) return', start);
assert.ok(start >= 0 && end > start, 'RaceDetail component extraction boundary must exist');
const executable = source.slice(start + marker.length, end);

const DATE = '2026-12-15';
const NOW = Date.parse(DATE + 'T07:00:00Z');
const clone = value => structuredClone(value);
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return {promise, resolve, reject}; };
const flush = () => new Promise(resolve => setImmediate(resolve));
const race = (id, minutes = 10) => ({
  id, race_key: `${DATE}_07_0${id === 'race-a' ? 4 : 5}`, race_date: DATE, venue_code: '07', venue_name: '蒲郡',
  race_number: id === 'race-a' ? 4 : 5, status: 'pre', deadline: new Date(NOW + minutes * 60000).toISOString(),
});
const entries = (id, tag = 'saved') => Array.from({length: 6}, (_, index) => ({
  id: `${id}-entry-${index + 1}`, race_id: id, race_key: race(id).race_key, boat_number: index + 1, racer_name: `${tag}-${index + 1}`, tag,
}));

function harness(t, {id = 'race-a', admin = false, minutes = 10, entriesRead = null, savedResult = async () => null, complemented = async () => null} = {}) {
  // 1つのテストで複数のハーネスを作れるよう、時計は1度だけ有効化して時刻を合わせる。
  try { t.mock.timers.enable({apis: ['Date'], now: NOW}); } catch { t.mock.timers.setTime(NOW); }
  let params = {id}, cursor = 0, renderQueued = false, disposed = false, output = null, effects = [];
  const slots = [], intervals = new Map(), events = [], warnings = [], hidden = {value: false};
  let nextTimer = 0;
  const db = {races: new Map([[race('race-a').id, race('race-a', minutes)], [race('race-b').id, race('race-b', minutes)]]),
    entries: new Map([[race('race-a').id, entries('race-a')], [race('race-b').id, entries('race-b', 'other')]])};
  const schedule = () => {
    if (disposed || renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => { renderQueued = false; if (!disposed) render(); });
  };
  const dependencies = {
    useParams: () => params,
    useNavigate: () => () => {},
    useAuth: () => ({user: admin ? {role: 'admin'} : null}),
    useState: initial => {
      const index = cursor++;
      if (!slots[index]) slots[index] = {value: typeof initial === 'function' ? initial() : initial};
      return [slots[index].value, next => {
        if (disposed) return;
        const value = typeof next === 'function' ? next(slots[index].value) : next;
        if (!Object.is(value, slots[index].value)) { slots[index].value = value; schedule(); }
      }];
    },
    useRef: initial => { const index = cursor++; return slots[index] || (slots[index] = {current: initial}); },
    useMemo: factory => factory(),
    useEffect: (effect, deps) => {
      const index = cursor++, previous = slots[index];
      if (!previous || !deps || !previous.deps || deps.some((value, i) => !Object.is(value, previous.deps[i])))
        effects.push(() => { previous?.cleanup?.(); slots[index] = {deps, cleanup: effect()}; });
    },
    base44: {entities: {Race: {get: async target => clone(db.races.get(target) || null)}}},
    getRaceEntries: async (raceId, key) => {
      events.push({kind: 'entries', id: raceId, key});
      if (entriesRead) return entriesRead(raceId, key);
      return clone(db.entries.get(raceId) || []);
    },
    readVenueRaceList: async () => { events.push({kind: 'siblings'}); return clone([...db.races.values()]); },
    readSavedRaceResult: async selected => { events.push({kind: 'saved-result', id: selected.id}); return savedResult(selected); },
    getRaceResult: async selected => { events.push({kind: 'complement', id: selected.id}); return complemented(selected); },
    document: {get hidden() { return hidden.value; }},
    window: {setInterval: (callback, ms) => { const timer = ++nextTimer; intervals.set(timer, {callback, ms}); return timer; },
      clearInterval: timer => intervals.delete(timer)},
    console: {warn: (...args) => warnings.push(args)},
  };
  const renderComponent = new Function(...Object.keys(dependencies), 'return function renderRaceDetail(){' + executable + `
return {readEntries, readResult, refreshAll, state: {race, entries, raceResult, siblings, notice, error, loading, refreshing}};};`)(...Object.values(dependencies));
  function render() {
    cursor = 0; effects = []; output = renderComponent();
    const committed = effects; effects = []; for (const effect of committed) effect();
  }
  render();
  t.after(() => { disposed = true; for (const slot of slots) slot?.cleanup?.(); intervals.clear(); });
  return {
    db, events, warnings, hidden,
    get state() { return output.state; },
    get output() { return output; },
    settle: async () => { for (let i = 0; i < 3; i++) await flush(); },
    poll: () => { const timer = [...intervals.values()].sort((a, b) => a.ms - b.ms)[0]; assert.ok(timer, 'saved-value poll must be installed'); timer.callback(); },
    intervals: () => [...intervals.values()].map(timer => timer.ms),
    switchTo: nextId => { params = {id: nextId}; render(); },
  };
}

test('a slow result read never delays the saved entries', {timeout: 2000}, async t => {
  const pending = deferred();
  const h = harness(t, {savedResult: () => pending.promise});
  await h.settle();
  assert.equal(h.state.race.id, 'race-a');
  assert.equal(h.state.entries.length, 6, 'entries must render before the result resolves');
  assert.ok(h.events.some(event => event.kind === 'saved-result'));
  pending.resolve({id: 'result-1', result_trifecta: '1-2-3'});
  await h.settle();
  assert.equal(h.state.raceResult?.result_trifecta, '1-2-3', 'the final result is reflected when it arrives');
});

test('saved entries stay visible and refreshable when the result read fails', {timeout: 2000}, async t => {
  const h = harness(t, {savedResult: async () => { throw new Error('RESULT_READ_FAILED'); }});
  await h.settle();
  const displayed = clone(h.state.entries);
  assert.equal(displayed.length, 6);
  h.db.entries.set('race-a', entries('race-a', 'after-failure'));
  h.poll(); await h.settle();
  assert.equal(h.state.entries[0].tag, 'after-failure');
  assert.deepEqual(h.state.raceResult, null);
});

test('a failed entries read keeps the last good display instead of clearing it', {timeout: 2000}, async t => {
  let fail = false;
  const h = harness(t, {entriesRead: async id => {
    if (fail) throw new Error('ENTRIES_READ_FAILED');
    return clone(h.db.entries.get(id) || []);
  }});
  await h.settle();
  assert.equal(h.state.entries.length, 6);
  fail = true;
  h.poll(); await h.settle();
  assert.equal(h.state.entries.length, 6, 'a failed read must not blank the saved entries');
  assert.equal(h.state.entries[0].tag, 'saved');
});

test('the saved-value poll uses 20s near the deadline and 90s otherwise', {timeout: 2000}, async t => {
  const near = harness(t);
  await near.settle();
  assert.deepEqual(near.intervals(), [20000], 'within 30 minutes of the deadline the poll is 20s');
  const far = harness(t, {id: 'race-b', minutes: 180});
  await far.settle();
  assert.deepEqual(far.intervals(), [90000], 'far from the deadline the poll is 90s');
});

test('a hidden tab does not query saved values, and switching races starts a fresh read', {timeout: 2000}, async t => {
  const h = harness(t);
  await h.settle();
  const before = h.events.filter(event => event.kind === 'entries').length;
  h.hidden.value = true;
  h.poll(); await h.settle();
  assert.equal(h.events.filter(event => event.kind === 'entries').length, before, 'hidden tabs must not poll');
  h.hidden.value = false;
  h.poll(); await h.settle();
  assert.ok(h.events.filter(event => event.kind === 'entries').length > before);
});

test('a late response from the previous race cannot replace the selected race', {timeout: 2000}, async t => {
  const slow = deferred();
  let first = true;
  const h = harness(t, {entriesRead: async id => {
    if (first) { first = false; return slow.promise; }
    return clone(h.db.entries.get(id) || []);
  }});
  await h.settle();
  assert.equal(h.state.entries.length, 0, 'the first race is still loading');
  h.switchTo('race-b');
  await h.settle();
  assert.equal(h.state.race.id, 'race-b');
  assert.ok(h.state.entries.every(entry => entry.race_id === 'race-b'));
  slow.resolve(entries('race-a', 'late-old-race'));
  await h.settle();
  assert.equal(h.state.race.id, 'race-b');
  assert.ok(h.state.entries.every(entry => entry.race_id === 'race-b'), 'a stale read cannot roll back the display');
});

test('an anonymous viewer only reads saved values; an admin refresh may complement', {timeout: 2000}, async t => {
  const anonymous = harness(t, {admin: false});
  await anonymous.settle();
  await anonymous.output.refreshAll();
  await anonymous.settle();
  assert.equal(anonymous.events.some(event => event.kind === 'complement'), false,
    'anonymous viewers must not call the admin-only complement path');
  assert.ok(anonymous.events.some(event => event.kind === 'saved-result'));

  const admin = harness(t, {admin: true});
  await admin.settle();
  await admin.output.refreshAll();
  await admin.settle();
  assert.ok(admin.events.some(event => event.kind === 'complement'),
    'the admin explicit refresh may complement externally');
});

test('viewing starts no forecast generation or saving', {timeout: 2000}, async t => {
  const h = harness(t);
  await h.settle();
  await h.output.refreshAll();
  await h.settle();
  const source = readFileSync(new URL('../src/pages/RaceDetail.jsx', import.meta.url), 'utf8');
  for (const forbidden of ['generateAndSavePrediction', 'generateV', 'ensureV', 'functions.invoke']) {
    assert.equal(source.includes(forbidden), false, `RaceDetail must not start ${forbidden} while viewing`);
  }
  assert.equal(h.state.loading, false);
});