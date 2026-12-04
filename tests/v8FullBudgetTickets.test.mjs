import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildRaceForecast} from '../base44/shared/v8ForecastEngine.js';
import {parseOfficialVenueProfile,venueProfileSnapshotKey} from '../base44/shared/v8VenueProfileSource.js';
import {competitiveTickets,MEET_FORM_POLICY,HIT_FIRST_12_POLICY,FINAL_TICKET_BUDGET} from '../base44/shared/v8CompetitiveTickets.js';
import {selectCaptureBaseline} from '../base44/shared/v8LiveCapture.js';
import {finalSelectionView} from '../src/components/liveV8/v8FinalTicketsView.js';

const race={id:'full-budget-race',race_key:'2026-11-26_23_05',race_date:'2026-11-26',venue_code:'23',venue_name:'唐津',race_number:5,
  deadline:'2026-11-26T05:00:00Z',status:'scheduled',updated_date:'2026-11-25T12:00:00Z'};
const preNow='2026-11-26T01:00:00Z',finalNow='2026-11-26T04:40:00Z';
const html=readFileSync(new URL('./fixtures/official_venue_20261126_23.html',import.meta.url),'utf8');
const parsed=await parseOfficialVenueProfile(html,{venueCode:'23',fetchedAt:'2026-11-26T00:20:00Z'});
assert.equal(parsed.ok,true);
const profile=()=>({...structuredClone(parsed.profile),snapshot_id:'venue-full-budget',
  snapshot_key:venueProfileSnapshotKey('23','2026-10-31'),available_at:'2026-11-26T00:21:00Z'});
const entries=()=>[8.8,5,8.5,4,3,2].map((value,index)=>({id:'full-e'+index,race_id:race.id,race_key:race.race_key,race_date:race.race_date,
  boat_number:index+1,registration_number:String(4501+index),player_name:'選手'+(index+1),national_win_rate:value,local_win_rate:value,
  national_2rate:[65,25,60,15,10,5][index],motor_2rate:[70,25,65,20,15,10][index],avg_st:[.14,.18,.15,.20,.22,.24][index],
  section_points:[8,4,8,3,2,1][index],updated_date:'2026-11-25T12:00:00Z'}));
const observed=()=>entries().map((row,index)=>({...row,updated_date:'2026-11-26T04:35:00Z',exhibition_course:index+1,
  exhibition_st:[.13,.19,.15,.21,.23,.25][index],exhibition_time:[6.7,6.81,6.72,6.84,6.86,6.9][index]}));
const allTickets=[];
for(let a=1;a<=6;a++)for(let b=1;b<=6;b++)for(let c=1;c<=6;c++)
  if(new Set([a,b,c]).size===3)allTickets.push([a,b,c].join('-'));
const quotes=()=>({id:'full-quotes',race_id:race.id,captured_at:'2026-11-26T04:39:00Z',created_date:'2026-11-26T04:39:00.100Z',
  odds_map:Object.fromEntries(allTickets.map(ticket=>[ticket,30]))});
const build=input=>{
  const result=buildRaceForecast({race,venueProfile:profile(),...input});
  assert.equal(result.ok,true,result.reason);
  return result.record;
};
const pre=()=>build({entries:entries(),stage:'PRE',now:preNow});
const baseline=()=>({...pre(),id:'full-budget-pre',record_mode:'LIVE',created_date:'2026-11-26T01:00:00.100Z'});
const final=(overrides={})=>build({entries:observed(),stage:'FINAL',now:finalNow,baseline:baseline(),odds:quotes(),...overrides});

// Twelve leading-head combinations are individually stronger than any runner
// combination, while the runner's marginal can pass or miss the half threshold.
function distribution(runnerWeight=.35,runnerInTop=false){
  const rows=allTickets.map((ticket,index)=>({ticket,probability:ticket[0]==='1'?(index<12?1:.1)
    :ticket[0]==='2'?(runnerInTop&&ticket==='2-1-3'?1.1:runnerWeight):.01}));
  const total=rows.reduce((sum,row)=>sum+row.probability,0);
  rows.forEach(row=>{row.probability/=total;});
  return rows.sort((a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket));
}

function legacyPre(count,modelRows=null){
  const row=baseline(),plan=row.final_selection;
  row.revision='V8_FORECAST_15_MEET_FORM';
  row.forecast_key=row.revision+':'+race.race_key+':PRE:legacy-'+count;
  Object.assign(row.provenance,{input_revision:row.revision,decision_revision:MEET_FORM_POLICY,
    recent_lane_snapshot_id:'old-lane-snapshot',venue_snapshot_id:'old-venue-snapshot',venue_suji_snapshot_id:'old-suji-snapshot'});
  if(modelRows){
    const full=structuredClone(modelRows);
    const head=Array.from({length:6},(_,index)=>({boat_number:index+1,
      probability:full.filter(item=>Number(item.ticket[0])===index+1).reduce((sum,item)=>sum+item.probability,0)}));
    Object.assign(row.probability_model,{combinations:full,head,base_combinations:structuredClone(full),base_head:structuredClone(head)});
  }
  const full=[...row.probability_model.combinations].sort((a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket));
  const picked=competitiveTickets(full,count),best=full[0].probability,tickets=picked.map(item=>item.ticket);
  Object.assign(plan,{policy_revision:MEET_FORM_POLICY,tickets,ticket_count:count,head_boats:[...new Set(tickets.map(ticket=>Number(ticket[0])))],
    ranked_tickets:picked.map((item,index)=>{
      const globalRank=full.indexOf(item)+1;
      return {...item,rank:index+1,global_rank:globalRank,score:Math.round((100+7*Math.log(item.probability/best))*1000)/1000,
        selection_basis:globalRank>count?'HEAD_COVERAGE':'SCORE_RANK',ranking_basis:'JOINT_TRIFECTA_PROBABILITY',reasons:['当時保存した選抜']};
    })});
  Object.assign(plan.policy,{min_tickets:6,max_tickets:12});
  delete plan.policy.ticket_count_basis;
  Object.assign(row.decision,{tickets:[...tickets],strategy:MEET_FORM_POLICY,policy_revision:MEET_FORM_POLICY});
  return row;
}

