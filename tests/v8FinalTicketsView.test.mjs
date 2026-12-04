import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {finalSelectionView, finalSelectionOdds, finalSelectionDecision, finalSelectionResultView, finalSelectionStats} from '../src/components/liveV8/v8FinalTicketsView.js';
import * as study from '../src/components/liveV8/v8StudyView.js';
import {buildFinalTicketSelection} from '../base44/shared/v8FinalTickets.js';
import {buildJointCalibration,applyJointCalibration} from '../base44/shared/v8JointCalibration.js';
import {buildRaceForecast} from '../base44/shared/v8ForecastEngine.js';

const NOW = Date.parse('2026-11-26T04:07:30Z');
const race = {id: 'race-a', race_key: '2026-11-26_08_07', venue_code: '08', race_number: 7, race_date: '2026-11-26', deadline: '2026-11-26T04:11:00Z', status: 'scheduled'};
const allTickets = ['1-2-3', '1-3-2', '1-2-4', '1-4-2', '1-2-5', '1-5-2', '1-3-4', '1-4-3', '1-3-5', '1-5-3', '1-4-5', '1-5-4'];
function forecast(count=8) {
  const tickets = allTickets.slice(0,count), odds = Object.fromEntries(tickets.map((ticket,index)=>[ticket,20+index]));
  const common = {status: 'BUY', tickets: [...tickets], odds: {...odds}, odds_snapshot_id: 'odds-original', odds_captured_at: '2026-11-26T04:07:00Z', composite_odds: 2.91, price_checked: true, valid_until: '2026-11-26T04:10:00Z'};
  return {id: 'final-a', race_id: race.id, race_key: race.race_key, venue_code: race.venue_code, race_date: race.race_date,
    deadline: race.deadline, record_mode: 'LIVE', stage: 'FINAL', quality: 'CAPTURED', exhibition_complete: true,
    generated_at: '2026-11-26T04:07:08Z', created_date: '2026-11-26T04:07:09Z',
    boats: [{boat_number: 1, player_name: '保存選手'}], research_tickets: ['2-1-3', '2-1-4'], decision: {...common,tickets:[...tickets],odds:{...odds}},
    final_selection: {...common, revision: 'V8_FINAL_SELECTION_1', stage: 'FINAL', probability_calibrated: false,
      ticket_count: tickets.length, ranked_tickets: tickets.map((ticket,index)=>({rank:index+1,ticket,score:80-index,reasons:['保存した1着の根拠','保存した相手の根拠']})),
      role_evidence: [{boat_number:1,course:1,role:'INSIDE_AXIS',reasons:['保存時の根拠']}], gate_checks: []}};
}
function settlement(row, {hit=true,buy=true,status='SETTLED'}={}) {
  return {forecast_id:row.id,status,source_kind:'FORECAST',race_id:row.race_id,result_trifecta:hit?row.final_selection.tickets[1]:'6-5-4',
    final_selection_result:{revision:'V8_FINAL_SELECTION_VERIFICATION_1',source_revision:row.final_selection.revision,
      source_forecast_id:row.id,status,tickets:[...row.final_selection.tickets],ticket_count:row.final_selection.ticket_count,
      unit_stake:100,hit,hit_rank:hit?2:null,stake:row.final_selection.ticket_count*100,return:hit?2800:0,
      decision_status:row.decision.status,buy_selected:buy}};
}

function balancedForecast() {
  const row=forecast(12),tickets=[...allTickets.slice(0,8),'3-1-2','3-2-1','4-1-2','4-2-1'];
  row.revision='V8_FORECAST_7_HEAD_BALANCE';
  const odds=Object.fromEntries(tickets.map((ticket,index)=>[ticket,20+index]));
  Object.assign(row.final_selection,{policy_revision:'V8_RULE_BUY_2',policy:{head_score_window:12,min_tickets_per_head:2,max_head_boats:3},
    tickets:[...tickets],ticket_count:12,candidate_count:120,odds:{...odds},
    ranked_tickets:tickets.map((ticket,index)=>({rank:index+1,ticket,score:80-index,
      global_rank:index<8?index+1:index<10?index+13:index+21,
      selection_basis:index<8?'SCORE_RANK':'HEAD_COVERAGE',reasons:['保存した評価理由']})),
    head_allocations:[
      {boat_number:1,course:1,kind:'MAIN',ticket_count:8,first_score:63,score_gap:0,scenario_key:'1_ESCAPE',best_global_rank:1,reason:'保存した本線の根拠'},
      {boat_number:3,course:3,kind:'COUNTER',ticket_count:2,first_score:59,score_gap:4,scenario_key:'3_MAKURI',best_global_rank:21,reason:'本線との1着評価差は4点'},
      {boat_number:4,course:4,kind:'COUNTER',ticket_count:2,first_score:55,score_gap:8,scenario_key:'4_MAKURISASHI',best_global_rank:31,reason:'本線との1着評価差は8点'},
    ],role_evidence:[{boat_number:1,course:1,role:'INSIDE_AXIS',reasons:['内側の評価']},
      {boat_number:3,course:3,role:'WIN_CANDIDATE',reasons:['外側の評価']},
      {boat_number:4,course:4,role:'WIN_CANDIDATE',reasons:['外側の評価']}],
  });
  row.decision.tickets=[...tickets];row.decision.odds={...odds};
  return row;
}

function sujiForecast() {
  const row=balancedForecast(),plan=row.final_selection;
  row.revision='V8_FORECAST_8_VENUE_SUJI';plan.policy_revision='V8_RULE_BUY_3_VENUE_SUJI';
  plan.ranked_tickets=plan.ranked_tickets.map((ticket,index)=>({...ticket,score:80-index*.2,
    scenario_key:ticket.ticket.startsWith('1-')?'1_ESCAPE':ticket.ticket.startsWith('3-')?'3_MAKURISASHI':'4_SASHI',
    method:ticket.ticket.startsWith('1-')?'ESCAPE':ticket.ticket.startsWith('3-')?'MAKURISASHI':'SASHI',
    selection_basis:[8,10].includes(index)?'SUJI_COVERAGE':ticket.selection_basis}));
  Object.assign(plan.head_allocations[1],{first_score:49,score_gap:14,reason:'相手を含む買い目評価が最上位から1.6点以内の対抗'});
  plan.role_evidence=plan.role_evidence.map(role=>({...role,head_selected:true,head_qualified:true,
    head_qualification:role.boat_number===3?'SUJI_PAIR_SCORE':'HEAD_SCORE',
    head_score_gap:role.boat_number===1?0:role.boat_number===3?14:8,
    best_ticket_score_gap:role.boat_number===1?0:role.boat_number===3?1.6:2}));
  plan.suji_families=[
    {key:'1=3',inside_boat:1,counter_boat:3,forward_ticket:'1-3-2',reverse_ticket:'3-1-2',
      forward_scenario_key:'1_ESCAPE',reverse_scenario_key:'3_MAKURISASHI',reverse_method:'MAKURISASHI',
      reason:'1号艇の逃げと3号艇のまくり差しで、内艇が残る組み合わせを比較',within_head_score_window:4},
    {key:'1=4',inside_boat:1,counter_boat:4,forward_ticket:'1-4-2',reverse_ticket:'4-1-2',
      forward_scenario_key:'1_ESCAPE',reverse_scenario_key:'4_SASHI',reverse_method:'SASHI',
      reason:'1号艇の逃げと4号艇の差しで、内艇が残る組み合わせを比較',within_head_score_window:4},
  ];
  return row;
}

