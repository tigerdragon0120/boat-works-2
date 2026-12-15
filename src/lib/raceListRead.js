// レース一覧(トップ・開催場)の読み取り専用モジュール。
// 初回描画で必ず使う処理なので、予想エンジンを含む predictionService から切り離して
// ここに置く(挙動・TTL・鮮度の条件は従来どおり)。
import { base44 } from "@/api/base44Client";
import { createRaceListCache } from "@/lib/raceListCache";

// レート制限(429)対策: 指数バックオフ付きリトライ
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function withRetry(fn, max = 4) {
  let last;
  for (let i = 0; i <= max; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      const msg = String(e?.message || e || "");
      if (!/rate\s*limit|429|too many requests/i.test(msg) || i === max) throw e;
      // レート制限は窓が60秒のため、1秒未満の即時再試行は同じ制限に当たる。
      // 1.2秒から待機し、最大10秒まで広げる。
      await sleep(Math.min(10000, 1200 * 2 ** i));
    }
  }
  throw last;
}

// 今日の日付(YYYY-MM-DD) — BOAT WORKSは日本時間基準。
// UTCのtoISOString()だと日本時間0:00〜8:59に前日扱いになるため、必ずAsia/Tokyoで算出する。
export const todayStr = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).format(new Date());

// 同日一覧の完了結果と進行中リクエストを共有し、日付をまたいだ混在を防ぐ。
export const readRaceList = createRaceListCache({
  filterRaces: (...args) => base44.entities.Race.filter(...args),
  retry: withRetry,
});

export async function listTodayRaces({ includeFinished = false, raceDate = todayStr(), force = false } = {}) {
  return readRaceList({ includeFinished, raceDate, force });
}