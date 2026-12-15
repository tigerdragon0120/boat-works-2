import {validateTrifectaDistribution} from '../../../base44/shared/v8TrifectaProbability.js';

import {competitiveTickets,MEET_FORM_POLICY,HIT_FIRST_12_POLICY,FINAL_TICKET_BUDGET} from '../../../base44/shared/v8CompetitiveTickets.js';

export const FINAL_SELECTION_REVISION = 'V8_FINAL_SELECTION_1';
const finite = value => typeof value === 'number' && Number.isFinite(value);
const bound = (value, min, max) => finite(value) && value >= min && value <= max ? value : null;
const ticketValid = value => typeof value === 'string' && /^[1-6]-[1-6]-[1-6]$/.test(value) && new Set(value.split('-')).size === 3;
const sameTickets = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => value === b[index]);
const strings = value => Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.trim()) : [];
const time = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const ms = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : value + 'Z');
  return Number.isFinite(ms) ? ms : null;
};
const boat = value => Number.isInteger(value) && value >= 1 && value <= 6;
const ROLE_LABELS = {INSIDE_AXIS: '1着の軸', WIN_CANDIDATE: '1着候補', FOLLOWER_FOCUS: '2・3着を中心に評価', SUPPORT_CANDIDATE: '相手候補'};
const EMPIRICAL_RANK_POLICY = 'V8_RULE_BUY_5_EMPIRICAL';
const JOINT_RANK_POLICIES = new Map([
  ['V8_RULE_BUY_6_JOINT_CONTEXT','V8_TRIFECTA_PROB_3_JOINT'],
  ['V8_RULE_BUY_7_COURSE_MIXTURE','V8_TRIFECTA_PROB_4_JOINT'],
  [MEET_FORM_POLICY,'V8_TRIFECTA_PROB_4_JOINT'],
  [HIT_FIRST_12_POLICY,'V8_TRIFECTA_PROB_4_JOINT'],
]);
const COMPETITIVE_HEAD_POLICIES = new Set([MEET_FORM_POLICY,HIT_FIRST_12_POLICY]);
const VENUE_SUJI_POLICIES = new Set(['V8_RULE_BUY_3_VENUE_SUJI','V8_RULE_BUY_4_VENUE_WEATHER']);
const HEAD_BALANCE_POLICIES = new Set(['V8_RULE_BUY_2',EMPIRICAL_RANK_POLICY,...VENUE_SUJI_POLICIES]);
const HEAD_KINDS = {MAIN: '本線', COUNTER: '対抗'};
const selectionBasis = (value, policy) => JOINT_RANK_POLICIES.has(policy) ? (value === 'SCORE_RANK'||COMPETITIVE_HEAD_POLICIES.has(policy)&&value==='HEAD_COVERAGE') ? value : null : HEAD_BALANCE_POLICIES.has(policy)
  && (['SCORE_RANK', 'HEAD_COVERAGE'].includes(value) || VENUE_SUJI_POLICIES.has(policy) && value === 'SUJI_COVERAGE') ? value : null;
const globalRank = value => Number.isInteger(value) && value >= 1 && value <= 120 ? value : null;
const close = (a,b,tolerance=1e-9) => finite(a) && finite(b) && Math.abs(a-b) <= tolerance;