function jointForecast({policy='V8_RULE_BUY_7_COURSE_MIXTURE',calibrated=false}={}) {
  const row=forecast(6),revision=policy==='V8_RULE_BUY_6_JOINT_CONTEXT'?'V8_TRIFECTA_PROB_3_JOINT':'V8_TRIFECTA_PROB_4_JOINT';
  const combinations=[];
  for(let first=1;first<=6;first++)for(let second=1;second<=6;second++)for(let third=1;third<=6;third++){
    if(new Set([first,second,third]).size!==3)continue;
    combinations.push({ticket:`${first}-${second}-${third}`,probability:(first===3?80:first===2?35:first===1?10:5)+(7-second)*.1+(7-third)*.01});
  }
  const total=combinations.reduce((sum,item)=>sum+item.probability,0);
  combinations.forEach(item=>{item.probability/=total;});
  combinations.sort((a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket));
  const head=Array.from({length:6},(_,index)=>({boat_number:index+1,
    probability:combinations.filter(item=>Number(item.ticket[0])===index+1).reduce((sum,item)=>sum+item.probability,0)}));
  let model={revision,feature_revision:'JOINT_UI_FIXTURE_1',status:'READY',stage:'FINAL',
    head_temperature:7,role_temperature:10,active_boat_numbers:[1,2,3,4,5,6],
    combinations,head,base_combinations:structuredClone(combinations),base_head:structuredClone(head),
    probability_calibrated:false,calibration:'UNCALIBRATED',calibration_scope:null,score_type:'RESEARCH_CONDITIONAL_PROBABILITY'};
  if(calibrated){
    const iso=value=>new Date(value).toISOString();
    const rows=Array.from({length:120},(_,index)=>{
      const generated=Date.parse('2026-11-01T02:00:00Z')+Math.floor(index/12)*86400000+index%12*600000;
      const deadline=generated+180000,finished=deadline+180000,date=iso(generated).slice(0,10);
      const key=`${date}_01_${String(index%12+1).padStart(2,'0')}`;
      return {race_key:key,race_date:date,venue_code:'01',stage:'FINAL',record_mode:'LIVE',forecast_id:'history-'+index,
        forecast_key:key+'|FINAL',forecast_revision:'V8_FORECAST_14_COURSE_MIXTURE',built_at:iso(finished+7000),coverage:{has_result:true},
        probability:{...structuredClone(model),source:'STORED'},
        snapshot:{generated_at:iso(generated),input_as_of:iso(generated-1000),forecast_created_at:iso(generated+500),
          deadline:iso(deadline),result_finished_at:iso(finished),fetched_at:iso(finished+1000),available_at:iso(finished+1000)},
        result:{trifecta:model.combinations[0].ticket,payout:1000}};
    });
    const calibration=buildJointCalibration({rows,now:'2026-11-21T02:00:00Z',stage:'FINAL',modelRevision:revision});
    assert.equal(calibration.status,'VALIDATED',JSON.stringify(calibration.reasons));
    const applied=applyJointCalibration(model,calibration,{asOf:row.generated_at,stage:'FINAL',modelRevision:revision});
    assert.equal(applied.ok,true,JSON.stringify(applied.reasons));model=applied.model;
    row.provenance={calibration_key:calibration.calibration_key+'@'+calibration.version,calibration_status:'VALIDATED'};
  }
  row.probability_model=model;
  const selected=model.combinations.slice(0,6),tickets=selected.map(item=>item.ticket),best=model.combinations[0].probability;
  const odds=Object.fromEntries(tickets.map((ticket,index)=>[ticket,20+index]));
  Object.assign(row.final_selection,{policy_revision:policy,probability_revision:revision,probability_calibrated:calibrated,
    score_type:'JOINT_PROBABILITY_RANK_INDEX',candidate_count:120,ticket_count:6,tickets,odds,
    policy:{ranking_basis:'JOINT_TRIFECTA_PROBABILITY',forced_head_slots:false,forced_suji_slots:false,min_tickets_per_head:0},
    ranked_tickets:selected.map((item,index)=>({...item,rank:index+1,global_rank:index+1,
      score:Math.round((100+7*Math.log(item.probability/best))*1000)/1000,
      selection_basis:'SCORE_RANK',ranking_basis:'JOINT_TRIFECTA_PROBABILITY',reasons:['保存モデルの比較']})),
    // Deliberately retain obsolete score-head metadata. It must never relabel
    // the joint-model selection as an inside MAIN or reserved counter slot.
    head_allocations:[{boat_number:1,kind:'MAIN',ticket_count:6,first_score:99}],
    role_evidence:[{boat_number:1,role:'INSIDE_AXIS',reasons:[]},{boat_number:3,role:'WIN_CANDIDATE',reasons:[]}]});
  row.decision.tickets=[...tickets];row.decision.odds={...odds};
  return row;
}

