import { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";
import { LAB_READ_TTL_MS, createReadCache, stableCacheKey } from "@/lib/readCache";

// 欠損(null/空文字)を0として表示しない。実測の0と未取得を区別する。
const blank = (value) => value == null || (typeof value === "string" && value.trim() === "");
export const num = (value, digits = 2) => (blank(value) || !Number.isFinite(Number(value)) ? "—" : Number(value).toFixed(digits));
export const pct = (value) => (blank(value) || !Number.isFinite(Number(value)) ? "—" : `${Number(value)}%`);
export const count = (value) => (blank(value) || !Number.isFinite(Number(value)) ? "—" : Number(value).toLocaleString("ja-JP"));
export const dateText = (value) => (value ? String(value).slice(0, 10).replace(/-/g, "/") : "—");
export const timeText = (value) => {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "—";
};
/** 秒を公式表記(1'49"4)に戻す。 */
export const raceTimeText = (seconds) => {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return "—";
  const minutes = Math.floor(value / 60);
  const rest = value - minutes * 60;
  return `${minutes}'${rest.toFixed(1).padStart(4, "0")}"`;
};
export const diffText = (value) => (blank(value) || !Number.isFinite(Number(value)) ? "—" : `${Number(value) > 0 ? "+" : ""}${Number(value).toFixed(2)}`);

export const verificationLabel = {
  REGISTRATION_AND_NAME: "登録番号＋氏名",
  REGISTRATION_ONLY: "登録番号のみ",
  NAME_ONLY: "氏名のみ",
  BOAT_ONLY: "艇番のみ",
  MIXED: "混在",
};

export const identityLabel = {
  VERIFIED: "開催確認済み",
  DATE_ONLY: "開始日未取得（日単位）",
  DATE_ONLY_NO_SERIES: "シリーズ未取得（日単位）",
};
export const timeStatusLabel = { MISSING: "欠損", INVALID: "異常", NO_FINISH: "非完走" };
export const timeFlagLabel = { SHORT_LAP_SUSPECT: "短縮周回の疑い", ABNORMAL_TIME: "異常タイム" };
export const issueLabel = {
  RESULT_MISSING: "確定結果なし",
  RESULT_BOATS_MISSING: "艇別結果なし",
  ENTRY_MISSING: "出走表なし",
  MOTOR_MISSING: "モーター番号なし",
  REGISTRATION_MISMATCH: "登録番号の不一致",
  NAME_MISMATCH: "氏名の不一致",
  DUPLICATE_AMBIGUOUS: "重複していて特定できない",
};

// 一覧・詳細・戻る操作での再取得を減らすため、5分だけ保持する(同時要求はまとめる)。
const motorLabCache = createReadCache({ ttlMs: LAB_READ_TTL_MS, maxEntries: 24 });

export async function fetchMotorLab(payload, { force = false } = {}) {
  const key = stableCacheKey(["motor", payload]);
  const { value } = await motorLabCache.read(key, async () => {
    const response = await base44.functions.invoke("motorLabRead", payload);
    const data = response?.data;
    if (!data?.ok) throw new Error(data?.message || "モーター情報を取得できませんでした");
    return data;
  }, { force });
  return value;
}

export function useMotorLab(payload) {
  const key = JSON.stringify(payload);
  const [reload, setReload] = useState(0);
  const [state, setState] = useState({ data: null, loading: true, error: null, stale: false });
  useEffect(() => {
    let alive = true;
    const cacheKey = stableCacheKey(["motor", payload]);
    setState((prev) => (prev.data ? { ...prev, loading: true, error: null } : { data: null, loading: true, error: null, stale: false }));
    fetchMotorLab(payload, { force: reload > 0 })
      .then((data) => { if (alive) setState({ data, loading: false, error: null, stale: false }); })
      .catch((error) => {
        if (!alive) return;
        // 失敗しても前回の実測表示は残し、空や0に置き換えない。
        const cached = motorLabCache.stale(cacheKey);
        setState({ data: cached?.value ?? null, loading: false, error: String(error?.message || error), stale: !!cached });
      });
    return () => { alive = false; };
  }, [key, reload]);
  return { ...state, refresh: () => setReload((n) => n + 1) };
}

/** 戻り先はアプリ内パスだけを受け付ける。 */
export function safeBackPath(from) {
  const value = String(from || "");
  return value.startsWith("/") && !value.startsWith("//") ? value : "/motor-lab";
}

export function backLabel(path) {
  if (path.startsWith("/racer-lab")) return "選手研究室にもどる";
  if (path.startsWith("/lab")) return "24場研究室にもどる";
  if (path.startsWith("/race")) return "レースにもどる";
  if (path.startsWith("/motor-lab/")) return "この場のモーター一覧にもどる";
  return "モーター研究室にもどる";
}