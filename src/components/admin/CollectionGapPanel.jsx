import React from "react";
import { AlertTriangle, ShieldAlert, Gauge } from "lucide-react";
import { cn } from "@/lib/utils";

const list = (value) => (Array.isArray(value) ? value : []);

const toneMap = {
  rose: "border-rose-200 bg-rose-50 text-rose-800",
  amber: "border-amber-200 bg-amber-50 text-amber-900",
  slate: "border-slate-200 bg-slate-50 text-slate-700",
};

/** 取得ギャップ(warnings)・重大エラー(errors)・オッズ取得方式の内訳を区別して表示する。 */
export default function CollectionGapPanel({ status }) {
  const errors = list(status?.errors);
  const warnings = list(status?.warnings);
  const quality = status?.collection_quality || null;
  const modes = quality?.modes || null;
  const severity = status?.severity || null;
  if (!errors.length && !warnings.length && !quality) return null;

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-3 gap-2 text-center text-xs">
        <Tile tone="rose" icon={ShieldAlert} label="重大エラー" value={errors.length} />
        <Tile tone="amber" icon={AlertTriangle} label="取得ギャップ" value={warnings.length} />
        <Tile tone="slate" icon={Gauge} label="重大度" value={severity || "—"} />
      </div>

      {errors.length > 0 && (
        <Block
          tone="rose"
          title={`重大エラー ${errors.length}件`}
          note="読取・保存の失敗です。保存済みデータは保持し、次回実行で再取得します。"
          items={errors}
        />
      )}
      {warnings.length > 0 && (
        <Block
          tone="amber"
          title={`取得ギャップ ${warnings.length}件`}
          note="未公開・アクセス拒否・保留です。収集は継続し、次回再取得します。"
          items={warnings}
        />
      )}

      {quality && (
        <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
          <div className="text-xs font-bold text-slate-800">締切前オッズ取得</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs">
            <Cell label="処理待ち" value={quality.pending_races ?? 0} />
            <Cell label="期限超過" value={quality.expired_races ?? 0} />
            <Cell label="新方式の観測" value={modes?.current_observations ?? 0} />
            <Cell label="旧方式の記録" value={modes?.legacy_observations ?? 0} />
          </div>
          <p className="text-[10px] leading-relaxed text-slate-500">
            {modes
              ? `旧方式で取得済みの${modes.legacy_race_count}レースは欠損に数えていません。`
              : "方式別の集計は次回のオッズ収集で作成します。"}
            {" "}取得保証: {quality.capture_guaranteed ? "あり" : "なし"}（窓幅{quality.narrowest_window_seconds}秒／実行間隔{quality.configured_cadence_seconds}秒）
          </p>
        </div>
      )}
    </div>
  );
}

function Tile({ tone, icon: Icon, label, value }) {
  return (
    <div className={cn("rounded-lg border p-2", toneMap[tone] || toneMap.slate)}>
      <Icon className="mx-auto h-3.5 w-3.5" />
      <div className="mt-1 text-base font-bold leading-tight">{value}</div>
      <div className="text-[10px] opacity-80">{label}</div>
    </div>
  );
}

function Block({ tone, title, note, items }) {
  return (
    <div className={cn("rounded-xl border p-3", toneMap[tone] || toneMap.slate)}>
      <div className="text-xs font-bold">{title}</div>
      <div className="mt-0.5 text-[10px] opacity-80">{note}</div>
      <div className="mt-1 max-h-32 space-y-0.5 overflow-y-auto">
        {items.slice(0, 10).map((item, index) => (
          <div key={index} className="text-[10px]">{item}</div>
        ))}
      </div>
    </div>
  );
}

function Cell({ label, value }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
      <div className="text-base font-bold text-slate-800">{value}</div>
      <div className="text-[10px] text-slate-500">{label}</div>
    </div>
  );
}