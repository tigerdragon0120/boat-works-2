import { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";

export const LAB_LEVEL = {
  OK: { label: "データ十分", tone: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  REFERENCE: { label: "参考（母数少）", tone: "bg-amber-50 text-amber-700 border-amber-200" },
  INSUFFICIENT: { label: "不足", tone: "bg-slate-100 text-slate-500 border-slate-200" },
};

export const pct = (value) => (typeof value === "number" && Number.isFinite(value) ? `${value}%` : "—");
export const count = (value) => (Number.isFinite(Number(value)) ? Number(value).toLocaleString("ja-JP") : "—");
export const yen = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? `${Number(value).toLocaleString("ja-JP")}円` : "—");
export const dateText = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value)) return "—";
  return value.slice(0, 10).replace(/-/g, "/");
};
export const timeText = (value) => {
  const time = Date.parse(String(value || ""));
  if (!Number.isFinite(time)) return "—";
  return new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(time);
};
export const deadlineText = (value) => {
  const time = Date.parse(String(value || ""));
  if (!Number.isFinite(time)) return "—";
  return new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" }).format(time);
};

/** Reads the public venue-lab table through one bounded server call. */
export function useVenueLab(parameters, enabled = true) {
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const key = JSON.stringify(parameters || {});
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    setState({ data: null, loading: true, error: null });
    base44.functions.invoke("venueLabRead", parameters)
      .then((response) => {
        if (cancelled) return;
        const data = response?.data;
        if (!data || data.ok !== true) throw new Error(data?.message || "場別データを読み取れませんでした。");
        setState({ data, loading: false, error: null });
      })
      .catch((error) => {
        if (cancelled) return;
        setState({ data: null, loading: false, error: error?.response?.data?.message || "場別データを読み取れませんでした。時間を置いて再読込してください。" });
      });
    return () => { cancelled = true; };
  }, [key, enabled]);
  return state;
}