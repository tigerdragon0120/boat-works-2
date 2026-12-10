import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('live race views do not mount or watch V7',()=>{
  for(const p of ['src/components/liveV7/UnifiedRaceView.jsx','src/pages/RaceDetail.jsx']){
    const s=read(p);assert.doesNotMatch(s,/LiveV7Panel|liveV7\.watch|V7の保存予想・従来の判定/);
    assert.match(s,/<V8RaceJourney\b/);
  }
});
test('global layout does not start the V7 result monitor',()=>{
  assert.doesNotMatch(read('src/components/Layout.jsx'),/V7ResultMonitor/);
});