for(const policy of ['V8_RULE_BUY_6_JOINT_CONTEXT','V8_RULE_BUY_7_COURSE_MIXTURE']){
  test(`${policy} verifies full-model rank while keeping uncalibrated wording and ticket-derived heads`,()=>{
    const row=jointForecast({policy}),before=structuredClone(row),view=finalSelectionView(row);
    assert.equal(view.available,true);assert.equal(view.joint_rank,true);assert.equal(view.global_top_rank,true);
    assert.equal(view.rank_label,'全120通りのモデル順位');assert.equal(view.probability_calibrated,false);
    assert.equal(view.probability_label,'未校正のモデル順位');assert.equal(view.head_balanced,false);
    assert.equal(view.coverage_count,0);assert.equal(view.suji_coverage_count,0);assert.deepEqual(view.suji_families,[]);
    assert.equal(view.head_allocation_basis,'TICKETS');assert.equal(view.head_allocation_status,'DERIVED');
    assert.deepEqual(view.head_allocations.map(head=>head.summary),['3号艇頭 6点']);
    assert.ok(view.head_allocations.every(head=>head.kind===null&&head.first_score===null&&head.reason===null));
    assert.equal(view.roles.find(role=>role.boat_number===1).label,'2・3着を中心に比較');
    assert.equal(view.roles.find(role=>role.boat_number===3).label,'選抜した買い目の1着候補');
    assert.ok(view.ranked.every(item=>item.label==='全120通りのモデル順位'&&item.selection_basis==='SCORE_RANK'));
    assert.deepEqual(row,before);
  });
  test(`${policy} accepts a genuinely applied joint calibration with matching saved evidence`,()=>{
    const row=jointForecast({policy,calibrated:true}),view=finalSelectionView(row);
    assert.equal(view.available,true);assert.equal(view.probability_calibrated,true);
    assert.equal(view.probability_label,'共同校正を確認済みのモデル順位');
    assert.equal(finalSelectionDecision(row,race,NOW).key,'BUY');
  });
}

test('joint policy metadata alone cannot authenticate an absent, incomplete or inconsistent model rank',()=>{
  const changes=[row=>{delete row.probability_model;},row=>{row.probability_model.combinations.pop();},
    row=>{row.probability_model.combinations[0].ticket=row.probability_model.combinations[1].ticket;},
    row=>{row.probability_model.head[0].probability+=.01;},row=>{row.probability_model.stage='PRE';},
    row=>{row.final_selection.probability_revision='V8_TRIFECTA_PROB_999_FAKE';},
    row=>{row.final_selection.ranked_tickets[0].probability+=.001;},row=>{row.final_selection.ranked_tickets[0].score-=1;},
    row=>{row.final_selection.ranked_tickets[0].global_rank=20;},row=>{row.final_selection.candidate_count=119;},
    row=>{row.final_selection.ranked_tickets[0].selection_basis='HEAD_COVERAGE';},
    row=>{row.final_selection.policy.forced_head_slots=true;},row=>{row.final_selection.probability_calibrated=true;}];
  for(const change of changes){const row=jointForecast();change(row);assert.equal(finalSelectionView(row).kind,'INVALID',String(change));}
});
test('calibration flags, mismatched identities and an untransformed raw model are never accepted as calibrated',()=>{
  const valid=jointForecast({calibrated:true});
  const changes=[row=>{delete row.probability_model.calibration_model;},row=>{row.probability_model.calibration_scope='HEAD';},
    row=>{row.probability_model.calibration_check.ok=false;},row=>{row.probability_model.calibration_check.reasons=['FAILED'];},
    row=>{row.probability_model.calibration_model.stage='PRE';},row=>{row.probability_model.calibration_model.feature_revision='OTHER';},
    row=>{row.probability_model.calibration_model.parameter.head_scale=.8;},row=>{row.provenance.calibration_key+='wrong';},
    row=>{row.probability_model.calibration_model.available_at='2026-11-27T00:00:00Z';},
    row=>{row.probability_model.base_combinations[0].probability+=.001;row.probability_model.base_combinations[1].probability-=.001;},
    row=>{row.probability_model.base_combinations=structuredClone(row.probability_model.combinations);row.probability_model.base_head=structuredClone(row.probability_model.head);}];
  for(const change of changes){const row=structuredClone(valid);change(row);assert.equal(finalSelectionView(row).kind,'INVALID',String(change));}
});
test('projected joint forecasts still verify saved money and first-BUY results without authenticating probabilities',()=>{
  const full=jointForecast({calibrated:true}),receipt=settlement(full),row=structuredClone(full);
  delete row.probability_model;delete row.provenance;
  row.final_selection.ranked_tickets=row.final_selection.ranked_tickets.map(({rank,ticket,score})=>({rank,ticket,score}));
  assert.equal(finalSelectionView(row).kind,'INVALID');
  assert.equal(finalSelectionResultView(row,receipt).status,'SETTLED');
  assert.deepEqual(finalSelectionStats([row],new Map([[row.id,receipt]])),
    {saved:1,pending:0,excluded:0,invalid:0,legacy:0,unselected:0,n:1,hits:1,stake:600,returns:2800});
  assert.equal(finalSelectionStats([row],new Map([[row.id,receipt]]),{buyOnly:true}).n,1);
  for(const change of [value=>{value.final_selection_result.source_forecast_id='other';},
    value=>{value.final_selection_result.tickets.reverse();},value=>{value.final_selection_result.unit_stake=200;},
    value=>{value.final_selection_result.stake=700;}]){
    const invalid=structuredClone(receipt);change(invalid);assert.equal(finalSelectionResultView(row,invalid).status,'INVALID');
  }
});

test('the actual V14 engine output passes the strict model-ranking UI boundary',()=>{
  const source=Array.from({length:6},(_,index)=>({id:'entry-'+index,race_id:race.id,race_key:race.race_key,
    race_date:race.race_date,boat_number:index+1,registration_number:String(4501+index),player_name:'試験選手'+index,
    player_class:index===2?'A1':'B1',national_win_rate:6-index*.1,national_2rate:40-index,
    local_win_rate:6,avg_st:.14+index*.01,motor_f2_rate:40,section_finishes:'2-3-2',
    updated_date:'2026-11-26T02:00:00Z'}));
  const observedRace={...race,updated_date:'2026-11-26T02:00:00Z'};
  const before=buildRaceForecast({race:observedRace,entries:source,stage:'PRE',now:'2026-11-26T03:00:00Z'});
  assert.equal(before.ok,true,before.reason);
  const baseline={...before.record,id:'pre-for-ui',created_date:'2026-11-26T03:00:00.100Z'};
  const entries=source.map((row,index)=>({...row,exhibition_course:index+1,exhibition_st:.12+index*.01,
    exhibition_time:6.7+index*.01,updated_date:'2026-11-26T04:05:00Z'}));
  const output=buildRaceForecast({race:observedRace,entries,baseline,stage:'FINAL',now:'2026-11-26T04:07:08Z'});
  assert.equal(output.ok,true,output.reason);
  const view=finalSelectionView(output.record);
  assert.equal(view.available,true,JSON.stringify({selection:output.record.final_selection,model:output.record.probability_model}));
  assert.equal(view.rank_label,'全120通りのモデル順位');assert.equal(view.probability_calibrated,false);
  assert.deepEqual(view.tickets,output.record.probability_model.combinations.slice(0,view.count).map(row=>row.ticket));
});

