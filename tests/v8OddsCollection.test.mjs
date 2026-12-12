import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ODDS_COLLECTION_REVISION, ODDS_SLOTS, SCHEDULE_CADENCE_MS, currentOddsSlot, inspectOddsMap, planOddsCapture,
  buildOddsObservation, collectionSlotCoverage, collectLiveOddsObservations, reusableOddsObservation, summarizeOddsModes,
} from '../base44/shared/v8OddsCollection.js';

const cutoff = Date.parse('2026-12-02T03:00:00Z');
const race = extra => ({ id:'r1', race_key:'2026-12-02_03_01', race_date:'2026-12-02',
  deadline:new Date(cutoff).toISOString(), status:'scheduled', exhibition_ready:true, ...extra });
const iso = ms => new Date(ms).toISOString();
function allOdds(excluded = []) {
  const out = {};
  const boats = [1,2,3,4,5,6].filter(n => !excluded.includes(n));
  for (const first of boats) for (const second of boats) for (const third of boats)
    if (first !== second && second !== third && first !== third) out[`${first}-${second}-${third}`] = 12.5;
  return out;
}
function memoryStore(seed = {}) {
  const tables = { V8ResearchDay:structuredClone(seed.days || []), OddsSnapshot:structuredClone(seed.snapshots || []) };
  let serial = 0;
  const entity = name => ({
    async filter(query) { return structuredClone(tables[name].filter(row => Object.entries(query).every(([key,value]) => row[key] === value))); },
    async create(value) { const row = {...structuredClone(value),id:`${name}_${++serial}`}; tables[name].push(row); return structuredClone(row); },
    async update(id, patch) { const row = tables[name].find(item => item.id === id); assert.ok(row); Object.assign(row,structuredClone(patch)); return structuredClone(row); },
  });
  return { sr:{ V8ResearchDay:entity('V8ResearchDay'), OddsSnapshot:entity('OddsSnapshot') }, tables };
}

test('slot boundaries are explicit and cutoff leaves no LIVE slot', () => {
  assert.equal(currentOddsSlot(race(),cutoff-11*60000).slot,'EARLY');
  assert.equal(currentOddsSlot(race(),cutoff-10*60000).slot,'T10');
  assert.equal(currentOddsSlot(race(),cutoff-5*60000).slot,'LATE');
  assert.equal(currentOddsSlot(race(),cutoff-2*60000).slot,'LATE');
  assert.equal(currentOddsSlot(race(),cutoff-60000).reason,'LIVE_CUTOFF_PASSED');
  assert.equal(currentOddsSlot(race({status:'finished'}),cutoff-9*60000).reason,'RACE_CLOSED');
});

test('every capture window covers one cadence, and a guarantee needs twice that', () => {
  // A narrower window cannot be hit reliably by a five-minute schedule, which is
  // what made the old three-minute and one-minute windows mostly missing.
  assert.equal(SCHEDULE_CADENCE_MS,5*60000);
  for(const slot of ODDS_SLOTS) assert.ok(slot.open_ms-slot.close_ms>=SCHEDULE_CADENCE_MS,slot.name);
  const quality=collectionSlotCoverage({races:[race()],state:{races:{}},now:cutoff-20*60000});
  // A window exactly one cadence wide still loses a race when a run is delayed,
  // skipped or slow, so capture is not reported as guaranteed.
  assert.equal(quality.capture_guaranteed,false);
  assert.equal(quality.narrowest_window_seconds,300);
  assert.equal(quality.configured_cadence_seconds,300);
  assert.equal(quality.guarantee_basis,'narrowest_window_seconds >= 2 x configured_cadence_seconds');
});

test('normal field needs all120 valid odds; known scratch needs60', () => {
  const odds = allOdds();
  assert.equal(inspectOddsMap(odds,race()).expected_count,120);
  delete odds['6-5-4'];
  assert.equal(inspectOddsMap(odds,race()).complete,false);
  assert.equal(inspectOddsMap(odds,race()).reason,'ODDS_INCOMPLETE');
  assert.equal(inspectOddsMap(allOdds([6]),race({scratched_boats:[6]})).expected_count,60);
  assert.equal(inspectOddsMap(allOdds([6]),race({scratched_boats:[6]})).complete,true);
  assert.equal(inspectOddsMap({...allOdds(), '1-2-3':0},race()).reason,'ODDS_INVALID');
  assert.equal(inspectOddsMap({...allOdds(), __synthetic:true},race()).reason,'SYNTHETIC_ODDS');
});

