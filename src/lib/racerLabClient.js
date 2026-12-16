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

// 選手プロフィール応答の契約revision。API側(base44/shared/racerDisplayProfile.js)と同じ値。
// 一致しない応答は旧配備・旧キャッシュの可能性があるため、現行プロフィールとして表示しない。
export const RACER_PROFILE_CONTRACT = "RACER_PROFILE_V3";

/** 登録番号は文字列に正規化して唯一の選手識別キーにする。 */
export const normalizeRegistrationNumber = (value) => String(value ?? "")
  .replace(/[\s\u3000]/g, "")
  .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

const requestOf = (payload) => (payload?.mode === "racer"
  ? { ...payload, registration_number: normalizeRegistrationNumber(payload.registration_number) }
  : payload);

// 契約revisionをキーへ含める。再読込は旧契約のキャッシュを返さず、必ず新しい応答を取る。
const cacheKeyOf = (payload) => stableCacheKey(["racer", RACER_PROFILE_CONTRACT, requestOf(payload)]);

const sameReg = (value, reg) => normalizeRegistrationNumber(value) === reg;

/** 旧形式・別人の応答を検出する。profile が null の「未登録」は正当な応答として許可する。 */
function assertRacerContract(data, reg) {
  if (data?.contract !== RACER_PROFILE_CONTRACT) {
    throw new Error("この応答は旧形式のため表示できません。再読込してください。");
  }
  if (!sameReg(data?.registration_number, reg) || !sameReg(data?.identity?.registration_number, reg)
    || (data?.profile && !sameReg(data.profile.registration_number, reg))) {
    throw new Error("登録番号が一致しない応答のため表示しません。再読込してください。");
  }
}

export async function fetchRacerLab(payload, { force = false } = {}) {
  const request = requestOf(payload);
  const key = cacheKeyOf(payload);
  const { value } = await racerLabCache.read(key, async () => {
    const response = await base44.functions.invoke("racerLabRead", request);
    const data = response?.data;
    if (!data?.ok) throw new Error(data?.message || "選手データを取得できませんでした");
    if (request.mode === "racer") assertRacerContract(data, request.registration_number);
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
    const cacheKey = cacheKeyOf(payload);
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