test('new PRE and FINAL save twelve distinct tickets under the new policy and pass the display boundary',()=>{
  assert.equal(FINAL_TICKET_BUDGET,12);
  assert.equal(MEET_FORM_POLICY,'V8_RULE_BUY_8_MEET_FORM');
  assert.equal(HIT_FIRST_12_POLICY,'V8_RULE_BUY_9_HIT_FIRST_12');
  for(const record of [pre(),final()]){
    const plan=record.final_selection,view=finalSelectionView(record);
    assert.equal(record.revision,'V8_FORECAST_16_HIT_FIRST_12');
    assert.equal(plan.policy_revision,HIT_FIRST_12_POLICY);
    assert.equal(plan.ticket_count,12);
    assert.equal(new Set(plan.tickets).size,12);
    assert.equal(plan.ranked_tickets.length,12);
    assert.equal(plan.policy.min_tickets,12);
    assert.equal(plan.policy.max_tickets,12);
    assert.equal(view.available,true,JSON.stringify({stage:record.stage,kind:view.kind}));
    assert.equal(view.joint_rank,true);
    assert.deepEqual(view.tickets,plan.tickets);
    assert.equal(record.research_tickets.length,8,'the separately saved research cohort keeps its original point count');
  }
});

test('for an unchanged distribution, twelve points retain every old six-to-eleven-point competitive choice',()=>{
  const fixtures=[pre().probability_model.combinations,final().probability_model.combinations,
    distribution(.2),distribution(.35),distribution(.35,true)];
  assert.equal(competitiveTickets(fixtures[3],12).at(-1).ticket[0],'2','fixture exercises a reserved counter beyond rank 12');
  for(const fixture of fixtures){
    const full=[...fixture].sort((a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket));
    const before=structuredClone(full),expanded=competitiveTickets(full,12).map(row=>row.ticket);
    assert.equal(new Set(expanded).size,12);
    for(let count=6;count<=11;count++)for(const row of competitiveTickets(full,count))
      assert.ok(expanded.includes(row.ticket),`${count}-point ticket ${row.ticket} must survive the expansion`);
    assert.deepEqual(full,before);
  }
});

test('policy-8 records with six, seven or twelve tickets retain their model rank and valid PRE identity',()=>{
  for(const count of [6,7,12]){
    const historical=legacyPre(count,distribution()),historicalBefore=structuredClone(historical);
    const view=finalSelectionView(historical);
    assert.equal(view.available,true,`old ${count}-point view: ${view.kind}`);
    assert.equal(view.joint_rank,true);
    assert.equal(view.count,count);
    assert.deepEqual(view.tickets,historical.final_selection.tickets);
    assert.equal(view.ranked.at(-1).global_rank,13);
    assert.equal(view.ranked.at(-1).selection_basis,'HEAD_COVERAGE');
    assert.equal(view.global_top_rank,false,'the saved counter must not be relabelled as a top-N ticket');
    assert.deepEqual(historical,historicalBefore);

    const saved=legacyPre(count),before=structuredClone(saved),record=final({baseline:saved});
    const check=record.final_selection.gate_checks.find(gate=>gate.key==='PRE_COMPARISON');
    assert.equal(check.baseline_basis,'SAVED_FINAL_SELECTION');
    assert.deepEqual(check.baseline_saved_head_boats,[...saved.final_selection.head_boats].sort((a,b)=>a-b));
    const older={...saved,id:'older-day-before',revision:'V8_FORECAST_5_RECENT_LANE',stage:'DAY_BEFORE',
      generated_at:'2026-11-25T12:00:00Z',created_date:'2026-11-25T12:00:00.100Z',provenance:{},final_selection:null};
    assert.equal(selectCaptureBaseline([older,saved]).id,saved.id,'source-rich old policy 8 PRE remains a compatible baseline');
    assert.deepEqual(saved,before,'historical six-to-twelve-point records are not expanded or rewritten');
  }
});

test('a quote missing only for an added ticket prevents BUY even when all old six-point quotes remain available',()=>{
  const control=final();
  assert.equal(control.decision.status,'BUY',JSON.stringify(control.final_selection.gate_checks.filter(gate=>!gate.passed)));
  const oldSix=new Set(competitiveTickets(control.probability_model.combinations,6).map(row=>row.ticket));
  const added=control.final_selection.tickets.find(ticket=>!oldSix.has(ticket));
  assert.ok(added);
  const incomplete=quotes();delete incomplete.odds_map[added];
  assert.ok([...oldSix].every(ticket=>Number.isFinite(incomplete.odds_map[ticket])));
  const record=final({odds:incomplete}),gates=new Map(record.final_selection.gate_checks.map(gate=>[gate.key,gate]));
  assert.equal(record.final_selection.ticket_count,12);
  assert.equal(gates.get('EXHIBITION').passed,true);
  assert.equal(gates.get('CUTOFF').passed,true);
  assert.equal(gates.get('ODDS').passed,false);
  assert.equal(record.decision.price_checked,false);
  assert.notEqual(record.decision.status,'BUY');
});