// Receipt/statistics validation intentionally needs no probability model. A
// projected overview can verify saved tickets, order and money without claiming
// that a model ranking or calibration has been authenticated.
function basicFinalSelection(forecast) {
  const plan=forecast?.final_selection;
  const empty=kind=>({kind,available:false,plan:plan||null,tickets:[],ranked:[],count:0});
  if(!plan)return empty('LEGACY');
  if(![FINAL_SELECTION_REVISION,'V9_FINAL_SELECTION_1'].includes(plan.revision)||!['BUY','WATCH','WAIT','SKIP','REPLAY'].includes(plan.status)
    ||!['DAY_BEFORE','PRE','FINAL'].includes(forecast.stage)||plan.stage!==forecast.stage)return empty('INVALID');
  if(Array.isArray(plan.tickets)&&!plan.tickets.length&&plan.ticket_count===0&&Array.isArray(plan.ranked_tickets)
    &&!plan.ranked_tickets.length&&['WAIT','SKIP','REPLAY'].includes(plan.status))return empty(plan.status==='REPLAY'?'REPLAY':'WAIT');
  const tickets=plan.tickets,ranked=plan.ranked_tickets;
  if(!Array.isArray(tickets)||(plan.revision==='V9_FINAL_SELECTION_1'?![4,6,8,10,12,16,18,24].includes(tickets.length):tickets.length<6||tickets.length>12)||plan.ticket_count!==tickets.length
    ||plan.policy_revision===HIT_FIRST_12_POLICY&&tickets.length!==FINAL_TICKET_BUDGET
    ||!tickets.every(ticketValid)||new Set(tickets).size!==tickets.length||!Array.isArray(ranked)||ranked.length!==tickets.length
    ||!ranked.every(row=>row&&Number.isInteger(row.rank)))return empty('INVALID');
  const sorted=[...ranked].sort((a,b)=>a.rank-b.rank);
  if(!sorted.every((row,index)=>row.rank===index+1&&row.ticket===tickets[index]))return empty('INVALID');
  return {kind:'SAVED',available:true,plan,tickets:[...tickets],ranked:sorted,count:tickets.length};
}

const calibrationConfigurationKey = model => {
  let value=14695981039346656037n;
  const configuration={feature_revision:model.feature_revision,head_temperature:model.head_temperature,role_temperature:model.role_temperature};
  for(const char of JSON.stringify(configuration)){
    value^=BigInt(char.charCodeAt(0));value=BigInt.asUintN(64,value*1099511628211n);
  }
  return value.toString(16).padStart(16,'0');
};

function jointCalibrationMatches(forecast,model) {
  const proof=model.calibration_model,check=model.calibration_check,parameter=check?.parameter;
  const generated=time(forecast.generated_at),available=time(proof?.available_at);
  const scales=[.6,.8,1,1.25,1.6];
  if(model.calibration!=='CALIBRATED_MODEL_APPLIED'||model.calibration_scope!=='TRIFECTA_JOINT'
    ||model.score_type!=='CALIBRATED_TRIFECTA_JOINT_PROBABILITY'
    ||proof?.model_id!=='V8_TRIFECTA_JOINT'||proof.revision!=='V8_JOINT_CALIBRATION_1'
    ||proof.scope!=='TRIFECTA_JOINT'||proof.model_revision!==model.revision||proof.stage!==forecast.stage
    ||typeof model.feature_revision!=='string'||!model.feature_revision||proof.feature_revision!==model.feature_revision
    ||!finite(model.head_temperature)||model.head_temperature<=0||!finite(model.role_temperature)||model.role_temperature<=0
    ||typeof proof.version!=='string'||!/^1\.[a-f0-9]{16}$/.test(proof.version)
    ||generated===null||available===null||available>generated
    ||check?.ok!==true||check.scope!=='TRIFECTA_JOINT'||!Array.isArray(check.reasons)||check.reasons.length
    ||parameter?.transform!=='HEAD_AND_WITHIN_HEAD_POWER_1'||parameter.conditional_scope!=='ORDERED_SECOND_THIRD_GIVEN_HEAD'
    ||!scales.includes(parameter.head_scale)||!scales.includes(parameter.conditional_scale)
    ||proof.parameter?.head_scale!==parameter.head_scale||proof.parameter?.conditional_scale!==parameter.conditional_scale)return false;
  const bias=parameter.head_bias??null,proofBias=proof.parameter?.head_bias??null;
  if(bias!==null&&(!Array.isArray(bias)||bias.length!==6||!bias.every(x=>finite(x)&&Math.abs(x)<=.400000001)))return false;
  if(JSON.stringify(bias)!==JSON.stringify(proofBias))return false;
  const key=['V8_TRIFECTA_JOINT',model.revision,forecast.stage,model.feature_revision,calibrationConfigurationKey(model)].join('|');
  if(proof.calibration_key!==key||forecast.provenance?.calibration_key!==key+'@'+proof.version
    ||forecast.provenance?.calibration_status!=='VALIDATED')return false;
  const base={...model,combinations:model.base_combinations,head:model.base_head};
  if(!validateTrifectaDistribution(base).ok||base.combinations.length!==120)return false;
  // Reapply the saved head/within-head power transform to the preserved raw
  // distribution. A calibrated flag or matching identifier alone is not proof.
  const rawSum=base.combinations.reduce((sum,row)=>sum+row.probability,0);
  const heads=base.head.map(row=>({...row,weight:Math.pow(row.probability/rawSum,parameter.head_scale)*Math.exp(bias?.[row.boat_number-1]||0)}));
  const headTotal=heads.reduce((sum,row)=>sum+row.weight,0),actual=new Map(model.combinations.map(row=>[row.ticket,row.probability]));
  const transformed=[];
  for(const head of heads){
    const own=base.combinations.filter(row=>Number(row.ticket[0])===head.boat_number);
    if(head.probability===0){transformed.push(...own.map(row=>({ticket:row.ticket,probability:0})));continue;}
    const weights=own.map(row=>({ticket:row.ticket,weight:Math.pow(row.probability/head.probability,parameter.conditional_scale)}));
    const total=weights.reduce((sum,row)=>sum+row.weight,0);
    transformed.push(...weights.map(row=>({ticket:row.ticket,probability:head.weight/headTotal*row.weight/total})));
  }
  const total=transformed.reduce((sum,row)=>sum+row.probability,0);
  return transformed.length===120&&finite(total)&&total>0&&transformed.every(row=>close(row.probability/total,actual.get(row.ticket)));
}

