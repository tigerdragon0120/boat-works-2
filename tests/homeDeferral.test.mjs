// トップの取得順(レース一覧→AI研究カード)と遅延上限のテスト。
import test from "node:test";
import assert from "node:assert/strict";
import {
  isRaceListSettled, markRaceListSettled, resetRaceListSettled, whenRaceListSettled,
} from "../src/lib/homeLoadSignal.js";

test("レース一覧の取得完了でカードの待機が解ける", async () => {
  resetRaceListSettled();
  assert.equal(isRaceListSettled(), false);
  const waiting = whenRaceListSettled({ timeoutMs: 5000 });
  markRaceListSettled();
  assert.equal(await waiting, "settled");
  assert.equal(isRaceListSettled(), true);
});

test("取得が終わらなくても上限時間で開始できる(待ち続けない)", async () => {
  resetRaceListSettled();
  const reason = await whenRaceListSettled({ timeoutMs: 10 });
  assert.equal(reason, "timeout");
  assert.equal(isRaceListSettled(), false);
});

test("既に完了していれば即座に解決する(戻る操作)", async () => {
  resetRaceListSettled();
  markRaceListSettled();
  assert.equal(await whenRaceListSettled({ timeoutMs: 5000 }), "settled");
});