test('the saved 6–12 ticket order, role and reasons survive without research-ticket fallback or mutation',()=>{
  for(const count of [6,8,12]) {
    const row=forecast(count),before=structuredClone(row),view=finalSelectionView(row);
    assert.equal(view.available,true);assert.equal(view.count,count);
    assert.deepEqual(view.tickets,row.final_selection.tickets);
    assert.equal(view.ranked[0].reason,'保存した1着の根拠。保存した相手の根拠');
    assert.equal(view.roles[0].player_name,'保存選手');assert.equal(view.roles[0].label,'1着の軸');
    assert.deepEqual(row,before);
  }
  const old=forecast();delete old.final_selection;
  assert.equal(finalSelectionView(old).kind,'LEGACY');assert.deepEqual(finalSelectionView(old).tickets,[]);
});

test('policy2 shows all three saved heads with counts checked against the actual tickets and keeps original scores/odds',()=>{
  const row=balancedForecast(),before=structuredClone(row),view=finalSelectionView(row);
  assert.equal(view.available,true);assert.equal(view.head_balanced,true);assert.equal(view.rank_label,'選抜内の評価順');
  assert.equal(view.empirical_rank,false);assert.equal(view.global_top_rank,false);
  assert.equal(view.head_allocation_basis,'SAVED');assert.equal(view.head_allocation_status,'VALID');
  assert.deepEqual(view.head_allocations.map(item=>item.summary),['本線 1号艇頭 8点','対抗 3号艇頭 2点','対抗 4号艇頭 2点']);
  assert.equal(view.head_allocations.reduce((sum,item)=>sum+item.ticket_count,0),12);
  assert.deepEqual(view.ranked.map(item=>item.score),row.final_selection.ranked_tickets.map(item=>item.score));
  assert.deepEqual(view.ranked.map(item=>item.global_rank),[1,2,3,4,5,6,7,8,21,22,31,32]);
  assert.equal(view.coverage_count,4);assert.equal(view.roles[0].label,'本線の1着候補');assert.equal(view.roles[1].label,'対抗の1着候補');
  assert.ok(view.ranked.every(item=>item.label==='選抜内の評価順'));
  assert.equal(finalSelectionOdds(row,race,NOW).quotes['3-1-2'],28);assert.equal(finalSelectionOdds(row,race,NOW).composite,2.91);
  assert.equal(finalSelectionDecision(row,race,NOW).key,'BUY');assert.equal(finalSelectionResultView(row,settlement(row)).status,'SETTLED');
  assert.deepEqual(row,before);
});

test('policy3 displays only saved reciprocal suji pairs and preserves ranks, odds and result cohorts',()=>{
  const row=sujiForecast(),before=structuredClone(row),view=finalSelectionView(row);
  assert.equal(view.available,true);assert.equal(view.head_balanced,true);assert.equal(view.suji_policy,true);
  assert.equal(view.head_allocation_status,'VALID');assert.equal(view.suji_status,'VALID');
  assert.deepEqual(view.suji_families.map(family=>[family.label,family.tickets_label]),[['1⇄3','1-3-2・3-1-2'],['1⇄4','1-4-2・4-1-2']]);
  assert.equal(view.coverage_count,4);assert.equal(view.head_coverage_count,2);assert.equal(view.suji_coverage_count,2);
  assert.equal(view.roles.find(role=>role.boat_number===3).head_qualification,'SUJI_PAIR_SCORE');
  assert.equal(view.roles.find(role=>role.boat_number===3).best_ticket_score_gap,1.6);
  assert.equal(view.roles.find(role=>role.boat_number===3).label,'対抗の1着候補');
  assert.deepEqual(view.ranked.map(ticket=>[ticket.rank,ticket.ticket,ticket.score,ticket.global_rank]),
    row.final_selection.ranked_tickets.map(ticket=>[ticket.rank,ticket.ticket,ticket.score,ticket.global_rank]));
  assert.equal(finalSelectionOdds(row,race,NOW).composite,2.91);
  assert.equal(finalSelectionDecision(row,race,NOW).key,'BUY');
  assert.equal(finalSelectionResultView(row,settlement(row)).status,'SETTLED');
  assert.deepEqual(row,before);
});

test('false, one-sided, mismatched or conflicting suji metadata cannot hide saved tickets or create a pair',()=>{
  const changes=[
    row=>{row.final_selection.suji_families[0].forward_ticket='1-3-6';},
    row=>{row.final_selection.suji_families[0].reverse_ticket='1-3-2';},
    row=>{row.final_selection.suji_families[0].reverse_ticket='3-2-1';},
    row=>{row.final_selection.suji_families[0].key='1=4';},
    row=>{row.final_selection.suji_families[0].inside_boat=2;},
    row=>{row.final_selection.suji_families[0].counter_boat=4;},
    row=>{row.final_selection.suji_families[0].reverse_method='MAKURI';},
    row=>{row.final_selection.suji_families[0].forward_scenario_key='3_ESCAPE';},
    row=>{row.final_selection.suji_families[0].reverse_scenario_key='3_SASHI';},
    row=>{row.final_selection.ranked_tickets.find(ticket=>ticket.ticket==='3-1-2').method='MAKURI';},
    row=>{row.final_selection.ranked_tickets.find(ticket=>ticket.ticket==='3-1-2').scenario_key='3_MAKURI';},
    row=>{row.final_selection.suji_families[0].within_head_score_window=5;},
    row=>{row.final_selection.suji_families[0].reason=null;},
    row=>{row.final_selection.suji_families.push({...row.final_selection.suji_families[0]});},
  ];
  for(const change of changes){
    const row=sujiForecast();change(row);const before=structuredClone(row),view=finalSelectionView(row);
    assert.equal(view.available,true);assert.equal(view.suji_status,'PARTIAL');
    assert.deepEqual(view.suji_families.map(family=>family.key),['1=4']);
    assert.deepEqual(view.tickets,row.final_selection.tickets);
    assert.equal(finalSelectionDecision(row,race,NOW).key,'BUY');
    assert.equal(finalSelectionResultView(row,settlement(row)).status,'SETTLED');
    assert.deepEqual(row,before);
  }
  for(const value of [{},[null],['1=3']]){
    const row=sujiForecast();row.final_selection.suji_families=value;
    assert.equal(finalSelectionView(row).available,true);assert.equal(finalSelectionView(row).suji_status,'INVALID');
    assert.deepEqual(finalSelectionView(row).suji_families,[]);
  }
});

