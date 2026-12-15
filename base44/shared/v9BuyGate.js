// V9のBUY判定(純粋関数・I/Oなし)。
// 保存済みの「締切前FINAL予想」と「確定結果」だけを使い、セット的中確率の
// 校正係数を学習期間→後続の評価期間の順で求め、独立期間で改善を確認する。
// 検証済みの校正と、展示・価格・締切の条件がそろったときだけBUYを返す。
// 購入・資金操作は行わない。過去の保存記録は変更しない。
export const V9_BUY_GATE_REVISION = 'V9_BUY_GATE_1';
export const V9_BUY_GATE_ENGINE = 'V9_BUY_GATE';
export const V9_BUY_POLICY = 'V9_CALIBRATED_EXPECTED_RECOVERY_1';
export const V9_BUY_STAGE = 'FINAL';
export const V9_BUY_SCOPE = 'SET_PROBABILITY';
export const V9_BUY_TRANSFORM = 'SET_PROBABILITY_POWER_1';
export const V9_BUY_SOURCE_POLICY = 'STORED_PREDEADLINE_LIVE_FINAL_1';
export const V9_BUY_SPLIT_RULE = 'WHOLE_DAY_TRAIN_THEN_LATER_DAY_EVAL_1';
export const V9_BUY_DEDUP_RULE = 'EARLIEST_STORED_FORECAST_PER_RACE_1';
export const V9_BUY_VALIDATION_POLICY = 'HELDOUT_LOGLOSS_BRIER_AND_RECOVERY_1';
export const V9_BUY_SCALE_GRID = [0.6, 0.8, 1, 1.25, 1.6];
export const V9_BUY_MIN_RECOVERY = 100;
export const V9_BUY_MIN_SET_PROBABILITY = 0.25;
export const V9_BUY_DEADLINE_MARGIN_MS = 120000;
export const V9_BUY_MAX_ODDS_AGE_MS = 300000;
export const V9_BUY_MIN_SAVED_MARGIN_MS = 60000;
export const V9_BUY_REQUIREMENTS = Object.freeze({
  min_train_samples: 30,
  min_eval_samples: 15,
  min_days: 5,
  min_logloss_improvement: 0.005,
  max_calibration_gap: 0.08,
  min_eval_buy_races: 3,
});

const finite = value => typeof value === 'number' && Number.isFinite(value);
const round = (value, digits = 4) => finite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const clampProbability = value => Math.max(1e-6, Math.min(1 - 1e-6, value));
const legalTicket = value => typeof value === 'string' && /^[1-6]-[1-6]-[1-6]$/.test(value)
  && new Set(value.split('-')).size === 3;
const validDate = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
};
// 既存リポジトリと同じ規約: タイムゾーン無しのDB時刻はUTC。
const stamp = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const ms = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : value + 'Z');
  return Number.isFinite(ms) ? ms : null;
};
const hash = value => {
  let out = 2166136261;
  for (const char of JSON.stringify(value)) { out ^= char.charCodeAt(0); out = Math.imul(out, 16777619); }
  return (out >>> 0).toString(16).padStart(8, '0');
};

// セット的中確率の校正: p_cal = p_raw^scale。scale>1で控えめ、<1で強気になる。
export function scaleSetProbability(raw, scale) {
  if (!finite(raw) || raw <= 0 || raw >= 1 || !finite(scale) || scale <= 0) return null;
  return clampProbability(raw ** scale);
}

// 校正係数は、選択した買い目の期待回収率にも同じ比率で適用する。
export function calibrationRatio(raw, scale) {
  const probability = scaleSetProbability(raw, scale);
  return probability == null ? null : probability / raw;
}

