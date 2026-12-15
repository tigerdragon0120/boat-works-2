import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('live race views do not mount or watch V7',()=>{
  // レース画面は共通のRaceScreen(V8RaceJourney)に統一したため、
  // 詳細URLはRaceScreen経由でV8RaceJourneyへ到達することを確認する。
  const unified=read('src/components/liveV7/UnifiedRaceView.jsx');
  assert.doesNotMatch(unified,/LiveV7Panel|liveV7\.watch|V7の保存予想・従来の判定/);
  assert.match(unified,/<V8RaceJourney\b/);
  const detail=read('src/pages/RaceDetail.jsx');
  assert.doesNotMatch(detail,/LiveV7Panel|liveV7\.watch|V7の保存予想・従来の判定/);
  assert.match(detail,/RaceScreen/);
  assert.match(read('src/components/race/RaceScreen.jsx'),/UnifiedRaceView/);
});
test('global layout does not start the V7 result monitor',()=>{
  assert.doesNotMatch(read('src/components/Layout.jsx'),/V7ResultMonitor/);
});