// Conditional ticket sets built only from a forecast's frozen boat/scenario inputs.
// Ranking weights express BOAT WORKS 2's scenario assumptions, not probabilities.
import {roleAdjustedBoatScore} from './v8RacerParameters.js';
import {venueSujiAdjustment} from './v8VenueSuji.js';
export const SCENARIO_TICKET_REVISION = 'V8_SCENARIO_TICKETS_4_EMPIRICAL';
const SAVED_TICKET_REVISIONS = new Set(['V8_SCENARIO_TICKETS_1','V8_SCENARIO_TICKETS_2_RACER_PARAMETERS','V8_SCENARIO_TICKETS_3_VENUE_SUJI',SCENARIO_TICKET_REVISION]);
export const SCENARIO_TICKET_BASIS = 'FORECAST_SNAPSHOT';
export const TICKET_CONSISTENCY_REVISION = 'V8_TICKET_CONSISTENCY_1';
// The venue's course 2nd/3rd rates are official aggregates for a different
// outcome than the head's win rate, so they are applied once here, at a fixed
// weight, and never fed back into the scenario head score.
export const VENUE_ROLE_RATE_WEIGHT = .15;
const METHODS = new Set(['ESCAPE', 'SASHI', 'MAKURI', 'MAKURISASHI']);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const boatNumber = value => Number.isInteger(value) && value >= 1 && value <= 6;
const validTicket = value => typeof value === 'string' && /^[1-6]-[1-6]-[1-6]$/.test(value)
  && new Set(value.split('-')).size === 3;

function scenarioInputs({scenario, boats, stage, exhibitionComplete}) {
  if (!scenario || !METHODS.has(scenario.method) || !boatNumber(scenario.leader)
    || scenario.key !== scenario.leader + '_' + scenario.method
    || !['DAY_BEFORE', 'PRE', 'FINAL'].includes(stage) || !Array.isArray(boats)) return null;
  if (boats.some(boat => !boat || !boatNumber(boat.boat_number))
    || new Set(boats.map(boat => boat.boat_number)).size !== boats.length) return null;
  const active = boats.filter(boat => boat.active !== false && !boat.is_absent && !boat.is_scratched);
  if (active.length < 3 || active.length > 6 || active.some(boat => !finite(boat.score) || boat.score < 0 || boat.score > 100)) return null;
  const courseKey = stage === 'FINAL' && exhibitionComplete === true ? 'observed_course' : 'expected_course';
  if (active.some(boat => !boatNumber(boat[courseKey])) || new Set(active.map(boat => boat[courseKey])).size !== active.length) return null;
  const ordered = active.map(boat => ({boat_number:boat.boat_number, score:boat.score, course:boat[courseKey],racer_parameters:boat.racer_parameters,empirical_parameters:boat.empirical_parameters}))
    .sort((a,b) => a.course - b.course || a.boat_number - b.boat_number);
  const leader = ordered.find(boat => boat.boat_number === scenario.leader);
  // 逃げ is a course-1 first-turn route. A scenario that escapes from any other
  // course is not a possible race, so it yields no tickets here either, whether
  // it is generated now or read back from a saved record.
  if (!leader || (scenario.method === 'ESCAPE' && leader.course !== 1)) return null;
  return {ordered, leader};
}

