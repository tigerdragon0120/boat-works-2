// レース画面の主表示がV9保存LIVEだけを使うことの回帰テスト。
// 旧V8・締切後REPLAYで段階を埋めないこと、比較元もV9 LIVEに限ることを固定する。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {selectV9LiveJourney, v9EmptyState, isV9LiveRow} from '../src/components/liveV8/v8LiveV9View.js';

const RACE_ID = 'race-1';
const V9 = 'V9_FORECAST_1_ADAPTIVE';
const V8 = 'V8_FORECAST_15_MEET_FORM';
let seq = 0;
const row = (over = {}) => ({
  id: over.id || `f-${++seq}`,
  race_id: RACE_ID,
  race_key: '2026-12-15_07_04',
  stage: 'PRE',
  revision: V9,
  record_mode: 'LIVE',
  generated_at: '2026-12-15T00:00:00Z',
  exhibition_complete: true,
  research_tickets: ['1-2-3'],
  ...over,
});
const finalRow = (over = {}) => row({stage: 'FINAL', generated_at: '2026-12-15T05:00:00Z', ...over});
const select = (forecasts, replayForecasts = [], options = {}) =>
  selectV9LiveJourney({forecasts, replayForecasts, raceId: RACE_ID, ...options});

test('V9 LIVEの前日・当日・展示後だけを主表示に選ぶ', () => {
  const dayBefore = row({stage: 'DAY_BEFORE', generated_at: '2026-12-14T00:00:00Z'});
  const pre = row({stage: 'PRE'});
  const final = finalRow({comparison: {baseline_id: pre.id}});
  const journey = select([dayBefore, pre, final]);
  assert.equal(journey.dayBefore.id, dayBefore.id);
  assert.equal(journey.pre.id, pre.id);
  assert.equal(journey.final.id, final.id);
  assert.equal(journey.linked.id, pre.id, '比較元は同じV9 LIVEを採用する');
  assert.equal(journey.baseline.id, pre.id);
  assert.deepEqual(journey.legacy, []);
});

test('V9が1件も無いレースは全段階が未選択（旧版で埋めない）', () => {
  const journey = select([], []);
  assert.equal(journey.dayBefore, null);
  assert.equal(journey.pre, null);
  assert.equal(journey.final, null);
  assert.equal(journey.linked, null);
  assert.equal(journey.baseline, null);
  assert.deepEqual(journey.legacy, []);
});

test('旧V8だけのレースは主表示に出さず、研究記録へ分離する', () => {
  const legacyPre = row({revision: V8, stage: 'PRE'});
  const legacyFinal = finalRow({revision: V8});
  const journey = select([legacyPre, legacyFinal]);
  assert.equal(journey.pre, null, '旧V8のPREを主表示に使わない');
  assert.equal(journey.final, null, '旧V8のFINALを主表示に使わない');
  assert.equal(journey.baseline, null);
  assert.equal(journey.legacy.length, 2);
  assert.ok(journey.legacy.every(entry => !isV9LiveRow(entry)));
});

test('REPLAYだけのレースは主表示に出さず、研究記録へ分離する', () => {
  const replayPre = row({record_mode: 'REPLAY', revision: `${V9}_REPLAY_1`});
  const journey = select([], [replayPre]);
  assert.equal(journey.pre, null, '締切後REPLAYで事前段階を埋めない');
  assert.equal(journey.baseline, null);
  assert.equal(journey.legacy.length, 1);
  assert.equal(journey.legacy[0].id, replayPre.id);
});

test('旧版が混在してもV9 LIVEだけを採り、旧版は研究記録に残す', () => {
  const v9Pre = row({stage: 'PRE'});
  const legacyFinal = finalRow({revision: V8});
  const journey = select([v9Pre, legacyFinal]);
  assert.equal(journey.pre.id, v9Pre.id);
  assert.equal(journey.final, null, 'V9のFINALが無ければ旧V8で補完しない');
  assert.deepEqual(journey.legacy.map(entry => entry.id), [legacyFinal.id]);
});

test('V9が保存済みなら旧版より優先し、研究記録にも重複して出さない', () => {
  const v9Final = finalRow();
  const legacyPre = row({revision: V8});
  const journey = select([legacyPre, v9Final]);
  assert.equal(journey.final.id, v9Final.id);
  assert.deepEqual(journey.legacy.map(entry => entry.id), [legacyPre.id]);
});

