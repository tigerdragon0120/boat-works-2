import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRaceForecast, modelTicketRankings, FORECAST_REVISION } from '../base44/shared/v8ForecastEngine.js';
import { buildTicketConsistency } from '../base44/shared/v8ScenarioTickets.js';
import {FINAL_BUY_POLICY_REVISION} from '../base44/shared/v8FinalTickets.js';

const race = {
  id: 'race-1', race_key: '2026-11-22_01_08', race_date: '2026-11-22',
  venue_code: '01', venue_name: '桐生', race_number: 8,
  deadline: '2026-11-22T14:00:00+09:00', status: 'scheduled',
  updated_date: '2026-11-21T09:00:00.000Z', is_womens: false,
};
const entries = Array.from({ length: 6 }, (_, index) => ({
  id: 'entry-' + (index + 1), race_id: race.id, race_key: race.race_key,
  race_date: race.race_date, boat_number: index + 1,
  registration_number: String(4501 + index), player_name: '試験選手' + index,
  national_win_rate: index === 0 ? 8.2 : 5.5 - index * .1,
  national_2rate: index === 0 ? 60 : 32 - index,
  local_win_rate: index === 0 ? 8 : 5.3,
  avg_st: index === 0 ? .12 : .17 + index * .01,
  motor_f2_rate: index === 0 ? 60 : 35,
  section_finishes: index === 0 ? '1-2-1' : '3-4-3',
  updated_date: '2026-11-21T09:00:00.000Z',
}));
const finalEntries = () => entries.map((entry, index) => ({
  ...entry, updated_date: '2026-11-22T04:35:00.000Z',
  exhibition_course: index + 1, exhibition_st: index === 0 ? .09 : .15 + index * .01,
  exhibition_time: index === 0 ? 6.65 : 6.78 + index * .01,
}));
const preNow = '2026-11-22T04:00:00.000Z';
const finalNow = '2026-11-22T04:40:00.000Z';
const baseline = () => ({
  ...buildRaceForecast({ race, entries, stage: 'PRE', now: preNow }).record,
  id: 'forecast-pre', created_date: '2026-11-22T04:00:00.100Z',
});
const ticketSet = ['1-2-3', '1-2-4', '1-2-5', '1-2-6', '1-3-2', '1-3-4', '1-3-5', '1-3-6'];
const pricing = (id, at, amount = 20) => ({
  id, race_id: race.id, stage: 'FINAL', captured_at: at, created_date: at,
  odds_map: Object.fromEntries([1,2,3,4,5,6].flatMap(a => [1,2,3,4,5,6].flatMap(b => [1,2,3,4,5,6]
    .filter(c => new Set([a,b,c]).size === 3).map(c => [[a,b,c].join('-'), amount])))),
});
const prediction = () => ({
  id: 'v7-final', race_id: race.id, race_key: race.race_key,
  stage: 'FINAL', source: 'SERVER', record_hash: 'server:' + race.race_key + ':FINAL',
  generated_at: '2026-11-22T04:35:00.000Z', created_date: '2026-11-22T04:35:00.100Z',
  plans: { hit_8: { tickets: ticketSet, judgment: 'BUY' } },
  pricing_snapshot: pricing('odds-original', '2026-11-22T04:34:30.000Z'),
});
const finalArgs = () => ({
  race, entries: finalEntries(), stage: 'FINAL', now: finalNow, baseline: baseline(),
  prediction: prediction(), odds: pricing('odds-current', '2026-11-22T04:39:00.000Z', 21),
});