test('reciprocal annotations do not invent an inside MAIN or unsupported qualification',()=>{
  const row=sujiForecast(),[inside,main,counter]=row.final_selection.head_allocations;
  Object.assign(inside,{kind:'COUNTER',first_score:62,score_gap:2});
  Object.assign(main,{kind:'MAIN',first_score:64,score_gap:0});
  Object.assign(counter,{first_score:60,score_gap:4});
  const view=finalSelectionView(row);
  assert.equal(view.head_allocation_status,'VALID');assert.equal(view.head_allocations[0].boat_number,3);
  assert.equal(view.roles.find(role=>role.boat_number===3).label,'本線の1着候補');
  assert.equal(view.suji_families[0].label,'1⇄3');
  row.final_selection.role_evidence[1].best_ticket_score_gap=7;
  const invalid=finalSelectionView(row).roles.find(role=>role.boat_number===3);
  assert.equal(invalid.head_qualification,null);assert.equal(invalid.qualification_label,null);
  assert.equal(finalSelectionView(row).available,true);
});

test('old and unknown policies keep their saved selections without adopting new suji annotations',()=>{
  for(const policy of ['V8_RULE_BUY_2','V8_RULE_BUY_FUTURE']){
    const row=sujiForecast();row.final_selection.policy_revision=policy;
    row.final_selection.ranked_tickets.forEach(ticket=>{ticket.label='選抜内の評価順';});
    const before=structuredClone(row),view=finalSelectionView(row);
    assert.equal(view.available,true);assert.equal(view.suji_policy,false);
    assert.deepEqual(view.suji_families,[]);assert.equal(view.suji_status,'UNSUPPORTED_POLICY');
    assert.deepEqual(view.tickets,row.final_selection.tickets);
    assert.equal(finalSelectionDecision(row,race,NOW).key,'BUY');
    if(policy==='V8_RULE_BUY_FUTURE'){
      assert.equal(view.head_balanced,false);assert.equal(view.head_allocation_basis,'TICKETS');
      assert.ok(view.head_allocations.every(head=>head.kind===null));
      assert.ok(view.ranked.every(ticket=>ticket.selection_basis===null));
      assert.ok(view.ranked.every(ticket=>ticket.label===null));
    }else assert.equal(view.head_balanced,true);
    assert.deepEqual(row,before);
  }
});

test('the saved MAIN may be an outside boat; the UI does not promote boat one or reinterpret points as probabilities',()=>{
  const row=balancedForecast(),[inside,main,counter]=row.final_selection.head_allocations;
  Object.assign(inside,{kind:'COUNTER',first_score:62,score_gap:2});
  Object.assign(main,{kind:'MAIN',first_score:64,score_gap:0});
  Object.assign(counter,{first_score:60,score_gap:4});
  const view=finalSelectionView(row);
  assert.equal(view.head_allocation_status,'VALID');assert.equal(view.head_allocations[0].boat_number,3);
  assert.equal(view.head_allocations[0].summary,'本線 3号艇頭 2点');assert.equal(view.roles[0].label,'対抗の1着候補');
  assert.equal(view.roles[1].label,'本線の1着候補');assert.equal(view.head_allocations[0].first_score,64);
  assert.equal(view.head_allocations[0].score_gap,0);assert.equal(view.plan.probability_calibrated,false);
  assert.ok(view.head_allocations.every(item=>!item.summary.includes('%')));
});

test('inconsistent head metadata falls back to ticket-derived counts without invented MAIN, course, score or reason',()=>{
  const changes=[row=>{row.final_selection.head_allocations[0].ticket_count=9;},row=>{row.final_selection.head_allocations.pop();},
    row=>{row.final_selection.head_allocations[1].boat_number=1;},row=>{row.final_selection.head_allocations[1].kind='MAIN';},
    row=>{row.final_selection.head_allocations[1].kind='DARK_HORSE';},row=>{row.final_selection.head_allocations[0].course=null;},
    row=>{row.final_selection.head_allocations[0].first_score=null;},row=>{row.final_selection.head_allocations[1].score_gap=-1;},
    row=>{row.final_selection.head_allocations[1].score_gap=8;},row=>{row.final_selection.head_allocations[1].scenario_key='1_ESCAPE';},
    row=>{row.final_selection.head_allocations[1].best_global_rank=1;},row=>{row.final_selection.head_allocations[1].reason=null;},
    row=>{row.final_selection.head_allocations={};},row=>{row.final_selection.head_allocations=[null];}];
  for(const change of changes){
    const row=balancedForecast();change(row);const before=structuredClone(row),view=finalSelectionView(row);
    assert.equal(view.available,true);assert.equal(view.head_allocation_status,'INVALID');assert.equal(view.head_allocation_basis,'TICKETS');
    assert.deepEqual(view.head_allocations.map(item=>item.summary),['1号艇頭 8点','3号艇頭 2点','4号艇頭 2点']);
    assert.ok(view.head_allocations.every(item=>item.kind===null&&item.reason===null&&item.course===null&&item.first_score===null));
    assert.equal(view.roles[0].label,'内側の1着候補');assert.equal(finalSelectionDecision(row,race,NOW).key,'BUY');
    assert.deepEqual(row,before);
  }
});

test('old plans retain their rank labels, saved decisions and settlements while missing optional metadata has a neutral fallback',()=>{
  const old=forecast(),before=structuredClone(old),view=finalSelectionView(old);
  assert.equal(view.head_balanced,false);assert.equal(view.rank_label,'推定順位');assert.equal(view.head_allocation_status,'MISSING');
  assert.deepEqual(view.head_allocations.map(item=>item.summary),['1号艇頭 8点']);assert.equal(view.head_allocations[0].kind,null);
  assert.equal(view.coverage_count,null);assert.equal(view.roles[0].label,'1着の軸');
  assert.equal(finalSelectionDecision(old,race,NOW).key,'BUY');assert.equal(finalSelectionResultView(old,settlement(old)).status,'SETTLED');
  assert.deepEqual(old,before);
  const current=balancedForecast();delete current.final_selection.head_allocations;
  const currentView=finalSelectionView(current);assert.equal(currentView.head_allocation_status,'MISSING');
  assert.equal(currentView.head_allocations.length,3);assert.equal(currentView.rank_label,'選抜内の評価順');
});

test('optional ranking metadata cannot invent coverage or reuse an invalid global rank',()=>{
  const row=balancedForecast();row.final_selection.ranked_tickets[8].selection_basis='UNKNOWN';
  assert.equal(finalSelectionView(row).coverage_count,null);
  row.final_selection.ranked_tickets[8].global_rank=1;
  const view=finalSelectionView(row);assert.equal(view.available,true);
  assert.ok(view.ranked.every(item=>item.global_rank===null));assert.equal(view.head_allocation_status,'INVALID');
  assert.deepEqual(view.tickets,row.final_selection.tickets);
});

