// 研究室など読み取り専用キャッシュの契約テスト。
import test from "node:test";
import assert from "node:assert/strict";
import { createReadCache, stableCacheKey } from "../src/lib/readCache.js";

const clock = (start = 0) => {
  let value = start;
  return { now: () => value, advance: (ms) => { value += ms; } };
};

test("期限内は再取得せず、期限切れで取り直す", async () => {
  const time = clock();
  const cache = createReadCache({ ttlMs: 1000, now: time.now });
  let calls = 0;
  const loader = async () => { calls += 1; return { rows: [calls] }; };

  const first = await cache.read("k", loader);
  assert.equal(first.cached, false);
  const second = await cache.read("k", loader);
  assert.equal(second.cached, true);
  assert.equal(calls, 1);

  time.advance(1001);
  const third = await cache.read("k", loader);
  assert.equal(third.cached, false);
  assert.equal(calls, 2);
});

test("同時要求は1回の読み取りに集約する", async () => {
  const cache = createReadCache({ ttlMs: 1000 });
  let calls = 0;
  let release;
  const loader = () => { calls += 1; return new Promise((resolve) => { release = () => resolve({ ok: true }); }); };

  const a = cache.read("same", loader);
  const b = cache.read("same", loader);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls, 1);
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.deepEqual(ra.value, { ok: true });
  assert.deepEqual(rb.value, { ok: true });
  assert.equal(calls, 1);
});

test("失敗は保存せず、前回の成功値はそのまま残す", async () => {
  const time = clock();
  const cache = createReadCache({ ttlMs: 1000, now: time.now });
  await cache.read("lab", async () => ({ races: 12 }));

  time.advance(2000);
  await assert.rejects(cache.read("lab", async () => { throw new Error("取得失敗"); }), /取得失敗/);
  // 失敗を空データに置き換えない(最後に成功した実測値を保持する)。
  assert.deepEqual(cache.stale("lab").value, { races: 12 });
  assert.equal(cache.size(), 1);
});

test("件数上限を超えたら古い順に捨てる(LRU)", async () => {
  const cache = createReadCache({ ttlMs: 60000, maxEntries: 2 });
  await cache.read("a", async () => 1);
  await cache.read("b", async () => 2);
  // a を読んで新しい扱いにする
  await cache.read("a", async () => 1);
  await cache.read("c", async () => 3);
  assert.equal(cache.size(), 2);
  assert.equal(cache.stale("b"), null);
  assert.ok(cache.stale("a"));
  assert.ok(cache.stale("c"));
});

test("force の新しい要求が優先され、古い応答で上書きしない", async () => {
  const cache = createReadCache({ ttlMs: 60000 });
  let releaseOld;
  const old = cache.read("k", () => new Promise((resolve) => { releaseOld = () => resolve("old"); }));
  const fresh = cache.read("k", async () => "new", { force: true });
  assert.equal((await fresh).value, "new");
  releaseOld();
  assert.equal((await old).value, "old");
  // 保存値は新しい要求のものだけ
  assert.equal(cache.stale("k").value, "new");
});

test("キーは項目順に依存しない", () => {
  assert.equal(stableCacheKey({ b: 1, a: [{ d: 2, c: 3 }] }), stableCacheKey({ a: [{ c: 3, d: 2 }], b: 1 }));
  assert.notEqual(stableCacheKey({ a: 1 }), stableCacheKey({ a: 2 }));
});