// 選手プロフィール応答の契約revisionと、登録番号を唯一の識別キーにした検証の配線を固定する。
// 実データ・ネットワークは使わない(配備版の応答は実測で別途確認する)。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {RACER_PROFILE_CONTRACT, selectRacerDisplay, displayProfileOf} from '../base44/shared/racerDisplayProfile.js';

test('契約revisionは選手プロフィール専用に固定される', () => {
  assert.equal(RACER_PROFILE_CONTRACT, 'RACER_PROFILE_V3');
});

test('表示プロフィールは必ず登録番号を文字列で返す', () => {
  const selection = selectRacerDisplay({savedTerm: {term_key: '2026_SECOND', player_class: 'A1', win_rate: 6.37, avg_st: 0.16}});
  const display = displayProfileOf(selection, '4478');
  assert.equal(display.registration_number, '4478');
});

test('racerLabReadは全モードで契約revisionを返し、識別不一致と読取失敗を明示する', async () => {
  const entry = await readFile('base44/functions/racerLabRead/entry.ts', 'utf8');
  // 検索・当日一覧・会場・詳細・不一致エラーの5応答すべてに契約revisionを付ける。
  assert.equal((entry.match(/contract: RACER_PROFILE_CONTRACT/g) || []).length, 5);
  assert.ok(entry.includes('const reg = normalizeRegistrationNumber(body?.registration_number);'));
  assert.ok(entry.includes("error: 'PROFILE_IDENTITY_MISMATCH'"));
  assert.ok(entry.includes('display.current_class_unavailable = true'));
  // 現行級別の根拠(出走表)の読取失敗を空配列へ変換しない。
  const at = entry.indexOf('entryClassRows = await readV8Rows(sr.RaceEntry');
  assert.ok(at > 0);
  assert.equal(entry.slice(at, at + 300).includes('.catch(() => [])'), false);
});

test('フロントは契約revisionと登録番号の一致を検証し、キャッシュを契約単位で分離する', async () => {
  const client = await readFile('src/lib/racerLabClient.js', 'utf8');
  assert.ok(client.includes('export const RACER_PROFILE_CONTRACT = "RACER_PROFILE_V3";'));
  assert.ok(client.includes('stableCacheKey(["racer", RACER_PROFILE_CONTRACT, requestOf(payload)])'));
  assert.ok(client.includes('assertRacerContract(data, request.registration_number)'));
  assert.ok(client.includes('登録番号が一致しない応答のため表示しません'));
  assert.ok(client.includes('旧形式のため表示できません'));
});