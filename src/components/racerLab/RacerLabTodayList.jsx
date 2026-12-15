import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, Users } from "lucide-react";
import { count, dateText, fetchRacerLab } from "@/lib/racerLabClient";

const VenueBlock = ({ venue }) => {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ races: [], loading: false, error: null, loaded: false });

  // 会場を開いたときだけ出走表を読む(初期表示の通信量を抑える)。
  useEffect(() => {
    if (!open || state.loaded || state.loading) return undefined;
    let alive = true;
    setState((prev) => ({ ...prev, loading: true, error: null }));
    fetchRacerLab({ mode: "today_venue", venue_code: venue.venue_code })
      .then((data) => { if (alive) setState({ races: data.races || [], loading: false, error: null, loaded: true }); })
      .catch((error) => { if (alive) setState({ races: [], loading: false, error: String(error?.message || error), loaded: true }); });
    return () => { alive = false; };
  }, [open, venue.venue_code, state.loaded, state.loading]);

  return (
    <details className="overflow-hidden rounded-xl border border-slate-200" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 hover:bg-sky-50/60">
        <span className="min-w-0 truncate text-[13px] font-bold text-slate-800">
          <span className="mr-1 font-mono text-[11px] text-slate-400">#{venue.venue_code}</span>{venue.venue_name}
        </span>
        <span className="shrink-0 text-[11px] text-slate-500">{count(venue.race_count)}R</span>
      </summary>
      <div className="border-t border-slate-100 px-2 py-1.5">
        {state.loading ? (
          <div className="flex items-center gap-1.5 py-2 text-[11px] text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />出走表を読み込み中…
          </div>
        ) : state.error ? (
          <p className="py-2 text-[11px] text-rose-700">{state.error}</p>
        ) : state.races.length ? (
          state.races.map((race) => (
            <div key={`${venue.venue_code}-${race.race_number}`} className="flex items-start gap-2 border-b border-slate-50 py-1.5 last:border-0">
              <span className="w-7 shrink-0 pt-0.5 text-[11px] font-bold text-slate-500">{race.race_number}R</span>
              <div className="flex min-w-0 flex-1 flex-wrap gap-1">
                {race.entries?.length ? race.entries.map((entry) => (
                  entry.registration_number ? (
                    <Link
                      key={`${race.race_number}-${entry.boat_number}`}
                      to={`/racer-lab/${entry.registration_number}?from=/racer-lab`}
                      className="inline-flex items-center gap-1 rounded-full border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:border-sky-300 hover:bg-sky-50"
                    >
                      <span className="font-mono text-[10px] text-slate-400">{entry.boat_number}</span>
                      {entry.racer_name || entry.registration_number}
                    </Link>
                  ) : (
                    <span key={`${race.race_number}-${entry.boat_number}`} className="text-[11px] text-slate-400">—</span>
                  )
                )) : <span className="text-[11px] text-slate-400">出走表なし</span>}
              </div>
            </div>
          ))
        ) : (
          <p className="py-2 text-[11px] text-slate-500">出走表が登録されていません。</p>
        )}
      </div>
    </details>
  );
};

export default function RacerLabTodayList({ data }) {
  const venues = data?.venues || [];
  const summary = data?.summary || {};
  return (
    <section className="mt-3 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900">
          <Users className="h-4 w-4 text-sky-600" />本日の出走選手
        </h2>
        <span className="text-[11px] text-slate-500">{dateText(data?.today)}・{count(venues.length)}場 / {count(summary.races)}R</span>
      </div>
      <p className="mt-1 text-[12px] text-slate-500">会場を開くとレースごとの出走選手が出ます。選手名から個別ページへ移動できます。</p>

      {venues.length ? (
        <div className="mt-2 space-y-1.5">
          {venues.map((venue) => <VenueBlock key={venue.venue_code} venue={venue} />)}
        </div>
      ) : (
        <p className="mt-3 text-[13px] text-slate-500">本日の出走表はまだ登録されていません。登録番号または氏名で検索できます。</p>
      )}
      <p className="mt-2 text-[11px] text-slate-500">本日のレースと出走表だけを読み込みます（過去履歴・予想は読みません）。</p>
    </section>
  );
}