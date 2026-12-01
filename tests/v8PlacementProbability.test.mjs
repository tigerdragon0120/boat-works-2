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

test('placement ranks by data and keeps grade as context only',()=>{
  const placement=buildClassPlacement({boats:boats(),stage:'PRE',exhibitionComplete:false});
  assert.equal(placement.revision,PLACEMENT_REVISION);
  assert.equal(placement.grade_used_for_scoring,false);
  assert.equal(placement.boats.find(row=>row.boat_number===3).order,1);
  assert.ok(placement.relative.third_edge_over_inside>0);
  // A grade label alone never moves the strength: same figures, different class.
  const plain=buildClassPlacement({boats:boats().map(row=>({...row,player_class:'B2'})),stage:'PRE'});
  assert.equal(plain.boats.find(row=>row.boat_number===3).strength,placement.boats.find(row=>row.boat_number===3).strength);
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
  assert.equal(nationalOnly.boats.find(row=>row.boat_number===4).course_first_basis,'NATIONAL');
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

test('expected value stays unvalidated without calibration and never changes BUY',()=>{
  const model=buildTrifectaProbability({boats:boats(),stage:'PRE'});
  const tickets=model.combinations.slice(0,6).map(row=>row.ticket);
  const odds=Object.fromEntries(tickets.map(ticket=>[ticket,12.5]));
  const result=computeExpectedRecovery({tickets,probabilities:model,odds,oddsCapturedAt:'2026-12-01T10:00:00+09:00',deadline:'2026-12-01T12:00:00+09:00',calibration:null});
  assert.equal(result.status,'UNVALIDATED');
  assert.equal(result.expected_recovery,null);
  assert.equal(result.buy_changed,false);
  const validated=computeExpectedRecovery({tickets,probabilities:model,odds,oddsCapturedAt:'2026-12-01T10:00:00+09:00',deadline:'2026-12-01T12:00:00+09:00',calibration:{status:'VALIDATED'}});
  assert.equal(validated.status,'VALIDATED');
  assert.ok(validated.expected_recovery>0);
});

test('odds captured at or after the deadline are rejected',()=>{
  const model=buildTrifectaProbability({boats:boats(),stage:'PRE'});
  const tickets=model.combinations.slice(0,3).map(row=>row.ticket);
  const odds=Object.fromEntries(tickets.map(ticket=>[ticket,10]));
  const late=computeExpectedRecovery({tickets,probabilities:model,odds,oddsCapturedAt:'2026-12-01T12:05:00+09:00',deadline:'2026-12-01T12:00:00+09:00',calibration:{status:'VALIDATED'}});
  assert.equal(late.status,'UNAVAILABLE');
  assert.equal(late.reason,'ODDS_AFTER_DEADLINE');
});