test('observation retains actual response time and cannot backdate a late response', () => {
  const before = cutoff-121000, after = cutoff-119000;
  const built = buildOddsObservation({race:race(),odds:allOdds(),requestStartedAt:iso(before),fetchedAt:iso(after),availableAt:iso(after+50)});
  assert.equal(built.ok,true);
  assert.equal(built.record.observation_slot,'LATE');
  assert.equal(built.record.captured_at,iso(after));
  assert.equal(built.record.target_seconds_to_deadline,120);
  assert.equal(built.record.seconds_to_deadline,119);
  assert.equal(buildOddsObservation({race:race(),odds:allOdds(),requestStartedAt:iso(cutoff-65000),
    fetchedAt:iso(cutoff-59000),availableAt:iso(cutoff-58000)}).ok,false);
  assert.equal(buildOddsObservation({race:race(),odds:allOdds(),requestStartedAt:iso(before),
    fetchedAt:'2026-12-02T02:58:00',availableAt:iso(after)}).reason,'OBSERVATION_TIME_INVALID');
});

test('deadline revisions invalidate old slot identity and retry limit is per slot', () => {
  const now = cutoff-9*60000;
  const current = currentOddsSlot(race(),now);
  const exhausted = {observation_key:current.observation_key,attempts:3,status:'EXHAUSTED'};
  assert.equal(planOddsCapture({race:race(),now,slotState:exhausted}).reason,'ATTEMPTS_EXHAUSTED');
  assert.equal(planOddsCapture({race:race(),now:cutoff-4*60000,slotState:exhausted}).should_fetch,true);
  assert.equal(planOddsCapture({race:race({deadline:iso(cutoff+60000)}),now,slotState:exhausted}).should_fetch,true);
  assert.equal(planOddsCapture({race:race(),now,slotState:{...exhausted,attempts:1,next_retry_at:iso(now+10000)}}).reason,'RETRY_BACKOFF');
});

test('same slot is idempotent; same prices at next slot get a truthful new observation', async () => {
  let at = cutoff-9*60000, calls=0;
  const {sr,tables}=memoryStore();
  const run = () => collectLiveOddsObservations({sr,raceDate:'2026-12-02',races:[race()],now:()=>at,
    budgetDeadline:at+20000,fetchOdds:async()=>{calls++;return {ok:true,odds_map:allOdds(),fetched_at:iso(at)};}});
  const first=await run();
  assert.equal(first.saved,1); assert.equal(calls,1);
  assert.equal(tables.OddsSnapshot.filter(row=>row.stage==='EARLY').length,1);
  assert.equal((await run()).saved,0); assert.equal(calls,1);
  at=cutoff-4*60000;
  const second=await run();
  assert.equal(second.saved,1); assert.equal(calls,2);
  const finals=tables.OddsSnapshot.filter(row=>row.stage==='FINAL');
  assert.equal(finals.length,2);
  assert.equal(finals[0].content_hash,finals[1].content_hash);
  assert.notEqual(finals[0].observation_key,finals[1].observation_key);
  assert.notEqual(finals[0].captured_at,finals[1].captured_at);
});

test('partial and failed responses retry at most three times per window', async () => {
  let at=cutoff-10*60000,calls=0;
  const {sr,tables}=memoryStore();
  const partial=allOdds(); delete partial['1-2-3'];
  const run=()=>collectLiveOddsObservations({sr,raceDate:'2026-12-02',races:[race()],now:()=>at,budgetDeadline:at+20000,
    fetchOdds:async()=>{calls++;return {ok:true,odds_map:partial,fetched_at:iso(at)};}});
  assert.equal((await run()).incomplete,1);
  await run(); assert.equal(calls,1);
  at+=60000;await run();at+=60000;await run();at+=60000;await run();
  assert.equal(calls,3); assert.equal(tables.OddsSnapshot.length,0);
  assert.equal(tables.V8ResearchDay[0].odds_collection.races[race().race_key].slots.T10.status,'EXHAUSTED');
  at=cutoff-4*60000;await run();assert.equal(calls,4);
});

