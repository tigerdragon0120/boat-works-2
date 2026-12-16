import React from 'react';
import {Link, useLocation} from 'react-router-dom';
import {ChevronRight} from 'lucide-react';
import {colors, ink} from '@/components/race/flowData';
import {forecastStageLabel} from '@/lib/forecastStageLabel';
import {racerLabLink, resolveRacerIdentity} from '@/lib/racerLink';
import {SMALL_SAMPLE_RUNS, findMethodBlock, formatRate, formatRuns, methodBlockMeta, methodRow} from '@/lib/raceMethodStats';

// 第5タブ(展開データ)の位置。選手研究室から戻る時にこのタブへ復元する。
export const METHOD_TAB_INDEX = 4;
// 参照コースの根拠。展示で確定した進入か、枠順の想定かを1文字で示す。
const BASIS = {EXHIBITION_CONFIRMED: '展', EXPECTED: '枠'};
const clock = value => {
  const ms = Date.parse(value || '');
  return Number.isFinite(ms)
    ? new Date(ms).toLocaleString('ja-JP', {month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo'})
    : '—';
};

// 率と母数を1セルに収める。母数0は「—」で、0.0%(該当0件)とは区別する。
function RateCell({rate, denom, small, nonTarget = false}) {
  return (
    <td className="px-0.5 py-1.5 text-right align-middle">
      <span className={`block text-[12px] font-bold tabular-nums ${nonTarget || rate == null ? 'text-slate-300' : small ? 'text-slate-500' : 'text-slate-900'}`}>
        {nonTarget ? '—' : formatRate(rate)}{!nonTarget && small && rate != null ? '*' : ''}
      </span>
      <span className="block text-[9px] leading-3 text-slate-400">{nonTarget ? '対象外' : formatRuns(denom)}</span>
    </td>
  );
}

export default function RaceMethodPanel({race, entries = [], forecast = null, blocks = []}) {
  const location = useLocation();
  // 表示中の予想IDに属する集計だけを使う(事前/展示後の切替に追従し、別時点を混ぜない)。
  const block = findMethodBlock(blocks, forecast?.id);
  const saved = new Map((block?.boats || []).map(row => [Number(row.boat_number), row]));
  const numbers = [...new Set([...entries.map(entry => Number(entry.boat_number)), ...saved.keys()])]
    .filter(number => Number.isInteger(number) && number >= 1 && number <= 6).sort((a, b) => a - b);
  const items = numbers.map(number => {
    const entry = entries.find(row => Number(row.boat_number) === number) || null;
    const boat = saved.get(number) || null;
    const id = resolveRacerIdentity({entry, snapshot: boat ? {registration_number: boat.registration_number} : null});
    return {
      number,
      id,
      model: methodRow(boat || {boat_number: number, status: 'NO_SAVED_EVIDENCE'}),
      link: id.linkable ? racerLabLink(id.registration, {race, tab: METHOD_TAB_INDEX, location}) : null,
    };
  });
  const meta = methodBlockMeta(block);

  return (
    <section aria-label="展開データ" className="px-3 pb-2">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h4 className="text-sm font-bold text-slate-900">独自集計・展開データ</h4>
        <span className="text-[10px] text-slate-500">
          {forecast ? `${forecastStageLabel({forecast, final: forecast.stage === 'FINAL'})}・保存 ${clock(forecast.generated_at)}` : '保存予想なし'}
        </span>
      </div>
      <p className="mt-1 text-[10px] leading-4 text-slate-500">
        1コースは「その決まり手で敗れた率（差され／まくられ／まくり差され）」、2〜6コースは「自分がその決まり手で勝った率」。
        逃がしは2コースのみ（実1コースが逃げで勝った率）。
      </p>

      {!items.length ? (
        <p className="mt-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-500">出走表がそろうと、保存済みの実進入から集計します。</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[368px] table-fixed text-left">
            <thead className="text-[10px] text-slate-500">
              <tr>
                <th scope="col" className="w-8">艇</th>
                <th scope="col">選手</th>
                <th scope="col" className="w-11 text-right">進入</th>
                <th scope="col" className="w-[3.2rem] text-right">1着率</th>
                <th scope="col" className="w-[3.2rem] text-right">逃がし</th>
                <th scope="col" className="w-[3.2rem] text-right">差し</th>
                <th scope="col" className="w-[3.2rem] text-right">まくり</th>
                <th scope="col" className="w-[3.2rem] text-right">まく差</th>
              </tr>
            </thead>
            <tbody>
              {items.map(item => {
                const {number, id, model, link} = item;
                const name = id.name || '—';
                const body = <>
                  <span className="flex min-w-0 items-center gap-0.5 text-[13px] font-bold">
                    <span className="truncate">{name}</span>
                    {link && <ChevronRight aria-hidden="true" className="h-3 w-3 shrink-0" />}
                  </span>
                  <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1 text-[10px] font-medium leading-4">
                    <span className="truncate text-slate-500">{id.registration ? `登録${id.registration}` : '登録番号未確認'}</span>
                    {model.changed && <span className="rounded bg-amber-50 px-1 text-[9px] font-bold text-amber-800">進入変更</span>}
                    {!model.available && <span className="text-slate-400">{model.short}</span>}
                  </span>
                </>;
                return (
                  <tr key={number} className="border-b border-slate-100">
                    <td className="py-1"><b className="grid size-6 place-items-center rounded-md border border-black/20 text-[11px]" style={{background: colors[number], color: ink(number)}}>{number}</b></td>
                    <td className="min-w-0 pr-1">
                      {link
                        ? <Link to={link.to} state={link.state} title="選手研究室で見る" className="flex min-h-11 min-w-0 flex-col justify-center rounded text-sky-700 hover:underline">{body}</Link>
                        : <div className="flex min-h-11 min-w-0 flex-col justify-center text-slate-900">{body}</div>}
                    </td>
                    <td className="px-0.5 py-1.5 text-right align-middle">
                      <span className="block text-[12px] font-bold tabular-nums text-slate-900">{model.course ?? '—'}</span>
                      <span className="block text-[9px] leading-3 text-slate-400">{model.course == null ? '未確定' : BASIS[model.basis] || '—'}</span>
                    </td>
                    <RateCell rate={model.first} denom={model.sample} small={model.firstSmall} />
                    {model.escape
                      ? <RateCell rate={model.escape.rate} denom={model.escape.denom} small={model.escape.small} />
                      : <RateCell rate={null} denom={null} nonTarget />}
                    {model.columns.map(column => (
                      <RateCell key={column.key} rate={column.rate} denom={column.denom} small={column.small} />
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <ul className="mt-2 space-y-0.5 text-[10px] leading-4 text-slate-500">
        <li>出典：この保存予想に付随する検証済み実進入の記録（{meta.forecastRevision || forecast?.revision || '—'}）から独自集計。外部サイトの数値転載はしていません。</li>
        <li>集計期間 {meta.period || '—'} ／ 予想保存時点 {clock(meta.generatedAt || forecast?.generated_at)}（集計基準 {clock(meta.asOf)}）。</li>
        <li>各セルの下は母数（走）。母数0は「—」、{SMALL_SAMPLE_RUNS}走未満は＊付きの参考値。0.0%は母数があり該当0件のときだけ表示します。</li>
        <li>逃げ・抜き・恵まれは3列に含めないため、差し・まくり・まく差の合計は100%になりません。</li>
        <li>期間や分母が異なる公式期別成績・研究室の集計は混ぜていません。欠損は数字で埋めず「蓄積中」と表示します。</li>
      </ul>
    </section>
  );
}