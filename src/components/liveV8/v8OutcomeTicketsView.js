import {validateTrifectaDistribution} from '../../../base44/shared/v8TrifectaProbability.js';
import {finalSelectionView} from './v8FinalTicketsView.js';

const MIXTURE_REVISION = 'V8_TRIFECTA_PROB_4_JOINT';
const METHOD_LABELS = {ESCAPE: '逃げ', SASHI: '差し', MAKURI: 'まくり', MAKURISASHI: 'まくり差し'};
const SOURCE_LABELS = {
  STORED_VENUE_METHOD_SHARE: '場の実績',
  STORED_RACER_METHOD_SHARE: '選手本人の実績',
  STORED_RACER_AND_VENUE_METHOD_SHARE: '選手と場の実績',
  STORED_METHOD_SHARE: '保存された評価比重',
  VENUE_METHOD_SHARE: '場の実績で補完',
  UNIFORM_MISSING_METHOD_SHARE: '資料不足のため均等補完',
};
const finite = value => typeof value === 'number' && Number.isFinite(value);
const unit = value => finite(value) && value >= 0 && value <= 1;
const close = (a, b) => finite(a) && finite(b) && Math.abs(a - b) <= 1e-9;
const validTicket = value => typeof value === 'string' && /^[1-6]-[1-6]-[1-6]$/.test(value)
  && new Set(value.split('-')).size === 3;
const emptyBreakdown = (status, code, reason) => ({
  available: false, status, code, reason, basis: 'BEFORE_JOINT_CALIBRATION', calibrated_basis: false,
  components: [], single_method: false, notes: [],
});
const invalidBreakdown = (code = 'INVALID_METHOD_EVIDENCE') => emptyBreakdown('INVALID', code,
  '保存された勝ち方内訳の整合性を確認できません。');

// A method explanation belongs to this forecast's preserved raw model. The
// current joint probabilities may have been calibrated; the latent method
// contributions were not, and must never inherit that calibration claim.
function rawModelContext(forecast) {
  const model = forecast?.probability_model;
  if (!model || model.revision !== MIXTURE_REVISION) return {error: emptyBreakdown('UNSUPPORTED',
    'METHOD_MIXTURE_NOT_RECORDED', '保存当時の勝ち方内訳は未記録です。')};
  try {
    if (!['DAY_BEFORE', 'PRE', 'FINAL'].includes(forecast.stage) || model.stage !== forecast.stage
      || typeof model.probability_calibrated !== 'boolean' || !validateTrifectaDistribution(model).ok
      || model.combinations.length !== 120) return {error: invalidBreakdown('INVALID_JOINT_MODEL')};
    const hasBase = model.base_head != null || model.base_combinations != null;
    if (!hasBase && model.probability_calibrated) return {error: emptyBreakdown('MISSING',
      'RAW_MODEL_NOT_RECORDED', '校正前の勝ち方内訳を照合する記録がありません。')};
    const raw = hasBase ? {...model, head: model.base_head, combinations: model.base_combinations} : model;
    if (!validateTrifectaDistribution(raw).ok || raw.combinations.length !== 120)
      return {error: invalidBreakdown('INVALID_RAW_MODEL')};
    const currentTickets = new Map(model.combinations.map(row => [row.ticket, row.probability]));
    if (!model.probability_calibrated && (model.calibration !== 'UNCALIBRATED'
      || model.calibration_scope != null || model.calibration_model != null
      || raw.combinations.some(row => !close(row.probability, currentTickets.get(row.ticket)))))
      return {error: invalidBreakdown('RAW_MODEL_MISMATCH')};
    return {model, raw, currentTickets,
      rawTickets: new Map(raw.combinations.map(row => [row.ticket, row.probability])),
      rawHeads: new Map(raw.head.map(row => [row.boat_number, row.probability]))};
  } catch {
    return {error: invalidBreakdown('INVALID_JOINT_MODEL')};
  }
}

