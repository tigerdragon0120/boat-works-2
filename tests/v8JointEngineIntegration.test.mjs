import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRaceForecast, modelTicketRankings } from '../base44/shared/v8ForecastEngine.js';
import { buildTrifectaProbability, buildScenarioHeadBaseline, validateTrifectaDistribution,
  TRIFECTA_PROBABILITY_REVISION } from '../base44/shared/v8TrifectaProbability.js';
import { buildFinalTicketSelection } from '../base44/shared/v8FinalTickets.js';
import { rankScenarioTicketCandidates } from '../base44/shared/v8ScenarioTickets.js';
import { buildPlacementProfile } from '../base44/shared/v8ClassPlacement.js';
import { buildJointCalibration, buildJointShadow, validateJointCalibration } from '../base44/shared/v8JointCalibration.js';
import { validateVenueProfile } from '../base44/shared/v8VenueProfileSource.js';
import { buildVenueSujiProfile } from '../base44/shared/v8VenueSuji.js';

// The production forecast test's frozen fixture, with explicit grades and odds
// acquisition clocks. All values/results below are synthetic test observations.
const race = { id: 'race-1', race_key: '2026-11-22_01_08', race_date: '2026-11-22',
  venue_code: '01', venue_name: '桐生', race_number: 8, deadline: '2026-11-22T14:00:00+09:00',
  status: 'scheduled', updated_date: '2026-11-21T09:00:00.000Z', is_womens: false };
const entries = Array.from({ length: 6 }, (_, index) => ({ id: 'entry-' + (index + 1), race_id: race.id,
  race_key: race.race_key, race_date: race.race_date, boat_number: index + 1,
  registration_number: String(4501 + index), player_name: '試験選手' + index,
  player_class: index === 0 ? 'A1' : 'B1', national_win_rate: index === 0 ? 8.2 : 5.5 - index * .1,
  national_2rate: index === 0 ? 60 : 32 - index, local_win_rate: index === 0 ? 8 : 5.3,
  avg_st: index === 0 ? .12 : .17 + index * .01, motor_f2_rate: index === 0 ? 60 : 35,
  section_finishes: index === 0 ? '1-2-1' : '3-4-3', updated_date: '2026-11-21T09:00:00.000Z' }));
const preNow = '2026-11-22T04:00:00.000Z', finalNow = '2026-11-22T04:40:00.000Z';
const iso = value => new Date(value).toISOString();
const clone = value => structuredClone(value);
const approx = (actual, expected, tolerance = 1e-10) => assert.ok(Math.abs(actual - expected) <= tolerance,
  `expected ${actual} to equal ${expected}`);