// All consumers compare the same fixed-head candidates.  This bounded ranking
// index is not a calibrated probability or an expected-return estimate.
export function rankScenarioTicketCandidates({scenario, boats, stage, exhibitionComplete = false,
  venueSujiProfile = null, venueProfile = null} = {}) {
  const input = scenarioInputs({scenario, boats, stage, exhibitionComplete});
  if (!input) return [];
  const {ordered, leader} = input, inside = ordered[0];
  const empirical=scenario.empirical_evidence?.revision==='V8_EMPIRICAL_SCENARIOS_1';
  const followers = ordered.filter(boat => boat.boat_number !== leader.boat_number);
  const beneficiaries = [...new Set(Array.isArray(scenario.beneficiaries) ? scenario.beneficiaries : [])]
    .filter(number => followers.some(boat => boat.boat_number === number));
  const beneficiaryScore = boat => {
    if(empirical)return 0;
    const index = beneficiaries.indexOf(boat.boat_number);
    return index < 0 ? 0 : Math.max(0, 3 - index);
  };
  const methodSupport = boat => {
    if(empirical)return 0;
    const distance = boat.course - leader.course;
    if (scenario.method === 'ESCAPE') return (7 - boat.course) * 1.5;
    // A successful sashi can leave the inside boat in the next places.
    if (scenario.method === 'SASHI') return boat.boat_number === inside.boat_number ? 15 : distance < 0 ? 12 : 1;
    // An outside attack opens following space outside the attacking boat.
    if (scenario.method === 'MAKURI') return distance > 0 ? 18 / distance : -10;
    // Makuri-sashi compares an inside survivor with following outer boats.
    return boat.boat_number === inside.boat_number ? 14 : distance > 0 ? 10 / distance : -2;
  };
  const pairSupport = (second, third) => {
    if(empirical)return 0;
    if (scenario.method === 'MAKURI') return second.course > leader.course && third.course > leader.course ? 4 : 0;
    if (scenario.method === 'MAKURISASHI') {
      const insideOutside = (second.boat_number === inside.boat_number && third.course > leader.course)
        || (third.boat_number === inside.boat_number && second.course > leader.course);
      return insideOutside ? 10 : second.course < leader.course && third.course < leader.course ? -3 : 0;
    }
    return 0;
  };
  const roleScore = (boat, finish) => {
    const recent=empirical&&boat.empirical_parameters?.revision==='V8_EMPIRICAL_SCENARIOS_1'
      &&boat.empirical_parameters.course===boat.course?boat.empirical_parameters.role_adjustments?.[finish]:0;
    const raw = Math.max(0,Math.min(100,roleAdjustedBoatScore(boat, finish)+(finite(recent)?recent:0)));
    const rate = venueProfile?.courses?.[String(boat.course)]?.[finish === 2 ? 'second_rate' : 'third_rate'];
    // The venue's own course rate is already the prior of this role score, so it
    // is not blended in a second time.
    const venueInPrior = boat.racer_parameters?.course_prior_source === 'VENUE_COURSE';
    const usable = !venueInPrior && finite(rate) && rate >= 0 && rate <= 100;
    return {raw, score:usable ? raw * (1 - VENUE_ROLE_RATE_WEIGHT) + rate * VENUE_ROLE_RATE_WEIGHT : raw,
      venue_rate:usable ? rate : null, venue_rate_weight:usable ? VENUE_ROLE_RATE_WEIGHT : 0,
      venue_rate_basis: venueInPrior ? 'IN_COURSE_PRIOR' : usable ? 'APPLIED_HERE' : 'UNAVAILABLE'};
  };
  const methodReason = {
    ESCAPE:'逃げの相手として内寄りの追走を比較',
    SASHI:'差しの相手として先行した内艇の残りを評価',
    MAKURI:'まくりの相手として外側の連動を評価し、内側の残りを抑える',
    MAKURISASHI:'まくり差しの相手としてインの残りと外側の追走を評価',
  }[scenario.method];
  const candidates = [];
  for (const second of followers) for (const third of followers) {
    if (second.boat_number === third.boat_number) continue;
    const secondRole = roleScore(second, 2), thirdRole = roleScore(third, 3);
    const venue = venueSujiAdjustment({profile:venueSujiProfile,leaderCourse:leader.course,
      method:scenario.method,secondCourse:second.course,thirdCourse:third.course});
    const venueApplied = venue?.evidence?.applied === true && finite(venue.score);
    const components = {
      second_role_score:secondRole.raw, third_role_score:thirdRole.raw,
      second_score:secondRole.score, third_score:thirdRole.score,
      second_venue_rate:secondRole.venue_rate, third_venue_rate:thirdRole.venue_rate,
      second_venue_rate_weight:secondRole.venue_rate_weight, third_venue_rate_weight:thirdRole.venue_rate_weight,
      // Followers are judged on their own 2nd/3rd-place ability; the leader's
      // course advantage stays in the scenario score and is not re-added here.
      role_basis:'FOLLOWER_ROLE_QUALITY', head_course:leader.course,
      boat_score:secondRole.score * .62 + thirdRole.score * .38,
      method_second:methodSupport(second), method_third:methodSupport(third) * .55,
      beneficiary_second:beneficiaryScore(second) * 3, beneficiary_third:beneficiaryScore(third),
      pair_support:pairSupport(second, third), venue_suji:venueApplied ? venue.score : 0,
      scale:empirical?1:1.5, empirical_rank:empirical,
    };
    components.raw_score = components.boat_score + components.method_second + components.method_third
      + components.beneficiary_second + components.beneficiary_third + components.pair_support + components.venue_suji;
    const score = Math.max(0, Math.min(100, components.raw_score / components.scale));
    const reasons = [empirical?'選手の想定・実進入コース別の2・3着実績で相手を比較':methodReason];
    if (components.pair_support > 0) reasons.push('攻め方に対応する2・3着の組み合わせを加点');
    if (components.pair_support < 0) reasons.push('攻め方に対して内艇同士が残る組み合わせを抑制');
    if (secondRole.venue_rate != null || thirdRole.venue_rate != null) reasons.push('場のコース別2・3着率を15%で参照');
    if (venueApplied && Array.isArray(venue.reasons)) reasons.push(...venue.reasons);
    candidates.push({
      ticket:[leader.boat_number,second.boat_number,third.boat_number].join('-'),
      score, conditional_score:score, score_type:'UNCALIBRATED_CONDITIONAL_SCORE',
      scenario_key:scenario.key, method:scenario.method, components, reasons,
      venue_suji_evidence:venue?.evidence || null,
    });
  }
  return candidates.sort((a,b) => b.score - a.score || a.ticket.localeCompare(b.ticket));
}

/** Fix the selected scenario's leader in first place and retain its top eight. */
export function buildScenarioTickets({limit = 8, ...input} = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 8) return [];
  return rankScenarioTicketCandidates(input).slice(0,limit).map(row => row.ticket);
}

