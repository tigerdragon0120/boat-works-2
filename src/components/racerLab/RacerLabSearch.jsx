import { Search, X } from "lucide-react";

export default function RacerLabSearch({ value, onChange, onSubmit, onClear, searching }) {
  return (
    <form
      onSubmit={(event) => { event.preventDefault(); onSubmit(); }}
      className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4"
    >
      <label htmlFor="racer-lab-query" className="text-[11px] font-bold text-slate-500">選手を検索（登録番号・氏名）</label>
      <div className="mt-1.5 flex gap-2">
        <input
          id="racer-lab-query"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="例）3900 / 山田"
          autoComplete="off"
          className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 py-2 text-[14px] text-slate-900 outline-none focus:border-sky-500"
        />
        <button
          type="submit"
          disabled={searching}
          className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-sky-600 px-3.5 py-2 text-[13px] font-bold text-white hover:bg-sky-700 disabled:opacity-60"
        >
          <Search className="h-4 w-4" />検索
        </button>
        {value ? (
          <button type="button" onClick={onClear} aria-label="入力をクリア"
            className="inline-flex shrink-0 items-center justify-center rounded-xl border border-slate-200 px-2.5 text-slate-500 hover:bg-slate-50">
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>
      <p className="mt-1.5 text-[11px] text-slate-500">登録番号は完全一致、氏名は部分一致です。氏名の空白は全角・半角どちらでも検索できます。</p>
    </form>
  );
}