const allTickets = [];
for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) for (let c = 1; c <= 6; c++) {
  if (a !== b && a !== c && b !== c) allTickets.push(`${a}-${b}-${c}`);
}
function exhibition(source = entries) {
  return source.map((entry, index) => ({ ...entry, updated_date: '2026-11-22T04:35:00.000Z',
    exhibition_course: index + 1, exhibition_st: index === 0 ? .09 : .15 + index * .01,
    exhibition_time: index === 0 ? 6.65 : 6.78 + index * .01 }));
}
function pricing(price = 21) {
  const at = '2026-11-22T04:39:00.000Z';
  return { id: 'odds-current', race_id: race.id, stage: 'FINAL', captured_at: at, fetched_at: at,
    available_at: at, created_date: at, odds_map: Object.fromEntries(allTickets.map(ticket => [ticket, price])) };
}
function forecast(input) {
  const output = buildRaceForecast(input);
  assert.equal(output.ok, true, output.reason);
  return output.record;
}
function makeArgs({ source = entries, venueProfile = null, placementProfile = null, calibration = null, price = 21 } = {}) {
  const baseline = { ...forecast({ race, entries: source, stage: 'PRE', now: preNow, venueProfile }),
    id: 'forecast-pre', created_date: '2026-11-22T04:00:00.100Z' };
  return { race, entries: exhibition(source), stage: 'FINAL', now: finalNow, baseline,
    venueProfile, placementProfile, calibration, odds: pricing(price) };
}
function venueProfile() {
  const first = [60, 16, 10, 7, 5, 2], second = [16, 22, 24, 20, 12, 6], third = [10, 20, 25, 20, 15, 10];
  const courses = Object.fromEntries(first.map((value, index) => {
    const remaining = 100 - value - second[index] - third[index];
    return [String(index + 1), { course: index + 1, sample_size: null, avg_st: null, avg_st_rank: null,
      first_rate: value, second_rate: second[index], third_rate: third[index], fourth_rate: remaining / 3,
      fifth_rate: remaining / 3, sixth_rate: remaining / 3, top2_rate: value + second[index], top3_rate: value + second[index] + third[index],
      winning_methods: { '逃げ': index === 0 ? 95 : 0, '差し': index === 0 ? 0 : 50,
        'まくり': index === 0 ? 0 : 45, 'まくり差し': 0, '抜き': 5, '恵まれ': 0 } }];
  }));
  const value = { revision: 'V8_VENUE_PROFILE_1', parser_revision: 'BOATRACE_STADIUM_PARSER_1',
    status: 'READY', venue_code: race.venue_code, venue_name: race.venue_name, source: 'BOATRACE_STADIUM',
    source_url: 'https://www.boatrace.jp/owpc/pc/data/stadium?jcd=01', snapshot_id: 'venue-synthetic-1',
    snapshot_key: 'V8_VENUE_PROFILE_1:01:2026-10-31', fetched_at: '2026-11-20T01:00:00.000Z',
    available_at: '2026-11-20T01:01:00.000Z', period_start: '2026-08-01', period_end: '2026-10-31',
    course_basis: 'ACTUAL_ENTRY_COURSE', method_basis: 'AMONG_COURSE_WINNERS',
    sample_size: null, sample_size_status: 'NOT_PUBLISHED', published_at: null,
    content_hash: 'c'.repeat(64), source_hash: 'a'.repeat(64), data_quality: 'COMPLETE', missing_fields: [], courses,
    frame_to_course: Object.fromEntries([1, 2, 3, 4, 5, 6].map(number => [String(number),
      Object.fromEntries([1, 2, 3, 4, 5, 6].map(course => [String(course), course === number ? 100 : 0]))])) };
  assert.ok(validateVenueProfile(value, { venueCode: race.venue_code, raceDate: race.race_date, asOf: preNow }));
  return value;
}
function checkSameRanking(record) {
  const model = record.probability_model, selection = record.final_selection;
  assert.equal(model.status, 'READY');
  assert.equal(validateTrifectaDistribution(model).ok, true);
  assert.equal(model.combinations.length, 120);
  assert.equal(selection.candidate_count, 120);
  assert.equal(selection.eligible_candidate_count, 120);
  assert.equal(new Set(model.combinations.map(row => row.ticket)).size, 120);
  const ranked = model.combinations.map(row => row.ticket);
  assert.deepEqual(record.research_tickets, ranked.slice(0, 8));
  assert.deepEqual(record.research_ticket_rankings.map(row => row.ticket), ranked.slice(0, 8));
  assert.deepEqual(record.scenario_model_comparison.model_tickets.improved.top6, ranked.slice(0, 6));
  assert.deepEqual(record.scenario_model_comparison.model_tickets.improved.top12, ranked.slice(0, 12));
  assert.deepEqual(selection.tickets, ranked.slice(0, selection.ticket_count));
  assert.deepEqual(record.decision.tickets, selection.tickets);
  assert.equal(model.agreement.overlap6, 6);
  assert.equal(model.agreement.same_model, true);
  assert.equal(record.ticket_consistency.ranking_basis, 'JOINT_TRIFECTA_PROBABILITY');
  for (const row of [...record.research_ticket_rankings, ...selection.ranked_tickets]) {
    const source = model.ticket_method_evidence[row.ticket];
    assert.ok(source, row.ticket);
    assert.equal(row.scenario_key, source.representative_scenario_key, row.ticket);
    assert.equal(row.method, source.representative_method, row.ticket);
    assert.deepEqual(row.method_mixture.components, source.components);
    assert.equal(row.method_mixture.probability_basis, 'BEFORE_JOINT_CALIBRATION');
    assert.equal(row.ranking_basis, 'JOINT_TRIFECTA_PROBABILITY');
    approx(row.probability, model.combinations.find(item => item.ticket === row.ticket).probability);
    if (row.ranking_components) {
      assert.equal(row.ranking_components.representative_scenario_key, source.representative_scenario_key);
      assert.equal(row.ranking_components.representative_only, true);
    }
    if (row.scenario_sources) {
      assert.deepEqual(row.scenario_sources.map(item => item.scenario_key), [source.representative_scenario_key]);
      assert.equal(row.method_role, 'REPRESENTATIVE_OF_MIXTURE');
      assert.equal(row.method_mixture.representative_only, true);
    }
  }
  for (const row of selection.ranked_tickets) {
    assert.equal(row.global_rank, ranked.indexOf(row.ticket) + 1);
  }
}