/**
 * Why the research ticket list and the scenario ranking can disagree. `head_gap`
 * is the measured scenario-score distance between the top scenario's leader and
 * the head of the best ticket, so the reason is recorded rather than asserted.
 */
export function buildTicketConsistency({scenarios = [], tickets = []} = {}) {
  const round = value => finite(value) ? Math.round(value * 1000) / 1000 : null;
  const rows = (Array.isArray(tickets) ? tickets : []).filter(row => validTicket(row?.ticket));
  if (!rows.length) return null;
  const list = Array.isArray(scenarios) ? scenarios : [];
  const topScenario = [...list].sort((a, b) => (b?.score ?? -1) - (a?.score ?? -1))[0] || null;
  const top = rows[0], head = Number(top.ticket.split('-')[0]);
  const headScenario = [...list].filter(row => row?.leader === head).sort((a, b) => (b?.score ?? -1) - (a?.score ?? -1))[0] || null;
  // Positive: the ticket's head also leads the scenarios. Negative: the ticket's
  // head trails the scenario ranking and only the follower composition put it first.
  const headGap = finite(topScenario?.score) && finite(headScenario?.score) ? headScenario.score - topScenario.score : null;
  const delta = finite(top.ranking_components?.conditional_delta) ? top.ranking_components.conditional_delta : null;
  const heads = [...new Set(rows.map(row => Number(row.ticket.split('-')[0])))];
  return {
    revision: TICKET_CONSISTENCY_REVISION,
    scenario_leader: topScenario?.leader ?? null,
    top_head: head,
    head_gap: round(headGap),
    conditional_advantage: round(delta),
    // Same head: no divergence. Otherwise the gap is either small enough for the
    // follower composition to overturn it, or the head evaluation still leads.
    explanation: headGap === null ? 'UNKNOWN'
      : head === topScenario?.leader ? 'SAME_HEAD'
        : headGap > 0 ? 'HEAD_ADVANTAGE_CONFIRMED'
          : headGap < 0 ? 'CONDITIONAL_COMPOSITION_OVERTOOK_HEAD_GAP' : 'SCENARIO_GAP_ZERO',
    heads,
    per_head: heads.map(number => {
      const best = rows.find(row => Number(row.ticket.split('-')[0]) === number);
      const scenario = [...list].filter(row => row?.leader === number).sort((a, b) => (b?.score ?? -1) - (a?.score ?? -1))[0] || null;
      return {head: number, scenario_score: round(scenario?.score), scenario_method: scenario?.method || null,
        best_ticket: best?.ticket || null, best_ticket_score: round(best?.score),
        conditional_delta: round(best?.ranking_components?.conditional_delta)};
    }),
    score_type: 'UNCALIBRATED_TICKET_CONSISTENCY',
    probability_calibrated: false,
  };
}

/** Read saved conditional tickets, or explicitly reconstruct legacy ones in memory. */
export function scenarioTicketView(forecast, scenarioKey) {
  const base = {
    status:'UNAVAILABLE', tickets:[], revision:null,
    source_forecast_id:forecast?.id || null, source_generated_at:forecast?.generated_at || null,
    input_as_of:forecast?.input_as_of || null,
  };
  const matches = Array.isArray(forecast?.scenarios) ? forecast.scenarios.filter(row => row?.key === scenarioKey) : [];
  if (matches.length !== 1) return base;
  const scenario = matches[0];
  const input = scenarioInputs({scenario,boats:forecast.boats,stage:forecast.stage,exhibitionComplete:forecast.exhibition_complete});
  if (!input) return base;
  const active = new Set(input.ordered.map(boat => boat.boat_number));
  const expected = Math.min(8,(active.size - 1) * (active.size - 2));
  const hasStoredFields = ['tickets','ticket_revision','ticket_basis'].some(key => Object.hasOwn(scenario,key))
    || /^V8_FORECAST_(?:[3-9]|\d{2,})_/.test(forecast.revision||'')
    || Object.hasOwn(forecast.provenance || {},'scenario_ticket_revision');
  if (hasStoredFields) {
    // A damaged new-format record must not silently become a different prediction.
    if (!SAVED_TICKET_REVISIONS.has(scenario.ticket_revision) || scenario.ticket_basis !== SCENARIO_TICKET_BASIS
      || !Array.isArray(scenario.tickets) || scenario.tickets.length !== expected
      || new Set(scenario.tickets).size !== expected || scenario.tickets.some(ticket => !validTicket(ticket)
        || Number(ticket[0]) !== scenario.leader || ticket.split('-').some(value => !active.has(Number(value))))) return base;
    return {...base,status:'SAVED',tickets:[...scenario.tickets],revision:scenario.ticket_revision};
  }
  const tickets = buildScenarioTickets({scenario,boats:forecast.boats,stage:forecast.stage,exhibitionComplete:forecast.exhibition_complete});
  return tickets.length === expected
    ? {...base,status:'RECONSTRUCTED',tickets,revision:SCENARIO_TICKET_REVISION} : base;
}