function metricsFor(samples, scale, recoveryScale = 1) {
  const rows = samples.filter(row => scaleSetProbability(row.set_probability, scale) != null);
  if (!rows.length) return { count: 0, logloss: null, brier: null, mean_predicted: null, hit_rate: null,
    recovery_mae: null, estimated_recovery: null, realized_recovery: null };
  let logloss = 0, brier = 0, predicted = 0, hits = 0, error = 0, estimateSum = 0, stake = 0, returned = 0;
  for (const row of rows) {
    const probability = scaleSetProbability(row.set_probability, scale);
    const estimate = row.recovery * (probability / row.set_probability) * recoveryScale;
    logloss += -Math.log(clampProbability(row.hit ? probability : 1 - probability));
    brier += (probability - row.hit) ** 2;
    predicted += probability;
    hits += row.hit;
    error += Math.abs(estimate - row.realized_recovery);
    estimateSum += estimate;
    stake += row.ticket_count * 100;
    returned += row.hit ? row.payout : 0;
  }
  const count = rows.length;
  return { count, logloss: round(logloss / count, 6), brier: round(brier / count, 6),
    mean_predicted: round(predicted / count, 4), hit_rate: round(hits / count, 4),
    recovery_mae: round(error / count, 4), estimated_recovery: round(estimateSum / count, 3),
    realized_recovery: stake ? round(returned / stake * 100, 3) : null };
}

function cohortOf(rows) {
  const stake = rows.reduce((total, row) => total + row.ticket_count * 100, 0);
  const returned = rows.reduce((total, row) => total + (row.hit ? row.payout : 0), 0);
  return { races: rows.length, hits: rows.reduce((total, row) => total + row.hit, 0), stake, return: returned,
    recovery: stake ? round(returned / stake * 100, 3) : null };
}

// 保存済み予想と確定結果から、1レース1件の校正サンプルを作る。
// 締切後の保存・事後再構成(REPLAY)・価格未確認は学習に使わない。
export function buildV9BuySamples({ forecasts = [], results = [], forecastRevision = null } = {}) {
  const resultByRace = new Map();
  for (const row of results) {
    if (!row?.race_id) continue;
    if (row.is_finished !== true && row.result_status !== 'RESULT_FINAL') continue;
    if (!legalTicket(row.result_trifecta)) continue;
    const payout = Number(row.payout);
    if (!Number.isFinite(payout) || payout <= 0) continue;
    resultByRace.set(row.race_id, row);
  }
  const chosen = new Map(), rejected = {};
  const reject = reason => { rejected[reason] = (rejected[reason] || 0) + 1; };
  for (const row of forecasts) {
    if (!row || row.stage !== 'FINAL') { reject('STAGE_NOT_FINAL'); continue; }
    if (forecastRevision && row.revision !== forecastRevision) { reject('REVISION_MISMATCH'); continue; }
    if (row.record_mode != null && row.record_mode !== 'LIVE') { reject('NOT_LIVE_RECORD'); continue; }
    const deadline = stamp(row.deadline), generated = stamp(row.generated_at), saved = stamp(row.created_date);
    if (deadline == null || generated == null) { reject('CLOCK_UNKNOWN'); continue; }
    if (generated >= deadline - V9_BUY_MIN_SAVED_MARGIN_MS || (saved != null && saved >= deadline)) {
      reject('SAVED_AFTER_CUTOFF'); continue;
    }
    const selection = row.final_selection;
    const tickets = Array.isArray(selection?.tickets) ? selection.tickets : [];
    if (tickets.length < 4 || tickets.length > 24 || new Set(tickets).size !== tickets.length
      || !tickets.every(legalTicket)) { reject('SELECTION_INVALID'); continue; }
    if (selection.price_checked !== true) { reject('PRICE_NOT_CHECKED'); continue; }
    const quoteAt = stamp(selection.odds_captured_at);
    if (quoteAt == null || quoteAt > generated || generated - quoteAt >= V9_BUY_MAX_ODDS_AGE_MS) {
      reject('ODDS_NOT_FRESH_AT_SAVE'); continue;
    }
    const quotes = selection.odds && typeof selection.odds === 'object' ? selection.odds : null;
    if (!quotes) { reject('ODDS_MISSING'); continue; }
    const probabilities = new Map();
    for (const item of Array.isArray(selection.ranked_tickets) ? selection.ranked_tickets : []) {
      if (legalTicket(item?.ticket) && finite(Number(item.probability))) probabilities.set(item.ticket, Number(item.probability));
    }
    let setProbability = 0, expectedReturn = 0, complete = true;
    for (const ticket of tickets) {
      const probability = probabilities.get(ticket), price = Number(quotes[ticket]);
      if (!finite(probability) || probability <= 0 || !finite(price) || price < 1) { complete = false; break; }
      setProbability += probability;
      expectedReturn += probability * price;
    }
    if (!complete || setProbability <= 0 || setProbability >= 1) { reject('PROBABILITY_OR_PRICE_INCOMPLETE'); continue; }
    const result = resultByRace.get(row.race_id);
    if (!result) { reject('RESULT_MISSING'); continue; }
    const hit = tickets.includes(result.result_trifecta) ? 1 : 0;
    const payout = Number(result.payout);
    const sample = { race_key: row.race_key, race_date: row.race_date,
      generated_at: new Date(generated).toISOString(), deadline: new Date(deadline).toISOString(),
      ticket_count: tickets.length, set_probability: round(setProbability, 6),
      recovery: round(expectedReturn / tickets.length * 100, 4), hit, payout,
      realized_recovery: round(hit ? payout / tickets.length : 0, 4), result_trifecta: result.result_trifecta };
    // 同じレースの複数保存のうち、最初の締切前保存だけを使う(事後の作り直しを混ぜない)。
    const current = chosen.get(row.race_key);
    if (!current || generated < current.generated) chosen.set(row.race_key, { sample, generated });
  }
  const samples = [...chosen.values()].map(row => row.sample)
    .sort((a, b) => a.race_date.localeCompare(b.race_date) || a.generated_at.localeCompare(b.generated_at));
  return { samples, rejected };
}