const ordinary = forecast(makeArgs());

test('engine research, comparison and final selection preserve the same 120-outcome order and method evidence', () => {
  checkSameRanking(ordinary);
  assert.equal(ordinary.probability_model.calibration, 'UNCALIBRATED');
  assert.equal(ordinary.final_selection.policy.forced_head_slots, false);
  assert.equal(ordinary.final_selection.policy.forced_suji_slots, false);
  // Every supported method contributes a normalized distribution of twenty
  // followers. Verify the joint weights from all of them, including pairs that
  // the eight presentation tickets omit.
  for (const source of ordinary.probability_model.conditional_evidence) {
    const expected = new Map();
    approx(source.method_components.reduce((sum, row) => sum + row.weight, 0), 1);
    for (const method of source.method_components) {
      const scenario = ordinary.scenarios.find(row => row.key === method.scenario_key);
      assert.equal(scenario.ticket_rankings.length, 8);
      const full = rankScenarioTicketCandidates({ scenario, boats: ordinary.boats, stage: 'FINAL', exhibitionComplete: true,
        venueProfile: ordinary.venue_evidence.profile, venueSujiProfile: ordinary.venue_evidence.suji.profile });
      assert.equal(full.length, 20);
      const maximum = Math.max(...full.map(row => row.conditional_score));
      const denominator = full.reduce((sum, row) => sum + Math.exp((row.conditional_score - maximum) / 10), 0);
      for (const candidate of full) {
        const weighted = method.weight * Math.exp((candidate.conditional_score - maximum) / 10) / denominator;
        expected.set(candidate.ticket, (expected.get(candidate.ticket) || 0) + weighted);
      }
    }
    const head = ordinary.probability_model.head.find(row => row.boat_number === source.boat_number).probability;
    assert.equal(expected.size, 20);
    for (const [ticket, conditional] of expected) {
      const joint = ordinary.probability_model.combinations.find(row => row.ticket === ticket);
      approx(joint.probability, head * conditional);
      approx(ordinary.probability_model.ticket_method_evidence[ticket].conditional_probability, conditional);
    }
  }
});

function placementHistory(record, winner = 2, count = 30) {
  const order = [winner, ...[1, 2, 3, 4, 5, 6].filter(number => number !== winner)];
  return Array.from({ length: count }, (_, index) => {
    const generated = Date.parse('2026-11-01T02:00:00Z') + Math.floor(index / 12) * 86400000 + index % 12 * 600000;
    const deadline = generated + 180000, result = deadline + 180000, date = iso(generated).slice(0, 10);
    const key = `${date}_01_${String(index % perDay + 1).padStart(2, '0')}`;
    return { race_key: key, venue_code: '01', stage: 'FINAL', record_mode: 'LIVE', forecast_key: key + '|FINAL',
      built_at: iso(result + 1000), coverage: { has_result: true }, result: { trifecta: order.slice(0, 3).join('-') },
      snapshot: { generated_at: iso(generated), forecast_created_at: iso(generated + 500), input_as_of: iso(generated - 1000),
        deadline: iso(deadline), result_finished_at: iso(result), fetched_at: iso(result + 500), available_at: iso(result + 500) },
      placement_baseline: clone(record.placement_baseline), boats: record.boats.map(boat => ({ boat_number: boat.boat_number,
        registration_number: boat.registration_number, grade: boat.player_class, course_used: boat.observed_course,
        avg_st: boat.avg_st, national_win_rate: boat.national_win_rate, finish: order.indexOf(boat.boat_number) + 1 })) };
  });
}

