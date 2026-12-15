// 取込状況ポーリングの間隔と再描画抑制のテスト。
import test from "node:test";
import assert from "node:assert/strict";
import {
  IMPORT_POLL_IDLE_MS, IMPORT_POLL_RUNNING_MS, nextImportPollDelay, sameImportState,
} from "../src/lib/importPolling.js";

test("稼働中は5秒のまま、待機中は間隔を広げる", () => {
  assert.equal(IMPORT_POLL_RUNNING_MS, 5000);
  assert.equal(nextImportPollDelay({ enabled: true, running: true, hidden: false }), 5000);
  const idle = nextImportPollDelay({ enabled: true, running: false, hidden: false });
  assert.ok(idle >= 60000 && idle <= 120000, `待機間隔が範囲外: ${idle}`);
  assert.equal(idle, IMPORT_POLL_IDLE_MS);
});

test("非表示タブ・権限なしでは問い合わせない", () => {
  assert.equal(nextImportPollDelay({ enabled: true, running: true, hidden: true }), null);
  assert.equal(nextImportPollDelay({ enabled: true, running: false, hidden: true }), null);
  assert.equal(nextImportPollDelay({ enabled: false, running: true, hidden: false }), null);
});

test("状態が変わらないときは再描画しない", () => {
  const state = { running: true, uploading: false, current: 3, total: 10, file: "a.txt", batchId: "b1", recordCurrent: 0, recordTotal: 0 };
  assert.equal(sameImportState(state, { ...state }), true);
  assert.equal(sameImportState(state, { ...state, current: 4 }), false);
  assert.equal(sameImportState(state, { ...state, running: false }), false);
  assert.equal(sameImportState({ running: false, uploading: false }, { running: false, uploading: false }), true);
});