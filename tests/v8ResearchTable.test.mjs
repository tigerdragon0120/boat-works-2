import test from 'node:test';
import assert from 'node:assert/strict';
import {selectResearchForecast,buildResearchRow,researchCoverage,RESEARCH_TABLE_REVISION} from '../base44/shared/v8ResearchTable.js';

const race={id:'r1',race_key:'2026-12-01_03_05',race_date:'2026-12-01',venue_code:'03',race_number:5};
const forecast=(over={})=>({id:'f1',race_id:'r1',race_key:race.race_key,stage:'FINAL',record_mode:'LIVE',
  forecast_key:'k-final',revision:'V8_FORECAST_11_COURSE_FIRST',generated_at:'2026-12-01T01:00:00.000Z',
  deadline:'2026-12-01T03:00:00.000Z',input_as_of:'2026-12-01T00:59:00.000Z',created_date:'2026-12-01T01:00:05.000Z',exhibition_complete:true,
  boats:[1,2,3,4,5,6].map(number=>({boat_number:number,registration_number:String(4000+number),player_class:number===3?'A1':'B1',
    expected_course:number,observed_course:number,score:50+number,national_win_rate:5,
    class_placement:null})),
  class_placement:{revision:'V8_CLASS_PLACEMENT_1',status:'READY',head:[{boat_number:3,strength:70}],
    boats:[{boat_number:3,course_first_rate:22,course_first_basis:'RACER_COURSE',course_sample_size:60,top2_rate:55,start_score:60,strength:70,order:1}],
    relative:{third_edge_over_inside:8},environment:null},
  probability_model:{revision:'V8_TRIFECTA_PROB_1',status:'READY',calibration:'UNCALIBRATED',probability_calibrated:false,
    head:[{boat_number:3,probability:.4}],top:{ticket:'3-1-2',probability:.06},checks:{combination_count:120,probability_sum:1,head_marginal_max_error:0},combinations:[]},
  expected_value:{status:'UNVALIDATED',expected_recovery:null},
  decision:{status:'WATCH',tickets:['3-1-2','3-2-1'],reasons:['展示待ち']},
  conditions:{weather:'晴',wind_direction:'向かい風',wind_speed:3,wave_height:2,used_for_scoring:false},
  weather_evidence:{status:'AWAITING_COMPLETE_EXHIBITION',applied:false,sample_size:0},
  missing:['EXHIBITION_INCOMPLETE_OR_CONFLICTED'],...over});
const result={result_trifecta:'3-1-2',payout:1540,finish_order:[3,1,2,4,5,6],winning_method:'まくり',
  finished_at:'2026-12-01T03:10:00.000Z',source:'BOATCAST',
  boats:[1,2,3,4,5,6].map(number=>({boat_number:number,finish_order:number===3?1:number===1?2:number===2?3:number,
    course:number,st:number===1?.12:.15,winning_method:number===3?'まくり':null,f_flag:null}))};

test('the most complete pre-deadline forecast is selected and REPLAY is never mixed in',()=>{
  const rows=[
    forecast({id:'f-pre',stage:'PRE',forecast_key:'k-pre',exhibition_complete:false}),
    forecast({id:'f-final',stage:'FINAL',forecast_key:'k-final'}),
    forecast({id:'f-replay',stage:'FINAL',forecast_key:'k-replay',record_mode:'REPLAY',exhibition_complete:true}),
  ];
  const picked=selectResearchForecast(rows,'r1');
  assert.equal(picked.id,'f-final');
  const preOnly=selectResearchForecast([rows[0]],'r1');
  assert.equal(preOnly.id,'f-pre');
  assert.equal(selectResearchForecast([forecast({generated_at:'2026-12-01T04:00:00.000Z'})],'r1'),null);
});

test('one row per race keeps boat number, course and grade apart and does not rewrite the result into the input',()=>{
  const row=buildResearchRow({race,forecast:forecast(),result,verification:{status:'VERIFIED',research_hit:true,buy_hit:null,revision:'S'}});
  assert.equal(row.revisions.research_table,RESEARCH_TABLE_REVISION);
  assert.equal(row.boats.length,6);
  const third=row.boats.find(boat=>boat.boat_number===3);
  assert.equal(third.grade,'A1');
  assert.equal(third.course_expected,3);
  assert.equal(third.course_observed,3);
  assert.equal(third.finish,1);
  assert.equal(row.result.trifecta,'3-1-2');
  assert.equal(row.result.payout,1540);
  assert.equal(row.snapshot.generated_at,forecast().generated_at);
  assert.equal(row.decision.buy_changed,false);
  assert.equal(row.probability.calibration,'UNCALIBRATED');
  assert.equal(row.placement.relative.third_edge_over_inside,8);
});