test('legacy scenario output renders all saved head allocations without rewriting its source scores',()=>{
  const boats=[75,35,80,70,25,20].map((score,index)=>({boat_number:index+1,score,base_score:score,
    active:true,expected_course:index+1,observed_course:index+1}));
  const scenarios=boats.map((row,index)=>({key:`${row.boat_number}_${index===0?'ESCAPE':'MAKURI'}`,
    leader:row.boat_number,method:index===0?'ESCAPE':'MAKURI',score:[80,30,78,74,25,20][index],beneficiaries:[]}));
  const selection=buildFinalTicketSelection({boats,scenarios,venueEvidence:{status:'UNAVAILABLE'},stage:'FINAL',exhibitionComplete:true});
  // The builder now stamps the current policy. This fixture exercises the
  // historical head-coverage output, before joint probability ranking existed.
  selection.policy_revision='V8_RULE_BUY_2';
  const row={...forecast(),boats,final_selection:selection},before=structuredClone(row),view=finalSelectionView(row);
  assert.equal(view.available,true);assert.equal(view.head_allocation_status,'VALID');assert.equal(view.head_allocations.length,3);
  assert.equal(view.coverage_count,selection.ranked_tickets.filter(ticket=>['HEAD_COVERAGE','SUJI_COVERAGE'].includes(ticket.selection_basis)).length);
  for(const allocation of view.head_allocations){
    assert.equal(allocation.ticket_count,selection.tickets.filter(ticket=>ticket.startsWith(`${allocation.boat_number}-`)).length);
    assert.ok(allocation.ticket_count>=2);
  }
  assert.deepEqual(view.ranked.map(ticket=>[ticket.ticket,ticket.score,ticket.global_rank]),
    selection.ranked_tickets.map(ticket=>[ticket.ticket,ticket.score,ticket.global_rank]));
  assert.deepEqual(row,before);
});

test('policy4 legacy scenario pairs survive the UI boundary while the head-score MAIN stays unchanged',()=>{
  const boats=[75,35,80,70,25,20].map((score,index)=>({boat_number:index+1,score,base_score:score,
    active:true,expected_course:index+1,observed_course:index+1}));
  const scenarios=boats.flatMap((boat,index)=>(index===0?['ESCAPE']:index===2?['MAKURI','MAKURISASHI']
    :index===3?['MAKURI','SASHI']:['MAKURI']).map(method=>({key:boat.boat_number+'_'+method,
      leader:boat.boat_number,method,score:[80,30,78,74,25,20][index],beneficiaries:[]})));
  const selection=buildFinalTicketSelection({boats,scenarios,venueEvidence:{status:'UNAVAILABLE'},stage:'FINAL',exhibitionComplete:true});
  // These scenarios intentionally omit empirical evidence. Preserve the saved
  // policy4 presentation; policy5 never creates reserved suji-family slots.
  selection.policy_revision='V8_RULE_BUY_4_VENUE_WEATHER';
  const before=structuredClone(selection),view=finalSelectionView({stage:'FINAL',boats,final_selection:selection});
  assert.equal(view.available,true);assert.equal(view.suji_status,'VALID');
  assert.deepEqual(view.suji_families.map(family=>family.label),['1⇄3','1⇄4']);
  assert.equal(view.head_allocations[0].boat_number,1);
  assert.ok(view.ranked[0].ticket.startsWith('3-'));
  for(const family of view.suji_families){
    assert.ok(view.tickets.includes(family.forward_ticket)&&view.tickets.includes(family.reverse_ticket));
  }
  assert.deepEqual(selection,before);
});

test('empirical policy5 preserves globally ranked tickets through the UI without head or suji coverage annotations',()=>{
  const boats=[75,35,80,70,25,20].map((score,index)=>({boat_number:index+1,score,base_score:score,
    active:true,expected_course:index+1,observed_course:index+1}));
  const scenarios=boats.flatMap((boat,index)=>(index===0?['ESCAPE']:index===1?['SASHI','MAKURI']:['SASHI','MAKURI','MAKURISASHI'])
    .map(method=>({key:boat.boat_number+'_'+method,leader:boat.boat_number,method,
      score:[80,30,78,74,25,20][index],beneficiaries:[],empirical_evidence:{revision:'V8_EMPIRICAL_SCENARIOS_1'}})));
  const selection=buildFinalTicketSelection({boats,scenarios,venueEvidence:{status:'UNAVAILABLE'},stage:'FINAL',exhibitionComplete:true});
  selection.policy_revision='V8_RULE_BUY_5_EMPIRICAL';
  // Preserve a six-ticket historical receipt independently of today's budget.
  selection.tickets=selection.tickets.slice(0,6);selection.ranked_tickets=selection.ranked_tickets.slice(0,6);selection.ticket_count=6;
  selection.head_allocations=selection.head_allocations.map(row=>({...row,ticket_count:selection.tickets.filter(ticket=>Number(ticket[0])===row.boat_number).length}));
  const before=structuredClone(selection),view=finalSelectionView({stage:'FINAL',boats,final_selection:selection});
  assert.equal(view.available,true);assert.equal(selection.policy_revision,'V8_RULE_BUY_5_EMPIRICAL');
  assert.equal(view.empirical_rank,true);assert.equal(view.global_top_rank,true);
  assert.equal(view.rank_label,'全120通りの評価順');
  assert.ok(view.ranked.every(row=>row.label==='全120通りの評価順'));
  assert.deepEqual(view.head_allocations.map(row=>row.summary),['1号艇頭 2点','3号艇頭 2点','4号艇頭 2点']);
  assert.ok(view.roles.filter(row=>view.head_allocations.some(head=>head.boat_number===row.boat_number))
    .every(row=>row.label==='選抜した買い目の1着候補'));
  assert.deepEqual(view.tickets,['1-3-4','1-4-3','3-1-4','4-3-1','3-4-1','4-1-3']);
  assert.deepEqual(view.ranked.map(row=>row.global_rank),[1,2,3,4,5,6]);
  assert.equal(view.ranked[0].score,78.404); // .58*80 + .42*(.62*80 + .38*70)
  assert.ok(view.ranked.every(row=>row.selection_basis==='SCORE_RANK'));
  assert.equal(view.coverage_count,0);assert.equal(view.suji_policy,false);assert.deepEqual(view.suji_families,[]);
  assert.equal(selection.policy.forced_head_slots,false);assert.equal(selection.policy.forced_suji_slots,false);
  assert.deepEqual(selection,before);
  // The policy revision is insufficient evidence of a full-ranking prefix.
  // Preserve saved tickets, but never call incomplete or non-prefix ranks the
  // first N of all 120 combinations.
  for(const change of [
    plan=>{delete plan.candidate_count;},
    plan=>{plan.ranked_tickets.at(-1).global_rank=20;},
    plan=>{delete plan.ranked_tickets[0].global_rank;},
    plan=>{plan.ranked_tickets[0].selection_basis='HEAD_COVERAGE';},
  ]){
    const incomplete=structuredClone(selection);change(incomplete);
    const saved=structuredClone(incomplete),fallback=finalSelectionView({stage:'FINAL',boats,final_selection:incomplete});
    assert.equal(fallback.available,true);assert.equal(fallback.empirical_rank,true);
    assert.equal(fallback.global_top_rank,false);assert.equal(fallback.rank_label,'保存した評価順');
    assert.ok(fallback.ranked.every(row=>row.label==='保存した評価順'));
    assert.deepEqual(fallback.tickets,selection.tickets);
    assert.deepEqual(incomplete,saved);
  }
});

