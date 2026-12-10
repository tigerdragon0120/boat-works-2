import React, {useEffect, useState} from 'react';
import {base44} from '@/api/base44Client';
import {MODEL_STATUS_CLASS, MODEL_STATUS_LABEL, num, rate, score, yen} from './v9LearningView';
import V9LearningStats from './V9LearningStats';
import V9SimilarRaces from './V9SimilarRaces';

const KPI = 'rounded-lg border border-slate-200 p-3';
const dateRange = period => (period?.start ? `${period.start}〜${period.end}（${period.races}R）` : '—');

export default function V9LearningPanel() {
  const [state, setState] = useState({loading: true, data: null, error: null, forbidden: false});
  useEffect(() => {
    let alive = true;
    base44.functions.invoke('v9Learning', {action: 'status'})
      .then(res => { if (alive) setState({loading: false, data: res?.data || null, error: null, forbidden: false}); })
      .catch(err => {
        if (!alive) return;
        const status = err?.response?.status ?? err?.status;
        setState({loading: false, data: null, error: '学習データを取得できませんでした。', forbidden: status === 403});
      });
    return () => { alive = false; };
  }, []);
  if (state.forbidden) return null;
  const data = state.data;
  const model = data?.model || null;
  const summary = data?.summary || null;
  const metrics = model?.metrics || null;
  return (
    <section className="rounded-xl border border-emerald-200 bg-white p-4 space-y-4" aria-label="V9実データ学習">
      <div>
        <p className="text-xs font-bold tracking-widest text-emerald-700">V9 DATA LEARNING</p>
        <h3 className="mt-1 text-lg font-black">実データ学習・類似レース分析</h3>
        <p className="mt-2 text-xs leading-6 text-slate-600">
          確定した全レースを1レース1行のサンプルとして蓄積し、配当区分・1着コース・決まり手・場・風を日次差分で集計します。
          学習モデルは学習期間と検証期間を分けて評価し、本番の予想表示と購入判定には使用しません。
        </p>
      </div>
      {state.loading && <p role="status" className="text-sm text-slate-600">学習データを読み込み中…</p>}
      {state.error && <p role="alert" className="text-sm text-rose-700">{state.error}</p>}
      {data && !data.ok && <p role="alert" className="text-sm text-rose-700">{data.error || '学習データが未作成です。'}</p>}
      {data?.ok && <>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {[['学習サンプル', `${num(data.samples)}R`], ['集計レース', `${num(summary?.races)}R`],
            ['平均払戻', yen(summary?.avg_payout)], ['1万円以上', `${summary?.high_payout_rate ?? 0}%`],
            ['3コース以降1着', `${summary?.outside_win_rate ?? 0}%`]].map(([label, value]) => (
            <div key={label} className={KPI}>
              <p className="text-xs text-slate-500">{label}</p>
              <p className="mt-1 text-lg font-black tabular-nums">{value}</p>
            </div>
          ))}
        </div>
        <div className={`rounded-xl border p-4 ${MODEL_STATUS_CLASS[model?.status] || MODEL_STATUS_CLASS.UNAVAILABLE}`}>
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-bold">学習モデル候補</h4>
            <span className="rounded-md bg-white/70 px-2 py-0.5 text-xs font-bold">{MODEL_STATUS_LABEL[model?.status] || '未作成'}</span>
            {model?.parameter?.model && <span className="text-xs">方式 {model.parameter.model}</span>}
          </div>
          {model ? <>
            <p className="mt-2 text-xs leading-5">学習 {dateRange(model.train_period)} / 検証 {dateRange(model.eval_period)}</p>
            {metrics && <p className="mt-1 text-xs leading-5">
              検証の対数損失 {score(metrics.eval_logloss)}（基準 {score(metrics.baseline_eval_logloss)}）· 本命一致 {rate(metrics.eval_top1)}（基準 {rate(metrics.baseline_eval_top1)}）
            </p>}
            {metrics && <p className="mt-1 text-xs leading-5">
              1コース1着の予測平均 {rate(metrics.predicted_course_one_share)} / 実績 {rate(metrics.actual_course_one_share)} ·
              3コース以降の1着をイン本命で外した数 {num(metrics.outside_head_missed_by_inside_pick)} / {num(metrics.outside_head_races)}R
            </p>}
            {model.diagnostics?.high_payout_eval && <p className="mt-1 text-xs leading-5">
              1万円以上の検証 {model.diagnostics.high_payout_eval.races}R · 本命一致 {rate(model.diagnostics.high_payout_eval.top1)} ·
              1コース1着実績 {rate(model.diagnostics.high_payout_eval.actual_course_one_share)}
            </p>}
            {!!(model.reasons || []).length && <p className="mt-2 text-xs leading-5">{(model.reasons || []).join(' / ')}</p>}
            <p className="mt-2 text-xs leading-5">このモデルは保存のみで、V9の予想・オッズ・買い目・BUY判定は変更していません。</p>
          </> : <p className="mt-2 text-xs leading-5">サンプルが集まると学習モデル候補が作成されます。</p>}
        </div>
        <V9LearningStats summary={summary} />
        <V9SimilarRaces similar={data.similar} />
        <p className="text-xs leading-5 text-slate-500">{data.note}</p>
      </>}
    </section>
  );
}