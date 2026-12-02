import test from 'node:test';
import assert from 'node:assert/strict';
import {buildHeadAlternatives,HEAD_ALTERNATIVES_REVISION} from '../base44/shared/v8HeadAlternatives.js';
import {headAlternativesView} from '../src/components/liveV8/v8HeadAlternativesView.js';

const NOW='2026-12-02T03:00:00Z';
function fixture(){
  const race={id:'r1',race_key:'2026-12-02_13_09',deadline:'2026-12-02T12:10:00+09:00'};
  const weights=[.58,.14,.11,.08,.06,.03],combinations=[];
  for(let a=1;a<=6;a++){
    let index=0;
    for(let b=1;b<=6;b++)for(let c=1;c<=6;c++)if(new Set([a,b,c]).size===3)
      combinations.push({ticket:`${a}-${b}-${c}`,probability:weights[a-1]*(20-index++)/210});
  }
  combinations.sort((a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket));
  const probabilityModel={revision:'V8_TEST_FULL_JOINT',status:'READY',stage:'FINAL',calibration:'UNCALIBRATED',
    probability_calibrated:false,calibration_scope:null,active_boat_numbers:[1,2,3,4,5,6],
    head:weights.map((probability,index)=>({boat_number:index+1,probability})),combinations,
    conditional_evidence:weights.map((_,index)=>({boat_number:index+1,scenario_key:`${index+1}_${index?'SASHI':'ESCAPE'}`,
      method:index?'SASHI':'ESCAPE'}))};
  const selection={status:'BUY',tickets:combinations.slice(0,6).map(row=>row.ticket),
    role_evidence:[{boat_number:2,selection_reason:'保存された選抜範囲の外側'}]};
  const oddsSnapshot={id:'q1',race_id:race.id,stage:'FINAL',captured_at:'2026-12-02T02:59:00Z',
    fetched_at:'2026-12-02T02:59:01Z',available_at:'2026-12-02T02:59:02Z',created_date:'2026-12-02T02:59:02.000000',
    odds_map:Object.fromEntries(combinations.map((row,index)=>[row.ticket,10+index]))};
  return {race,stage:'FINAL',generatedAt:NOW,probabilityModel,selection,oddsSnapshot};
}
const forecast=input=>({race_id:input.race.id,race_key:input.race.race_key,deadline:input.race.deadline,
  stage:input.stage,generated_at:input.generatedAt,probability_model:input.probabilityModel,
  final_selection:input.selection,head_alternatives:buildHeadAlternatives(input)});
const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-10,`${actual} != ${expected}`);

test('all six heads retain their best two tickets even when the selected six all have head one',()=>{
  const input=fixture(),before=structuredClone(input),out=buildHeadAlternatives(input);
  assert.equal(out.revision,HEAD_ALTERNATIVES_REVISION);assert.equal(out.status,'READY');
  assert.equal(out.comparison_only,true);assert.equal(out.heads.length,6);
  assert.deepEqual(out.selected_head_numbers,[1]);assert.equal(out.heads[0].selected_count,6);
  assert.equal(out.heads[1].selection_reason,'保存された選抜範囲の外側');
  close(out.selected_weight,.29);close(out.unselected_weight,.71);close(out.unselected_head_weight,.42);
  for(const head of out.heads){
    const expected=input.probabilityModel.combinations.filter(row=>Number(row.ticket[0])===head.boat_number).slice(0,2);
    assert.deepEqual(head.tickets.map(row=>row.ticket),expected.map(row=>row.ticket));
    for(const row of head.tickets){
      assert.equal(row.global_rank,input.probabilityModel.combinations.findIndex(value=>value.ticket===row.ticket)+1);
      close(row.ratio_to_top,row.model_weight/out.top_weight);
    }
  }
  assert.equal(out.probability_calibrated,false);assert.equal(out.value_label,'未校正のモデル内比重');
  assert.equal(input.selection.status,'BUY');assert.deepEqual(input,before,'comparison never mutates the selected tickets or model');
});

test('saved quotes require one matching snapshot with known predecision clocks',()=>{
  const input=fixture(),out=buildHeadAlternatives(input);
  assert.equal(out.odds_evidence.status,'VERIFIED_SNAPSHOT');assert.equal(out.odds_evidence.snapshot_id,'q1');
  assert.equal(out.odds_evidence.quoted_tickets,120);
  assert.ok(out.heads.every(head=>head.tickets.every(row=>row.odds===input.oddsSnapshot.odds_map[row.ticket])));
  assert.equal(headAlternativesView(forecast(input)).available,true);
});