test('previous-day forecast uses actual JST observation date and never backfills a previous-day label', () => {
  const prior = buildRaceForecast({ race, entries, stage: 'DAY_BEFORE', now: '2026-11-21T10:00:00Z' });
  assert.equal(prior.ok, true);
  assert.equal(prior.record.stage, 'DAY_BEFORE');
  assert.equal(prior.record.forecast_key, FORECAST_REVISION + ':' + race.race_key + ':DAY_BEFORE:NO_RECENT:NO_VENUE:CONTEXT_NONE:CAL_NONE');
  assert.equal(buildRaceForecast({ race, entries, stage: 'DAY_BEFORE', now: preNow }).reason, 'STAGE_DATE_MISMATCH');
  assert.equal(buildRaceForecast({ race, entries, stage: 'PRE', now: '2026-11-21T10:00:00Z' }).reason, 'STAGE_DATE_MISMATCH');
});
test('DAY_BEFORE scoring and persisted inputs exclude exhibition, current weather, odds and prediction', () => {
  const args = { race, entries, stage: 'DAY_BEFORE', now: '2026-11-21T10:00:00Z' };
  const original = buildRaceForecast(args).record;
  const contaminated = buildRaceForecast({
    ...args, race: { ...race, wind_speed: 20, wave_height: 50 },
    entries: entries.map(entry => ({ ...entry, exhibition_time: 4.1, exhibition_st: -.8, exhibition_course: 7 - entry.boat_number })),
    prediction: prediction(), odds: pricing('future', finalNow, 99999),
    weather: { race_id: race.id, kind: 'RESULT_ACTUAL', wind_speed: 40, observed_at: finalNow },
  }).record;
  assert.deepEqual(contaminated.scenarios, original.scenarios);
  assert.deepEqual(contaminated.research_tickets, original.research_tickets);
  assert.equal(contaminated.boats[0].exhibition_time, null);
  assert.equal(contaminated.boats[0].observed_course, null);
  assert.equal(contaminated.decision.status, 'WATCH');
  assert.deepEqual(contaminated.decision.odds, {});
  assert.equal(contaminated.conditions.wind_speed, null);
});
test('PRE rejects partial exhibition even when exhibition_ready flag is false', () => {
  const partial = entries.map((entry, index) => index === 5 ? { ...entry, exhibition_st: .11 } : entry);
  assert.equal(buildRaceForecast({ race, entries: partial, stage: 'PRE', now: preNow }).reason, 'EXHIBITION_ALREADY_AVAILABLE');
  assert.equal(buildRaceForecast({ race: { ...race, exhibition_ready: true }, entries, stage: 'PRE', now: preNow }).reason, 'EXHIBITION_ALREADY_AVAILABLE');
});
test('source chronology and unique race/boat/racer identities are required', () => {
  const args = { race, entries, stage: 'PRE', now: preNow };
  assert.equal(buildRaceForecast({ ...args, race: { ...race, updated_date: finalNow } }).reason, 'RACE_SOURCE_TIME_INVALID');
  assert.equal(buildRaceForecast({ ...args, entries: entries.map((entry, index) => index === 0 ? { ...entry, updated_date: finalNow } : entry) }).reason, 'ENTRY_SOURCE_TIME_INVALID');
  assert.equal(buildRaceForecast({ ...args, entries: [entries[0], entries[0], ...entries.slice(2)] }).reason, 'INVALID_BOATS');
  assert.equal(buildRaceForecast({ ...args, entries: entries.map(entry => ({ ...entry, registration_number: '4500' })) }).reason, 'ENTRY_IDENTITY_INVALID');
  assert.equal(buildRaceForecast({ ...args, entries: entries.map(entry => ({ ...entry, race_id: 'other-race' })) }).reason, 'ENTRY_RACE_MISMATCH');
  assert.equal(buildRaceForecast({ ...args, race: { ...race, race_number: 9 } }).reason, 'RACE_IDENTITY_MISMATCH');
});
test('no forecasting is permitted at the safety cutoff or after closure', () => {
  assert.equal(buildRaceForecast({ ...finalArgs(), now: '2026-11-22T04:59:00Z' }).ok, false);
  assert.equal(buildRaceForecast({ ...finalArgs(), race: { ...race, status: 'finished' } }).ok, false);
});
test('missing stats stay null and cannot produce invented confidence or a BUY', () => {
  const bare = entries.map(entry => ({
    id: entry.id, race_id: entry.race_id, boat_number: entry.boat_number,
    registration_number: entry.registration_number, updated_date: entry.updated_date,
    national_win_rate: null, avg_st: '', motor_f2_rate: null,
  }));
  const result = buildRaceForecast({ race, entries: bare, stage: 'PRE', now: preNow }).record;
  assert.equal(result.boats[0].national_win_rate, null);
  assert.equal(result.boats[0].base_score, null);
  assert.equal(result.quality, 'PARTIAL');
  assert.deepEqual(result.scenarios, []);
  assert.deepEqual(result.research_tickets, []);
  assert.equal(result.decision.status, 'WAIT');
  assert.equal(JSON.stringify(result).includes('"probability"'), false);
  assert.equal(JSON.stringify(result).includes('"expectedRecovery"'), false);
  const finalMissing=buildRaceForecast({...finalArgs(),entries:bare.map((entry,index)=>({...entry,
    updated_date:'2026-11-22T04:35:00Z',exhibition_course:index+1,exhibition_st:.15,exhibition_time:6.8}))}).record;
  assert.equal(finalMissing.exhibition_complete,true);
  assert.equal(finalMissing.decision.status,'WAIT');
  assert.deepEqual(finalMissing.final_selection.tickets,[]);
  assert.equal(finalMissing.final_selection.gate_checks.find(row=>row.key==='INPUTS').status,'HOLD');
});
test('exhibition F is not rewarded as a fast start', () => {
  const args = finalArgs();
  const normal = buildRaceForecast(args).record;
  const flying = buildRaceForecast({
    ...args, entries: args.entries.map((entry, index) => index === 0 ? { ...entry, exhibition_st_raw: 'F.03' } : entry),
  }).record;
  assert.equal(flying.boats[0].exhibition_flying, true);
  assert.equal(flying.boats[0].exhibition_st, -.03);
  assert.equal(flying.boats[0].exhibition_start_score, 0);
  assert.ok(flying.boats[0].score < normal.boats[0].score);
});
test('FINAL uses the immutable baseline and reports observed course changes explicitly', () => {
  const args = finalArgs(), original = JSON.stringify(args.baseline);
  const result = buildRaceForecast({
    ...args, entries: args.entries.map(entry => ({ ...entry, exhibition_course: entry.boat_number === 1 ? 2 : entry.boat_number === 2 ? 1 : entry.boat_number })),
  }).record;
  assert.equal(result.boats[0].expected_course, 1);
  assert.equal(result.boats[0].observed_course, 2);
  assert.equal(result.comparison.baseline_id, 'forecast-pre');
  assert.equal(result.comparison.entry_changed, true);
  assert.equal(result.comparison.status, 'CHANGED');
  assert.equal(JSON.stringify(args.baseline), original);
});
test('partial exhibition cannot produce BUY, and duplicate observed courses are not filled with frame numbers', () => {
  const args = finalArgs();
  const partial = buildRaceForecast({ ...args, entries: args.entries.map((entry, index) => index === 5 ? { ...entry, exhibition_course: null } : entry) }).record;
  assert.equal(partial.exhibition_complete, false);
  assert.equal(partial.boats[5].observed_course, null);
  assert.equal(partial.decision.status, 'WAIT');
  const duplicate = buildRaceForecast({ ...args, entries: args.entries.map(entry => ({ ...entry, exhibition_course: 1 })) }).record;
  assert.equal(duplicate.decision.status, 'WAIT');
});
test('V8 retains eight research tickets and requires its own final-selection gates independently of V7', () => {
  const args = finalArgs();
  const record = buildRaceForecast({ ...args, prediction: null }).record;
  assert.equal(record.decision.status, 'WATCH');
  assert.equal(record.decision.research_only, true);
  assert.equal(record.decision.strategy, FINAL_BUY_POLICY_REVISION);
  assert.equal(record.decision.source_prediction_id, null);
  assert.equal(record.provenance.prediction_id, null);
  assert.equal(record.research_tickets.length,8);
  assert.deepEqual(record.decision.tickets, record.final_selection.tickets);
  assert.ok(record.decision.tickets.length>=6&&record.decision.tickets.length<=12);
  assert.equal(record.final_selection.gate_checks.find(row=>row.key==='VENUE').passed,false);
  assert.equal(record.decision.odds_snapshot_id, 'odds-current');
  assert.equal(record.decision.price_checked, true);
  assert.equal(record.decision.valid_until, '2026-11-22T04:44:00.000Z');
  assert.equal(buildRaceForecast({ ...args, baseline: null }).record.decision.status, 'WATCH');
  for (const judgment of ['BUY', 'SKIP', 'WATCH']) {
    const legacy = prediction(); legacy.plans.hit_8.judgment = judgment;
    assert.deepEqual(buildRaceForecast({ ...args, prediction: legacy }).record, record);
  }
  const invalid = { ...prediction(), id: 'other', race_id: 'wrong-race', source: 'BROWSER', generated_at: '2099-01-01T00:00:00Z' };
  assert.deepEqual(buildRaceForecast({ ...args, prediction: invalid }).record, record);
  assert.equal(JSON.stringify(record).includes('V7'), false);
});
test('invalid or missing optional prices never alter the V8 tickets or admit future odds', () => {
  const args = finalArgs(), original = buildRaceForecast(args).record;
  const missingTicket = pricing('partial', '2026-11-22T04:39:00Z');
  delete missingTicket.odds_map[original.final_selection.tickets[0]];
  const invalidQuotes = [null,
    pricing('stale', '2026-11-22T04:34:59Z'),
    pricing('future', '2026-11-22T04:41:00Z'),
    { ...pricing('wrong-race', '2026-11-22T04:39:00Z'), race_id: 'other' },
    { ...pricing('future-save', '2026-11-22T04:39:00Z'), created_date: '2026-11-22T04:41:00Z' },
    missingTicket,
  ];
  for (const odds of invalidQuotes) {
    const record = buildRaceForecast({ ...args, odds }).record;
    assert.equal(record.decision.status, 'WATCH');
    assert.equal(record.decision.price_checked, false);
    assert.deepEqual(record.decision.odds, {});
    assert.deepEqual(record.research_tickets, original.research_tickets);
    assert.deepEqual(record.decision.tickets, original.final_selection.tickets);
    assert.ok(Date.parse(record.input_as_of) <= Date.parse(record.generated_at));
  }
});
test('future or wrongly labelled baselines cannot establish prospective evidence', () => {
  const args = finalArgs();
  const future = { ...args.baseline, created_date: '2026-11-22T04:45:00Z' };
  assert.equal(buildRaceForecast({ ...args, baseline: future }).record.comparison.status, 'NO_BASE');
  const fakeDayBefore = { ...args.baseline, stage: 'DAY_BEFORE' };
  assert.equal(buildRaceForecast({ ...args, baseline: fakeDayBefore }).record.comparison.status, 'NO_BASE');
  const generatedYesterdayStoredToday = {
    ...buildRaceForecast({ race, entries, stage: 'DAY_BEFORE', now: '2026-11-21T10:00:00Z' }).record,
    id: 'backdated', created_date: '2026-11-22T00:00:00Z',
  };
  assert.equal(buildRaceForecast({ ...args, baseline: generatedYesterdayStoredToday }).record.comparison.status, 'NO_BASE');
});
test('final content identity is deterministic, changes with quotes and preserves input objects', () => {
  const args = finalArgs(), before = JSON.stringify(args);
  const a = buildRaceForecast(args).record, b = buildRaceForecast({ ...args, now: '2026-11-22T04:40:10Z' }).record;
  assert.equal(a.forecast_key, b.forecast_key);
  const c = buildRaceForecast({ ...args, odds: pricing('updated', '2026-11-22T04:39:30Z', 22) }).record;
  assert.notEqual(a.forecast_key, c.forecast_key);
  assert.equal(JSON.stringify(args), before);
  assert.equal(a.research_tickets.length, 8);
  assert.equal(new Set(a.research_tickets).size, 8);
});
test('new forecasts persist independent ticket sets for every scenario in both stages', () => {
  for (const record of [buildRaceForecast({race,entries,stage:'PRE',now:preNow}).record,buildRaceForecast(finalArgs()).record]) {
    assert.equal(record.revision,FORECAST_REVISION);
    assert.equal(record.empirical_evidence.revision,'V8_EMPIRICAL_SCENARIOS_1');
    assert.ok(record.scenarios.length>=15);
    for (const scenario of record.scenarios) {
      assert.equal(scenario.ticket_revision,'V8_SCENARIO_TICKETS_4_EMPIRICAL');
      assert.equal(scenario.ticket_basis,'FORECAST_SNAPSHOT');
      assert.equal(scenario.tickets.length,8);
      assert.equal(new Set(scenario.tickets).size,8);
      assert.ok(scenario.tickets.every(ticket=>ticket.startsWith(scenario.leader+'-')));
      assert.deepEqual(scenario.ticket_rankings.map(row=>row.ticket),scenario.tickets);
      assert.ok(scenario.ticket_rankings.every(row=>row.scenario_key===scenario.key&&row.reasons.length>0&&row.components));
    }
    assert.equal(record.research_tickets.length,8);
    assert.deepEqual(record.research_ticket_rankings.map(row=>row.ticket),record.research_tickets);
    assert.ok(record.research_ticket_rankings.every(row=>row.score_type==='JOINT_PROBABILITY_RANK_INDEX'));
    assert.deepEqual(record.decision.tickets,record.final_selection.tickets);
    assert.ok(record.final_selection.ticket_count>=6&&record.final_selection.ticket_count<=12);
    assert.equal(record.provenance.scenario_ticket_revision,'V8_SCENARIO_TICKETS_4_EMPIRICAL');
    assert.deepEqual(record.final_selection.ranked_tickets.map(row=>row.global_rank),Array.from({length:record.final_selection.ticket_count},(_,i)=>i+1));
  }
});
test('every outer course can sashi and equally supported racers receive no fixed inside bonus or outer penalty',()=>{
  const equal=entries.map(entry=>({...entry,national_win_rate:6,national_2rate:40,local_win_rate:6,
    avg_st:.16,motor_f2_rate:40,section_finishes:'3-3-3'}));
  const record=buildRaceForecast({race,entries:equal,stage:'PRE',now:preNow}).record;
  for(const course of [2,3,4,5,6]){
    const row=record.scenarios.find(scenario=>scenario.key===course+'_SASHI');
    assert.ok(row,course+'-course sashi must be available');
    assert.equal(row.tickets.length,8);assert.ok(row.tickets.every(ticket=>ticket.startsWith(course+'-')));
    assert.equal(row.score_type,'UNCALIBRATED_SCENARIO_SCORE');
    assert.equal(row.empirical_evidence.method_basis,'UNAVAILABLE');
    assert.match(row.reason,/実績は未取得.*優劣は保留/);
  }
  assert.equal(new Set(record.scenarios.map(row=>row.score)).size,1);
  assert.ok(record.scenarios.some(row=>row.key==='2_MAKURI'));
  assert.ok(record.scenarios.some(row=>row.key==='5_MAKURISASHI'));
  assert.ok(record.scenarios.every(row=>row.empirical_evidence.method_rate===null));
});
test('sashi eligibility follows actual exhibition course instead of the boat number',()=>{
  const args=finalArgs();
  const result=buildRaceForecast({...args,entries:args.entries.map(entry=>({...entry,
    exhibition_course:entry.boat_number===1?5:entry.boat_number===5?1:entry.boat_number}))}).record;
  assert.ok(result.scenarios.some(scenario=>scenario.key==='1_SASHI'&&scenario.empirical_evidence.course===5));
  assert.ok(result.scenarios.some(scenario=>scenario.key==='5_ESCAPE'&&scenario.empirical_evidence.course===1));
  assert.equal(result.scenarios.some(scenario=>scenario.key==='5_SASHI'),false);
  assert.equal(result.scenarios.some(scenario=>scenario.key==='1_ESCAPE'),false);
  assert.ok(args.baseline.scenarios.some(scenario=>scenario.key==='1_ESCAPE'));
  assert.ok(args.baseline.scenarios.some(scenario=>scenario.key==='5_SASHI'));
});
test('research tickets use follower evidence and do not invent a winning-method or suji preference without history',()=>{
  const field=entries.map(entry=>({...entry,national_win_rate:entry.boat_number===3?6:entry.boat_number===1?3:5,
    national_2rate:entry.boat_number===3?60:35,local_win_rate:entry.boat_number===3?6:5,
    avg_st:.15,motor_f2_rate:entry.boat_number===3?60:35,section_finishes:'3-4-3'}));
  const record=buildRaceForecast({race,entries:field,stage:'PRE',now:preNow}).record;
  const methods=record.scenarios.filter(scenario=>scenario.leader===3);
  assert.deepEqual(methods.map(row=>row.method).sort(),['MAKURI','MAKURISASHI','SASHI']);
  assert.equal(new Set(methods.map(row=>row.score)).size,1);
  assert.ok(methods.every(row=>row.empirical_evidence.method_basis==='UNAVAILABLE'));
  assert.ok(record.research_tickets.every(ticket=>ticket.startsWith('3-')));
  for(const row of record.research_ticket_rankings){
    assert.ok(methods.some(method=>method.key===row.scenario_key));
    assert.equal(row.components.method_second,0);assert.equal(row.components.method_third,0);
    assert.equal(row.components.beneficiary_second,0);assert.equal(row.components.beneficiary_third,0);
    assert.equal(row.components.pair_support,0);assert.equal(row.components.venue_suji,0);
    assert.ok(row.reasons.some(reason=>reason.includes('コース別の2・3着実績')));
  }
  assert.equal(new Set(record.research_tickets).size,8);
});
test('post-race weather is not accepted as pre-race evidence', () => {
  const result = buildRaceForecast({ ...finalArgs(), weather: {
    id: 'result-weather', race_id: race.id, kind: 'RESULT_ACTUAL', observed_at: finalNow, wind_speed: 12,
  } }).record;
  assert.equal(result.conditions.wind_speed, null);
  assert.equal(result.conditions.used_for_scoring, false);
  assert.ok(result.missing.includes('TIDE_NOT_CONNECTED'));
});
test('both models record their top six and top twelve candidate sets on the same inputs', () => {
  const record = buildRaceForecast(finalArgs()).record;
  const tickets = record.scenario_model_comparison.model_tickets;
  assert.equal(record.research_tickets.length, 8);
  assert.ok(tickets.improved.top12.length >= 6 && tickets.current.top12.length >= 6);
  assert.deepEqual(tickets.improved.top6, tickets.improved.top12.slice(0, 6));
  assert.deepEqual(tickets.current.top6, tickets.current.top12.slice(0, 6));
  assert.deepEqual(record.research_tickets, tickets.improved.top12.slice(0, 8));
  assert.ok(record.scenario_model_comparison.dedup_audit.some(row => row.basis === 'COURSE_WIN_RATE' && row.status === 'DEDUPED'));
  assert.ok(record.scenario_model_comparison.dedup_audit.some(row => row.basis === 'VENUE_WEATHER_OUTCOME'));
  assert.ok(record.scenario_model_comparison.dedup_audit.some(row => row.basis === 'HEAD_COURSE_ADVANTAGE' && row.status === 'APPLIED_ONCE'));
  assert.ok(record.scenario_model_comparison.dedup_audit.some(row => row.basis === 'COURSE_SECOND_THIRD_RATE'));
});
test('the research ticket list keeps the head gap and records its divergence', () => {
  const record = buildRaceForecast(finalArgs()).record;
  const rows = record.research_ticket_rankings;
  // One row per ticket: a boat's second winning method cannot count twice.
  assert.equal(new Set(rows.map(row => row.ticket)).size, rows.length);
  for (const row of rows) {
    assert.equal(row.ranking_components.rule,'P(HEAD)*SUM[P(METHOD_GIVEN_HEAD)*P(PAIR_GIVEN_HEAD_METHOD)]');
    assert.equal(row.method_mixture.basis,'RAW_CONDITIONAL_METHOD_MIXTURE');
    assert.equal(row.ranking_components.representative_scenario_key,row.method_mixture.representative_scenario_key);
    assert.ok(Math.abs(row.probability-row.ranking_components.head_probability*row.ranking_components.conditional_probability)<1e-12);
    assert.equal(row.score,Math.round((100+7*Math.log(row.probability/record.probability_model.top.probability))*1000)/1000);
    assert.equal(row.legacy_ranking_components.previous_rule.scenario_weight,.58);
  }
  const consistency = record.ticket_consistency;
  assert.ok(consistency);
  assert.equal(consistency.scenario_leader, record.scenarios[0].leader);
  assert.equal(consistency.ranking_basis,'JOINT_TRIFECTA_PROBABILITY');
  assert.ok(consistency.previous_score_audit.explanation);
  assert.ok(consistency.per_head.every(row => record.probability_model.combinations.some(ticket=>ticket.ticket===row.best_ticket)));
  assert.equal(record.head_alternatives.status,'READY');
  assert.equal(record.head_alternatives.heads.length,6);
  assert.deepEqual(record.head_alternatives.selected_tickets,record.final_selection.tickets);
  for(const head of record.head_alternatives.heads){
    assert.equal(head.tickets.length,2);
    assert.equal(head.tickets[0].ticket,record.probability_model.combinations.find(row=>Number(row.ticket[0])===head.boat_number).ticket);
  }
  assert.equal(record.provenance.ticket_consistency_revision, consistency.revision);
  assert.equal(record.provenance.ticket_scenario_weight, null);
});
test('the research ticket head follows the measured gap across different races', () => {
  const field = scores => scores.map((score, index) => ({boat_number: index + 1, active: true, score, expected_course: index + 1}));
  const scenarioList = rows => rows.map(([leader, method, score]) => ({key: leader + '_' + method, leader, method, score,
    empirical_evidence: {revision: 'V8_EMPIRICAL_SCENARIOS_1'}, beneficiaries: []}));
  const rank = (boats, scenarios) => modelTicketRankings({boats, scenarios, stage: 'PRE', exhibitionComplete: false});
  const wideScenarios = scenarioList([[1, 'ESCAPE', 55], [2, 'MAKURI', 40]]);
  const wide = rank(field([70, 60, 55, 50, 45, 40]), wideScenarios);
  assert.equal(wide.improved[0].ticket, '1-2-3');
  assert.equal(buildTicketConsistency({scenarios: wideScenarios, tickets: wide.improved}).explanation, 'SAME_HEAD');
  // A two-point head lead with a strong inside follower is overturned only by the
  // follower composition, and the gap that had to be overcome is recorded.
  const narrowScenarios = scenarioList([[1, 'ESCAPE', 50], [2, 'MAKURI', 48]]);
  const narrow = rank(field([80, 60, 55, 50, 45, 40]), narrowScenarios);
  const consistency = buildTicketConsistency({scenarios: narrowScenarios, tickets: narrow.improved});
  assert.equal(narrow.improved[0].ticket, '2-1-3');
  assert.equal(consistency.head_gap, -2);
  assert.equal(consistency.explanation, 'CONDITIONAL_COMPOSITION_OVERTOOK_HEAD_GAP');
  assert.equal(new Set(narrow.improved.map(item => item.ticket)).size, narrow.improved.length);
  for (const row of [...wide.improved, ...narrow.improved]) {
    assert.equal(row.score, Math.round((row.ranking_components.scenario_score
      + row.ranking_components.conditional_delta) * 1000) / 1000);
  }
});