test('durable saved observation recovers after interrupted READY update without fetching', async () => {
  const at=cutoff-9*60000;
  const built=buildOddsObservation({race:race(),odds:allOdds(),requestStartedAt:iso(at-50),fetchedAt:iso(at),availableAt:iso(at)}).record;
  const record={...built,id:'existing'};
  const {sr,tables}=memoryStore({snapshots:[record]});
  const result=await collectLiveOddsObservations({sr,raceDate:'2026-12-02',races:[race()],now:()=>at,
    budgetDeadline:at+20000,fetchOdds:async()=>{assert.fail('must reuse recorded HTTP response');}});
  assert.equal(result.reused,1); assert.equal(result.saved,0);
  assert.equal(tables.V8ResearchDay[0].odds_collection.races[race().race_key].slots.T10.status,'READY');
  assert.equal(reusableOddsObservation({...record,available_at:iso(at+1)},race(),built.observation_key,at),false);
});

test('the final attempt remains recoverable and restores the original EARLY anchor', async () => {
  const captured=cutoff-9*60000,at=captured+60000;
  const built=buildOddsObservation({race:race(),odds:allOdds(),requestStartedAt:iso(captured-50),
    fetchedAt:iso(captured),availableAt:iso(captured)}).record;
  const {sr,tables}=memoryStore({ snapshots:[{...built,id:'stored_response'}], days:[{
    id:'existing_day',race_date:'2026-12-02',odds_collection:{revision:ODDS_COLLECTION_REVISION,races:{
      [race().race_key]:{slots:{T10:{observation_key:built.observation_key,status:'PENDING',attempts:3,
        next_retry_at:iso(captured+45000)}}}},totals:{}} }] });
  const result=await collectLiveOddsObservations({sr,raceDate:'2026-12-02',races:[race()],now:()=>at,
    budgetDeadline:at+20000,fetchOdds:async()=>{assert.fail('stored final attempt must not be fetched again');}});
  assert.equal(result.reused,1);assert.equal(result.http_requests,0);
  const anchor=tables.OddsSnapshot.find(row=>row.stage==='EARLY');
  assert.equal(anchor.captured_at,iso(captured));assert.equal(anchor.available_at,iso(captured));
  assert.equal(tables.V8ResearchDay[0].odds_collection.races[race().race_key].slots.T10.status,'READY');
});

test('failed HTTP responses consume a bounded attempt and preserve durable retry delay', async () => {
  let at=cutoff-10*60000,calls=0;
  const {sr,tables}=memoryStore();
  const run=()=>collectLiveOddsObservations({sr,raceDate:'2026-12-02',races:[race()],now:()=>at,budgetDeadline:at+20000,
    fetchOdds:async()=>{calls++;return {ok:false,reason:'ODDS_HTTP_503'};}});
  assert.equal((await run()).failed,1);
  assert.equal(tables.V8ResearchDay[0].odds_collection.races[race().race_key].slots.T10.next_retry_at,iso(at+45000));
  await run();assert.equal(calls,1);
  at+=60000;await run();at+=60000;await run();at+=60000;await run();
  assert.equal(calls,3);assert.equal(tables.OddsSnapshot.length,0);
  assert.equal(tables.V8ResearchDay[0].odds_collection.races[race().race_key].slots.T10.last_reason,'ODDS_HTTP_503');
});

test('coverage includes every race and does not turn a missed slot into backfilled LIVE', () => {
  const later=race({id:'r2',race_key:'later',deadline:iso(cutoff+60*60000)});
  const quality=collectionSlotCoverage({races:[race(),later],state:{races:{}},now:cutoff});
  assert.equal(quality.expected_races,2);
  // 締切を過ぎたレースは回収できないため、処理待ちではなく期限超過として数える。
  assert.equal(quality.slots.LATE.missed,0);
  assert.equal(quality.slots.LATE.expired,1);
  assert.equal(quality.expired_races,1);
  assert.equal(quality.pending_races,0);
  assert.equal(quality.slots.LATE.not_due,1);
  assert.equal(quality.backfilled_live_observations,0);
});

