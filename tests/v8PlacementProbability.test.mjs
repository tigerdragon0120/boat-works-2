import test from 'node:test';
import assert from 'node:assert/strict';
import {buildClassPlacement,PLACEMENT_REVISION} from '../base44/shared/v8ClassPlacement.js';
import {buildTrifectaProbability,validateTrifectaDistribution,TRIFECTA_PROBABILITY_REVISION} from '../base44/shared/v8TrifectaProbability.js';
import {computeExpectedRecovery} from '../base44/shared/v8ExpectedValue.js';

const boat=(number,score,extra={})=>({boat_number:number,registration_number:String(4000+number),player_class:extra.grade||'B1',
  active:true,expected_course:number,observed_course:number,score,national_win_rate:extra.win??5,start_parameter_score:extra.start??50,
  racer_parameters:{adjusted:{first_rate:extra.first??10,top2_rate:extra.top2??30,top3_rate:extra.top3??45},sample_size:extra.sample??40},
  empirical_parameters:{role_adjustments:{2:0,3:0}},...extra});
const boats=()=>[boat(1,60),boat(2,58),boat(3,70,{grade:'A1',first:22,top2:55}),boat(4,50),boat(5,47),boat(6,44)];

test('placement ranks by data, learns the grade correction from a profile and states its absence',()=>{
  const placement=buildClassPlacement({boats:boats(),stage:'PRE',exhibitionComplete:false});
  assert.equal(placement.revision,PLACEMENT_REVISION);
  // Without a profile there is no grade point at all, and the reason is stated.
  assert.equal(placement.grade_used_for_scoring,false);
  assert.equal(placement.boats.find(row=>row.boat_number===3).grade_adjustment,0);
  assert.equal(placement.boats.find(row=>row.boat_number===3).grade_adjustment_basis,'PROFILE_UNAVAILABLE');
  assert.equal(placement.boats.find(row=>row.boat_number===3).order,1);
  // The comparison uses the actual courses of the attacker, not boat 1 and 2.
  assert.equal(placement.relative.attacker_course,3);
  assert.deepEqual(placement.relative.inside_courses,[1,2]);
  assert.ok(placement.relative.attacker_edge_over_inside>0);
  // A grade label alone never moves the strength: same figures, different class.
  const plain=buildClassPlacement({boats:boats().map(row=>({...row,player_class:'B2'})),stage:'PRE'});
  assert.equal(plain.boats.find(row=>row.boat_number===3).strength,placement.boats.find(row=>row.boat_number===3).strength);
  // With an observed profile the correction follows the data in both directions.
  const profile={revision:'V8_PLACEMENT_PROFILE_1',status:'READY',available_at:'2026-11-30T00:00:00Z',
    as_of:'2026-11-30T00:00:00Z',min_samples:20,sample_size:200,national_top3_rate:50,
    grades:{A1:{sample_size:80,top3_rate:62},B1:{sample_size:120,top3_rate:38}},venues:{}};
  const learned=buildClassPlacement({boats:boats(),stage:'PRE',profile,asOf:'2026-12-01T00:00:00Z'});
  assert.ok(learned.boats.find(row=>row.boat_number===3).grade_adjustment>0);
  assert.ok(learned.boats.find(row=>row.boat_number===1).grade_adjustment<0);
  assert.equal(learned.grade_used_for_scoring,true);
  // A profile from the future is not evidence for this forecast.
  const future=buildClassPlacement({boats:boats(),stage:'PRE',asOf:'2026-12-01T00:00:00Z',
    profile:{...profile,available_at:'2099-01-01T00:00:00Z',as_of:'2099-01-01T00:00:00Z'}});
  assert.equal(future.boats.find(row=>row.boat_number===3).grade_adjustment,0);
});

test('all A1 grade race is still evaluated normally',()=>{
  const placement=buildClassPlacement({boats:boats().map(row=>({...row,player_class:'A1'})),stage:'PRE'});
  assert.equal(placement.status,'READY');
  assert.equal(placement.boats.length,6);
});