function jointSelectionMatches(forecast,plan,ranked) {
  const model=forecast.probability_model;
  if(!model||model.revision!==JOINT_RANK_POLICIES.get(plan.policy_revision)||model.stage!==forecast.stage
    ||plan.probability_revision!==model.revision||plan.probability_calibrated!==model.probability_calibrated
    ||typeof model.probability_calibrated!=='boolean'||!validateTrifectaDistribution(model).ok||model.combinations.length!==120
    ||plan.candidate_count!==120||plan.score_type!=='JOINT_PROBABILITY_RANK_INDEX'
    ||plan.policy?.ranking_basis!=='JOINT_TRIFECTA_PROBABILITY'
    ||plan.policy.forced_head_slots!==false||plan.policy.forced_suji_slots!==false)return false;
  if(model.probability_calibrated){if(!jointCalibrationMatches(forecast,model))return false;}
  else if(model.calibration!=='UNCALIBRATED'||model.calibration_model!=null||model.calibration_scope!=null)return false;
  const full=[...model.combinations].sort((a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket));
  const best=full[0].probability;
  const expected=COMPETITIVE_HEAD_POLICIES.has(plan.policy_revision)?competitiveTickets(full,ranked.length):full.slice(0,ranked.length);
  return ranked.every((row,index)=>row.ticket===expected[index].ticket&&row.global_rank===full.indexOf(expected[index])+1
    &&row.selection_basis===(row.global_rank>ranked.length?'HEAD_COVERAGE':'SCORE_RANK')&&row.ranking_basis==='JOINT_TRIFECTA_PROBABILITY'
    &&close(row.probability,expected[index].probability)
    &&close(row.score,100+7*Math.log(Math.max(row.probability,1e-300)/best),.00051));
}

