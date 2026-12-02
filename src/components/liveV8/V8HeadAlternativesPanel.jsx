import React from 'react';
import {headAlternativesView,weightPercent} from './v8HeadAlternativesView';

function HeadCard({head}) {
  return <article className="rounded-lg border border-border bg-card p-3">
    <div className="flex items-baseline justify-between gap-2"><h6 className="text-xs font-bold text-foreground">{head.boat_number}号艇を1着にする場合</h6><strong className="text-sm tabular-nums text-foreground">{weightPercent(head.weight)}</strong></div>
    <p className="mt-1 text-[11px] text-muted-foreground">{head.selected_count?`最終選抜に${head.selected_count}点`:'比較候補'} · 最良券は全体{head.best_global_rank}位</p>
    <ul className="mt-2 space-y-2">{head.tickets.map(row=><li key={row.ticket} className="text-xs text-foreground">
      <div className="flex flex-wrap items-baseline justify-between gap-1"><span className="font-bold tabular-nums">{row.ticket} <span className="text-[10px] font-normal text-muted-foreground">{row.selected?'選抜':'比較'} · {row.global_rank}位</span></span><span className="tabular-nums">{weightPercent(row.model_weight)}</span></div>
      <p className="mt-0.5 text-[10px] text-muted-foreground">最上位券との比重比 {weightPercent(row.ratio_to_top)} · {row.odds==null?'保存時オッズ未確認':`保存時 ${row.odds.toFixed(1)}倍`}</p>
    </li>)}</ul>
    <p className="mt-2 text-[10px] leading-5 text-muted-foreground">{head.selection_reason}</p>
  </article>;
}

export default function V8HeadAlternativesPanel({forecast}) {
  const view=headAlternativesView(forecast);
  if(!forecast)return null;
  if(!view.available)return <section className="rounded-xl border border-border bg-card p-3" aria-label="他艇が勝つ場合の比較"><h5 className="text-xs font-bold text-foreground">他艇が勝つ場合の比較</h5><p className="mt-1 text-[11px] leading-6 text-muted-foreground">{view.message}</p></section>;
  return <section className="rounded-xl border border-border bg-card p-3 sm:p-4" aria-label="他艇が勝つ場合の比較">
    <h5 className="text-sm font-bold text-foreground">他艇が勝つ場合の買い目も比較</h5>
    <p className="mt-1 text-[11px] leading-6 text-muted-foreground">{view.value_label}。場の過去1コース1着率とは別の数値です。{!view.probability_calibrated&&'実測の的中確率や期待回収率ではありません。'}</p>
    <dl className="mt-2 grid gap-2 text-[11px] sm:grid-cols-3">
      <div><dt className="text-muted-foreground">選抜券の合計比重</dt><dd className="font-bold tabular-nums text-foreground">{weightPercent(view.selected_weight)}</dd></div>
      <div><dt className="text-muted-foreground">選抜外の買い目の比重</dt><dd className="font-bold tabular-nums text-foreground">{weightPercent(view.unselected_weight)}</dd></div>
      <div><dt className="text-muted-foreground">選抜されていない頭の比重</dt><dd className="font-bold tabular-nums text-foreground">{weightPercent(view.unselected_head_weight)}</dd></div>
    </dl>
    <details className="mt-3 border-t border-border pt-3">
      <summary className="cursor-pointer text-xs font-semibold text-foreground">6艇それぞれを1着にした上位2点と、選抜理由を見る</summary>
      <p className="mt-2 text-[11px] leading-6 text-muted-foreground">保存時点の全120通りから比較しています。比較候補は購入対象へ自動追加しません。オッズは取得時刻とレースの対応を確認できた保存値です。</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{view.heads.map(head=><HeadCard key={head.boat_number} head={head}/>)}</div>
    </details>
  </section>;
}
