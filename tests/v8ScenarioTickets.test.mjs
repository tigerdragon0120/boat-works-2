import test from 'node:test';
import assert from 'node:assert/strict';
import {buildScenarioTickets,rankScenarioTicketCandidates,scenarioTicketView,buildTicketConsistency,SCENARIO_TICKET_REVISION,SCENARIO_TICKET_BASIS,TICKET_CONSISTENCY_REVISION} from '../base44/shared/v8ScenarioTickets.js';
import {buildVenueSujiProfile} from '../base44/shared/v8VenueSuji.js';

const boats = () => Array.from({length:6},(_,index)=>({boat_number:index+1,active:true,score:60,
  expected_course:index+1,observed_course:index+1}));
const scenario = (method='MAKURI',leader=3) => ({key:leader+'_'+method,leader,method,beneficiaries:[4,5,1]});
const args = (method='MAKURI',leader=3) => ({scenario:scenario(method,leader),boats:boats(),stage:'FINAL',exhibitionComplete:true});
// 逃げ exists only from course 1, so that case leads with the course-1 boat.
const methodCases = () => [['ESCAPE',1],['SASHI',3],['MAKURI',3],['MAKURISASHI',3]];
const legacy = () => ({id:'stored-pre',stage:'PRE',generated_at:'2026-11-25T00:00:00Z',input_as_of:'2026-11-24T22:00:00Z',
  boats:boats(),scenarios:[scenario()]});
const saved = () => {
  const forecast=legacy(),row=forecast.scenarios[0];
  row.tickets=buildScenarioTickets({scenario:row,boats:forecast.boats,stage:forecast.stage});
  row.ticket_revision=SCENARIO_TICKET_REVISION;row.ticket_basis=SCENARIO_TICKET_BASIS;
  return forecast;
};