// Ticket heads are the source of truth for counts. Optional explanatory metadata
// must not create or relabel a head that is absent from the saved selection.
function headAllocationView(plan, tickets, ranked) {
  const counts = new Map();
  for (const ticket of tickets) {
    const number = Number(ticket[0]);
    counts.set(number, (counts.get(number) || 0) + 1);
  }
  const derived = [...counts].map(([boat_number, ticket_count]) => ({boat_number, ticket_count, kind: null,
    course: null, first_score: null, score_gap: null, scenario_key: null, best_global_rank: null, reason: null,
    label: null, summary: `${boat_number}号艇頭 ${ticket_count}点`}));
  const saved = plan.head_allocations;
  const fallback = status => ({head_allocations: derived, head_allocation_status: status, head_allocation_basis: 'TICKETS'});
  if (JOINT_RANK_POLICIES.has(plan.policy_revision)) return fallback('DERIVED');
  if (saved == null) return fallback('MISSING');
  if (!HEAD_BALANCE_POLICIES.has(plan.policy_revision)) return fallback('UNSUPPORTED_POLICY');
  if (!Array.isArray(saved) || saved.length !== counts.size || new Set(saved.map(row => row?.boat_number)).size !== counts.size
    || saved.filter(row => row?.kind === 'MAIN').length !== 1
    || !saved.every(row => row && boat(row.boat_number) && boat(row.course) && Object.hasOwn(HEAD_KINDS, row.kind)
      && Number.isInteger(row.ticket_count) && row.ticket_count === counts.get(row.boat_number)
      && bound(row.first_score, 0, 100) !== null && bound(row.score_gap, 0, 100) !== null
      && typeof row.scenario_key === 'string' && new RegExp(`^${row.boat_number}_(ESCAPE|SASHI|MAKURI|MAKURISASHI)$`).test(row.scenario_key)
      && globalRank(row.best_global_rank) !== null && typeof row.reason === 'string' && row.reason.trim())) return fallback('INVALID');
  if (HEAD_BALANCE_POLICIES.has(plan.policy_revision)) {
    const main = saved.find(row => row.kind === 'MAIN');
    if (!ranked.every(row => row.global_rank !== null) || !saved.every(row => {
      const firstRank = Math.min(...ranked.filter(ticket => Number(ticket.ticket[0]) === row.boat_number).map(ticket => ticket.global_rank));
      const expectedGap = main.first_score - row.first_score;
      return row.best_global_rank === firstRank && expectedGap >= -0.002 && Math.abs(row.score_gap - expectedGap) <= 0.002;
    })) return fallback('INVALID');
  }
  const normalized = [...saved].sort((a, b) => Number(b.kind === 'MAIN') - Number(a.kind === 'MAIN')
    || [...counts.keys()].indexOf(a.boat_number) - [...counts.keys()].indexOf(b.boat_number)).map(row => ({
    boat_number: row.boat_number, course: row.course, kind: row.kind, ticket_count: counts.get(row.boat_number),
    first_score: row.first_score, score_gap: row.score_gap, scenario_key: row.scenario_key,
    best_global_rank: row.best_global_rank, reason: row.reason.trim(), label: HEAD_KINDS[row.kind],
    summary: `${plan.policy_revision === EMPIRICAL_RANK_POLICY ? '' : `${HEAD_KINDS[row.kind]} `}${row.boat_number}号艇頭 ${counts.get(row.boat_number)}点`,
  }));
  return {head_allocations: normalized, head_allocation_status: 'VALID', head_allocation_basis: 'SAVED'};
}

// Pair labels explain an existing saved selection; they never add tickets or
// turn an unrecognized policy's optional metadata into a new recommendation.
function sujiFamiliesView(plan, tickets, ranked) {
  const empty = status => ({suji_families:[], suji_status:status});
  if (!VENUE_SUJI_POLICIES.has(plan.policy_revision)) return empty('UNSUPPORTED_POLICY');
  if (plan.suji_families == null) return empty('MISSING');
  if (!Array.isArray(plan.suji_families)) return empty('INVALID');
  if (!plan.suji_families.length) return empty('NONE');
  const savedTickets = new Set(tickets), byTicket = new Map(ranked.map(row=>[row.ticket,row]));
  const pairKey = row => boat(row?.inside_boat) && boat(row?.counter_boat) && row.inside_boat !== row.counter_boat
    && row.key === `${row.inside_boat}=${row.counter_boat}`
    ? [row.inside_boat,row.counter_boat].sort((a,b)=>a-b).join('=') : null;
  const duplicates = new Map();
  for (const row of plan.suji_families) {
    const key=pairKey(row);
    if(key)duplicates.set(key,(duplicates.get(key)||0)+1);
  }
  const families = plan.suji_families.filter(row=>{
    if (!row || !boat(row.inside_boat) || !boat(row.counter_boat) || row.inside_boat === row.counter_boat
      || row.key !== `${row.inside_boat}=${row.counter_boat}` || duplicates.get(pairKey(row)) !== 1
      || !ticketValid(row.forward_ticket) || !ticketValid(row.reverse_ticket)
      || !savedTickets.has(row.forward_ticket) || !savedTickets.has(row.reverse_ticket)
      || !['SASHI','MAKURISASHI'].includes(row.reverse_method) || row.within_head_score_window !== 4
      || typeof row.reason !== 'string' || !row.reason.trim()) return false;
    const [forwardFirst,forwardSecond]=row.forward_ticket.split('-').map(Number);
    const [reverseFirst,reverseSecond]=row.reverse_ticket.split('-').map(Number);
    if (forwardFirst !== row.inside_boat || forwardSecond !== row.counter_boat
      || reverseFirst !== row.counter_boat || reverseSecond !== row.inside_boat
      || row.forward_scenario_key !== `${row.inside_boat}_ESCAPE`
      || row.reverse_scenario_key !== `${row.counter_boat}_${row.reverse_method}`) return false;
    const forward=byTicket.get(row.forward_ticket),reverse=byTicket.get(row.reverse_ticket);
    if (forward?.scenario_key !== row.forward_scenario_key || forward.method !== 'ESCAPE'
      || reverse?.scenario_key !== row.reverse_scenario_key || reverse.method !== row.reverse_method) return false;
    return [forward,reverse].every(candidate=>bound(candidate.score,0,100)!==null
      && Math.max(...ranked.filter(item=>item.ticket[0]===candidate.ticket[0]).map(item=>item.score))-candidate.score<=4.002);
  }).map(row=>({...row,reason:row.reason.trim(),label:`${row.inside_boat}⇄${row.counter_boat}`,
    tickets_label:`${row.forward_ticket}・${row.reverse_ticket}`,
    reverse_method_label:row.reverse_method==='SASHI'?'差し':'まくり差し'}));
  return {suji_families:families,suji_status:families.length===plan.suji_families.length?'VALID':families.length?'PARTIAL':'INVALID'};
}

