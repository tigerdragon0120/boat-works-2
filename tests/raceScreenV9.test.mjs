// レース画面(V9統一)の静的検査。
// /race/:id と開催場画面が同じ RaceScreen を使い、旧V6の生成・読取・パネルへ
// 到達しないことを確認する(実行時の予想・データには触れない)。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';

const read=(path)=>readFile(path,'utf8');
const exists=async(path)=>{try{await access(path);return true}catch{return false}};

const LEGACY=['getV61Stages','getV62Stages','getV63Stages','getV64Stages','getV65Stages',
  'ensureV61Final','ensureV62Final','ensureV63Final','ensureV64Final','ensureV65Final',
  'generateV61PredictionForRace','generateV62PredictionForRace','generateV63PredictionForRace',
  'generateV64PredictionForRace','generateV65PredictionForRace','PredictionPanel'];

test('neither race screen imports the legacy V6 engine or its panel',async()=>{
  for(const path of ['src/pages/RaceDetail.jsx','src/pages/Venue.jsx']){
    const text=await read(path);
    for(const token of LEGACY) assert.equal(text.includes(token),false,`${path} must not reference ${token}`);
    assert.equal(text.includes('@/lib/predictionService'),false,`${path} must not import the prediction engine`);
    assert.equal(text.includes('@/components/race/EntryTable'),false,`${path} must render the shared screen instead`);
  }
});

test('both screens render the same shared race screen',async()=>{
  const detail=await read('src/pages/RaceDetail.jsx');
  const venue=await read('src/pages/Venue.jsx');
  for(const text of [detail,venue]){
    assert.ok(text.includes('@/components/race/RaceScreen'));
    assert.ok(text.includes('<RaceScreen'));
  }
  const screen=await read('src/components/race/RaceScreen.jsx');
  for(const part of ['RaceFlowSimulation','EntryTable','RaceResultCard','UnifiedRaceView','onForecastSnapshots']){
    assert.ok(screen.includes(part),`RaceScreen must keep ${part}`);
  }
  // 保存予想の読み取りはV8RaceJourney(現行V9)だけが行い、その結果を共有する。
  assert.ok(screen.includes('snapshots?.race_id === race.id'));
});

test('the detail URL keeps R selection, venue link and next-race navigation',async()=>{
  const detail=await read('src/pages/RaceDetail.jsx');
  assert.ok(detail.includes('/venue/${venueCode}?date='),'venue link');
  assert.ok(detail.includes('to={`/race/${r.id}`}'),'race tabs');
  assert.ok(detail.includes('navigate(`/race/${nextOpenRace.id}`)'),'next race');
  assert.ok(detail.includes('nextOpenRace'),'next race data');
});

test('the detail load is guarded against switching, unmount and errors',async()=>{
  const detail=await read('src/pages/RaceDetail.jsx');
  assert.ok(detail.includes('viewSeq'),'stale request guard');
  assert.ok(detail.includes('alive = false'),'unmount guard');
  assert.ok(detail.includes('setError('),'error state');
  assert.ok(detail.includes('setLoading(false)'),'loading always resolves');
  // 予想の再取得pollは撤去し、保存値(出走表・結果)だけを20秒/90秒で読み直す。
  assert.ok(detail.includes('nearDeadline ? 20000 : 90000'),'saved-value polling only');
  assert.equal(detail.includes('useV8Dashboard'),false,'the journey keeps its single forecast read');
  assert.equal(detail.includes('ensureV'),false,'no legacy auto generation');
});

test('the entry table shows only real entry data (odds/tickets live in the V9 panels)',async()=>{
  const table=await read('src/components/race/EntryTable.jsx');
  assert.match(table,/const subTabs = \["出走表", "直前情報"\];/,'only real entry data tabs remain');
  for(const removed of ['BetTicketView','OddsView','TrifectaView','BoatEvalView','buildSelectedTickets']){
    assert.equal(table.includes(removed),false,`EntryTable must not keep ${removed}`);
  }
  assert.equal(table.includes('@/lib/predictionService'),false,'no prediction engine import');
  for(const keep of ['出走表','直前情報','得点率早見','LanePast10Table','StartTimingPanel','枠番過去10走']){
    assert.ok(table.includes(keep),`EntryTable must keep ${keep}`);
  }
});

test('entry reads moved to a light read-only module without changing normalisation',async()=>{
  const light=await read('src/lib/raceScreenRead.js');
  assert.ok(light.includes('export async function getRaceEntries'));
  assert.ok(light.includes('export async function readVenueRaceList'));
  assert.ok(light.includes('entryCompleteness'),'completeness ordering preserved');
  assert.ok(light.includes('race_key: raceKey'),'race_key recovery preserved');
  assert.equal(light.includes('predictionEngine'),false);
  const service=await read('src/lib/predictionService.js');
  assert.ok(service.includes("import { getRaceEntries } from \"@/lib/raceScreenRead\""));
  assert.ok(service.includes('export { getRaceEntries }'),'existing import path still works');
  assert.equal(service.includes('function dedupeEntries'),false,'no duplicated dedupe logic');
});

test('the legacy prediction panel file is gone',async()=>{
  assert.equal(await exists('src/components/race/PredictionPanel.jsx'),false);
});

test('venue keeps its saved-view refresh, result card and supplement path',async()=>{
  const venue=await read('src/pages/Venue.jsx');
  for(const keep of ['refreshPredictions','completeRaceData','getRaceResult','fetchOnlineData','readVenueRaceList','listNotice','nextOpenRace']){
    assert.ok(venue.includes(keep),`Venue must keep ${keep}`);
  }
});