test('invalid counts, duplicate combinations, missing or inconsistent ranks never become a final plan',()=>{
  const changes=[row=>{row.final_selection.tickets.pop();}, row=>{row.final_selection.ticket_count=13;},
    row=>{row.final_selection.tickets[1]=row.final_selection.tickets[0];},row=>{row.final_selection.tickets[0]='1-1-2';},
    row=>{row.final_selection.ranked_tickets[0].rank=2;},row=>{row.final_selection.ranked_tickets[0].ticket='6-5-4';},
    row=>{row.final_selection.ranked_tickets[0].score=null;},row=>{row.final_selection.ranked_tickets[0]=null;},row=>{row.final_selection.probability_calibrated=true;},
    row=>{row.final_selection.stage='PRE';},row=>{row.final_selection.status='READY';}];
  for(const change of changes){const row=forecast();change(row);assert.equal(finalSelectionView(row).kind,'INVALID');}
  assert.equal(finalSelectionView(forecast(5)).kind,'INVALID');
  const waiting=forecast();Object.assign(waiting.final_selection,{status:'WAIT',tickets:[],ticket_count:0,ranked_tickets:[]});
  assert.equal(finalSelectionView(waiting).kind,'WAIT');
  waiting.final_selection.status='REPLAY';waiting.record_mode='REPLAY';
  assert.equal(finalSelectionView(waiting).kind,'REPLAY');
  assert.equal(finalSelectionResultView(waiting).status,'NOT_RECORDED');
});

test('final quote display uses only the saved snapshot and composite, including historical display',()=>{
  const row=forecast(),before=structuredClone(row);
  row.final_selection.composite_odds=2.123;
  row.display_odds={odds_map:{'1-2-3':999},captured_at:'2026-11-26T04:07:29Z'};
  const view=finalSelectionOdds(row,race,NOW);
  assert.equal(view.saved,true);assert.equal(view.quotes['1-2-3'],20);
  assert.equal(view.composite,2.123);assert.equal(view.snapshotId,'odds-original');
  assert.equal(view.capturedAt,before.final_selection.odds_captured_at);
  const later=finalSelectionOdds(row,{...race,status:'finished'},Date.parse('2026-11-26T04:15:00Z'));
  assert.equal(later.historical,true);assert.equal(later.composite,2.123);assert.equal(later.stale,true);
  assert.deepEqual(row.final_selection.ranked_tickets,before.final_selection.ranked_tickets);
});

test('missing quotes stay missing and mismatched/future/blocked quote snapshots are unavailable',()=>{
  const row=forecast();row.final_selection.odds['1-2-3']=null;
  const partial=finalSelectionOdds(row,race,NOW);
  assert.equal(partial.status,'PARTIAL');assert.equal(partial.available,7);assert.equal(partial.composite,null);
  assert.equal(partial.quotes['1-2-3'],undefined);
  for(const change of [r=>r.race_id='other',r=>r.race_key='other',r=>r.final_selection.odds_captured_at='2026-11-26T04:07:31Z']){
    const bad=forecast();change(bad);assert.equal(finalSelectionOdds(bad,race,NOW).status,'INVALID');
  }
  assert.equal(finalSelectionOdds(forecast(),race,NOW,true).status,'UNAVAILABLE');
});

test('BUY means the same saved tickets and odds are current, with the 60-second cutoff retained',()=>{
  assert.equal(finalSelectionDecision(forecast(),race,NOW).key,'BUY');
  for(const change of [r=>r.decision.tickets.reverse(),r=>r.decision.odds_snapshot_id='other',r=>r.decision.price_checked=false,
    r=>r.final_selection.price_checked=false,r=>r.final_selection.valid_until='2026-11-26T04:07:30Z',
    r=>r.decision.valid_until='2026-11-26T04:07:30Z',r=>r.final_selection.odds['1-2-3']=null,
    r=>r.created_date=null,r=>r.created_date='2026-11-26T04:07:07Z',r=>r.generated_at='2026-11-26T04:07:31Z',
    r=>r.record_mode='UNKNOWN',r=>r.final_selection.composite_odds=1]){
    const row=forecast();change(row);assert.equal(finalSelectionDecision(row,race,NOW).key,'STALE');
  }
  const stale=forecast();stale.final_selection.odds_captured_at=stale.decision.odds_captured_at='2026-11-26T04:02:30Z';
  assert.equal(finalSelectionDecision(stale,race,NOW).key,'STALE');
  assert.equal(finalSelectionDecision(forecast(),race,Date.parse('2026-11-26T04:09:59Z')).key,'BUY');
  assert.equal(finalSelectionDecision(forecast(),race,Date.parse('2026-11-26T04:10:00Z')).key,'CLOSED');
  for(const current of [{...race,id:'other'},{...race,deadline:null},{...race,deadline:'2026-11-26T04:12:00Z'}])assert.equal(finalSelectionDecision(forecast(),current,NOW).key,'WAIT');
});

