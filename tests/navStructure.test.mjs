// 第7段階: 導線・権限・読み取り負荷の構造テスト(純粋関数とソース構造のみを検証する)。
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {
  BOTTOM_KEYS, LAB_ENTRIES, OTHER_ENTRIES, otherEntriesFor, activeBottomKey,
  isRaceActive, isLabActive, isAiActive, isAlertActive, isOtherActive,
} from "../src/components/layout/navConfig.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("src/App.jsx");
const layout = read("src/components/Layout.jsx");

test("下部ナビは5項目までに固定されている", () => {
  assert.equal(BOTTOM_KEYS.length, 5);
  assert.deepEqual([...BOTTOM_KEYS], ["race", "labs", "ai", "alerts", "other"]);
});

test("その他は権限別の既存導線だけを出す", () => {
  assert.deepEqual(otherEntriesFor({isAuthenticated: false, isAdmin: false}).map((i) => i.to), ["/login"]);
  assert.deepEqual(otherEntriesFor({isAuthenticated: true, isAdmin: false}).map((i) => i.to), ["/verify"]);
  assert.deepEqual(otherEntriesFor({isAuthenticated: true, isAdmin: true}).map((i) => i.to), ["/verify", "/database", "/admin"]);
});

test("現在地の判定: レース詳細と研究室詳細で選択状態が付く", () => {
  assert.equal(isRaceActive("/"), true);
  assert.equal(isRaceActive("/venue/12"), true);
  assert.equal(isRaceActive("/race/abc"), true);
  assert.equal(isRaceActive("/lab"), false);
  assert.equal(isLabActive("/lab/12"), true);
  assert.equal(isLabActive("/racer-lab/4321"), true);
  assert.equal(isLabActive("/motor-lab/12/5"), true);
  assert.equal(isLabActive("/ai-lab"), false);
  assert.equal(isAiActive("/ai-lab/2026-12-14"), true);
  assert.equal(isAlertActive("/alerts"), true);
  assert.equal(isOtherActive("/admin"), true);
  assert.equal(isOtherActive("/"), false);
});

test("下部ナビの選択項目", () => {
  assert.equal(activeBottomKey("/race/x"), "race");
  assert.equal(activeBottomKey("/venue/12"), "race");
  assert.equal(activeBottomKey("/lab/12"), "labs");
  assert.equal(activeBottomKey("/motor-lab/12/5"), "labs");
  assert.equal(activeBottomKey("/ai-lab"), "ai");
  assert.equal(activeBottomKey("/alerts"), "alerts");
  assert.equal(activeBottomKey("/admin"), "other");
});

test("ナビの行き先はすべて実在するルート", () => {
  const targets = [
    ...LAB_ENTRIES.map((entry) => entry.to),
    ...OTHER_ENTRIES.map((entry) => entry.to),
    "/ai-lab", "/", "/alerts", "/ai-lab?focus=quality",
  ];
  for (const target of targets) {
    const path = target.split("?")[0];
    assert.ok(app.includes(`path="${path}"`), `${path} のルートがApp.jsxに無い`);
  }
});

test("全ルートが保持されている(削除なし)", () => {
  const paths = [
    "/", "/alerts", "/venue/:code", "/race/:id",
    "/lab", "/lab/:code", "/racer-lab", "/racer-lab/:reg",
    "/motor-lab", "/motor-lab/:code", "/motor-lab/:code/:motor",
    "/ai-lab", "/ai-lab/:date", "/verify", "/racer/:reg", "/database", "/admin",
    "/login", "/register", "/forgot-password", "/reset-password",
  ];
  for (const path of paths) assert.ok(app.includes(`path="${path}"`), `${path} が無い`);
  assert.ok(app.includes('path="*"'));
  // 権限ガードは維持
  assert.match(app, /<ProtectedRoute unauthenticatedElement=\{<Navigate to="\/login" replace \/>\}/);
  assert.match(app, /<AdminRoute/);
});

test("装飾ナビと無動作の検索を残さない", () => {
  assert.doesNotMatch(layout, /subNav/);
  assert.doesNotMatch(layout, /<Search/);
  assert.doesNotMatch(layout, /データで勝つ/);
  assert.match(layout, /競艇を知る。競艇を楽しむ。/);
});

test("匿名では内部データを問い合わせない仕組みを弱めていない", () => {
  assert.match(layout, /if \(!isAuthenticated\) return undefined;/);
  assert.match(layout, /RacerTermImportJob/);
  assert.match(layout, /RacerTermImportItem/);
});

test("トップの入口は重複カードを作らず6つの行き先に絞る", () => {
  const home = read("src/pages/Home.jsx");
  const entry = read("src/components/home/HomeResearchEntry.jsx");
  assert.doesNotMatch(home, /AiResearchTodayCard/);
  assert.match(home, /<HomeResearchEntry \/>/);
  assert.match(home, /id="today-races"/);
  assert.match(entry, /AiResearchTodayCard/);
  for (const target of ["/lab", "/racer-lab", "/motor-lab", "/ai-lab?focus=quality"]) {
    assert.ok(entry.includes(target), `${target} への入口が無い`);
  }
});

test("トップの研究カードは共有キャッシュを使い、全件走査をしない", () => {
  const card = read("src/components/aiLab/AiResearchTodayCard.jsx");
  const client = read("src/lib/aiResearchClient.js");
  assert.match(card, /fetchAiLabCard/);
  assert.doesNotMatch(card, /base44\.entities/);
  assert.match(client, /export function fetchAiLabCard/);
  assert.match(client, /cardCache/);
  const entry = read("src/components/home/HomeResearchEntry.jsx");
  assert.doesNotMatch(entry, /base44\.entities/);
});