function roleQualificationView(row, policy) {
  const empty={head_qualification:null,best_ticket_score_gap:null,qualification_label:null};
  if(!VENUE_SUJI_POLICIES.has(policy))return empty;
  const headGap=bound(row.head_score_gap,0,100),ticketGap=bound(row.best_ticket_score_gap,0,100);
  if(headGap===null||ticketGap===null)return empty;
  if(row.head_qualification==='HEAD_SCORE'&&headGap<=12.002)
    return {head_qualification:'HEAD_SCORE',best_ticket_score_gap:ticketGap,qualification_label:'1着評価の差で比較'};
  if(row.head_qualification==='SUJI_PAIR_SCORE'&&headGap>12&&ticketGap<=4.002)
    return {head_qualification:'SUJI_PAIR_SCORE',best_ticket_score_gap:ticketGap,qualification_label:'相手を含む買い目評価の差で比較'};
  return empty;
}

export function finalSelectionView(forecast) {
  const plan = forecast?.final_selection;
  const headBalanced = HEAD_BALANCE_POLICIES.has(plan?.policy_revision), sujiPolicy = VENUE_SUJI_POLICIES.has(plan?.policy_revision);
  const jointRank = JOINT_RANK_POLICIES.has(plan?.policy_revision);
  const empiricalRank = plan?.policy_revision === EMPIRICAL_RANK_POLICY || jointRank;
  const fallbackRankLabel = empiricalRank ? '保存した評価順' : headBalanced ? '選抜内の評価順' : '推定順位';
  const empty = kind => ({kind, available: false, plan: plan || null, tickets: [], ranked: [], roles: [], count: 0,
    head_balanced: headBalanced, empirical_rank: empiricalRank, joint_rank: false, global_top_rank: false, full_budget:plan?.policy_revision===HIT_FIRST_12_POLICY,
    probability_calibrated:false,probability_label:jointRank?'モデルの保存内容を確認中':'未校正の比較評価',
    suji_policy:sujiPolicy, rank_label: fallbackRankLabel, head_allocations: [], head_allocation_status: 'MISSING',
    head_allocation_basis: 'TICKETS', coverage_count: null, head_coverage_count:null, suji_coverage_count:null,
    suji_families:[],suji_status:'MISSING'});
  if (!plan) return empty('LEGACY');
  if (!jointRank && plan.probability_calibrated !== false) return empty('INVALID');
  const basic=basicFinalSelection(forecast);
  if(!basic.available)return empty(basic.kind);
  const tickets=basic.tickets,sorted=basic.ranked;
  if(!sorted.every(row=>finite(row.score))||jointRank&&!jointSelectionMatches(forecast,plan,sorted))return empty('INVALID');
  const ranks = sorted.map(row => globalRank(row.global_rank));
  const validGlobalRanks = ranks.every(value => value !== null) && new Set(ranks).size === ranks.length
    && ranks.every((value, index) => index === 0 || value > ranks[index - 1]);
  // A policy label alone cannot prove that the saved tickets are the first N of
  // all 120 combinations. Legacy or incomplete metadata keeps a neutral label.
  const globalTopRank = empiricalRank && plan.candidate_count === 120 && validGlobalRanks
    && sorted.every((row, index) => row.global_rank === index + 1 && row.selection_basis === 'SCORE_RANK');
  const rankLabel = jointRank ? '全120通りのモデル順位' : globalTopRank ? '全120通りの評価順' : fallbackRankLabel;
  const rows = sorted.map(row => ({...row, reasons: strings(row.reasons), reason: strings(row.reasons).slice(0, 2).join('。'),
    global_rank: validGlobalRanks ? row.global_rank : null, selection_basis: selectionBasis(row.selection_basis,plan.policy_revision),
    ...(headBalanced || jointRank ? {label: rankLabel} : plan.policy_revision && plan.policy_revision !== 'V8_RULE_BUY_1' ? {label:null} : {})}));
  const heads = headAllocationView(plan, tickets, rows);
  const suji = sujiFamiliesView(plan,tickets,rows);
  const coverageCount = jointRank ? 0 : headBalanced && rows.every(row => row.selection_basis !== null)
    ? rows.filter(row => ['HEAD_COVERAGE','SUJI_COVERAGE'].includes(row.selection_basis)).length : null;
  const roles = (Array.isArray(plan.role_evidence) ? plan.role_evidence : []).filter(row => boat(row?.boat_number)
    && Object.hasOwn(ROLE_LABELS, row.role)).map(row => {
    const allocation = heads.head_allocation_basis === 'SAVED' ? heads.head_allocations.find(item => item.boat_number === row.boat_number) : null;
    const jointSelected = jointRank && tickets.some(ticket=>Number(ticket[0])===row.boat_number);
    const label = jointRank ? jointSelected ? '選抜した買い目の1着候補' : '2・3着を中心に比較'
      : empiricalRank && allocation ? '選抜した買い目の1着候補'
      : headBalanced && allocation ? `${allocation.label}の1着候補`
      : headBalanced && row.role === 'INSIDE_AXIS' ? '内側の1着候補' : ROLE_LABELS[row.role];
    return {...row, label, reasons: strings(row.reasons),...roleQualificationView(row,plan.policy_revision),
      player_name: forecast.boats?.find(item => item.boat_number === row.boat_number)?.player_name || '選手名未取得',
      reverse_support: Array.isArray(row.reverse_support) ? row.reverse_support.filter(item => typeof item?.label === 'string') : []};
  });
  return {kind: 'SAVED', available: true, plan, tickets: [...tickets], ranked: rows, roles, count: tickets.length,
    head_balanced: headBalanced, empirical_rank: empiricalRank, joint_rank: jointRank, global_top_rank: globalTopRank, full_budget:plan.policy_revision===HIT_FIRST_12_POLICY,
    probability_calibrated:jointRank&&plan.probability_calibrated===true,
    probability_label:jointRank?(plan.probability_calibrated?'共同校正を確認済みのモデル順位':'未校正のモデル順位'):'未校正の比較評価',
    suji_policy:sujiPolicy, rank_label: rankLabel, coverage_count: coverageCount,
    head_coverage_count:coverageCount===null?null:rows.filter(row=>row.selection_basis==='HEAD_COVERAGE').length,
    suji_coverage_count:coverageCount===null?null:rows.filter(row=>row.selection_basis==='SUJI_COVERAGE').length,...heads,...suji};
}

