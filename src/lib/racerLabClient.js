import { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";

export const num = (value, digits = 2) => (Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : "—");
export const pct = (value) => (Number.isFinite(Number(value)) ? `${Number(value)}%` : "—");
export const count = (value) => (Number.isFinite(Number(value)) ? Number(value).toLocaleString("ja-JP") : "—");
export const dateText = (value) => (value ? String(value).slice(0, 10).replace(/-/g, "/") : "—");
export const timeText = (value) => {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "—";
};
export const levelLabel = { OK: "実測", REFERENCE: "参考" };

export async function fetchRacerLab(payload) {
  const response = await base44.functions.invoke("racerLabRead", payload);
  const data = response?.data;
  if (!data?.ok) throw new Error(data?.message || "選手データを取得できませんでした");
  return data;
}

export function useRacerLab(payload) {
  const key = JSON.stringify(payload);
  const [state, setState] = useState({ data: null, loading: true, error: null });
  useEffect(() => {
    let alive = true;
    setState({ data: null, loading: true, error: null });
    fetchRacerLab(payload)
      .then((data) => { if (alive) setState({ data, loading: false, error: null }); })
      .catch((error) => { if (alive) setState({ data: null, loading: false, error: String(error?.message || error) }); });
    return () => { alive = false; };
  }, [key]);
  return state;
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