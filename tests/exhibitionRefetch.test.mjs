// 展示未取得時の「再読込」(全閲覧者・保存値のみ)と「展示情報を再取得」(管理者・対象1レース)の配線。
// 実データ・ネットワーク・書込は使わない。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const entry = read('base44/functions/fetchOnlineData/entry.ts');
const helper = entry.slice(entry.indexOf('async function refetchExhibitionForRace'), entry.indexOf('export default async function'));
const handler = entry.slice(entry.indexOf('export default async function'));

test('対象指定モードは実在レースと日付・場・Rを照合し、1レースだけを対象にする', () => {
  assert.match(handler, /fetch_type === 'exhibition' && body\.targeted === true/);
  assert.ok(handler.includes("if (!race_id) return Response.json({ok: false, status: 'invalid'"));
  assert.ok(handler.includes("status: 'not_found'"));
  assert.ok(handler.includes("status: 'mismatch'"));
  assert.ok(handler.includes('buildRaceKey(race_date, vc, rn)'));
  assert.ok(handler.includes('refetchExhibitionForRace(base44, race, {raceDate: race_date'));
  // 全日・全場を走査しない(対象レース1件だけを扱う)。
  assert.equal(helper.includes('.filter({'), false);
});

test('締切後・終了・中止は取得せず、保存済みの再読込に留める', () => {
  assert.ok(handler.includes("['finished', 'cancelled'].includes(race.status) || (Number.isFinite(targetDeadline) && Date.now() >= targetDeadline)"));
  assert.ok(handler.includes("status: 'closed'"));
});

test('同一レースの同時実行を排他し、取得元の拒否を既存のsource accessで抑止する', () => {
  assert.ok(helper.includes("acquireLock(base44, 'EXHIBITION_REFETCH_' + race.id"));
  assert.ok(helper.includes('await releaseLock(base44, lock)'));
  assert.ok(helper.includes('readSourceAccess(sr, raceDate)'));
  assert.ok(helper.includes("isProviderBlocked(access.map, 'BOATRACE')"));
  assert.ok(helper.includes("isProviderBlocked(access.map, 'BOATCAST')"));
  assert.ok(helper.includes('noteProviderResult'));
  assert.ok(helper.includes('saveSourceAccess'));
  // 既存の取得・保存処理を再利用し、独自の保存経路やLIVE生成を増やさない。
  assert.ok(helper.includes('fetchExhibitionSource({race, entries'));
  assert.ok(helper.includes('processExhibition(base44, race, acquired.data'));
  assert.equal(helper.includes('runV8LiveGeneration'), false);
});

test('カードの再読込は保存済みの参照だけを更新する', () => {
  const journey = read('src/components/liveV8/V8RaceJourney.jsx');
  assert.ok(journey.includes('onReloadSaved'));
  assert.ok(journey.includes('await Promise.all([refresh(),Promise.resolve(onReloadSaved?.())])'));
  assert.equal(journey.includes('setInterval'), false, '再読込でポーリングを増やさない');
  const raceDetail = read('src/pages/RaceDetail.jsx');
  assert.equal(raceDetail.includes('fetchOnlineData'), false, '再読込は外部取得を呼ばない');
  assert.ok(raceDetail.includes('await Promise.all([readEntries({ force: true }), readResult()])'));
  const venue = read('src/pages/Venue.jsx');
  assert.ok(venue.includes('onReloadSaved={() => refreshPredictions({ force: true })}'));
});

test('展示の再取得は管理者の明示操作だけが起動する', () => {
  const journey = read('src/components/liveV8/V8RaceJourney.jsx');
  assert.ok(journey.includes('if(!admin||refetching||raceClosed||!currentRace?.id)return;'));
  assert.ok(journey.includes('refetch={{available:admin,running:refetching,closed:raceClosed'));
  const service = read('src/lib/exhibitionRefetch.js');
  assert.ok(service.includes('targeted: true'));
  assert.ok(service.includes('race_id: race.id'));
  for (const key of ['race_date', 'venue_code', 'race_number']) assert.ok(service.includes(key), `対象指定に ${key} を含める`);
  const card = read('src/components/liveV8/ForecastCardActions.jsx');
  assert.ok(card.includes('再読込'));
  assert.ok(card.includes('展示情報を再取得'));
  assert.ok(card.includes('refetch?.available'));
  assert.ok(card.includes('外部取得なし'));
});