test('missing course record falls back to venue then national with a stated basis',()=>{
  const rows=boats().map(row=>row.boat_number===4?{...row,racer_parameters:{},national_win_rate:6}:row);
  const placement=buildClassPlacement({boats:rows,stage:'PRE',venueProfile:{courses:{'4':{first_rate:12}}}});
  const fourth=placement.boats.find(row=>row.boat_number===4);
  assert.equal(fourth.course_first_basis,'VENUE_COURSE');
  const nationalOnly=buildClassPlacement({boats:rows,stage:'PRE'});
  const fallback=nationalOnly.boats.find(row=>row.boat_number===4);
  // A national WIN-RATE POINT (6.0) is not a first-place rate: unknown, not invented.
  assert.equal(fallback.course_first_basis,'UNAVAILABLE');
  assert.equal(fallback.course_first_rate,null);
  assert.equal(fallback.win_rate_point,6);
  const official=buildClassPlacement({boats:rows.map(row=>row.boat_number===4?{...row,course_win_percent:11}:row),stage:'PRE'});
  assert.equal(official.boats.find(row=>row.boat_number===4).course_first_basis,'NATIONAL_COURSE');
  assert.equal(official.boats.find(row=>row.boat_number===4).course_first_rate,11);
});

test('120 combinations sum to one and head marginals match',()=>{
  const model=buildTrifectaProbability({boats:boats(),stage:'PRE'});
  assert.equal(model.revision,TRIFECTA_PROBABILITY_REVISION);
  assert.equal(model.calibration,'UNCALIBRATED');
  assert.equal(model.combinations.length,120);
  assert.equal(validateTrifectaDistribution(model).ok,true);
  const sum=model.combinations.reduce((total,row)=>total+row.probability,0);
  assert.ok(Math.abs(sum-1)<1e-6);
  for(const head of model.head) assert.ok(Math.abs(head.probability-head.marginal)<1e-6);
  assert.ok(model.combinations.every(row=>new Set(row.ticket.split('-')).size===3));
});

test('six boats with a scratch produce the matching combination count',()=>{
  const rows=boats().map(row=>row.boat_number===6?{...row,active:false}:row);
  const model=buildTrifectaProbability({boats:rows,stage:'PRE'});
  assert.equal(model.combinations.length,60);
  assert.equal(validateTrifectaDistribution(model).ok,true);
});

const calibrationRecord=()=>({revision:'V8_HEAD_CALIBRATION_1',
  calibration_key:`V8_TRIFECTA_HEAD|${TRIFECTA_PROBABILITY_REVISION}|FINAL`,model_id:'V8_TRIFECTA_HEAD',
  model_revision:TRIFECTA_PROBABILITY_REVISION,stage:'FINAL',version:'1.abcdef',status:'VALIDATED',
  parameter:{head_scale:1.2},train_period:{count:80},eval_period:{count:40},
  metrics:{eval:{logloss:1.2}},span_days:9,available_at:'2026-12-01T00:00:00Z'});
const calibrationCheck={ok:true,reasons:[],head_scale:1.2};
const evInput=()=>{
  const model=buildTrifectaProbability({boats:boats(),stage:'FINAL',calibration:calibrationRecord()});
  const tickets=model.combinations.slice(0,6).map(row=>row.ticket);
  return {model,tickets,odds:Object.fromEntries(tickets.map(ticket=>[ticket,12.5]))};
};

test('expected value requires a validated calibration identity, not a status flag',()=>{
  const {model,tickets,odds}=evInput();
  const base={tickets,probabilities:model,odds,oddsCapturedAt:'2026-12-01T10:00:00+09:00',
    now:'2026-12-01T10:05:00+09:00',deadline:'2026-12-01T12:00:00+09:00',stage:'FINAL',
    modelRevision:TRIFECTA_PROBABILITY_REVISION};
  const none=computeExpectedRecovery({...base,calibration:null});
  assert.equal(none.status,'UNVALIDATED');
  assert.equal(none.expected_recovery,null);
  assert.equal(none.buy_changed,false);
  // A bare {status:'VALIDATED'} is not a calibration record.
  const flagOnly=computeExpectedRecovery({...base,calibration:{status:'VALIDATED'}});
  assert.equal(flagOnly.status,'UNVALIDATED');
  assert.equal(flagOnly.expected_recovery,null);
  // A calibration from the future is refused.
  const future=computeExpectedRecovery({...base,calibration:{...calibrationRecord(),available_at:'2026-12-02T00:00:00Z'},calibrationCheck});
  assert.equal(future.reason,'CALIBRATION_FROM_FUTURE');
  // A record for another stage is refused.
  const otherStage=computeExpectedRecovery({...base,calibration:{...calibrationRecord(),stage:'PRE'},calibrationCheck});
  assert.equal(otherStage.reason,'CALIBRATION_STAGE_MISMATCH');
  // Uncalibrated probabilities never produce a value.
  const uncalibrated=buildTrifectaProbability({boats:boats(),stage:'FINAL'});
  const noProbability=computeExpectedRecovery({...base,probabilities:uncalibrated,calibration:calibrationRecord(),calibrationCheck});
  assert.equal(noProbability.reason,'PROBABILITY_NOT_CALIBRATED');
  const ok=computeExpectedRecovery({...base,calibration:calibrationRecord(),calibrationCheck});
  assert.equal(ok.status,'VALIDATED');
  assert.ok(ok.expected_recovery>0);
  assert.equal(ok.odds.includes_stake,true);
  assert.equal(ok.allocation.length,tickets.length);
});