test('wrong-race, future, stale, unknown and synthetic quote snapshots do not attach prices',()=>{
  const changes=[
    row=>row.race_id='other',row=>row.stage='PRE',row=>delete row.id,
    row=>row.captured_at='2026-12-02T03:01:00Z',row=>row.fetched_at='2026-12-02T03:01:00Z',
    row=>row.available_at='2026-12-02T03:01:00Z',row=>row.created_date='2026-12-02T03:01:00Z',
    row=>row.captured_at='2026-12-02T02:54:59Z',row=>delete row.fetched_at,
    row=>row.captured_at='2026-12-02T02:59:00',row=>row.available_at='2026-02-31T02:59:02Z',
    row=>row.synthetic=true,row=>row.odds_map.__synthetic=true,
  ];
  for(const change of changes){
    const input=fixture();change(input.oddsSnapshot);const out=buildHeadAlternatives(input);
    assert.equal(out.status,'READY');assert.equal(out.odds_evidence.status,'UNAVAILABLE');
    assert.ok(out.heads.every(head=>head.tickets.every(row=>row.odds===null)));
  }
});

test('partial valid quotes do not invent prices or change probability mass',()=>{
  const input=fixture(),key=input.probabilityModel.combinations[0].ticket;
  input.oddsSnapshot.odds_map={[key]:'12.3','1-1-2':50,'2-1-3':0,'3-1-2':'not a price'};
  const out=buildHeadAlternatives(input),priced=out.heads.flatMap(head=>head.tickets).filter(row=>row.odds!=null);
  assert.equal(priced.length,1);assert.equal(priced[0].odds,12.3);close(out.unselected_head_weight,.42);
  assert.equal(out.odds_evidence.quoted_tickets,1);
});

test('invalid complete distributions, mismatched stages, duplicate selections and post-cutoff calls fail closed',()=>{
  const changes=[
    input=>input.probabilityModel.combinations.pop(),
    input=>input.probabilityModel.combinations[119]={...input.probabilityModel.combinations[0]},
    input=>input.probabilityModel.combinations[0].probability=NaN,
    input=>input.probabilityModel.head[0].probability=.9,
    input=>input.probabilityModel.stage='PRE',
    input=>input.selection.tickets.push(input.selection.tickets[0]),
    input=>input.generatedAt='2026-12-02T03:09:00Z',
    input=>input.generatedAt='2026-12-02T03:00:00',
  ];
  for(const change of changes){const input=fixture();change(input);const out=buildHeadAlternatives(input);
    assert.equal(out.status,'UNAVAILABLE');assert.deepEqual(out.heads,[]);}
});

test('ticket-specific method mixtures remain representative evidence, never an exclusive winning method',()=>{
  const input=fixture(),key=input.probabilityModel.combinations.find(row=>row.ticket[0]==='2').ticket;
  input.probabilityModel.ticket_method_evidence={[key]:{representative_scenario_key:'2_MAKURI',representative_method:'MAKURI'}};
  const out=buildHeadAlternatives(input),row=out.heads[1].tickets.find(row=>row.ticket===key);
  assert.equal(row.representative_method,'MAKURI');assert.equal(row.method_basis,'SCENARIO_METHOD_MIXTURE');
});

test('legacy forecasts have a not-recorded explanation without reconstructing a past comparison',()=>{
  const saved=forecast(fixture());delete saved.head_alternatives;
  const view=headAlternativesView(saved);assert.equal(view.available,false);assert.equal(view.status,'NOT_RECORDED');
  assert.ok(view.message.includes('保存当時'));assert.equal(saved.head_alternatives,undefined);
});

test('the display verifies saved identity, ranks, source weights and quote times',()=>{
  const changes=[
    row=>row.head_alternatives.race_id='other',row=>row.head_alternatives.stage='PRE',
    row=>row.head_alternatives.generated_at='2026-12-02T03:00:01Z',
    row=>row.head_alternatives.model_revision='other',row=>row.head_alternatives.heads[1].tickets[0].global_rank=1,
    row=>row.head_alternatives.heads[1].tickets[0].ratio_to_top=1,
    row=>row.head_alternatives.unselected_head_weight=0,
    row=>row.head_alternatives.odds_evidence.available_at='2026-12-02T03:01:00Z',
    row=>row.final_selection.tickets.pop(),row=>row.probability_model.combinations[0].probability=.99,
  ];
  for(const change of changes){const saved=forecast(fixture());change(saved);const view=headAlternativesView(saved);
    assert.equal(view.available,false);assert.equal(view.status,'INVALID');}
});

test('an unverified calibration flag never becomes a calibrated label',()=>{
  const input=fixture();input.probabilityModel.probability_calibrated=true;
  const saved=forecast(input);saved.head_alternatives.probability_calibrated=true;
  const view=headAlternativesView(saved);assert.equal(view.available,true);assert.equal(view.probability_calibrated,false);
  assert.equal(view.value_label,'未校正のモデル内比重');
});