test('PRE, replay, partial inputs, server hold, cancelled and blocked views cannot show an active BUY',()=>{
  const pre=forecast();pre.stage=pre.final_selection.stage='PRE';
  assert.equal(finalSelectionDecision(pre,race,NOW).key,'PRE');
  assert.equal(finalSelectionDecision({...forecast(),record_mode:'REPLAY'},race,NOW).key,'REPLAY');
  assert.equal(finalSelectionDecision({...forecast(),exhibition_complete:false},race,NOW).key,'WAIT');
  assert.equal(finalSelectionDecision({...forecast(),quality:'PARTIAL'},race,NOW).key,'WAIT');
  assert.equal(finalSelectionDecision({...forecast(),effective_status:'WAIT'},race,NOW).key,'STALE');
  assert.equal(finalSelectionDecision(forecast(),{...race,status:'cancelled'},NOW).key,'CANCELLED');
  assert.equal(finalSelectionDecision(forecast(),race,NOW,{blocked:true}).key,'WAIT');
});

test('settlement must reference the saved forecast and exact ticket order; missing, refunded and legacy remain separate',()=>{
  const row=forecast(12),outcome=settlement(row),view=finalSelectionResultView(row,outcome);
  assert.equal(view.status,'SETTLED');assert.equal(view.count,12);assert.equal(view.result.stake,1200);assert.equal(view.result.hit_rank,2);
  assert.equal(finalSelectionResultView(row).status,'PENDING');
  assert.equal(finalSelectionResultView(row,settlement(row,{status:'EXCLUDED_REFUND'})).status,'EXCLUDED_REFUND');
  assert.equal(finalSelectionResultView(row,settlement(row,{status:'RESULT_PENDING'})).status,'PENDING');
  for(const change of [r=>r.forecast_id='other',r=>r.final_selection_result.source_forecast_id='other',
    r=>r.final_selection_result.tickets.reverse(),r=>r.final_selection_result.ticket_count=8,
    r=>r.final_selection_result.stake=800,r=>r.final_selection_result.hit_rank=13,r=>r.final_selection_result.unit_stake=50]){
    const bad=settlement(row);change(bad);assert.equal(finalSelectionResultView(row,bad).status,'INVALID');
  }
  const old={...row,final_selection:undefined};assert.equal(finalSelectionResultView(old,outcome).status,'NOT_RECORDED');
});

test('candidate and first-BUY totals use different saved cohorts without treating old records or refunds as losses',()=>{
  const first=forecast(6),latest=forecast(12);latest.id='latest';latest.decision.status=latest.final_selection.status='WATCH';
  const pending=forecast();pending.id='pending';
  const refund=forecast();refund.id='refunded';
  const old=forecast();old.id='old';delete old.final_selection;
  const waiting=forecast();waiting.id='waiting';Object.assign(waiting.final_selection,{status:'WAIT',tickets:[],ticket_count:0,ranked_tickets:[]});
  const replay={...forecast(),id:'replay',record_mode:'REPLAY'};
  const settlements=new Map([[first.id,settlement(first)],[latest.id,settlement(latest,{hit:false,buy:false})],[refund.id,settlement(refund,{status:'EXCLUDED_REFUND'})]]);
  const candidates=finalSelectionStats([latest,pending,refund,old,waiting,replay,latest],settlements);
  assert.deepEqual({n:candidates.n,hits:candidates.hits,stake:candidates.stake,returns:candidates.returns},{n:1,hits:0,stake:1200,returns:0});
  assert.equal(candidates.saved,3);assert.equal(candidates.pending,1);assert.equal(candidates.excluded,1);assert.equal(candidates.legacy,1);assert.equal(candidates.unselected,1);
  const selected=finalSelectionStats([first,replay,latest],settlements,{buyOnly:true});
  assert.equal(selected.n,1);assert.equal(selected.hits,1);assert.equal(selected.stake,600);assert.equal(selected.returns,2800);
});

test('the Verification integration uses server first-BUY rows, not latest WATCH or research results',()=>{
  const source=readFileSync(new URL('../src/components/liveV8/V8Verification.jsx',import.meta.url),'utf8');
  const body=source.split('const summary=useMemo(()=>{')[1].split('},[data,venue]);')[0];
  const clientSource=readFileSync(new URL('../src/components/liveV8/v8Client.js',import.meta.url),'utf8');
  const client=new Function('isReplay',clientSource.replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'')+'\nreturn {latestRows,timeMs};')(study.isReplay);
  const helpers={...study,...client,finalSelectionStats,stats:study.studyStats,settlementIndex:()=>new Map()};
  const summarize=new Function('data','venue',...Object.keys(helpers),body);
  const first=forecast(6),latest=forecast(12);latest.id='latest';latest.generated_at='2026-11-26T04:08:08Z';
  latest.decision.status=latest.final_selection.status='WATCH';
  const data={races:[race],forecasts:[latest],buy_forecasts:[first],verifications:[settlement(latest,{hit:false,buy:false})],buy_verifications:[settlement(first)]};
  const summary=summarize(data,'ALL',...Object.values(helpers));
  assert.equal(summary.finalStats.n,1);assert.equal(summary.finalStats.hits,0);assert.equal(summary.finalStats.stake,1200);
  assert.equal(summary.buyStats.n,1);assert.equal(summary.buyStats.hits,1);assert.equal(summary.buyStats.stake,600);
  assert.equal(summary.liveFinal.metrics.n,0);
});

test('a latest FINAL that is also the first BUY is counted once when both response lists contain the same receipt',()=>{
  const source=readFileSync(new URL('../src/components/liveV8/V8Verification.jsx',import.meta.url),'utf8');
  const body=source.split('const summary=useMemo(()=>{')[1].split('},[data,venue]);')[0];
  const clientSource=readFileSync(new URL('../src/components/liveV8/v8Client.js',import.meta.url),'utf8');
  const client=new Function('isReplay',clientSource.replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'')+'\nreturn {latestRows,timeMs};')(study.isReplay);
  const helpers={...study,...client,finalSelectionStats,stats:study.studyStats,settlementIndex:()=>new Map()};
  const summarize=new Function('data','venue',...Object.keys(helpers),body);
  const selected=forecast(6),receipt={id:'receipt-1',...settlement(selected)};
  const data={races:[race],forecasts:[selected],buy_forecasts:[selected],verifications:[receipt],buy_verifications:[structuredClone(receipt)]};
  const summary=summarize(data,'ALL',...Object.values(helpers));
  assert.equal(summary.finalStats.n,1);assert.equal(summary.buyStats.n,1);assert.equal(summary.buyStats.pending,0);
  assert.equal(summary.buyStats.stake,600);assert.equal(summary.buyStats.returns,2800);
  data.buy_verifications=[{...receipt,id:'receipt-2'}];
  const conflict=summarize(data,'ALL',...Object.values(helpers));
  assert.equal(conflict.buyStats.n,0);assert.equal(conflict.buyStats.pending,1);assert.equal(conflict.finalStats.n,1);
});