test('odds timing is validated against the decision time',()=>{
  const {model,tickets,odds}=evInput();
  const base={tickets,probabilities:model,odds,calibration:calibrationRecord(),calibrationCheck,
    deadline:'2026-12-01T12:00:00+09:00',stage:'FINAL',modelRevision:TRIFECTA_PROBABILITY_REVISION};
  const late=computeExpectedRecovery({...base,oddsCapturedAt:'2026-12-01T12:05:00+09:00',now:'2026-12-01T12:06:00+09:00'});
  assert.equal(late.status,'UNAVAILABLE');
  assert.equal(late.reason,'ODDS_AFTER_DEADLINE');
  const unknownNow=computeExpectedRecovery({...base,oddsCapturedAt:'2026-12-01T10:00:00+09:00',now:null});
  assert.equal(unknownNow.reason,'DECISION_TIME_UNKNOWN');
  const futureOdds=computeExpectedRecovery({...base,oddsCapturedAt:'2026-12-01T10:10:00+09:00',now:'2026-12-01T10:05:00+09:00'});
  assert.equal(futureOdds.reason,'ODDS_CAPTURED_AFTER_DECISION');
  const stale=computeExpectedRecovery({...base,oddsCapturedAt:'2026-12-01T09:00:00+09:00',now:'2026-12-01T10:05:00+09:00'});
  assert.equal(stale.reason,'ODDS_STALE');
});

test('a partially priced ticket set is unavailable instead of silently dropping stake',()=>{
  const {model,tickets}=evInput();
  const partial=Object.fromEntries(tickets.slice(0,3).map(ticket=>[ticket,9]));
  const result=computeExpectedRecovery({tickets,probabilities:model,odds:partial,
    oddsCapturedAt:'2026-12-01T10:00:00+09:00',now:'2026-12-01T10:02:00+09:00',
    deadline:'2026-12-01T12:00:00+09:00',calibration:calibrationRecord(),calibrationCheck,
    stage:'FINAL',modelRevision:TRIFECTA_PROBABILITY_REVISION});
  assert.equal(result.status,'UNAVAILABLE');
  assert.equal(result.reason,'TICKET_NOT_FULLY_PRICED');
  assert.equal(result.missing.length,tickets.length-3);
  const duplicated=computeExpectedRecovery({tickets:[...tickets,tickets[0]],probabilities:model,
    odds:Object.fromEntries(tickets.map(ticket=>[ticket,9])),oddsCapturedAt:'2026-12-01T10:00:00+09:00',
    now:'2026-12-01T10:02:00+09:00',deadline:'2026-12-01T12:00:00+09:00',calibration:calibrationRecord(),
    calibrationCheck,stage:'FINAL',modelRevision:TRIFECTA_PROBABILITY_REVISION});
  assert.equal(duplicated.reason,'DUPLICATE_TICKETS');
});

test('a fabricated check block, NaN, duplicate or negative value never passes validation',()=>{
  const model=buildTrifectaProbability({boats:boats(),stage:'PRE'});
  assert.equal(validateTrifectaDistribution(model).ok,true);
  const withNaN={...model,combinations:model.combinations.map((row,index)=>index===0?{...row,probability:NaN}:row)};
  assert.equal(validateTrifectaDistribution(withNaN).ok,false);
  const negative={...model,combinations:model.combinations.map((row,index)=>index===0?{...row,probability:-0.1}:row)};
  assert.equal(validateTrifectaDistribution(negative).ok,false);
  const duplicated={...model,combinations:[...model.combinations.slice(0,-1),{...model.combinations[0]}]};
  assert.equal(validateTrifectaDistribution(duplicated).ok,false);
  const forged={...model,checks:{combination_count:120,expected_combinations:120,probability_sum:1,head_marginal_max_error:0},
    combinations:model.combinations.map(row=>({...row,probability:row.probability*1.2}))};
  assert.equal(validateTrifectaDistribution(forged).ok,false);
});