function methodBreakdown(forecast, ticket, context) {
  if (!validTicket(ticket)) return invalidBreakdown('INVALID_TICKET');
  if (context.error) return {...context.error, components: [], notes: []};
  const {model, rawTickets, rawHeads} = context;
  const evidence = model.ticket_method_evidence?.[ticket];
  if (evidence == null) return emptyBreakdown('MISSING', 'METHOD_EVIDENCE_NOT_RECORDED',
    '保存当時の勝ち方内訳は未記録です。');
  const head = Number(ticket[0]), rawHead = rawHeads.get(head), rawTicket = rawTickets.get(ticket);
  if (rawHead === 0 || rawTicket === 0) return emptyBreakdown('ZERO_MASS', 'ZERO_RAW_TICKET_MASS',
    'この出目のモデル内比重が0のため、勝ち方の割合は表示しません。');
  if (evidence.basis !== 'RAW_CONDITIONAL_METHOD_MIXTURE'
    || evidence.probability_basis !== 'BEFORE_JOINT_CALIBRATION' || evidence.head_boat !== head
    || !unit(evidence.conditional_probability) || !Array.isArray(evidence.components)
    || !evidence.components.length) return invalidBreakdown();
  const components = evidence.components;
  if (components.some(row => row?.method == null && row?.weight_source === 'ROLE_DATA_FALLBACK'))
    return emptyBreakdown('MISSING', 'METHOD_UNAVAILABLE_ROLE_FALLBACK',
      '相手の評価で補完されており、勝ち方別の内訳は未記録です。');
  if (new Set(components.map(row => row?.method)).size !== components.length
    || components.some(row => !row || !Object.hasOwn(METHOD_LABELS, row.method)
      || row.scenario_key !== `${head}_${row.method}` || !Object.hasOwn(SOURCE_LABELS, row.weight_source)
      || !['SCENARIO_TICKET_RANKINGS', 'ROLE_DATA_FALLBACK'].includes(row.conditional_basis)
      || !unit(row.method_weight) || !unit(row.conditional_probability)
      || !unit(row.weighted_conditional_probability)
      || !close(row.weighted_conditional_probability, row.method_weight * row.conditional_probability)))
    return invalidBreakdown('INVALID_METHOD_COMPONENT');
  if (components.some(row => row.method === 'ESCAPE')) {
    const boat = Array.isArray(forecast.boats) ? forecast.boats.find(row => row?.boat_number === head) : null;
    const course = forecast.stage === 'FINAL' && forecast.exhibition_complete === true
      ? boat?.observed_course : boat?.expected_course;
    if (course !== 1) return invalidBreakdown('ESCAPE_COURSE_UNCONFIRMED');
  }
  const weight = components.reduce((sum, row) => sum + row.method_weight, 0);
  const mass = components.reduce((sum, row) => sum + row.weighted_conditional_probability, 0);
  if (!(mass > 0)) return emptyBreakdown('ZERO_MASS', 'ZERO_METHOD_CONTRIBUTION',
    '勝ち方の寄与が0のため、割合を計算できません。');
  if (!close(weight, 1) || !close(mass, evidence.conditional_probability)
    || !close(rawHead * mass, rawTicket)) return invalidBreakdown('METHOD_MASS_MISMATCH');
  const sorted = [...components].sort((a, b) => b.weighted_conditional_probability - a.weighted_conditional_probability
    || a.scenario_key.localeCompare(b.scenario_key));
  if (evidence.representative_scenario_key !== sorted[0].scenario_key
    || evidence.representative_method !== sorted[0].method) return invalidBreakdown('METHOD_REPRESENTATIVE_MISMATCH');
  const notes = [];
  if (components.some(row => row.weight_source === 'UNIFORM_MISSING_METHOD_SHARE'))
    notes.push('決まり手の資料が不足するため、勝ち方の比重を均等に補完しています。');
  if (components.some(row => row.conditional_basis === 'ROLE_DATA_FALLBACK'))
    notes.push('勝ち方に対応する相手の資料が不足する部分は、選手の相手評価で補完しています。');
  if (model.probability_calibrated)
    notes.push('出目のモデル値は校正後ですが、勝ち方の内訳は校正前の値です。');
  return {available: true, status: 'READY', code: null, reason: null,
    basis: 'BEFORE_JOINT_CALIBRATION', calibrated_basis: false,
    components: sorted.map(row => ({...row, label: METHOD_LABELS[row.method],
      source_label: SOURCE_LABELS[row.weight_source], share: row.weighted_conditional_probability / mass})),
    single_method: sorted.filter(row => row.weighted_conditional_probability > 0).length === 1,
    notes};
}

/** Read-only explanation of one saved ticket; no input retrieval or rescoring. */
export function ticketMethodBreakdown(forecast, ticket) {
  return methodBreakdown(forecast, ticket, rawModelContext(forecast));
}

/**
 * The saved overall selection is the sole source of the main ticket list.
 * Scenario-specific and research-ticket arrays can never add, drop or reorder
 * an outcome here. Missing explanatory evidence does not erase a valid list.
 */
export function outcomeTicketView(forecast) {
  let selection;
  try { selection = finalSelectionView(forecast); }
  catch { selection = {kind: 'INVALID', available: false, tickets: [], ranked: [], roles: [], count: 0,
    head_allocations: [], rank_label: '保存した評価順', probability_calibrated: false}; }
  const probabilityLabel = selection.joint_rank
    ? selection.probability_calibrated ? 'モデル確率（校正済み）' : 'モデル内比重（未校正）'
    : '保存時の比較評価';
  const empty = reason => ({available: false, status: selection.kind, reason,
    selection, count: 0, tickets: [], rank_label: selection.rank_label,
    probability_label: probabilityLabel, notes: []});
  if (!selection.available) return empty(selection.kind === 'LEGACY'
    ? 'この予想には全体の選抜買い目が保存されていません。'
    : selection.kind === 'INVALID' ? '保存された選抜買い目の整合性を確認できません。'
    : '全体の選抜買い目が保存されるのを待っています。');
  const context = rawModelContext(forecast);
  const tickets = selection.ranked.map(row => ({...row,
    probability: selection.joint_rank && unit(row.probability) ? row.probability : null,
    probability_label: probabilityLabel, probability_calibrated: selection.probability_calibrated === true,
    method_breakdown: methodBreakdown(forecast, row.ticket, context)}));
  const notes = [];
  if (tickets.some(row => row.method_breakdown.available)) {
    notes.push('勝ち方の割合は、この出目を支える校正前モデルの内訳です。レース全体でその勝ち方になる確率ではありません。');
  }
  return {available: true, status: 'SAVED', reason: '保存済みの選抜買い目を表示しています。',
    selection, count: tickets.length, tickets, rank_label: selection.rank_label,
    probability_label: probabilityLabel, notes};
}