test('learned placement preserves the pre-adjustment baseline and is applied exactly once to every head path', () => {
  const profile = { ...buildPlacementProfile({ rows: placementHistory(ordinary), asOf: '2026-11-21T02:00:00Z' }), stage: 'FINAL' };
  assert.equal(profile.status, 'READY');
  const changed = forecast(makeArgs({ placementProfile: profile }));
  assert.equal(changed.class_placement.profile.valid, true);
  assert.equal(changed.provenance.placement_context_used, true);
  assert.equal(changed.placement_profile.key, profile.sample_key);
  assert.deepEqual(changed.placement_baseline, ordinary.placement_baseline);
  assert.deepEqual(changed.placement_baseline, buildScenarioHeadBaseline({ boats: changed.boats, scenarios: changed.scenarios,
    stage: 'FINAL', exhibitionComplete: true, venueProfile: changed.venue_evidence.profile }));
  assert.deepEqual(changed.boats.map(row => row.score), ordinary.boats.map(row => row.score), 'placement does not also change boat ability');
  assert.ok(changed.class_placement.boats.some(row => row.placement_adjustment !== 0));
  for (const scenario of changed.scenarios) {
    const before = ordinary.scenarios.find(row => row.key === scenario.key);
    const adjustment = changed.class_placement.boats.find(row => row.boat_number === scenario.leader).placement_adjustment;
    assert.equal(scenario.score_before_placement, before.score);
    approx(scenario.score, Math.round(Math.max(0, Math.min(100, before.score + adjustment)) * 1000) / 1000, .000001);
    approx(scenario.placement_adjustment, adjustment);
  }
  // The learned residual is a single odds multiplier on the frozen course-
  // anchored head model; applying it twice would square this multiplier.
  const weighted = ordinary.placement_baseline.head.map(row => ({
    boat_number: row.boat_number,
    weight: row.probability * Math.exp(changed.class_placement.boats.find(boat => boat.boat_number === row.boat_number).placement_adjustment / 7),
  }));
  const denominator = weighted.reduce((sum, row) => sum + row.weight, 0);
  for (const row of weighted) {
    const role = changed.final_selection.role_evidence.find(boat => boat.boat_number === row.boat_number);
    const scenario = changed.scenarios.find(item => item.key === role.scenario_key);
    assert.equal(role.head_score_source, 'ADOPTED_SCENARIO_ONCE');
    assert.equal(role.first_score, scenario.score);
    approx(changed.probability_model.head.find(boat => boat.boat_number === row.boat_number).probability,
      row.weight / denominator);
  }
  checkSameRanking(changed);
});

test('an all-A1 field remains fully evaluated and no grade-only head exclusion or bonus is introduced', () => {
  const sameFigures = entries.map(row => ({ ...row, player_class: 'A1' }));
  const allA1 = forecast(makeArgs({ source: sameFigures }));
  assert.equal(allA1.boats.length, 6);
  assert.ok(allA1.boats.every(row => row.active && row.player_class === 'A1'));
  assert.equal(allA1.class_placement.boats.length, 6);
  assert.ok(allA1.class_placement.boats.every(row => row.placement_adjustment === 0));
  assert.deepEqual(allA1.probability_model.combinations, ordinary.probability_model.combinations);
  assert.deepEqual(allA1.final_selection.tickets, ordinary.final_selection.tickets);
  checkSameRanking(allA1);
});

