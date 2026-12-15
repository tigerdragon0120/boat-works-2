// ルート分割と初回バンドルの依存関係の構造テスト(ソースのみを検証する)。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const app = read("src/App.jsx");
const layout = read("src/components/Layout.jsx");
const home = read("src/pages/Home.jsx");

test("トップと共通シェル・認証画面は静的、その他は遅延読み込み", () => {
  assert.match(app, /import Home from '@\/pages\/Home';/);
  assert.match(app, /import Layout from '@\/components\/Layout';/);
  assert.match(app, /import Login from '@\/pages\/Login';/);
  for (const page of [
    "Venue", "RaceDetail", "Verification", "Admin", "Database", "RacerDetail", "BuyAlerts",
    "VenueLab", "VenueLabDetail", "RacerLab", "RacerLabDetail", "MotorLab", "MotorLabVenue",
    "MotorLabDetail", "AiResearchLab",
  ]) {
    assert.ok(app.includes(`const ${page} = lazy(() => import('@/pages/${page}'));`), `${page} が遅延読み込みでない`);
    assert.ok(!app.includes(`import ${page} from '@/pages/${page}';`), `${page} が静的importのまま`);
  }
});

test("遅延読み込みしても全ルートと権限ガードは維持する", () => {
  for (const path of ["/", "/alerts", "/venue/:code", "/race/:id", "/lab", "/racer/:reg", "/database", "/admin", "/login", "/ai-lab/:date"]) {
    assert.ok(app.includes(`path="${path}"`), `${path} が無い`);
  }
  assert.match(app, /<ProtectedRoute unauthenticatedElement=\{<Navigate to="\/login" replace \/>\}/);
  assert.match(app, /<AdminRoute/);
});

test("匿名判定は軽量モジュールから読み、予想エンジンを初回バンドルへ含めない", () => {
  assert.match(app, /from '@\/lib\/predictionReadOnly'/);
  assert.doesNotMatch(app, /from '@\/lib\/predictionService'/);
  assert.doesNotMatch(home, /from "@\/lib\/predictionService"/);
  assert.match(home, /from "@\/lib\/raceListRead"/);
  const service = read("src/lib/predictionService.js");
  // 一覧読み取りの実体は raceListRead 側だけ(キャッシュの二重生成を防ぐ)
  assert.match(service, /from "@\/lib\/raceListRead"/);
  assert.doesNotMatch(service, /createRaceListCache\(\{/);
  assert.match(service, /export \{ listTodayRaces, todayStr, withRetry \}/);
});

test("待機表示はOutlet近傍に限定し、ヘッダー・ナビを消さない", () => {
  assert.match(layout, /<RouteBoundary>\s*<Outlet \/>\s*<\/RouteBoundary>/);
  const boundary = read("src/components/RouteBoundary.jsx");
  assert.match(boundary, /Suspense/);
  assert.match(boundary, /再試行/);
  assert.match(boundary, /再読み込み/);
});

test("トップは同日キャッシュを使い、手動更新と日付切替はforceを保つ", () => {
  // 初回は force しない(戻る操作で再取得しない)
  assert.match(home, /void load\(false\);/);
  assert.doesNotMatch(home, /refresh\.current = load;\s*void load\(true\);/);
  // 手動更新・日付切替は force
  assert.match(home, /onClick=\{\(\) => refresh\.current\(true\)\}/);
  assert.match(home, /activeDate = nextDate; setError\(false\); void load\(true\);/);
  // 1分更新と鮮度の扱いは変更しない
  assert.match(home, /const REFRESH_MS = 60000;/);
});

test("AI研究カードはレース一覧の取得完了後に空き時間で開始する", () => {
  const card = read("src/components/aiLab/AiResearchTodayCard.jsx");
  assert.match(card, /whenRaceListSettled/);
  assert.match(card, /requestIdleCallback/);
  assert.match(card, /document\.visibilityState === "hidden"/);
  assert.match(card, /removeEventListener\("visibilitychange"/);
  assert.match(home, /markRaceListSettled\(\)/);
  // カードの失敗がレース一覧へ波及しない(別コンポーネント・別リクエスト)
  assert.doesNotMatch(card, /listTodayRaces|base44\.entities/);
});

test("研究室クライアントは成功のみ保持するキャッシュを使い、手動更新を持つ", () => {
  for (const path of ["src/lib/racerLabClient.js", "src/lib/motorLabClient.js", "src/lib/venueLabClient.js", "src/lib/aiResearchClient.js"]) {
    const source = read(path);
    assert.match(source, /createReadCache/, `${path} がキャッシュを使っていない`);
    assert.match(source, /LAB_READ_TTL_MS/, `${path} のTTLが共有定数でない`);
    assert.match(source, /stableCacheKey/, `${path} のキー生成が無い`);
  }
  for (const path of ["src/lib/racerLabClient.js", "src/lib/motorLabClient.js", "src/lib/venueLabClient.js"]) {
    assert.match(read(path), /refresh: \(\) => setReload/, `${path} に手動更新が無い`);
  }
});

test("ヘッダーのぼかしを外し、描画コストの高い効果を残さない", () => {
  assert.doesNotMatch(layout, /backdrop-blur/);
  assert.match(layout, /bg-white"/);
});