test('each conditional set fixes its own leader and contains eight unique legal combinations',()=>{
  for(const [method,leader] of methodCases()){
    const input=args(method,leader),before=JSON.stringify(input),tickets=buildScenarioTickets(input);
    assert.equal(tickets.length,8);assert.equal(new Set(tickets).size,8);
    assert.ok(tickets.every(ticket=>ticket.startsWith(leader+'-')&&new Set(ticket.split('-')).size===3));
    assert.equal(JSON.stringify(input),before);
    assert.deepEqual(buildScenarioTickets({...input,boats:[...input.boats].reverse()}),tickets);
  }
});
test('the common scorer exposes every legal follower pair with bounded, explained scores',()=>{
  for(const [method,leader] of methodCases()){
    const input=args(method,leader),before=JSON.stringify(input),rows=rankScenarioTicketCandidates(input);
    assert.equal(rows.length,20);assert.equal(new Set(rows.map(row=>row.ticket)).size,20);
    assert.ok(rows.every(row=>row.ticket.startsWith(leader+'-')&&new Set(row.ticket.split('-')).size===3));
    assert.ok(rows.every(row=>Number.isFinite(row.score)&&row.score>=0&&row.score<=100));
    assert.ok(rows.every(row=>row.scenario_key===input.scenario.key&&row.method===method));
    assert.ok(rows.every(row=>row.score_type==='UNCALIBRATED_CONDITIONAL_SCORE'&&row.reasons.length>0));
    assert.ok(rows.every(row=>row.components.venue_suji===0));
    assert.deepEqual(buildScenarioTickets(input),rows.slice(0,8).map(row=>row.ticket));
    assert.equal(JSON.stringify(input),before);
  }
});
test('same-leader sashi, makuri and makuri-sashi reflect distinct following relationships',()=>{
  // Equal ability isolates the conditional method assumption from boat quality.
  const sashi=buildScenarioTickets(args('SASHI'));
  const makuri=buildScenarioTickets(args('MAKURI'));
  const makuriSashi=buildScenarioTickets(args('MAKURISASHI'));
  assert.notDeepEqual(sashi,makuri);assert.notDeepEqual(makuri,makuriSashi);assert.notDeepEqual(sashi,makuriSashi);
  assert.equal(sashi[0].split('-')[1],'1');
  assert.equal(makuri[0].split('-')[1],'4');
  assert.ok(makuriSashi[0].split('-').includes('1'));
});
test('four- and six-course sashi retain the inside survivor without treating them as makuri',()=>{
  for(const leader of [4,6]){
    const common={boats:boats(),stage:'FINAL',exhibitionComplete:true};
    const sashi=rankScenarioTicketCandidates({...common,scenario:{...scenario('SASHI',leader),beneficiaries:[]}});
    const makuri=rankScenarioTicketCandidates({...common,scenario:{...scenario('MAKURI',leader),beneficiaries:[]}});
    assert.equal(sashi[0].ticket.split('-')[1],'1');
    assert.ok(sashi[0].reasons.some(reason=>reason.includes('内艇の残り')));
    if(leader===4)assert.equal(makuri[0].ticket.split('-')[1],'5');
    assert.notEqual(sashi.find(row=>row.ticket===leader+'-1-2').score,makuri.find(row=>row.ticket===leader+'-1-2').score);
  }
});
test('missing venue suji evidence leaves conditional rules intact and venue marginals apply once',()=>{
  const input=args('MAKURISASHI'),base=rankScenarioTicketCandidates(input);
  assert.deepEqual(rankScenarioTicketCandidates({...input,venueSujiProfile:null,venueProfile:null}),base);
  const invalid=rankScenarioTicketCandidates({...input,venueSujiProfile:{venue_code:'01',groups:{}}});
  assert.deepEqual(invalid.map(row=>[row.ticket,row.score]),base.map(row=>[row.ticket,row.score]));
  assert.ok(invalid.every(row=>row.components.venue_suji===0&&row.venue_suji_evidence?.applied!==true));
  const venueProfile={courses:{'4':{second_rate:100,third_rate:0}}};
  const adjusted=rankScenarioTicketCandidates({...input,venueProfile});
  const second=adjusted.find(row=>row.ticket==='3-4-1'),third=adjusted.find(row=>row.ticket==='3-1-4');
  assert.equal(second.components.second_role_score,60);assert.equal(second.components.second_score,66);
  assert.equal(third.components.third_role_score,60);assert.equal(third.components.third_score,51);
  assert.ok(adjusted.every(row=>row.ticket.startsWith('3-')));
});
test('venue suji follows actual entry courses and preserves the conditional source evidence',()=>{
  const finish=[3,1,4,2,5,6];
  const races=Array.from({length:5},(_,index)=>({id:'history-'+index,race_key:'2026-11-20_07_'+String(index+1).padStart(2,'0'),
    race_date:'2026-11-20',venue_code:'07',race_number:index+1,status:'finished',
    created_date:'2026-11-20T00:00:00Z',updated_date:'2026-11-20T09:00:00Z'}));
  const results=races.map(race=>({id:'result-'+race.id,race_id:race.id,source:'BOATCAST',is_finished:true,
    result_status:'RESULT_FINAL',details_complete:true,winning_method:'まくり差し',
    created_date:'2026-11-20T09:00:00Z',updated_date:'2026-11-20T09:01:00Z',details_fetched_at:'2026-11-20T09:00:00Z',
    result_trifecta:'3-1-4',finish_order:finish,boats:[1,2,3,4,5,6].map(boat=>({boat_number:boat,course:boat,
      finish_order:finish.indexOf(boat)+1,winning_method:boat===3?'まくり差し':null,f_flag:null}))}));
  const profile=buildVenueSujiProfile({races,results,venueCode:'07',raceDate:'2026-11-22',asOf:'2026-11-22T04:00:00Z'});
  assert.equal(profile.sample_size,5);
  const input={...args('MAKURISASHI'),venueSujiProfile:profile},before=JSON.stringify(profile);
  const original=rankScenarioTicketCandidates(input),row=original.find(item=>item.ticket==='3-1-4');
  assert.ok(row.components.venue_suji>0);
  assert.equal(row.venue_suji_evidence.group_sample_size,5);
  assert.equal(row.venue_suji_evidence.pair_count,5);
  assert.equal(row.venue_suji_evidence.applied,true);
  assert.ok(row.reasons.some(reason=>reason.includes('5/5走')));
  const swapped=rankScenarioTicketCandidates({...input,boats:input.boats.map(boat=>({...boat,
    observed_course:boat.boat_number===4?5:boat.boat_number===5?4:boat.boat_number}))});
  assert.ok(swapped.find(item=>item.ticket==='3-1-5').components.venue_suji>0);
  assert.ok(swapped.find(item=>item.ticket==='3-1-4').components.venue_suji<0);
  assert.equal(JSON.stringify(profile),before);
});
test('the ordered beneficiaries affect follower order without changing the winning boat',()=>{
  const input={...args('ESCAPE'),scenario:scenario('ESCAPE',1)};
  const a=buildScenarioTickets({...input,scenario:{...input.scenario,beneficiaries:[2,3,4]}});
  const b=buildScenarioTickets({...input,scenario:{...input.scenario,beneficiaries:[5,6,4]}});
  assert.notDeepEqual(a,b);assert.ok([...a,...b].every(ticket=>ticket.startsWith('1-')));
});
test('PRE ignores observed courses, while complete FINAL follows their saved entry order',()=>{
  const input=args('MAKURI'),changed=input.boats.map(row=>({...row,observed_course:7-row.boat_number}));
  const before=buildScenarioTickets({...input,stage:'PRE'});
  assert.deepEqual(buildScenarioTickets({...input,stage:'PRE',boats:changed}),before);
  assert.notDeepEqual(buildScenarioTickets({...input,boats:changed}),buildScenarioTickets(input));
  assert.deepEqual(buildScenarioTickets({...input,boats:changed,exhibitionComplete:false}),before);
});
test('five-, four- and three-boat races exclude scratches and stop at the possible combinations',()=>{
  for(const activeCount of [5,4,3]){
    const input={...args('ESCAPE'),scenario:scenario('ESCAPE',1),boats:boats().map(row=>({...row,active:row.boat_number<=activeCount}))};
    const tickets=buildScenarioTickets(input);
    assert.equal(tickets.length,Math.min(8,(activeCount-1)*(activeCount-2)));
    assert.ok(tickets.every(ticket=>ticket.split('-').every(value=>Number(value)<=activeCount)));
  }
});
test('ambiguous courses, duplicate boats, missing scores and nonparticipant leaders fail closed',()=>{
  const input=args();
  for(const invalid of [
    {...input,boats:input.boats.map(row=>({...row,observed_course:1}))},
    {...input,boats:[input.boats[0],input.boats[0],...input.boats.slice(2)]},
    {...input,boats:input.boats.map(row=>({...row,score:null}))},
    {...input,boats:input.boats.map(row=>({...row,active:row.boat_number!==3}))},
    {...input,scenario:{...input.scenario,key:'4_MAKURI'}},
    {...input,scenario:{...input.scenario,method:'UNKNOWN'}},
  ])assert.deepEqual(buildScenarioTickets(invalid),[]);
});
test('saved ticket sets are read unchanged and their metadata identifies the source forecast',()=>{
  const forecast=saved(),row=forecast.scenarios[0],tickets=[...row.tickets].reverse();row.tickets=tickets;
  const before=JSON.stringify(forecast),view=scenarioTicketView(forecast,row.key);
  assert.equal(view.status,'SAVED');assert.deepEqual(view.tickets,tickets);
  assert.equal(view.source_forecast_id,forecast.id);assert.equal(view.source_generated_at,forecast.generated_at);
  assert.equal(view.input_as_of,forecast.input_as_of);assert.equal(view.revision,SCENARIO_TICKET_REVISION);
  view.tickets.pop();assert.equal(JSON.stringify(forecast),before);
});
test('prior saved scenario revisions remain readable without replacement by new rankings',()=>{
  for(const revision of ['V8_SCENARIO_TICKETS_1','V8_SCENARIO_TICKETS_2_RACER_PARAMETERS']){
    const forecast=saved(),row=forecast.scenarios[0];
    row.ticket_revision=revision;row.tickets.reverse();
    const before=JSON.stringify(forecast),view=scenarioTicketView(forecast,row.key);
    assert.equal(view.status,'SAVED');assert.equal(view.revision,revision);
    assert.deepEqual(view.tickets,row.tickets);assert.equal(JSON.stringify(forecast),before);
  }
});
test('legacy reconstruction uses frozen inputs, is explicit, and does not mutate the saved record',()=>{
  const forecast=legacy(),before=JSON.stringify(forecast),view=scenarioTicketView(forecast,'3_MAKURI');
  assert.equal(view.status,'RECONSTRUCTED');assert.equal(view.tickets.length,8);
  assert.equal(JSON.stringify(forecast),before);assert.equal(Object.hasOwn(forecast.scenarios[0],'tickets'),false);
  const contaminated={...forecast,result_trifecta:'6-5-4',current_race:{scratched_boats:[3]},odds:{'6-5-4':99999},
    boats:forecast.boats.map(row=>({...row,finish_order:7-row.boat_number,result:'6-5-4',exhibition_time:1,exhibition_st:0,observed_course:7-row.boat_number}))};
  assert.deepEqual(scenarioTicketView(contaminated,'3_MAKURI'),view);
});
test('malformed stored sets never fall back to reconstructed tickets',()=>{
  const forecast=saved(),key=forecast.scenarios[0].key;
  const modifications=[
    row=>{row.tickets[1]=row.tickets[0];},
    row=>{row.tickets[0]='1-2-3';},
    row=>{row.tickets[0]='3-3-1';},
    row=>{row.tickets.pop();},
    row=>{row.tickets=null;},
    row=>{delete row.tickets;},
    row=>{row.ticket_revision='UNKNOWN';},
    row=>{delete row.ticket_basis;},
  ];
  for(const modify of modifications){
    const invalid=structuredClone(forecast);modify(invalid.scenarios[0]);
    assert.equal(scenarioTicketView(invalid,key).status,'UNAVAILABLE');
    assert.deepEqual(scenarioTicketView(invalid,key).tickets,[]);
  }
  assert.equal(scenarioTicketView({...forecast,scenarios:[forecast.scenarios[0],forecast.scenarios[0]]},key).status,'UNAVAILABLE');
  assert.equal(scenarioTicketView(forecast,'missing').status,'UNAVAILABLE');
  assert.equal(scenarioTicketView({...legacy(),revision:'V8_FORECAST_3_SCENARIOS'},key).status,'UNAVAILABLE');
  assert.equal(scenarioTicketView({...legacy(),provenance:{scenario_ticket_revision:SCENARIO_TICKET_REVISION}},key).status,'UNAVAILABLE');
});
test('ticket consistency records why a ticket head differs from the top scenario',()=>{
  const scenarios=[{key:'1_ESCAPE',leader:1,method:'ESCAPE',score:39},
    {key:'2_MAKURI',leader:2,method:'MAKURI',score:31},{key:'2_SASHI',leader:2,method:'SASHI',score:31}];
  const rows=list=>list.map(([ticket,score,delta])=>({ticket,score,ranking_components:{conditional_delta:delta}}));
  const same=buildTicketConsistency({scenarios,tickets:rows([['1-2-3',45,6],['1-2-4',43,4],['2-1-3',40,1]])});
  assert.equal(same.revision,TICKET_CONSISTENCY_REVISION);
  assert.equal(same.scenario_leader,1);assert.equal(same.top_head,1);
  assert.equal(same.explanation,'SAME_HEAD');assert.equal(same.head_gap,0);
  assert.deepEqual(same.heads,[1,2]);
  const overtook=buildTicketConsistency({scenarios,tickets:rows([['2-1-3',40,9],['1-2-3',38,7]])});
  assert.equal(overtook.top_head,2);assert.equal(overtook.head_gap,-8);
  assert.equal(overtook.conditional_advantage,9);
  assert.equal(overtook.explanation,'CONDITIONAL_COMPOSITION_OVERTOOK_HEAD_GAP');
  assert.deepEqual(overtook.per_head.map(row=>row.head),[2,1]);
  assert.equal(overtook.per_head[0].scenario_score,31);
  assert.equal(overtook.per_head[0].scenario_method,'MAKURI');
  assert.equal(buildTicketConsistency({scenarios,tickets:[]}),null);
  assert.equal(buildTicketConsistency({scenarios,tickets:rows([['9-1-2',40,1]])}),null);
});