test('missing scores on active entries cannot silently produce a five-boat sixty-ticket model', () => {
  const boats = clone(ordinary.boats);
  boats[5].score = null;
  const missing = buildTrifectaProbability({ boats, scenarios: ordinary.scenarios, stage: 'FINAL', exhibitionComplete: true });
  assert.equal(missing.status, 'UNAVAILABLE');
  assert.equal(missing.reason, 'ACTIVE_BOAT_DATA_INVALID');
  assert.equal(missing.combinations.length, 0);
  const selection = buildFinalTicketSelection({ boats, scenarios: ordinary.scenarios, stage: 'FINAL', exhibitionComplete: true,
    venueEvidence: ordinary.venue_evidence, probabilityModel: missing });
  assert.equal(selection.selection_code, 'JOINT_DISTRIBUTION_UNAVAILABLE');
  assert.equal(selection.ticket_count, 0);
  assert.equal(boats[5].active, true);
  boats[5].active = false;
  const scratch = buildTrifectaProbability({ boats, scenarios: ordinary.scenarios, stage: 'FINAL', exhibitionComplete: true });
  assert.equal(scratch.status, 'READY');
  assert.equal(scratch.combinations.length, 60);
  assert.ok(scratch.combinations.every(row => !row.ticket.split('-').includes('6')));
});

test('per-ticket mixture representatives may differ from the head overview without losing any of the 120 candidates', () => {
  const scores = [75, 85, 70, 30, 25, 20];
  const courseRates = [20, 45, 15, 10, 7, 3];
  const boats = ordinary.boats.map((row, index) => ({ ...row, score: scores[index],
    course_first_evidence: { course_first_score: courseRates[index] } }));
  // Deliberately distinct method-conditioned distributions. These are supported
  // frozen scenarios passed through the same production probability/selection
  // functions as the engine. No scorer or production import is mocked.
  const scenarios = [
    { key: '1_ESCAPE', leader: 1, method: 'ESCAPE', score: 40 },
    { key: '2_MAKURI', leader: 2, method: 'MAKURI', score: 85 },
    { key: '2_SASHI', leader: 2, method: 'SASHI', score: 84.9 },
    ...[3, 4, 5, 6].map(leader => ({ key: leader + '_MAKURI', leader, method: 'MAKURI', score: 30 - leader })),
  ].map(row => ({ ...row, score_before_placement: row.score, placement_adjustment: 0, head_model_basis: 'JOINT_SCENARIO_HEAD',
    empirical_evidence: { course_first_score: courseRates[row.leader - 1], method_share: row.leader === 2 ? .5 : 1 } }));
  const options = { boats, scenarios, stage: 'FINAL', exhibitionComplete: true };
  const model = buildTrifectaProbability(options);
  assert.equal(model.head[0].boat_number, 2);
  assert.equal(model.conditional_evidence.find(row => row.boat_number === 2).scenario_key, '2_MAKURI');
  const chosen = rankScenarioTicketCandidates({ ...options, scenario: scenarios[1] });
  const alternate = rankScenarioTicketCandidates({ ...options, scenario: scenarios[2] });
  assert.ok(alternate.find(row => row.ticket === '2-1-3').conditional_score > chosen.find(row => row.ticket === '2-1-3').conditional_score);
  assert.notDeepEqual(chosen.map(row => row.ticket), alternate.map(row => row.ticket));
  const selection = buildFinalTicketSelection({ ...options, venueEvidence: ordinary.venue_evidence, probabilityModel: model });
  assert.equal(selection.candidate_count, 120);
  assert.deepEqual(selection.tickets, model.combinations.slice(0, selection.ticket_count).map(row => row.ticket));
  assert.ok(selection.ranked_tickets.some(row => row.covered_head === 2));
  assert.ok(selection.ranked_tickets.some(row => row.covered_head === 2 && row.scenario_key === '2_SASHI'),
    'a pair represented by the other method must not be discarded by the head overview');
  for (const row of selection.ranked_tickets.filter(row => row.covered_head === 2)) {
    const evidence = model.ticket_method_evidence[row.ticket];
    const candidates = evidence.representative_method === 'MAKURI' ? chosen : alternate;
    assert.equal(row.scenario_key, evidence.representative_scenario_key);
    assert.equal(row.method, evidence.representative_method);
    assert.deepEqual(row.scenario_sources.map(source => source.scenario_key), [row.scenario_key]);
    assert.deepEqual(row.method_mixture.components, evidence.components);
    assert.equal(row.method_mixture.representative_only, true);
    approx(row.conditional_score, candidates.find(item => item.ticket === row.ticket).conditional_score);
  }
  assert.equal(selection.policy.method_mixture, true);
  const reversed = buildFinalTicketSelection({ ...options, scenarios: [...scenarios].reverse(),
    venueEvidence: ordinary.venue_evidence, probabilityModel: model });
  assert.deepEqual(reversed, selection, 'input scenario order must not pick the representative');
  const broken = clone(model);
  delete broken.ticket_method_evidence['2-1-3'];
  const missing = buildFinalTicketSelection({ ...options, venueEvidence: ordinary.venue_evidence, probabilityModel: broken });
  assert.equal(missing.selection_code, 'JOINT_METHOD_EVIDENCE_INCOMPLETE');
  assert.equal(missing.ticket_count, 0);
});

