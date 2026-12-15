import { BadgeCheck, Wrench } from "lucide-react";
import { dateText, pct } from "@/lib/motorLabClient";

const Row = ({ label, value, note }) => (
  <div className="grid gap-0.5 border-b border-slate-100 px-3 py-2 last:border-0 sm:grid-cols-[130px_1fr] sm:gap-3">
    <div className="text-[11px] font-semibold text-slate-600">{label}</div>
    <div className="text-[13px] text-slate-900">
      {value}
      {note ? <span className="ml-1.5 text-[10px] text-slate-500">{note}</span> : null}
    </div>
  </div>
);

export default function MotorLabOfficialPanel({ motor, meet }) {
  const official = motor?.official || {};
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
        <BadgeCheck className="h-4 w-4 text-sky-600" />公式値（出走表の記載）
      </h2>
      <p className="mt-1 text-[12px] text-slate-500">主催者が出走表に記載した今節のモーター成績です。下の「実測」とは別物として扱います。</p>
      <div className="mt-2 overflow-hidden rounded-xl border border-slate-200">
        <Row label="モーター2連率" value={pct(official.m2)} note={official.acquired_at ? `出走表 ${dateText(official.acquired_at)}` : null} />
        <Row label="モーター3連率" value={pct(official.m3)} />
        <Row label="出典" value={official.source || "—"} />
      </div>
      <div className="mt-2 flex items-start gap-1.5 rounded-xl bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
        <Wrench className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
        <span>
          部品交換: {motor?.parts?.status === "NOT_AVAILABLE" ? "公式データ未取得（交換の有無は判定できません）" : "—"}
          {meet?.meet_identity && meet.meet_identity !== "VERIFIED" ? "／開催識別が日単位のため、この開催の範囲は暫定です" : ""}
        </span>
      </div>
    </section>
  );
}