export function finalSelectionOdds(forecast, race, now = Date.now(), blocked = false) {
  const view = finalSelectionView(forecast), plan = view.plan;
  const empty = status => ({status, total: view.count, available: 0, quotes: {}, composite: null, capturedAt: null,
    snapshotId: null, stale: false, historical: false, saved: true});
  if (blocked || !view.available) return empty('UNAVAILABLE');
  if (!plan.odds_snapshot_id || !plan.odds || typeof plan.odds !== 'object') return empty('MISSING');
  const captured = time(plan.odds_captured_at), generated = time(forecast.generated_at), deadline = time(race?.deadline || forecast.deadline);
  if (captured == null || generated == null || deadline == null || captured > generated || captured > now || captured >= deadline - 60000
    || (race?.id && forecast.race_id !== race.id) || (race?.race_key && forecast.race_key !== race.race_key)) return empty('INVALID');
  const quotes = Object.fromEntries(view.tickets.map(ticket => [ticket, bound(plan.odds[ticket], 1, 1000000)]).filter(([, value]) => value !== null));
  const complete = Object.keys(quotes).length === view.count;
  return {status: complete ? 'AVAILABLE' : 'PARTIAL', total: view.count, available: Object.keys(quotes).length, quotes,
    composite: complete && finite(plan.composite_odds) && plan.composite_odds > 0 ? plan.composite_odds : null,
    capturedAt: plan.odds_captured_at, snapshotId: plan.odds_snapshot_id, saved: true,
    stale: now - captured >= 300000 || (time(plan.valid_until) != null && now >= time(plan.valid_until)),
    historical: now >= deadline || ['finished', 'cancelled'].includes(race?.status)};
}

