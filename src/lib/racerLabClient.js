import { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";
import { LAB_READ_TTL_MS, createReadCache, stableCacheKey } from "@/lib/readCache";

// 欠損(null/空文字)は0に変換せず「—」で返す。0 は「0だった」値としてのみ表示する。
const blank = (value) => value == null || value === "";
export const num = (value, digits = 2) => (blank(value) ? "—" : Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : "—");
export const pct = (value) => (blank(value) ? "—" : Number.isFinite(Number(value)) ? `${Number(value)}%` : "—");
export const count = (value) => (blank(value) ? "—" : Number.isFinite(Number(value)) ? Number(value).toLocaleString("ja-JP") : "—");
export const dateText = (value) => (value ? String(value).slice(0, 10).replace(/-/g, "/") : "—");
export const timeText = (value) => {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "—";
};
export const levelLabel = { OK: "実測", REFERENCE: "参考" };

// 一覧・詳細・戻る操作での再取得を減らすため、5分だけ保持する(同時要求はまとめる)。
const racerLabCache = createReadCache({ ttlMs: LAB_READ_TTL_MS, maxEntries: 24 });

export async function fetchRacerLab(payload, { force = false } = {}) {
  const key = stableCacheKey(["racer", payload]);
  const { value } = await racerLabCache.read(key, async () => {
    const response = await base44.functions.invoke("racerLabRead", payload);
    const data = response?.data;
    if (!data?.ok) throw new Error(data?.message || "選手データを取得できませんでした");
    return data;
  }, { force });
  return value;
}

export function useRacerLab(payload) {
  const key = JSON.stringify(payload);
  const [reload, setReload] = useState(0);
  const [state, setState] = useState({ data: null, loading: true, error: null, stale: false });
  useEffect(() => {
    let alive = true;
    const cacheKey = stableCacheKey(["racer", payload]);
    setState((prev) => (prev.data ? { ...prev, loading: true, error: null } : { data: null, loading: true, error: null, stale: false }));
    fetchRacerLab(payload, { force: reload > 0 })
      .then((data) => { if (alive) setState({ data, loading: false, error: null, stale: false }); })
      .catch((error) => {
        if (!alive) return;
        // 失敗しても前回の実測表示は残し、空や0に置き換えない。
        const cached = racerLabCache.stale(cacheKey);
        setState({ data: cached?.value ?? null, loading: false, error: String(error?.message || error), stale: !!cached });
      });
    return () => { alive = false; };
  }, [key, reload]);
  return { ...state, refresh: () => setReload((n) => n + 1) };
}

/** 戻り先はアプリ内パスだけを受け付ける。 */
export function safeBackPath(from) {
  const value = String(from || "");
  return value.startsWith("/") && !value.startsWith("//") ? value : "/racer-lab";
}

export function backLabel(path) {
  if (path.startsWith("/lab")) return "24場研究室にもどる";
  if (path.startsWith("/race")) return "レースにもどる";
  if (path.startsWith("/venue")) return "開催場にもどる";
  return "選手研究室にもどる";
}