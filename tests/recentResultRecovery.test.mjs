import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {missingResultTargets} from '../base44/shared/racerHistoryBackfill.js';
import {isValidTrifecta} from '../base44/shared/resultEvidenceRules.js';
const date='2026-12-18', today='2026-12-19';
const race={id:'ashiya10',race_key:date+'_21_10',race_date:date,venue_code:'21',race_number:10,status:'scheduled',deadline:date+'T13:07:00+09:00'};
const fetched={source:'BOATCAST',complete:true,fetched_at:today+'T00:05:00Z',result:{result_trifecta:'1-2-3',payout:1000,boats:Array.from({length:6},(_,i)=>({boat_number:i+1,finish_order:i+1}))}};
const source=readFileSync(new URL('../base44/functions/racerHistoryBackfill/entry.ts',import.meta.url),'utf8');
const start=source.indexOf('async function recoverMissingResults('),end=source.indexOf('\nfunction buildPlans(',start);
function setup({existing=[],incoming=fetched,writeLost=false}={}){
  const rows=structuredClone(existing), calls=[];
  const sr={Race:{get:async()=>race},RaceResult:{create:async doc=>{
    calls.push('create');
    const saved={...doc,id:'saved'};
    if(!writeLost)rows.push(saved);return saved;
  }}};
  const deps={missingResultTargets,isValidTrifecta,statusOf:e=>e.status,
    readV8Rows:async()=>structuredClone(rows),resolveRaceResult:async()=>{calls.push('fetch');return incoming;},
    recordResultProvenance:async()=>calls.push('provenance'),RESULT_ENDPOINTS:{BOATCAST:'BOATCAST'},
    syncFinishedRace:async()=>calls.push('finish')};
  const run=new Function(...Object.keys(deps),stripTypeScriptTypes(source.slice(start,end))+'\nreturn recoverMissingResults;')(...Object.values(deps));
  return {calls,rows,run:()=>run(sr,{races:[race],results:[]},date,today,4)};
}
test('未取得1Rだけ公式結果の取得・全件保存確認・状態同期',async()=>{
  const h=setup(), out=await h.run();
  assert.deepEqual(h.calls,['fetch','create','provenance','finish']);
  assert.equal(out[0].status,'RECOVERED');
  assert.equal(h.rows[0].finished_at,fetched.fetched_at);
});
test('既存結果が見つかった場合に再取得や上書きをしない',async()=>{
  const h=setup({existing:[{id:'old',race_id:race.id}]}),out=await h.run();
  assert.deepEqual(h.calls,[]);assert.equal(out[0].status,'ALREADY_SAVED');
});
test('公式結果詳細が欠損した場合は書かない',async()=>{
  const h=setup({incoming:{...fetched,complete:false}}),out=await h.run();
  assert.deepEqual(h.calls,['fetch']);assert.equal(out[0].status,'SOURCE_INCOMPLETE');
});
test('保存未確認では状態をfinishedにせず証跡も追加しない',async()=>{
  const h=setup({writeLost:true}),out=await h.run();
  assert.deepEqual(h.calls,['fetch','create']);assert.equal(out[0].status,'WRITE_UNCONFIRMED');
});