export function finalSelectionDecision(forecast, race, now = Date.now(), {blocked = false} = {}) {
  const state = (key, label, tone = 'slate', detail = null) => ({key, label, tone, detail});
  if (blocked) return state('WAIT', '保存状況の確認待ち', 'amber');
  const effective = forecast?.effective_status || forecast?.decision?.effective_status;
  if (race?.status === 'cancelled' || effective === 'CANCELLED') return state('CANCELLED', '中止');
  if (forecast?.record_mode === 'REPLAY' || forecast?.final_selection?.status === 'REPLAY') return state('REPLAY', '事後検証', 'sky');
  const sourceDeadline = time(forecast?.deadline), currentDeadline = time(race?.deadline);
  const deadline = sourceDeadline != null && currentDeadline != null ? Math.min(sourceDeadline, currentDeadline) : currentDeadline ?? sourceDeadline;
  if (race?.status === 'finished' || effective === 'CLOSED' || (deadline != null && now >= deadline - 60000)) return state('CLOSED', deadline != null && now < deadline && race?.status !== 'finished' ? '締切直前' : '締切済');
  if (!forecast) return state('WAIT', '展示後の最終選抜待ち', 'sky');
  if (race && ((race.id && forecast.race_id !== race.id) || (race.race_key && forecast.race_key !== race.race_key)
    || currentDeadline == null || sourceDeadline !== currentDeadline)) return state('WAIT', 'レース情報の確認待ち', 'amber');
  const view = finalSelectionView(forecast);
  if (view.kind === 'LEGACY') return state('LEGACY', '最終選抜は未保存');
  if (view.kind === 'INVALID') return state('WAIT', '保存内容の確認待ち', 'amber');
  if (forecast.stage !== 'FINAL') return state('PRE', '展示前の候補', 'sky', '展示の進入・ST・タイムを確認して最終候補を絞ります。');
  if (!view.available || forecast.exhibition_complete !== true || forecast.quality === 'PARTIAL') return state('WAIT', '展示・入力情報待ち', 'amber');
  if (effective === 'WAIT' && forecast.decision?.status === 'BUY') return state('STALE', '再確認待ち', 'amber', '保存したBUY判定の有効時刻・オッズ・買い目を再確認します。');
  const status = effective || forecast.decision?.status || view.plan.status;
  if (status === 'BUY' && view.plan.revision==='V9_FINAL_SELECTION_1' && forecast.decision?.probability_calibrated !== true)
    return state('WATCH', forecast.decision?.candidate==='BUY_CANDIDATE' ? 'BUY候補（校正の検証待ち）' : 'V9校正の検証待ち', 'amber');
  if (status === 'BUY') {
    const generated = time(forecast.generated_at), created = time(forecast.created_date), expires = time(view.plan.valid_until);
    const decisionExpires = time(forecast.decision?.valid_until), odds = finalSelectionOdds(forecast, race, now);
    if (view.plan.status !== 'BUY' || forecast.decision?.status !== 'BUY' || (forecast.record_mode != null && forecast.record_mode !== 'LIVE')
      || !sameTickets(forecast.decision.tickets, view.tickets)
      || !forecast.id || generated == null || created == null || deadline == null || generated > now || created > now || created < generated
      || generated >= deadline - 60000 || created >= deadline - 60000 || view.plan.price_checked !== true || forecast.decision.price_checked !== true
      || forecast.decision.odds_snapshot_id !== view.plan.odds_snapshot_id || time(forecast.decision.odds_captured_at) !== time(view.plan.odds_captured_at)
      || odds.status !== 'AVAILABLE' || odds.composite == null || odds.composite <= 1 || expires == null || decisionExpires == null
      || now >= expires || now >= decisionExpires || odds.stale) return state('STALE', '再確認待ち', 'amber', '保存したBUY判定の有効時刻・オッズ・買い目を再確認します。');
    return state('BUY', 'BUY', 'emerald');
  }
  return ({WATCH: state('WATCH', view.plan.revision==='V9_FINAL_SELECTION_1'?'V9検証・保留':'候補・保留', 'amber'), SKIP: state('SKIP', '見送り'), WAIT: state('WAIT', '情報待ち', 'amber')})[status]
    || state('WAIT', '判定待ち', 'amber');
}

