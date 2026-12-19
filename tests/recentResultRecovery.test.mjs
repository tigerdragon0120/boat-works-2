import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {missingResultTargets,str} from '../base44/shared/racerHistoryBackfill.js';
import {isValidTrifecta} from '../base44/shared/resultEvidenceRules.js';
import {hasCompleteResultDetails} from '../base44/shared/v8ResultDetails.js';
const date='2026-12-18', today='2026-12-19';
const race={id:'ashiya10',race_key:date+'_21_10',race_date:date,venue_code:'21',race_number:10,status:'scheduled',deadline:date+'T13:07:00+09:00'};
const fetched={source:'BOATCAST',complete:true,fetched_at:today+'T00:05:00Z',result:{result_trifecta:'1-2-3',payout:1000,boats:Array.from({length:6},(_,i)=>({boat_number:i+1,finish_order:i+1}))}};
const source=readFileSync(new URL('../base44/functions/racerHistoryBackfill/entry.ts',import.meta.url),'utf8');
const start=source.indexOf('async function recoverMissingResults('),end=source.indexOf('\nfunction buildPlans(',start);
function setup({existing=[],incoming=fetched,writeLost=false,official=null,officialOnly=false,loadedResults=[]}={}){
  const rows=structuredClone(existing), calls=[];
  const sr={Race:{get:async()=>race},RaceResult:{create:async doc=>{
    calls.push('create');
    const saved={...doc,id:'saved'};
    if(!writeLost)rows.push(saved);return saved;
  }}};
  const deps={missingResultTargets,str,isValidTrifecta,hasCompleteResultDetails,statusOf:e=>e.status,
    readV8Rows:async()=>structuredClone(rows),resolveRaceResult:async()=>{calls.push('fetch');return incoming;},
    recordResultProvenance:async()=>calls.push('provenance'),RESULT_ENDPOINTS:{BOATCAST:'BOATCAST'},
    syncFinishedRace:async()=>calls.push('finish'),
    fetchHtml:async()=>{calls.push('official');return official?{ok:true,html:'fixture'}:{ok:false,status:403};},
    buildUrl:()=>'fixture',parseResult:()=>({ok:true,data:{venues:[{results:[official]}]}})};
  const run=new Function(...Object.keys(deps),stripTypeScriptTypes(source.slice(start,end))+'\nreturn recoverMissingResults;')(...Object.values(deps));
  const entries=fetched.result.boats.map(boat=>({race_id:race.id,boat_number:boat.boat_number,registration_number:String(4000+boat.boat_number)}));
  return {calls,rows,run:()=>run(sr,{races:[race],results:loadedResults,entries},date,today,4,officialOnly)};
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
  assert.deepEqual(h.calls,['fetch','official']);assert.equal(out[0].status,'SOURCE_INCOMPLETE');
});
test('保存未確認では状態をfinishedにせず証跡も追加しない',async()=>{
  const h=setup({writeLost:true}),out=await h.run();
  assert.deepEqual(h.calls,['fetch','create']);assert.equal(out[0].status,'WRITE_UNCONFIRMED');
});

test('公式へのフォールバックは艇別結果・出走表の登録番号が一致した場合のみ採用',async()=>{
  const official={...fetched.result,details_complete:true,entries:fetched.result.boats.map(b=>({...b,registration_number:String(4000+b.boat_number)}))};
  const h=setup({official,officialOnly:true}),out=await h.run();
  assert.deepEqual(h.calls,['official','create','provenance','finish']);
  assert.equal(out[0].status,'RECOVERED');assert.equal(h.rows[0].source,'LOCAL');
  const invalid=setup({official:{...official,entries:official.entries.map((b,i)=>i===0?{...b,registration_number:'9999'}:b)},officialOnly:true});
  assert.equal((await invalid.run())[0].status,'SOURCE_INCOMPLETE');assert.deepEqual(invalid.calls,['official']);
});
test('保存済みの結果と状態の不一致は外部取得ゼロで同期する',async()=>{
  const saved={id:'old',race_id:race.id,...fetched.result,source:'BOATCAST',result_status:'RESULT_FINAL'};
  const h=setup({existing:[saved],loadedResults:[saved]});
  assert.equal((await h.run())[0].status,'STATUS_REPAIRED');assert.deepEqual(h.calls,['finish']);
});