// 学習期間で校正係数を選び、後続の評価期間で改善を確認する。
export function fitV9BuyGate({ samples = [], asOf = null, stage = V9_BUY_STAGE, modelRevision = null,
  requirements = V9_BUY_REQUIREMENTS } = {}) {
  const at = stamp(asOf);
  if (at == null) throw new Error('AS_OF_REQUIRED');
  if (typeof modelRevision !== 'string' || !modelRevision.trim()) throw new Error('MODEL_REVISION_REQUIRED');
  const rows = samples.filter(row => row && validDate(row.race_date)
    && finite(row.set_probability) && row.set_probability > 0 && row.set_probability < 1
    && finite(row.recovery) && finite(row.hit) && finite(row.payout) && finite(row.ticket_count) && row.ticket_count > 0
    && finite(row.realized_recovery));
  const dates = [...new Set(rows.map(row => row.race_date))].sort();
  const evalDays = Math.max(1, Math.min(4, Math.floor(dates.length / 3)));
  const evalDates = new Set(dates.slice(-evalDays));
  const train = rows.filter(row => !evalDates.has(row.race_date));
  const evaluation = rows.filter(row => evalDates.has(row.race_date));
  const periodOf = list => ({ count: list.length, days: new Set(list.map(row => row.race_date)).size,
    first_race_date: list.map(row => row.race_date).sort()[0] || null,
    last_race_date: list.map(row => row.race_date).sort().at(-1) || null });
  const trainPeriod = periodOf(train), evalPeriod = periodOf(evaluation);
  const trained = V9_BUY_SCALE_GRID.map(scale => ({ scale, metrics: metricsFor(train, scale) }));
  const chosen = [...trained].sort((a, b) => a.metrics.logloss - b.metrics.logloss
    || Math.abs(1 - a.scale) - Math.abs(1 - b.scale))[0] || null;
  const scale = chosen?.scale ?? 1;
  // 期待回収率の過大・過小は学習期間の「実績÷推定」の比で補正し、
  // 評価期間で推定誤差が改善することを確認する。
  const estimated = train.reduce((total, row) => {
    const ratio = calibrationRatio(row.set_probability, scale);
    return total + (ratio == null ? 0 : row.recovery * ratio);
  }, 0);
  const realized = train.reduce((total, row) => total + row.realized_recovery, 0);
  const recoveryScale = estimated > 0 ? Math.max(0.4, Math.min(1.5, realized / estimated)) : 1;
  const calibrated = metricsFor(evaluation, scale, recoveryScale), raw = metricsFor(evaluation, 1);
  const improvement = calibrated.logloss == null || raw.logloss == null ? null : round(raw.logloss - calibrated.logloss, 6);
  const gap = calibrated.mean_predicted == null ? null : round(Math.abs(calibrated.mean_predicted - calibrated.hit_rate), 4);
  const passes = row => {
    const probability = scaleSetProbability(row.set_probability, scale);
    const ratio = calibrationRatio(row.set_probability, scale);
    return probability != null && ratio != null
      && probability >= V9_BUY_MIN_SET_PROBABILITY
      && row.recovery * ratio * recoveryScale >= V9_BUY_MIN_RECOVERY;
  };
  const rawPasses = row => row.set_probability >= V9_BUY_MIN_SET_PROBABILITY && row.recovery >= V9_BUY_MIN_RECOVERY;
  const buyCohort = cohortOf(evaluation.filter(passes));
  const candidateCohort = cohortOf(evaluation.filter(row => rawPasses(row) && !passes(row)));
  const reasons = [];
  let status = 'VALIDATED';
  if (trainPeriod.count < requirements.min_train_samples || evalPeriod.count < requirements.min_eval_samples
    || dates.length < requirements.min_days) {
    status = 'INSUFFICIENT_SAMPLE';
    reasons.push(`学習${trainPeriod.count}件・評価${evalPeriod.count}件/${dates.length}日（必要 ${requirements.min_train_samples}件・${requirements.min_eval_samples}件・${requirements.min_days}日）`);
  } else if (scale === 1 && Math.abs(recoveryScale - 1) < 1e-6) {
    status = 'REJECTED';
    reasons.push('校正による調整がない（確率・回収率とも補正不要）');
  } else if ((improvement == null || improvement < requirements.min_logloss_improvement)
    && !(calibrated.recovery_mae != null && raw.recovery_mae != null && calibrated.recovery_mae < raw.recovery_mae - 1e-9)) {
    status = 'REJECTED';
    reasons.push(`評価期間で対数損失・回収率誤差のどちらも改善しない（対数損失の改善幅 ${improvement ?? '算出不能'}）`);
  } else if (improvement != null && improvement >= requirements.min_logloss_improvement
    && (calibrated.brier == null || raw.brier == null || calibrated.brier > raw.brier + 1e-9)) {
    status = 'REJECTED';
    reasons.push('評価期間のBrierスコアが悪化');
  } else if (gap == null || gap > requirements.max_calibration_gap) {
    status = 'REJECTED';
    reasons.push(`校正後の予測と実績の差が大きい（${gap ?? '算出不能'}）`);
  } else if (calibrated.recovery_mae == null || raw.recovery_mae == null
    || calibrated.recovery_mae > raw.recovery_mae + 1e-9) {
    status = 'REJECTED';
    reasons.push('評価期間の期待回収率の推定誤差が改善しない');
  } else if (buyCohort.races < requirements.min_eval_buy_races) {
    status = 'REJECTED';
    reasons.push(`評価期間にBUY成立が${buyCohort.races}件しかない（必要 ${requirements.min_eval_buy_races}件）`);
  }
  if (status === 'VALIDATED') reasons.push(`校正係数 ${scale} を学習期間で選択し、後続${evalPeriod.days}日の評価期間で対数損失の改善を確認`);
  reasons.push(`BUY基準: 校正後のセット的中確率≥${V9_BUY_MIN_SET_PROBABILITY} かつ 期待回収率≥${V9_BUY_MIN_RECOVERY}%・締切${V9_BUY_DEADLINE_MARGIN_MS / 1000}秒前まで`);
  const record = { engine: V9_BUY_GATE_ENGINE, model_id: V9_BUY_GATE_ENGINE, revision: V9_BUY_GATE_REVISION,
    calibration_key: [V9_BUY_GATE_ENGINE, V9_BUY_GATE_REVISION, stage, modelRevision].join('|'),
    model_revision: modelRevision, stage, scope: V9_BUY_SCOPE, calibration_scope: V9_BUY_SCOPE,
    version: [V9_BUY_GATE_REVISION, scale, round(recoveryScale, 3), trainPeriod.count, evalPeriod.count].join(':'),
    status,
    parameter: { transform: V9_BUY_TRANSFORM, set_probability_scale: scale, recovery_scale: round(recoveryScale, 4),
      min_recovery: V9_BUY_MIN_RECOVERY,
      min_set_probability: V9_BUY_MIN_SET_PROBABILITY, deadline_margin_ms: V9_BUY_DEADLINE_MARGIN_MS,
      max_odds_age_ms: V9_BUY_MAX_ODDS_AGE_MS },
    requirements, reasons,
    metrics: { train: metricsFor(train, scale, recoveryScale), eval: calibrated, eval_raw: raw,
      improvement, calibration_gap: gap, scale_grid: trained.map(row => ({ scale: row.scale, logloss: row.metrics.logloss })) },
    train_period: trainPeriod, eval_period: evalPeriod, observed_days: dates.length,
    comparison: { policy: V9_BUY_POLICY, buy: buyCohort, candidate: candidateCohort,
      note: 'BUY=校正検証済みの基準を満たした組。candidate=校正が未検証のため保留した組。日次で分けて集計します。' },
    selection: { dates, scale, eval_days: evalDays, train_samples: trainPeriod.count, eval_samples: evalPeriod.count },
    source_policy: V9_BUY_SOURCE_POLICY, split_rule: V9_BUY_SPLIT_RULE, dedup_rule: V9_BUY_DEDUP_RULE,
    validation_policy: V9_BUY_VALIDATION_POLICY,
    sample_key: hash([dates, trainPeriod.count, evalPeriod.count, scale]),
    sample_count: rows.length, computed_at: new Date(at).toISOString(), available_at: new Date(at).toISOString() };
  return record;
}