export function finalSelectionResultView(forecast, verification) {
  const selection = basicFinalSelection(forecast), result = verification?.final_selection_result;
  const empty = status => ({status, available: false, result: null, hit: null, count: selection.count});
  if (!selection.available) return empty(['LEGACY', 'REPLAY', 'WAIT'].includes(selection.kind) ? 'NOT_RECORDED' : 'INVALID');
  if (!result) return empty('PENDING');
  if (result.status === 'INVALID_SAVED_SELECTION') return empty('INVALID');
  if (result.revision !== 'V8_FINAL_SELECTION_VERIFICATION_1' || result.source_revision !== selection.plan.revision
    || result.source_forecast_id !== forecast.id || (verification.forecast_id && verification.forecast_id !== forecast.id)
    || !sameTickets(result.tickets, selection.tickets) || result.ticket_count !== selection.count || result.unit_stake !== 100) return empty('INVALID');
  if (result.status === 'RESULT_PENDING') return empty('PENDING');
  if (result.status === 'EXCLUDED_REFUND') return {status: 'EXCLUDED_REFUND', available: true, result, hit: null, count: selection.count};
  if (result.status !== 'SETTLED' || typeof result.hit !== 'boolean' || result.stake !== selection.count * 100
    || !finite(result.return) || result.return < 0 || (result.hit && (!Number.isInteger(result.hit_rank) || result.hit_rank < 1 || result.hit_rank > selection.count))) return empty('INVALID');
  return {status: 'SETTLED', available: true, result, hit: result.hit, count: selection.count};
}

export function finalSelectionStats(forecasts = [], settlementMap = new Map(), {buyOnly = false} = {}) {
  const rows = [...new Map(forecasts.filter(row => row?.stage === 'FINAL' && row.record_mode !== 'REPLAY' && row.id).map(row => [row.id, row])).values()];
  const summary = {saved: 0, pending: 0, excluded: 0, invalid: 0, legacy: 0, unselected: 0, n: 0, hits: 0, stake: 0, returns: 0};
  for (const forecast of rows) {
    const selection = basicFinalSelection(forecast);
    if (buyOnly && forecast.decision?.status !== 'BUY') continue;
    if (!selection.available) { summary[selection.kind === 'LEGACY' ? 'legacy' : ['WAIT', 'REPLAY'].includes(selection.kind) ? 'unselected' : 'invalid']++; continue; }
    if (buyOnly && (selection.plan.status !== 'BUY' || !sameTickets(forecast.decision.tickets, selection.tickets))) { summary.invalid++; continue; }
    summary.saved++;
    const view = finalSelectionResultView(forecast, settlementMap.get(forecast.id));
    if (view.status === 'PENDING') { summary.pending++; continue; }
    if (view.status === 'EXCLUDED_REFUND') { summary.excluded++; continue; }
    if (view.status !== 'SETTLED' || (buyOnly && (view.result.buy_selected !== true || view.result.decision_status !== 'BUY'))) { summary.invalid++; continue; }
    summary.n++; summary.hits += view.hit ? 1 : 0; summary.stake += view.result.stake; summary.returns += view.result.return;
  }
  return summary;
}