// 画面導線の定義。純粋なデータと判定関数だけを持ち、アイコンは各コンポーネントで割り当てる。
// ここに無いリンクをナビへ追加しない(実在するルートだけを並べる)。

export const LAB_ENTRIES = [
  { key: "venue", to: "/lab", label: "24場研究室", short: "24場", desc: "水面と実測データ" },
  { key: "racer", to: "/racer-lab", label: "選手研究室", short: "選手", desc: "登録番号で選手を調べる" },
  { key: "motor", to: "/motor-lab", label: "モーター研究室", short: "モーター", desc: "開催内のモーター実測" },
];

export const AI_ENTRY = { key: "ai", to: "/ai-lab", label: "AIデータ研究室", short: "AI研究", desc: "前日の確定データから" };
export const RACE_ENTRY = { key: "race", to: "/", label: "レース", desc: "本日・翌日の開催" };
export const ALERT_ENTRY = { key: "alerts", to: "/alerts", label: "通知", desc: "保存済みアラート" };

// その他メニュー。ログインと、権限別の既存導線だけを並べる。
export const OTHER_ENTRIES = [
  { key: "login", to: "/login", label: "ログイン", audience: "anonymous", desc: "予想の生成と検証を使う" },
  { key: "verify", to: "/verify", label: "検証", audience: "authenticated", desc: "予想の的中と回収" },
  { key: "database", to: "/database", label: "データベース", audience: "admin", desc: "保存データの確認" },
  { key: "admin", to: "/admin", label: "管理", audience: "admin", desc: "取込と運用" },
];

// 下部ナビは5項目まで。
export const BOTTOM_KEYS = ["race", "labs", "ai", "alerts", "other"];

export function otherEntriesFor({ isAuthenticated = false, isAdmin = false } = {}) {
  return OTHER_ENTRIES.filter((entry) => {
    if (entry.audience === "anonymous") return !isAuthenticated;
    if (entry.audience === "admin") return Boolean(isAdmin);
    return Boolean(isAuthenticated);
  });
}

export const isRaceActive = (pathname = "") => pathname === "/" || /^\/(venue|race|racer)(\/|$)/.test(pathname);
export const isLabActive = (pathname = "") => /^\/(lab|racer-lab|motor-lab)(\/|$)/.test(pathname);
export const isAiActive = (pathname = "") => /^\/ai-lab(\/|$)/.test(pathname);
export const isAlertActive = (pathname = "") => /^\/alerts(\/|$)/.test(pathname);
export const isOtherActive = (pathname = "") =>
  /^\/(login|register|forgot-password|reset-password|mfa|verify|database|admin)(\/|$)/.test(pathname);

// 現在地に対応する下部ナビの項目。
export function activeBottomKey(pathname = "") {
  if (isLabActive(pathname)) return "labs";
  if (isAiActive(pathname)) return "ai";
  if (isAlertActive(pathname)) return "alerts";
  if (isOtherActive(pathname)) return "other";
  return "race";
}