test('engine preserves every method contribution and the correct representative for venue-conditioned follower pairs', () => {
  const points = [1, 9, 7, 4, 3, 2], top2 = [3, 95, 65, 25, 15, 10];
  const source = entries.map((row, index) => ({ ...row, national_win_rate: points[index], local_win_rate: points[index],
    national_2rate: top2[index], motor_f2_rate: top2[index], avg_st: [.27, .09, .14, .2, .22, .24][index],
    section_finishes: index === 1 ? '1-1-1' : index === 2 ? '2-2-3' : '5-6-6' }));
  const races = [], results = [];
  for (let index = 0; index < 48; index++) {
    const date = iso(Date.parse('2026-11-01T00:00:00Z') + Math.floor(index / 12) * 86400000).slice(0, 10);
    const number = index % 12 + 1, key = `${date}_01_${String(number).padStart(2, '0')}`;
    const at = date + 'T06:00:00.000Z', method = index % 2 ? 'SASHI' : 'MAKURI';
    const order = method === 'SASHI' ? [2, 3, 4, 1, 5, 6] : [2, 4, 3, 1, 5, 6];
    races.push({ id: 'prior-' + index, race_key: key, race_date: date, venue_code: '01', race_number: number,
      status: 'finished', created_date: at, updated_date: at });
    results.push({ id: 'result-' + index, race_id: 'prior-' + index, source: 'BOATCAST',
      result_status: 'RESULT_FINAL', is_finished: true, details_complete: true, created_date: at, updated_date: at,
      winning_method: method, result_trifecta: order.slice(0, 3).join('-'), finish_order: order,
      boats: order.map((number, position) => ({ boat_number: number, course: number, finish_order: position + 1 })) });
  }
  const suji = buildVenueSujiProfile({ races, results, venueCode: race.venue_code, raceDate: race.race_date,
    asOf: '2026-11-21T02:00:00.000Z' });
  assert.equal(suji.sample_size, 48, JSON.stringify(suji.exclusions));
  const args = makeArgs({ source, venueProfile: venueProfile() });
  args.venueSujiProfile = suji;
  args.entries = args.entries.map(row => ({ ...row, exhibition_time: row.boat_number === 2 ? 6.6 : row.boat_number === 1 ? 6.99 : row.exhibition_time,
    exhibition_st: row.boat_number === 2 ? .08 : row.boat_number === 1 ? .27 : row.exhibition_st }));
  const record = forecast(args), selected = record.probability_model.conditional_evidence.find(row => row.boat_number === 2);
  assert.equal(record.scenarios[0].leader, 2);
  assert.ok(selected.method_components.some(row => row.scenario_key === '2_MAKURI' && row.weight > 0));
  assert.ok(selected.method_components.some(row => row.scenario_key === '2_SASHI' && row.weight > 0));
  const scorer = { boats: record.boats, scenarios: record.scenarios, stage: 'FINAL', exhibitionComplete: true,
    venueProfile: record.venue_evidence.profile, venueSujiProfile: record.venue_evidence.suji.profile };
  const legacy = modelTicketRankings({ ...scorer, limit: 120 });
  assert.equal(legacy.improved.find(row => row.ticket === '2-3-4').scenario_key, '2_SASHI',
    'fixture must exercise the old per-ticket method maximization');
  const researched = record.research_ticket_rankings.find(row => row.ticket === '2-3-4');
  assert.ok(researched, 'the contrasting ticket is actually in the saved research set');
  const evidence = record.probability_model.ticket_method_evidence[researched.ticket];
  assert.equal(researched.scenario_key, evidence.representative_scenario_key);
  assert.equal(researched.method, evidence.representative_method);
  assert.equal(researched.ranking_components.representative_scenario_key, evidence.representative_scenario_key);
  assert.equal(researched.venue_suji_evidence.method, evidence.representative_method);
  assert.deepEqual(researched.method_mixture.components, evidence.components);
  assert.ok(evidence.components.filter(row => row.weighted_conditional_probability > 0).length >= 2);
  checkSameRanking(record);
});