// 予想生成時の検証: 校正レコードが判定時刻に利用可能で、独立検証を通っているか。
export function validateV9BuyGate(record, { asOf = null, stage = V9_BUY_STAGE, modelRevision = null } = {}) {
  const reasons = [], at = stamp(asOf);
  if (at == null) reasons.push('DECISION_TIME_UNKNOWN');
  if (typeof modelRevision !== 'string' || !modelRevision.trim()) reasons.push('MODEL_REVISION_REQUIRED');
  if (!record || typeof record !== 'object') {
    return { ok: false, reasons: [...reasons, 'BUY_GATE_RECORD_MISSING'], parameter: null };
  }
  if (record.revision !== V9_BUY_GATE_REVISION) reasons.push('BUY_GATE_REVISION_MISMATCH');
  if (record.engine !== V9_BUY_GATE_ENGINE || record.model_id !== V9_BUY_GATE_ENGINE) reasons.push('BUY_GATE_ENGINE_MISMATCH');
  if (record.stage !== stage) reasons.push('BUY_GATE_STAGE_MISMATCH');
  if (record.model_revision !== modelRevision) reasons.push('BUY_GATE_MODEL_REVISION_MISMATCH');
  if (record.status !== 'VALIDATED') reasons.push('BUY_GATE_NOT_VALIDATED');
  const parameter = record.parameter || null;
  if (!parameter || parameter.transform !== V9_BUY_TRANSFORM
    || !V9_BUY_SCALE_GRID.includes(parameter.set_probability_scale)
    || !finite(parameter.recovery_scale) || parameter.recovery_scale < 0.2 || parameter.recovery_scale > 2
    // 確率・回収率のどちらも補正しない設定は「校正なし」と同じなので検証済みにしない。
    || (parameter.set_probability_scale === 1 && Math.abs(parameter.recovery_scale - 1) < 1e-6)) {
    reasons.push('BUY_GATE_PARAMETERS_INVALID');
  }
  const req = record.requirements || {};
  if (![req.min_train_samples, req.min_eval_samples, req.min_days].every(value => Number.isInteger(value) && value >= 1)) {
    reasons.push('BUY_GATE_REQUIREMENTS_INVALID');
  }
  const train = record.train_period || {}, evaluation = record.eval_period || {};
  if (!Number.isInteger(train.count) || train.count < (req.min_train_samples || Infinity)) reasons.push('BUY_GATE_TRAIN_SAMPLES_BELOW_MINIMUM');
  if (!Number.isInteger(evaluation.count) || evaluation.count < (req.min_eval_samples || Infinity)) reasons.push('BUY_GATE_EVAL_SAMPLES_BELOW_MINIMUM');
  if (![train.first_race_date, train.last_race_date, evaluation.first_race_date, evaluation.last_race_date].every(validDate)
    || !(train.first_race_date <= train.last_race_date && train.last_race_date < evaluation.first_race_date
      && evaluation.first_race_date <= evaluation.last_race_date)) reasons.push('BUY_GATE_TRAIN_EVAL_DAYS_OVERLAP_OR_INVALID');
  if (!Number.isInteger(record.observed_days) || record.observed_days < (req.min_days || Infinity)) reasons.push('BUY_GATE_OBSERVED_DAYS_BELOW_MINIMUM');
  const available = stamp(record.available_at);
  if (available == null || at == null || available > at) reasons.push('BUY_GATE_NOT_AVAILABLE_AT_DECISION');
  if (record.validation_policy !== V9_BUY_VALIDATION_POLICY || record.source_policy !== V9_BUY_SOURCE_POLICY
    || record.split_rule !== V9_BUY_SPLIT_RULE || record.dedup_rule !== V9_BUY_DEDUP_RULE) reasons.push('BUY_GATE_POLICY_MISMATCH');
  return { ok: reasons.length === 0, reasons, parameter };
}

