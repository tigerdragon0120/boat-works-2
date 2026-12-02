import React from 'react';
import {outcomeTicketView} from './v8OutcomeTicketsView';
import {finalSelectionOdds} from './v8FinalTicketsView';
import {formatTime} from './v8Client';

const BOAT_COLORS = ['',
  'border-slate-400 bg-white text-slate-900',
  'border-slate-900 bg-slate-900 text-white',
  'border-red-600 bg-red-600 text-white',
  'border-blue-600 bg-blue-600 text-white',
  'border-yellow-400 bg-yellow-400 text-slate-900',
  'border-emerald-600 bg-emerald-600 text-white',
];
const finite = value => typeof value === 'number' && Number.isFinite(value);
const percent = value => !finite(value) ? '—'
  : value > 0 && value < 0.001 ? '0.1%未満' : `${(value * 100).toFixed(1)}%`;
const multiple = (value, digits = 1) => finite(value)
  ? `${value.toLocaleString('ja-JP', {minimumFractionDigits: digits, maximumFractionDigits: digits})}倍` : '—';

function TicketNumbers({ticket}) {
  const boats = ticket.split('-');
  return <span className="inline-flex items-center gap-1.5" role="img" aria-label={`三連単 ${boats.map((boat,index)=>`${index+1}着${boat}号艇`).join('、')}`}>
    {boats.map((boat,index)=><React.Fragment key={index}>
      {index>0&&<span aria-hidden="true" className="text-xs font-bold text-muted-foreground">−</span>}
      <span aria-hidden="true" className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border text-lg font-black ${BOAT_COLORS[Number(boat)]}`}>{boat}</span>
    </React.Fragment>)}
  </span>;
}

function MethodBreakdown({breakdown}) {
  if (!breakdown?.available) return <p className="mt-2 text-[11px] leading-5 text-muted-foreground">{breakdown?.reason || '保存当時の勝ち方内訳は未記録です。'}</p>;
  const components = breakdown.components.filter(component=>component.share>0);
  const supplementation = [
    components.some(component=>component.weight_source==='UNIFORM_MISSING_METHOD_SHARE') && '資料不足のため均等補完',
    components.some(component=>component.conditional_basis==='ROLE_DATA_FALLBACK') && '相手評価で補完',
  ].filter(Boolean);
  return <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[11px] leading-5">
    <span className="text-muted-foreground">勝ち方の内訳</span>
    {breakdown.single_method
      ? <span className="rounded-md bg-muted px-2 py-0.5 font-semibold text-foreground">{components[0]?.label} <span className="font-normal text-muted-foreground">（想定経路）</span></span>
      : components.map(component=><span key={component.scenario_key} className="inline-flex items-baseline gap-1.5 rounded-md bg-muted px-2 py-0.5 text-foreground"><span>{component.label}</span><strong className="tabular-nums">{percent(component.share)}</strong></span>)}
    {supplementation.length>0&&<span className="basis-full text-muted-foreground">{supplementation.join('・')}</span>}
  </div>;
}

export default function V8OutcomeTicketPanel({forecast, race, now, blocked=false}) {
  const view = outcomeTicketView(forecast);
  if (!view.available) return <section aria-label="全体から選抜した出目" className="rounded-xl border border-border bg-muted/30 p-3 sm:p-4">
    <h5 className="text-sm font-bold text-foreground">全体から選抜した出目</h5>
    <p className="mt-2 text-xs leading-6 text-muted-foreground">{view.reason}</p>
  </section>;

  const odds = finalSelectionOdds(forecast, race, now, blocked);
  const unavailableOdds = ['UNAVAILABLE','INVALID'].includes(odds.status);
  const headCounts = view.tickets.reduce((counts,row)=>{
    const head = Number(row.ticket[0]);
    counts.set(head, (counts.get(head) || 0) + 1);
    return counts;
  }, new Map());
  const hasMethodShares = view.tickets.some(row=>row.method_breakdown?.available && !row.method_breakdown.single_method);
  const hasMethodEvidence = view.tickets.some(row=>row.method_breakdown?.available);
  const calibrated = view.selection.probability_calibrated;
  const hasModelWeights = view.tickets.some(row=>finite(row.probability));
  const notes = [...new Set([
    ...(view.notes || []),
    ...view.tickets.flatMap(row=>row.method_breakdown?.notes || []),
  ].filter(note=>typeof note==='string'&&note.trim()))];
  const sources = [...new Set(view.tickets.flatMap(row=>row.method_breakdown?.available
    ? row.method_breakdown.components.filter(component=>component.share>0).map(component=>component.source_label)
    : []).filter(label=>typeof label==='string'&&label.trim()))];

  return <section aria-label="全体から選抜した出目" data-outcome-forecast-id={forecast.id} className="overflow-hidden rounded-xl border border-sky-200 bg-card">
    <header className="border-b border-sky-100 bg-sky-50/60 px-3 py-3 sm:px-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h5 className="text-base font-black text-slate-900">全体選抜 <span className="tabular-nums">{view.count}</span>点</h5>
        <span className="text-[11px] font-semibold text-sky-800">{view.rank_label}</span>
      </div>
      <p className="mt-1 text-xs leading-6 text-slate-600">{view.selection.joint_rank?'全120通りから選んだ出目を、決まり手をまとめた順位で表示します。':'保存時に選抜した出目を、保存された順位で表示します。'}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-5">
        <span className="text-slate-500">1着艇別</span>
        {[...headCounts].sort(([a],[b])=>a-b).map(([boat,count])=><span key={boat} className="rounded-md border border-sky-100 bg-white px-2 py-0.5 font-semibold text-slate-700">{boat}号艇 {count}点</span>)}
      </div>
      <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-sky-100 pt-2">
        <span className="text-xs font-semibold text-slate-600">保存時の合成オッズ</span>
        <strong className="text-lg font-black tabular-nums text-slate-900">{multiple(odds.composite,2)}</strong>
      </div>
      <p className="mt-1 text-[11px] leading-5 text-slate-500">{unavailableOdds?'保存時オッズの確認待ち':odds.capturedAt?`${formatTime(odds.capturedAt,true)} 取得 · ${odds.available}/${odds.total}点の保存値`:'保存時オッズは未取得です。'}</p>
    </header>

    <ol aria-label="保存した選抜順位の三連単" className="divide-y divide-border">
      {view.tickets.map(row=><li key={row.ticket} data-ticket={row.ticket} data-rank={row.rank} data-global-rank={row.global_rank ?? undefined} className="px-3 py-3 sm:px-4">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="flex items-center gap-2 sm:gap-3">
            <span className="min-w-8 text-center text-[11px] font-bold tabular-nums text-muted-foreground">{row.global_rank ?? row.rank}位</span>
            <TicketNumbers ticket={row.ticket}/>
          </div>
          <dl className="flex items-start gap-4 text-right">
            {hasModelWeights&&<div><dt className="text-[11px] leading-5 text-muted-foreground">モデル内比重</dt><dd className="text-sm font-bold tabular-nums text-foreground">{percent(row.probability)}</dd></div>}
            <div><dt className="text-[11px] leading-5 text-muted-foreground">保存時オッズ</dt><dd className="text-sm font-bold tabular-nums text-foreground">{finite(odds.quotes?.[row.ticket])?multiple(odds.quotes[row.ticket]):<span className="text-xs font-normal text-muted-foreground">{unavailableOdds?'確認待ち':'未取得'}</span>}</dd></div>
          </dl>
        </div>
        <MethodBreakdown breakdown={row.method_breakdown}/>
      </li>)}
    </ol>

    <footer className="space-y-2 border-t border-border bg-muted/20 px-3 py-3 sm:px-4">
      {hasModelWeights&&<p className="text-[11px] leading-5 text-muted-foreground">{calibrated?'出目の比重は、共同校正を適用したモデル推定です。':'出目の比重は、全120通りを合計100%とした未校正のモデル内比重です。実測の的中確率ではありません。'}</p>}
      {hasMethodShares&&<p className="text-[11px] leading-5 text-muted-foreground">勝ち方の数値は、その出目を支える内訳を100%として示しています。出目の比重とは分母が異なります。</p>}
      {hasMethodEvidence&&calibrated&&<p className="text-[11px] leading-5 text-muted-foreground">勝ち方の内訳は校正前の保存記録に基づきます。</p>}
      <details className="rounded-lg border border-border bg-card px-3 py-2">
        <summary className="cursor-pointer text-xs font-semibold leading-6 text-foreground">数値の根拠とオッズの見方</summary>
        <div className="mt-2 space-y-2 text-[11px] leading-6 text-muted-foreground">
          {sources.length>0&&<p>勝ち方の内訳に使った記録：{sources.join('・')}</p>}
          {notes.map(note=><p key={note}>{note}</p>)}
          <p>合成オッズは、各買い目の払戻額をそろえる配分での参考倍率です。結果検証は各買い目100円で計算します。</p>
          <p>オッズは予想保存時の記録です。現在の倍率を示すものではありません。</p>
        </div>
      </details>
    </footer>
  </section>;
}
