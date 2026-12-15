// 閲覧(一般・匿名)がDB読取だけで完結することの回帰テスト。
// 保存を伴う取得は管理者の明示操作に限り、取得経路そのものは残す。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('EntryTable は閲覧時に得点率取得を自動実行せず、管理者の明示操作だけにする', () => {
  const source = read('src/components/race/EntryTable.jsx');
  assert.equal(source.includes('base44.auth.isAuthenticated'), false, '匿名判定だけの自動取得は行わない');
  assert.equal(source.includes('subTab !== "出走表" || filter !== "得点率早見"'), false, '表示時の自動取得effectを残さない');
  assert.equal((source.match(/base44\.functions\.invoke/g) || []).length, 1, '取得は1箇所（明示操作）だけ');
  assert.match(source, /if \(!isAdmin \|\| tokutenLoading/, '取得は管理者に限定する');
  assert.ok(source.includes('得点率を取得'), '管理者向けの明示操作を残す');
});

test('結果の外部補完は raceResultService の明示関数だけが行う', () => {
  const source = read('src/lib/raceResultService.js');
  assert.ok(source.includes('export async function readSavedRaceResult'), '閲覧用のDB読取を提供する');
  assert.equal((source.match(/fetchOnlineData\(/g) || []).length, 1, '外部取得は1箇所だけ');
  const saved = source.slice(source.indexOf('readSavedRaceResult'), source.indexOf('export async function getRaceResult'));
  assert.equal(saved.includes('fetchOnlineData'), false, '保存値の読取は外部取得を呼ばない');
});

test('開催場画面は閲覧で補完を開始せず、管理者の更新だけが補完する', () => {
  const source = read('src/pages/Venue.jsx');
  assert.ok(source.includes('const completeRaceData = async'), '補完処理の定義を残す');
  assert.equal((source.match(/await completeRaceData\(/g) || []).length, 1, '補完の呼出しは管理者の更新1箇所だけ');
  assert.equal((source.match(/fetchOnlineData\(/g) || []).length, 1, '外部取得は completeRaceData 内だけ');
  assert.ok(source.includes('readSavedRaceResult(r)'), '通常の結果読取は保存値だけ');
  assert.match(source, /if \(!isAdmin \|\| !race\?\.id\) return;/, '補完は管理者の明示操作に限る');
  const loadDetail = source.slice(source.indexOf('const loadDetail = async'), source.indexOf('useEffect(() => {\n    loadDetail()'));
  assert.equal(loadDetail.includes('completeRaceData'), false, '画面を開いただけでは補完しない');
  const poll = source.slice(source.indexOf('const refreshPredictions = async'), source.indexOf('const refreshDeadlineMs'));
  assert.equal(poll.includes('completeRaceData'), false, '定期pollでは補完しない');
});

test('直接URLのレース画面も閲覧はDB読取だけ', () => {
  const source = read('src/pages/RaceDetail.jsx');
  assert.ok(source.includes('readSavedRaceResult'), '結果は保存値を読む');
  assert.match(source, /readResult\(\{ complement: isAdmin \}\)/, '補完は管理者の明示操作だけ');
  assert.equal(source.includes('fetchOnlineData'), false, '画面から外部取得を直接呼ばない');
});

test('予想生成・保存の呼び出しを閲覧経路に置かない', () => {
  for (const path of ['src/pages/Venue.jsx', 'src/pages/RaceDetail.jsx', 'src/components/race/RaceScreen.jsx']) {
    const source = read(path);
    for (const forbidden of ['generateAndSavePrediction', 'generateV6', 'ensureV6', 'saveV8Forecast', 'runV8LiveGeneration']) {
      assert.equal(source.includes(forbidden), false, `${path} must not start ${forbidden} while viewing`);
    }
  }
});