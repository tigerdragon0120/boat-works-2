// 選手研究室への導線(共通ルール)と見出しの版表記の検証。実データ・ネットワークは使わない。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normalizeRacerNumber,resolveRacerIdentity,raceReturnPath,racerLabLink} from '../src/lib/racerLink.js';
import {forecastStageLabel,forecastVersion} from '../src/lib/forecastStageLabel.js';

const race={id:'r1',venue_code:14,race_date:'2026-12-16',race_number:3};
const entry=(reg,name='山田 太郎 東京/江東',extra={})=>({race_id:'r1',boat_number:3,registration_number:reg,player_name:name,...extra});
const snap=(reg,name='山田 太郎 東京/江東')=>({boat_number:3,registration_number:reg,player_name:name});

test('登録番号は全角数字と空白を除いて正規化する',()=>{
  assert.equal(normalizeRacerNumber('１２３４'),'1234');
  assert.equal(normalizeRacerNumber(' 12 34　'),'1234');
  assert.equal(normalizeRacerNumber(null),'');
});

test('出走表と保存予想の登録番号が一致する行だけリンクできる',()=>{
  const id=resolveRacerIdentity({entry:entry('1234'),snapshot:snap('１２３４')});
  assert.equal(id.status,'matched');
  assert.equal(id.registration,'1234');
  assert.equal(id.linkable,true);
});

test('登録番号が食い違う行はリンクせず、現在の出走選手の氏名を表示する',()=>{
  const id=resolveRacerIdentity({entry:entry('1234','佐藤 次郎 大阪/堺'),snapshot:snap('5678','山田 太郎 東京/江東')});
  assert.equal(id.status,'conflict');
  assert.equal(id.linkable,false);
  assert.equal(id.registration,'');
  assert.equal(id.name,'佐藤 次郎','予想時の氏名で別人を表示しない');
  assert.equal(id.snapshotName,'山田 太郎');
});

test('出走表だけに登録番号がある行は出走表を根拠にリンクする',()=>{
  const id=resolveRacerIdentity({entry:entry('1234'),snapshot:null});
  assert.equal(id.status,'entry_only');
  assert.equal(id.registration,'1234');
});

test('出走表が無く保存予想だけの艇は、予想に記録された登録番号でリンクする',()=>{
  const id=resolveRacerIdentity({entry:null,snapshot:snap('5678')});
  assert.equal(id.status,'snapshot_only');
  assert.equal(id.registration,'5678');
  assert.equal(id.name,'山田 太郎');
});

test('出走表に登録番号が無い艇は、予想の値で補わずリンクしない',()=>{
  const id=resolveRacerIdentity({entry:entry('', '山田 太郎'),snapshot:snap('5678')});
  assert.equal(id.status,'unverified');
  assert.equal(id.linkable,false);
  assert.equal(resolveRacerIdentity({}).status,'missing');
});

test('支部と出身地は氏名から分離し、公式の支部があればそちらを採る',()=>{
  const parsed=resolveRacerIdentity({entry:entry('1234')});
  assert.equal(parsed.name,'山田 太郎');
  assert.equal(parsed.branch,'東京');
  assert.equal(parsed.birthplace,'江東');
  assert.equal(resolveRacerIdentity({entry:entry('1234','山田 太郎',{branch_name:'群馬'})}).branch,'群馬');
});

test('戻り先は開催場画面では日付とレース番号まで固定する',()=>{
  assert.equal(raceReturnPath(race,{pathname:'/venue/14'}),'/venue/14?date=2026-12-16&race=3');
  assert.equal(raceReturnPath(race,{pathname:'/race/r1'}),'/race/r1');
  assert.equal(raceReturnPath({...race,id:null},{pathname:'/venue/14'}),'/venue/14?date=2026-12-16&race=3');
});

test('選手研究室へのリンクは戻り先をURLエンコードして状態も持たせる',()=>{
  const link=racerLabLink('1234',{race,tab:3,location:{pathname:'/venue/14'}});
  assert.equal(link.to,'/racer-lab/1234?from=%2Fvenue%2F14%3Fdate%3D2026-12-16%26race%3D3');
  assert.deepEqual(link.state,{flowReturn:{from:'/venue/14?date=2026-12-16&race=3',tab:3}});
  assert.equal(racerLabLink('',{race}),null);
  assert.equal(racerLabLink('abcd',{race}),null);
});

test('見出しの版は保存予想のrevisionから決める',()=>{
  assert.equal(forecastVersion('V9_FORECAST_1_ADAPTIVE'),'V9');
  assert.equal(forecastVersion('V8_FORECAST_15_MEET_FORM'),'V8');
  assert.equal(forecastVersion(''),'');
  assert.equal(forecastStageLabel({forecast:{revision:'V9_FORECAST_1_ADAPTIVE'},final:true}),'V9 展示後');
  assert.equal(forecastStageLabel({forecast:{revision:'V9_FORECAST_1_ADAPTIVE',record_mode:'REPLAY'},final:true}),'V9 展示後・事後研究');
  assert.equal(forecastStageLabel({forecast:{revision:'V8_FORECAST_15_MEET_FORM'},final:false}),'V8 事前');
  assert.equal(forecastStageLabel({forecast:{revision:null},final:false}),'事前');
  assert.equal(forecastStageLabel({forecast:null}),'予想なし');
});

test('展開表示と出走表は共通ルールでリンクし、未校正の説明と再生を残す',()=>{
  const read=p=>readFileSync(new URL(`../${p}`,import.meta.url),'utf8');
  const rows=read('src/components/race/FlowRows.jsx');
  assert.ok(rows.includes("from '@/lib/racerLink'"));
  assert.ok(rows.includes('racerLabLink(id.registration'));
  assert.ok(rows.includes('min-h-11'),'行のタップ領域を44px以上にする');
  assert.ok(rows.includes('未校正の参考値'));
  assert.ok(rows.includes('登録番号を確認できません'));
  assert.ok(rows.includes('予想時と出走選手が異なります'));
  const table=read('src/components/race/EntryTable.jsx');
  assert.ok(table.includes('racerLabLink(who.registration'));
  assert.equal(table.includes('?from=/race/'),false,'戻り先の組み立てを共通化する');
  const meet=read('src/components/race/QualifyingMeetRow.jsx');
  assert.ok(meet.includes('racerLabLink(row.registration'));
  const simulation=read('src/components/race/RaceFlowSimulation.jsx');
  assert.ok(simulation.includes('forecastStageLabel({forecast:f,final:data.final,activePred})'));
  assert.equal(simulation.includes("'V8 '"),false,'V9保存予想をV8と表示しない');
  assert.ok(simulation.includes('race={race} tab={tab}'));
  assert.ok(simulation.includes('FlowPlayer'),'スタート・1マーク再生を残す');
  const detail=read('src/pages/RacerLabDetail.jsx');
  assert.ok(detail.includes('state={location.state}'),'戻る時に遷移元の状態を返す');
  // 追加した導線は表示だけ。EntryTableの既存の管理者向け取得(得点率)はそのまま残す。
  for(const file of [rows,meet,simulation]){
    assert.equal(/fetchOnlineData|base44\.functions\.invoke/.test(file),false,'画面から外部取得を増やさない');
  }
  assert.equal(table.includes('fetchOnlineData'),false);
  assert.ok(table.includes('fetchBoatcastTokutenHayami'),'既存の管理者向け取得を削除しない');
});