test('bounded worker reserves time for saves and makes no request after cutoff', async () => {
  const at=cutoff-59000;
  const {sr,tables}=memoryStore();
  const result=await collectLiveOddsObservations({sr,raceDate:'2026-12-02',races:[race()],now:()=>at,budgetDeadline:at+20000,
    fetchOdds:async()=>{assert.fail('after cutoff');}});
  assert.equal(result.request_attempts,0);assert.equal(tables.OddsSnapshot.length,0);
  const low=await collectLiveOddsObservations({sr,raceDate:'2026-12-02',races:[race()],now:()=>at,budgetDeadline:at+1000,
    fetchOdds:async()=>{assert.fail('no work budget');}});
  assert.equal(low.reason,'COLLECTOR_TIME_BUDGET');
});

test('collection state has a stable revision and complete snapshot metadata', async () => {
  const at=cutoff-110000,{sr,tables}=memoryStore();
  const result=await collectLiveOddsObservations({sr,raceDate:'2026-12-02',races:[race()],now:()=>at,budgetDeadline:at+20000,
    fetchOdds:async()=>({ok:true,odds_map:allOdds(),fetched_at:iso(at),source_url:'https://example.test/official-odds'})});
  const final=tables.OddsSnapshot.find(row=>row.stage==='FINAL');
  assert.equal(final.valid_combinations,120);assert.equal(final.record_mode,'LIVE');
  assert.equal(final.fetched_at,iso(at));assert.equal(final.available_at,iso(at));
  assert.equal(final.collector_revision,ODDS_COLLECTION_REVISION);
  assert.equal(result.collection_quality.slots.LATE.complete,1);
  assert.equal(tables.V8ResearchDay[0].odds_collection_quality.expected_races,1);
});

test('legacy captures are counted separately and never reported as missing', () => {
  const modes = summarizeOddsModes([
    { race_key:'a', observation_key:'k', collector_revision:ODDS_COLLECTION_REVISION },
    { race_key:'b' },
    { race_key:'b' },
    { race_key:'c', observation_key:'k2' },
  ]);
  assert.equal(modes.current_observations,2);
  assert.equal(modes.legacy_observations,2);
  assert.deepEqual(modes.legacy_races,['b']);
  assert.equal(modes.current_race_count,2);
  const quality = collectionSlotCoverage({ races:[race({race_key:'b'})], state:{races:{}},
    now:cutoff-9*60000, legacyRaceKeys:['b'] });
  assert.equal(quality.slots.T10.legacy_complete,1);
  assert.equal(quality.slots.T10.missing,0);
  assert.equal(quality.slots.EARLY.legacy_complete,1);
  assert.equal(quality.slots.LATE.not_due,1);
  assert.equal(quality.pending_races,0);
  assert.equal(quality.legacy_races,1);
});

test('coverage separates work still possible from deadlines already passed', () => {
  const open=race({race_key:'open',deadline:iso(cutoff+30*60000)});
  const windowed=race({race_key:'windowed',deadline:iso(cutoff+8*60000)});
  const closed=race({race_key:'closed',deadline:iso(cutoff-5*60000)});
  const quality=collectionSlotCoverage({races:[open,windowed,closed],state:{races:{}},now:cutoff});
  // 窓がまだ来ていないレースは処理待ちに数えない。
  assert.equal(quality.slots.EARLY.not_due,1);
  assert.equal(quality.slots.EARLY.missed,1);
  // 窓を逃したが締切前のレースだけが処理待ち。
  assert.equal(quality.pending_races,1);
  assert.equal(quality.slots.T10.retry_pending,1);
  // 締切を過ぎたレースは期限超過として分ける。
  assert.equal(quality.expired_races,1);
  assert.equal(quality.slots.EARLY.expired,1);
  assert.equal(quality.missing_reasons.DEADLINE_PASSED_WITHOUT_CAPTURE,3);
});