function tightEntries() {
  const points = [9, 7, 6, 3, 2, 1], top2 = [90, 65, 55, 20, 10, 5];
  return entries.map((row, index) => ({ ...row, player_class: 'A1', national_win_rate: points[index],
    local_win_rate: points[index], national_2rate: top2[index], motor_f2_rate: top2[index],
    avg_st: .1 + .035 * index, section_finishes: index < 3 ? '1-2-1' : '5-6-6' }));
}
function calibrationFor(record,{days=10,perDay=12,expected='VALIDATED'}={}) {
  const probability = { ...clone(record.probability_model), source: 'STORED' };
  const rows = Array.from({ length: days*perDay }, (_, index) => {
    const generated = Date.parse('2026-11-01T02:00:00Z') + Math.floor(index / perDay) * 86400000 + index % perDay * 600000;
    const deadline = generated + 180000, finished = deadline + 180000, date = iso(generated).slice(0, 10);
    const key = `${date}_01_${String(index % perDay + 1).padStart(2, '0')}`;
    return { race_key: key, race_date: date, venue_code: '01', stage: 'FINAL', record_mode: 'LIVE',
      forecast_id: 'historical-' + index, forecast_key: key + '|FINAL', forecast_revision: record.revision,
      built_at: iso(finished + 7000), coverage: { has_result: true }, probability: clone(probability),
      snapshot: { generated_at: iso(generated), input_as_of: iso(generated - 1000), forecast_created_at: iso(generated + 500),
        deadline: iso(deadline), result_finished_at: iso(finished), fetched_at: iso(finished + 1000), available_at: iso(finished + 1000) },
      result: { trifecta: probability.top.ticket, payout: 1000 } };
  });
  const value = buildJointCalibration({ rows, now: '2026-11-21T02:00:00.000Z', stage: 'FINAL', modelRevision: TRIFECTA_PROBABILITY_REVISION });
  assert.equal(value.status, expected, JSON.stringify(value.reasons));
  return value;
}