test('the research key is stable so the same forecast is never counted twice',()=>{
  const first=buildResearchRow({race,forecast:forecast()});
  const again=buildResearchRow({race,forecast:forecast()});
  assert.equal(first.research_key,again.research_key);
  const coverage=researchCoverage([{...first,built_at:'2026-12-01T05:00:00.000Z'},{...again,built_at:'2026-12-01T06:00:00.000Z'}],[race]);
  assert.equal(coverage.rows,1);
  assert.equal(coverage.expected_races,1);
});

test('a legacy forecast without the new layers derives them from its own frozen boats',()=>{
  const row=buildResearchRow({race,forecast:forecast({class_placement:undefined,probability_model:undefined})});
  assert.equal(row.placement.source,'DERIVED_FROM_FROZEN_INPUTS');
  assert.equal(row.probability.source,'DERIVED_FROM_FROZEN_INPUTS');
  assert.equal(row.probability.combination_count,120);
  assert.ok(Math.abs(row.probability.probability_sum-1)<1e-6);
  assert.equal(row.placement.grade_used_for_scoring,false);
});

test('a missing result and verification stay stated instead of becoming a miss',()=>{
  const row=buildResearchRow({race,forecast:forecast({decision:{status:'BUY',tickets:['3-1-2']}}) });
  assert.equal(row.result,null);
  assert.equal(row.verification,null);
  assert.ok(row.missing.includes('RESULT_PENDING'));
  assert.ok(row.missing.includes('VERIFICATION_PENDING'));
});

test('first BUY accounting survives a later WATCH and uses dedicated BUY amounts',()=>{
  const buy=forecast({decision:{status:'BUY',tickets:['3-1-2','3-2-1']}});
  const later=forecast({id:'late',forecast_key:'k-late',generated_at:'2026-12-01T02:00:00.000Z',created_date:'2026-12-01T02:00:05.000Z'});
  const row=buildResearchRow({race,forecast:later,result,firstBuy:{forecast:buy,verification:{id:'v-buy',status:'SETTLED',
    buy_hit:true,buy_stake:200,buy_return:1540,research_stake:800,research_return:9999}}});
  assert.equal(row.decision.status,'WATCH');assert.equal(row.first_buy.forecast_id,'f1');
  assert.equal(row.first_buy.hit,true);assert.equal(row.first_buy.stake,200);assert.equal(row.first_buy.returned,1540);
  const coverage=researchCoverage([row,{...row,stage:'PRE'}],[race]);
  assert.equal(coverage.rows,1);assert.equal(coverage.buy_accounting.races,1);
  assert.equal(coverage.buy_accounting.stake,200);assert.equal(coverage.buy_accounting.returned,1540);
});

test('result corrections with the same finished time and late saves cannot silently reuse old evidence',()=>{
  const a=buildResearchRow({race,forecast:forecast(),result});
  const b=buildResearchRow({race,forecast:forecast(),result:{...result,payout:2000}});
  assert.notEqual(a.research_version_key,b.research_version_key);
  assert.equal(selectResearchForecast([forecast({created_date:'2026-12-01T03:01:00Z'})],'r1'),null);
  assert.equal(selectResearchForecast([forecast({input_as_of:'2026-12-01T01:01:00Z'})],'r1'),null);
});

test('a confirmed trifecta and payout remain visible when boat-level details are pending',()=>{
  const summary={...result,result_trifecta:'1-4-3',payout:4670,finish_order:[],boats:[],winning_method:null};
  const row=buildResearchRow({race,forecast:forecast(),result:summary});
  assert.equal(row.result.trifecta,'1-4-3');
  assert.equal(row.result.payout,4670);
  assert.deepEqual(row.result.finish_order,[]);
  assert.equal(row.result.refund,null,'unknown refunds must not become confirmed false');
  assert.equal(row.coverage.has_result_summary,true);
  assert.equal(row.coverage.has_result,false,'incomplete details stay out of detail-dependent learning');
  assert.equal(row.result.details_complete,false);
  assert.ok(row.missing.includes('RESULT_DETAILS_PENDING'));
  assert.ok(!row.missing.includes('RESULT_PENDING'));
  const coverage=researchCoverage([row],[race]);
  assert.equal(coverage.with_result,1);
  assert.equal(coverage.with_result_details,0);
  assert.equal(coverage.rows,1);
});
