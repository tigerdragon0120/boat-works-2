// 統合tickの再取得判定(旧40件が見逃した穴)の検証。
// 「入力keyの保存」と「FINALの保存」を混ぜないこと、締切直前は必ず再取得することを固定する。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {confirmedFetchKey,refetchDecision} from '../base44/shared/exhibitionRefetchGate.js';

const confirmed={raceSaved:true,sourceCommitted:true,complete:true};

test('incomplete exhibition is never treated as a confirmed fetch',async()=>{
  assert.equal(confirmedFetchKey({...confirmed,complete:false}),false);
  assert.equal(refetchDecision({alreadyFetched:true,...confirmed,complete:false}).skip,false);
  assert.equal(refetchDecision({alreadyFetched:true,...confirmed,complete:false}).reason,'INPUT_OR_FINAL_UNCONFIRMED');
});

test('an unconfirmed input key (race/entry save failure) is retried',async()=>{
  assert.equal(confirmedFetchKey({...confirmed,raceSaved:false}),false);
  assert.equal(confirmedFetchKey({...confirmed,sourceCommitted:false}),false);
  assert.equal(refetchDecision({alreadyFetched:true,...confirmed,sourceCommitted:false}).skip,false);
});

test('a required but unsaved FINAL is retried even when the input key is confirmed',async()=>{
  assert.equal(confirmedFetchKey({...confirmed,finalRequired:true,finalSaved:false}),false);
  assert.equal(refetchDecision({alreadyFetched:true,...confirmed,finalRequired:true,finalSaved:false}).skip,false);
  assert.equal(confirmedFetchKey({...confirmed,finalRequired:true,finalSaved:true}),true);
  assert.equal(refetchDecision({alreadyFetched:true,...confirmed,finalRequired:true,finalSaved:true}).skip,true);
});

test('a race that needed no FINAL yet is skipped once its input is confirmed',async()=>{
  assert.equal(confirmedFetchKey({...confirmed,finalRequired:false}),true);
  assert.equal(refetchDecision({alreadyFetched:true,...confirmed}).skip,true);
});

test('the deadline refresh window always re-fetches, even for a confirmed race',async()=>{
  const decision=refetchDecision({alreadyFetched:true,inFinalRefreshWindow:true,...confirmed,finalRequired:true,finalSaved:true});
  assert.equal(decision.skip,false);
  assert.equal(decision.reason,'FINAL_REFRESH_WINDOW');
});

test('a race not fetched in this run is never skipped',async()=>{
  assert.equal(refetchDecision({alreadyFetched:false,...confirmed}).skip,false);
});

test('the collection entry uses the gate instead of an input-only key',async()=>{
  const entry=await readFile('base44/functions/runDailyAutoUpdate/entry.ts','utf8');
  assert.ok(entry.includes("import { confirmedFetchKey, refetchDecision } from '../../shared/exhibitionRefetchGate.js';"));
  // 2回目・auto のスキップ判定は最終更新窓を尊重する。
  assert.ok(entry.includes('const gate = refetchDecision({ alreadyFetched: true, inFinalRefreshWindow,'));
  assert.ok(entry.includes('if (gate.skip) { alreadyFetched++; continue; }'));
  // 「取得済み」は入力とFINALの両方を確認できたときだけ記録する。
  assert.ok(entry.includes('confirmedFetchKey({ raceSaved, sourceCommitted, complete, finalRequired, finalSaved: finalSavedThisRace })'));
  assert.equal(entry.includes('if (fetchedKeys && raceSaved && sourceCommitted) fetchedKeys.add(race.race_key);'),false);
  // FINAL未保存は pending に入れて再試行対象にする。
  assert.ok(entry.includes('pendingFinalKeys?.add(race.race_key);'));
  assert.ok(entry.includes('finalSavedKeys?.add(race.race_key);'));
  assert.ok(entry.includes('pendingFinalKeys?.delete(race.race_key);'));
});