test('validated EV PASS/BLOCK propagates the final status and flags consistently to decision, selection and saved explanation', () => {
  const source = tightEntries(), venue = venueProfile();
  const uncalibrated = forecast(makeArgs({ source, venueProfile: venue, price: 100 }));
  const calibration = calibrationFor(uncalibrated);
  const high = forecast(makeArgs({ source, venueProfile: venue, calibration, price: 100 }));
  assert.equal(high.expected_value.status, 'VALIDATED', JSON.stringify(high.expected_value));
  assert.equal(high.decision.status, 'BUY', JSON.stringify(high.final_selection.gate_checks.filter(row => !row.passed)));
  assert.equal(high.decision.expected_value_gate.status, 'PASS');
  assert.equal(high.final_selection.status, high.decision.status);
  assert.equal(high.final_selection.probability_calibrated, true);
  assert.equal(high.final_selection.expected_value_used, true);
  assert.deepEqual(high.final_selection.expected_value_gate, high.decision.expected_value_gate);
  assert.equal(high.expected_value.buy.expected_value_used, true);
  checkSameRanking(high);
  const missingQuoteArgs = makeArgs({ source, venueProfile: venue, calibration, price: 100 });
  missingQuoteArgs.odds = null;
  const missingQuotes = forecast(missingQuoteArgs);
  assert.equal(missingQuotes.probability_model.probability_calibrated, true);
  assert.equal(missingQuotes.final_selection.probability_calibrated, true,
    'missing prices do not turn an already calibrated ranking back into an uncalibrated one');
  assert.equal(missingQuotes.decision.expected_value_used, false);
  assert.notEqual(missingQuotes.decision.status, 'BUY');
  assert.deepEqual(missingQuotes.probability_model.combinations, high.probability_model.combinations);
  assert.deepEqual(missingQuotes.final_selection.tickets, high.final_selection.tickets);
  // Prices barely above ticket count satisfy the existing composite-odds gate,
  // but can still fail equal-stake expected return. This exercises a real BUY
  // downgrade inside the engine, after selection has already been constructed.
  const lowerPrice = high.decision.tickets.length + .01;
  const low = forecast(makeArgs({ source, venueProfile: venue, calibration, price: lowerPrice }));
  assert.ok(low.final_selection.gate_checks.every(row => row.passed), JSON.stringify(low.final_selection.gate_checks.filter(row => !row.passed)));
  assert.equal(low.expected_value.status, 'VALIDATED');
  assert.ok(low.expected_value.expected_recovery_exact < 100, low.expected_value.expected_recovery_exact);
  assert.equal(low.decision.previous_status, 'BUY');
  assert.equal(low.decision.status, 'WATCH');
  assert.equal(low.decision.expected_value_gate.status, 'BLOCKED');
  assert.equal(low.final_selection.status, low.decision.status);
  assert.deepEqual(low.final_selection.reasons, low.decision.reasons);
  assert.equal(low.final_selection.probability_calibrated, true);
  assert.equal(low.final_selection.expected_value_used, true);
  assert.deepEqual(low.final_selection.expected_value_gate, low.decision.expected_value_gate);
  assert.equal(low.expected_value.buy.buy_changed, true);
  assert.equal(low.expected_value.buy_gate_applied, true);
  assert.equal(low.expected_value.buy_gate_reason, 'EXPECTED_RECOVERY_BELOW_100');
  checkSameRanking(low);
});


test('day-insufficient candidate generates a frozen parallel prediction without changing the official selection or EV',()=>{
 const args=makeArgs({source:tightEntries(),venueProfile:venueProfile(),price:100});
 const ordinary=forecast(args);
 const candidate={...calibrationFor(ordinary,{days:3,perDay:40,expected:'INSUFFICIENT_DATA'}),id:'shadow-1',created_date:'2026-11-21T02:00:01'};
 assert.deepEqual(candidate.reasons,['OBSERVED_DAYS_BELOW_MINIMUM']);
 assert.equal(validateJointCalibration(candidate,{asOf:finalNow,stage:'FINAL',modelRevision:TRIFECTA_PROBABILITY_REVISION}).ok,false);
 const shadow=forecast({...args,shadowCandidate:candidate});
 assert.equal(shadow.probability_model.learning_shadow?.status,'SHADOW_ONLY');
 assert.equal(shadow.probability_model.learning_shadow.candidate_top12.length,12);
 assert.equal(shadow.probability_model.learning_shadow.candidate_head.length,6);
 assert.equal(shadow.probability_model.probability_calibrated,false);
 assert.deepEqual(shadow.decision,ordinary.decision);
 assert.deepEqual(shadow.final_selection,ordinary.final_selection);
 assert.deepEqual(shadow.expected_value,ordinary.expected_value);
 assert.deepEqual(shadow.research_tickets,ordinary.research_tickets);
 assert.equal(shadow.forecast_key,ordinary.forecast_key);
 const opt={asOf:finalNow,stage:'FINAL',modelRevision:TRIFECTA_PROBABILITY_REVISION};
 assert.equal(buildJointShadow(ordinary.probability_model,{...candidate,created_date:'2026-11-23T00:00:00Z'},opt),null);
 assert.equal(buildJointShadow(ordinary.probability_model,{...candidate,reasons:['OBSERVED_DAYS_BELOW_MINIMUM','MANUAL_DIAGNOSTIC_ONLY']},opt),null);
 assert.equal(buildJointShadow(ordinary.probability_model,{...candidate,parameter:{...candidate.parameter,head_bias:[10,0,0,0,0,0]}},opt),null);
});