// 生成時の判定。入力不足はWAIT、入力は揃うが条件を満たさない場合はWATCH。
// 校正が未検証で、それ以外の条件を満たす組は研究用のBUY候補として区別する。
export function evaluateV9BuyGate({ now = null, deadline = null, raceStatus = null, stage = null,
  exhibitionComplete = false, replay = false, tickets = [], setProbability = null, recovery = null,
  quotes = null, oddsCapturedAt = null, gate = null, modelRevision = null } = {}) {
  const at = stamp(now), cutoff = stamp(deadline);
  const list = Array.isArray(tickets) ? tickets.filter(legalTicket) : [];
  const oddsOk = quotes?.ok === true;
  const inputProblems = [];
  if (replay) inputProblems.push('事後再構成はBUY対象外');
  if (stage !== 'FINAL') inputProblems.push('展示後の最終予想ではない');
  if (!list.length) inputProblems.push('買い目が未確定');
  if (!finite(setProbability) || setProbability <= 0) inputProblems.push('予想確率が未確定');
  if (!finite(recovery)) inputProblems.push('価格が未確定');
  if (!oddsOk) inputProblems.push(`オッズ${quotes?.reason ? ':' + quotes.reason : '未取得'}`);
  const exhibitionOk = exhibitionComplete === true;
  const deadlineOk = at != null && cutoff != null && at < cutoff - V9_BUY_DEADLINE_MARGIN_MS
    && !['finished', 'cancelled'].includes(raceStatus);
  const calibration = validateV9BuyGate(gate, { asOf: now, stage: V9_BUY_STAGE, modelRevision });
  const scale = calibration.ok ? gate.parameter.set_probability_scale : null;
  const calibratedProbability = scale == null ? null : scaleSetProbability(setProbability, scale);
  const recoveryScale = calibration.ok ? Number(gate.parameter.recovery_scale) : null;
  const calibratedRecovery = calibratedProbability == null || !finite(recovery) || !finite(recoveryScale)
    ? null : round(recovery * (calibratedProbability / setProbability) * recoveryScale, 3);
  const setProbabilityOk = calibratedProbability != null && calibratedProbability >= V9_BUY_MIN_SET_PROBABILITY;
  const recoveryOk = calibratedRecovery != null && calibratedRecovery >= V9_BUY_MIN_RECOVERY;
  const inputReady = inputProblems.length === 0;
  const status = !inputReady || !exhibitionOk ? 'WAIT'
    : !(calibration.ok && deadlineOk && setProbabilityOk && recoveryOk) ? 'WATCH' : 'BUY';
  const rawPasses = finite(setProbability) && setProbability >= V9_BUY_MIN_SET_PROBABILITY
    && finite(recovery) && recovery >= V9_BUY_MIN_RECOVERY;
  const candidate = status !== 'BUY' && inputReady && exhibitionOk && deadlineOk && oddsOk
    && !calibration.ok && rawPasses ? 'BUY_CANDIDATE' : null;
  const reasons = [];
  if (status === 'WAIT') {
    if (!exhibitionOk && inputReady) reasons.push('展示データが未確定のためBUYにしません');
    reasons.push(...inputProblems);
  } else if (status === 'BUY') {
    reasons.push(`校正済みセット的中確率${round(calibratedProbability * 100, 1)}%・期待回収率${calibratedRecovery}%が基準（≥${V9_BUY_MIN_RECOVERY}%）を満たす${list.length}点`);
    reasons.push('校正は学習期間と後続の評価期間を分けて検証済みです。購入は行いません');
  } else {
    if (!calibration.ok) reasons.push(`校正が未検証（${calibration.reasons.slice(0, 2).join(' / ')}）`);
    if (!deadlineOk) reasons.push(`締切${V9_BUY_DEADLINE_MARGIN_MS / 1000}秒前を切っているためBUYにしません`);
    if (calibration.ok && !setProbabilityOk) reasons.push(`校正後のセット的中確率${round((calibratedProbability ?? 0) * 100, 1)}%が基準${V9_BUY_MIN_SET_PROBABILITY * 100}%未満`);
    if (calibration.ok && !recoveryOk) reasons.push(`校正後の期待回収率${calibratedRecovery ?? '算出不能'}%が基準${V9_BUY_MIN_RECOVERY}%未満`);
    if (candidate) reasons.push('校正の検証完了後にBUYへ切り替わる研究用候補です');
  }
  const checks = [
    { key: 'INPUT', label: '予想入力', passed: inputReady, detail: inputReady ? '買い目・確率・価格を確認' : inputProblems.join(' / ') },
    { key: 'EXHIBITION', label: '展示の確定', passed: exhibitionOk, detail: exhibitionOk ? '6艇の展示が確定' : '展示が未確定' },
    { key: 'CUTOFF', label: '締切までの余裕', passed: deadlineOk, detail: deadlineOk ? '締切2分前より前' : '締切間際または終了' },
    { key: 'ODDS', label: 'オッズの完全性・鮮度', passed: oddsOk, detail: oddsOk ? '同じ時点の全点オッズを確認' : `オッズ${quotes?.reason || '未取得'}` },
    { key: 'CALIBRATION', label: '校正の独立検証', passed: calibration.ok, detail: calibration.ok ? `校正係数${scale}（${gate?.version || ''}）` : calibration.reasons.join(' / ') },
    { key: 'SET_PROBABILITY', label: '校正後のセット的中確率', passed: setProbabilityOk, detail: calibratedProbability == null ? '校正なし' : `${round(calibratedProbability * 100, 1)}%` },
    { key: 'EXPECTED_RECOVERY', label: '校正後の期待回収率', passed: recoveryOk, detail: calibratedRecovery == null ? '算出不能' : `${calibratedRecovery}%` },
  ];
  return { revision: V9_BUY_POLICY, gate_revision: V9_BUY_GATE_REVISION, status, candidate, reasons, checks,
    probability_calibrated: status === 'BUY',
    calibration: calibration.ok
      ? { calibration_key: gate.calibration_key, version: gate.version, scale, status: gate.status,
        available_at: gate.available_at, metrics: gate.metrics?.eval || null, reasons: gate.reasons || [] }
      : { calibration_key: gate?.calibration_key || null, version: gate?.version || null, scale: null,
        status: gate?.status || 'MISSING', available_at: gate?.available_at || null,
        metrics: gate?.metrics?.eval || null, reasons: calibration.reasons },
    raw: { set_probability: finite(setProbability) ? round(setProbability, 4) : null,
      expected_recovery: finite(recovery) ? round(recovery, 3) : null },
    calibrated: { set_probability: calibratedProbability == null ? null : round(calibratedProbability, 4),
      expected_recovery: calibratedRecovery },
    thresholds: { min_recovery: V9_BUY_MIN_RECOVERY, min_set_probability: V9_BUY_MIN_SET_PROBABILITY,
      deadline_margin_ms: V9_BUY_DEADLINE_MARGIN_MS, max_odds_age_ms: V9_BUY_MAX_ODDS_AGE_MS },
    valid_until: status === 'BUY' && cutoff != null && stamp(oddsCapturedAt) != null
      ? new Date(Math.min(cutoff - 60000, stamp(oddsCapturedAt) + V9_BUY_MAX_ODDS_AGE_MS)).toISOString() : null };
}