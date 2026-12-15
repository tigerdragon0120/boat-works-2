import { base44 } from "@/api/base44Client";
import { LAB_READ_TTL_MS, createReadCache, stableCacheKey } from "@/lib/readCache";

export const CATEGORY_ORDER = ["VENUE", "RACER", "MOTOR", "MEET", "ENVIRONMENT", "ACCUMULATION"];
export const CATEGORY_LABELS = {
  VENUE: "場", RACER: "選手", MOTOR: "モーター", MEET: "節間", ENVIRONMENT: "環境", ACCUMULATION: "データ蓄積",
};
export const CATEGORY_STATUS = { OK: "観察あり", REFERENCE: "参考", INSUFFICIENT: "母数不足", NO_DATA: "未取得", UNAVAILABLE: "未取得" };
export const LEVEL_LABEL = { OK: "母数あり", REFERENCE: "参考値", OBSERVATION: "観測事実" };
export const FINDING_STATUS = { NEW: "初出", SUPPORTED: "支持", WEAKENED: "弱まった", UNCONFIRMED: "未確認" };
export const REPORT_STATUS = { COMPLETE: "完全版", PARTIAL: "部分版" };

// 日次レポートは日付・モード単位で5分保持する(同時要求はまとめ、成功時のみ保存)。
// 期限切れ・手動更新(force)では取り直し、失敗しても前回の表示を空にしない。
const aiLabCache = createReadCache({ ttlMs: LAB_READ_TTL_MS, maxEntries: 24 });

export async function fetchAiLab(mode, payload = {}, { force = false } = {}) {
  const key = stableCacheKey(["ai-lab", mode, payload]);
  const { value } = await aiLabCache.read(key, async () => {
    const response = await base44.functions.invoke("aiResearchLabRead", { mode, ...payload });
    return response?.data ?? response;
  }, { force });
  return value;
}

// トップのカードと研究室で同じ読取を共有する。同時実行はまとめ、日次カードは5分保持して
// 画面を往復しても新しい呼び出しを増やさない(全件走査はしない)。
let cardCache = { at: 0, data: null, promise: null };
export function fetchAiLabCard() {
  const now = Date.now();
  if (cardCache.data && now - cardCache.at < LAB_READ_TTL_MS) return Promise.resolve(cardCache.data);
  if (cardCache.promise) return cardCache.promise;
  const promise = fetchAiLab("card")
    .then((data) => {
      cardCache = { at: Date.now(), data, promise: null };
      return data;
    })
    .catch((error) => {
      cardCache = { at: 0, data: null, promise: null };
      throw error;
    });
  cardCache = { at: cardCache.at, data: cardCache.data, promise };
  return promise;
}

export const dateText = (value) => (value ? String(value).slice(0, 10).replace(/-/g, "/") : "—");
export const timeText = (value) => {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
};
export const countText = (value) => (value == null ? "未取得" : String(value));
export const signedText = (value) => (value == null || !Number.isFinite(Number(value)) ? "—" : `${Number(value) > 0 ? "+" : ""}${value}`);
export const ciText = (metric) => (metric && metric.ci_low_pt != null && metric.ci_high_pt != null
  ? `${signedText(metric.ci_low_pt)}〜${signedText(metric.ci_high_pt)}pt` : "—");
export const periodText = (period) => {
  if (!period) return "—";
  if (period.from && period.to && period.from !== period.to) return `${dateText(period.from)}〜${dateText(period.to)}`;
  if (period.from || period.to) return dateText(period.from || period.to);
  return "—";
};
export const scopePath = (scope = {}) => {
  if (scope.registration_number) return `/racer-lab/${scope.registration_number}`;
  if (scope.meet_key && scope.venue_code) return `/motor-lab/${scope.venue_code}`;
  if (scope.venue_code) return `/lab/${scope.venue_code}`;
  return null;
};