import { AlertCircle } from "lucide-react";

export default function VenueLabInsufficient({ title, children }) {
  return (
    <div className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-[13px] leading-relaxed text-slate-600">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
      <div>
        <div className="font-semibold text-slate-700">{title}</div>
        <p className="mt-0.5">{children}</p>
      </div>
    </div>
  );
}