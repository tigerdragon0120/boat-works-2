import test from 'node:test';
import assert from 'node:assert/strict';
import {buildClassPlacement,PLACEMENT_REVISION} from '../base44/shared/v8ClassPlacement.js';
import {buildTrifectaProbability,buildScenarioHeadBaseline,validateTrifectaDistribution,TRIFECTA_PROBABILITY_REVISION,
  PROBABILITY_FEATURE_REVISION,HEAD_BASELINE_REVISION} from '../base44/shared/v8TrifectaProbability.js';
import {PLACEMENT_BASELINE_REVISION} from '../base44/shared/v8PlacementContext.js';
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
  assert.equal(placement.boats.find(row=>row.boat_number===3).grade_adjustment_basis,'NEUTRAL');
  assert.equal(placement.boats.find(row=>row.boat_number===3).order,1);
  // The comparison uses the actual courses of the attacker, not boat 1 and 2.
  assert.equal(placement.relative.attacker_course,3);
  assert.deepEqual(placement.relative.inside_courses,[1,2]);
  assert.ok(placement.relative.attacker_edge_over_inside>0);
  // A grade label alone never moves the strength: same figures, different class.
  const plain=buildClassPlacement({boats:boats().map(row=>({...row,player_class:'B2'})),stage:'PRE'});
  assert.equal(plain.boats.find(row=>row.boat_number===3).strength,placement.boats.find(row=>row.boat_number===3).strength);
  // Legacy unconditional grade profiles are not a valid context residual model.
  const profile={revision:'V8_PLACEMENT_PROFILE_1',status:'READY',available_at:'2026-11-30T00:00:00Z',
    as_of:'2026-11-30T00:00:00Z',min_samples:20,sample_size:200,national_top3_rate:50,
    grades:{A1:{sample_size:80,top3_rate:62},B1:{sample_size:120,top3_rate:38}},venues:{}};
  const learned=buildClassPlacement({boats:boats(),stage:'PRE',profile,asOf:'2026-12-01T00:00:00Z'});
  assert.equal(learned.boats.find(row=>row.boat_number===3).grade_adjustment,0);
  assert.equal(learned.boats.find(row=>row.boat_number===1).grade_adjustment,0);
  assert.equal(learned.grade_used_for_scoring,false);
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

test('course-anchored model and placement baseline use a distinct revision cohort',()=>{
  const model=buildTrifectaProbability({boats:boats(),stage:'PRE'});
  const baseline=buildScenarioHeadBaseline({boats:boats(),stage:'PRE'});
  assert.equal(model.revision,'V8_TRIFECTA_PROB_4_JOINT');
  assert.equal(model.feature_revision,PROBABILITY_FEATURE_REVISION);
  assert.ok(model.feature_revision.startsWith('V8_CONTEXT_JOINT_2|'));
  assert.equal(baseline.revision,'V8_PLACEMENT_BASELINE_2');
  assert.equal(baseline.revision,HEAD_BASELINE_REVISION);
  assert.equal(baseline.revision,PLACEMENT_BASELINE_REVISION);
  for(const item of baseline.head){
    const live=model.head.find(row=>row.boat_number===item.boat_number);
    assert.ok(Math.abs(live.probability-item.probability)<1e-12);
  }
});

test('six boats with a scratch produce the matching combination count',()=>{
  const rows=boats().map(row=>row.boat_number===6?{...row,active:false}:row);
  const model=buildTrifectaProbability({boats:rows,stage:'PRE'});
  assert.equal(model.combinations.length,60);
  assert.equal(validateTrifectaDistribution(model).ok,true);
});

test('a head-only validated flag cannot qualify a full trifecta model for EV',()=>{
  const calibration={revision:'V8_HEAD_CALIBRATION_1',model_id:'V8_TRIFECTA_HEAD',status:'VALIDATED',
    stage:'FINAL',model_revision:TRIFECTA_PROBABILITY_REVISION,parameter:{head_scale:1.2}};
  const model=buildTrifectaProbability({boats:boats(),stage:'FINAL',calibration,asOf:'2026-12-02T00:00:00Z'});
  assert.equal(model.status,'READY');assert.equal(model.probability_calibrated,false);
  assert.ok(model.calibration_rejection.length>0);
  const tickets=model.top6;
  const result=computeExpectedRecovery({tickets,probabilities:model,calibration,calibrationCheck:{ok:true},
    odds:Object.fromEntries(tickets.map(t=>[t,100])),stage:'FINAL',modelRevision:TRIFECTA_PROBABILITY_REVISION,
    now:'2026-12-02T00:00:00Z',deadline:'2026-12-02T00:10:00Z'});
  assert.equal(result.expected_recovery,null);assert.notEqual(result.status,'VALIDATED');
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