test('比較元IDが旧版やREPLAYを指しても採用せず、V9 LIVEへ限定する', () => {
  const legacyPre = row({revision: V8});
  const replayPre = row({record_mode: 'REPLAY', revision: `${V9}_REPLAY_1`});
  const final = finalRow({comparison: {baseline_id: legacyPre.id}});
  const journey = select([legacyPre, final], [replayPre]);
  assert.equal(journey.linked, null, '旧版のIDは比較元にしない');
  assert.equal(journey.baseline, null);
  assert.ok(!journey.legacy.some(entry => entry.id === final.id));
  assert.deepEqual(journey.legacy.map(entry => entry.id).sort(), [legacyPre.id, replayPre.id].sort());
});

test('V9 LIVEの比較元が無くても、同じレースのV9 LIVE事前記録を基準に使う', () => {
  const v9Pre = row({stage: 'PRE'});
  const final = finalRow({comparison: {baseline_id: 'missing-legacy-id'}});
  const journey = select([v9Pre, final]);
  assert.equal(journey.linked, null);
  assert.equal(journey.baseline.id, v9Pre.id);
});

test('展示が揃っていないV9 FINALは主表示の展示後に使わない', () => {
  const partial = finalRow({exhibition_complete: false});
  const journey = select([partial]);
  assert.equal(journey.final, null);
});

test('別レースのV9記録は主表示にも研究記録にも混ぜない', () => {
  const otherRace = row({race_id: 'race-2'});
  const own = row({stage: 'PRE'});
  const journey = select([otherRace, own]);
  assert.equal(journey.pre.id, own.id);
  assert.deepEqual(journey.legacy, []);
  assert.ok(!journey.live.some(entry => entry.race_id === 'race-2'));
});

test('事前記録の表示切替（前日・当日）はV9 LIVEの中だけで選ぶ', () => {
  const dayBefore = row({stage: 'DAY_BEFORE', generated_at: '2026-12-14T00:00:00Z'});
  const pre = row({stage: 'PRE'});
  assert.equal(select([dayBefore, pre], [], {baseMode: 'DAY_BEFORE'}).baseline.id, dayBefore.id);
  assert.equal(select([dayBefore, pre], [], {baseMode: 'PRE'}).baseline.id, pre.id);
});

test('未保存の段階は未保存・取得待ちを明示し、旧版での補完を約束しない', () => {
  const race = {status: 'pre', exhibition_ready: false, deadline: '2026-12-15T07:53:00Z'};
  const pre = v9EmptyState({race, now: Date.parse('2026-12-15T00:00:00Z'), stage: 'PRE'});
  assert.equal(pre.step, '未保存');
  assert.match(pre.detail, /旧版や締切後の再計算では埋めません/);
  const final = v9EmptyState({race, now: Date.parse('2026-12-15T00:00:00Z'), stage: 'FINAL'});
  assert.equal(final.step, '展示待ち');
  const finished = v9EmptyState({race: {...race, status: 'finished'}, now: Date.parse('2026-12-15T12:00:00Z'), stage: 'FINAL'});
  assert.equal(finished.step, '未保存');
  assert.equal(/補完します/.test(finished.detail), false, '締切後に旧版で補完すると書かない');
  const unavailable = v9EmptyState({race, unavailable: true, stage: 'FINAL'});
  assert.equal(unavailable.step, '確認待ち');
});

test('レース画面は旧V8の買い目・判定パネルへ切り替えない', () => {
  const source = readFileSync(new URL('../src/components/liveV8/V8RaceJourney.jsx', import.meta.url), 'utf8');
  assert.equal(source.includes('V8OutcomeTicketPanel'), false);
  assert.equal(source.includes('V8FinalTicketPanel'), false);
  assert.ok(source.includes('selectV9LiveJourney'));
  assert.ok(source.includes('過去の研究記録'));
  assert.ok(source.includes('isV9LiveRow(row) && row.race_id===currentRace?.id'), '初回BUYもV9 LIVEに限定する');
  // 旧V8/REPLAYで段階を埋めるフォールバックが残っていないこと
  assert.equal(/latestStage\(replayRecords/.test(source), false);
  assert.equal(/latestStudyStage\(replayRecords/.test(source), false);
  assert.equal(source.includes('exhibitionForecastEmptyState'), false);
});