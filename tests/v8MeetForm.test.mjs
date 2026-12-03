import test from 'node:test';
import assert from 'node:assert/strict';
import {buildMeetForm,raceSeconds} from '../base44/shared/v8MeetForm.js';
import {competitiveTickets} from '../base44/shared/v8CompetitiveTickets.js';
import {buildRaceForecast} from '../base44/shared/v8ForecastEngine.js';
const past='2026-12-03T01:00:00Z',now='2026-12-03T03:00:00Z';
const target={id:'target',race_key:'2026-12-03_02_07',race_number:7,venue_code:'02',race_date:'2026-12-03',
  series_name:'開催A',deadline:'2026-12-03T04:00:00Z',created_date:'2026-12-02T07:00:00Z'};
const race={...target,id:'old',race_key:'2026-12-03_02_01',race_number:1,status:'finished',deadline:'2026-12-03T00:00:00Z'};
const entries=Array.from({length:6},(_,i)=>({id:'e'+i,race_id:'old',boat_number:i+1,racer_name:'選手'+i,
  registration_number:String(4500+i),motor_number:String(60+i),created_date:past,national_win_rate:5,motor_2rate:40,avg_st:.16}));
const current=entries.map(e=>({...e,race_id:'target'}));
const boats=entries.map((e,i)=>({boat_number:i+1,course:6-i,finish_order:i+1,racer_name:e.racer_name,race_time:"1'"+(45+i)+'"0'}));
const result={id:'result',race_id:'old',source:'LOCAL',finished_at:past,created_date:past,is_finished:true,
  result_status:'RESULT_FINAL',result_trifecta:'1-2-3',boats};
const history={races:[race],results:[result],entries};
const form=(h=history,r=target,e=current)=>buildMeetForm(h,r,e,now);
test('same meet, registration, motor, actual course and official result available before forecast',()=>{
  const evidence=form();
  assert.equal(evidence.boats[1].timed_runs,1);assert.ok(evidence.boats[1].score_adjustment>0);
  assert.ok(evidence.boats[6].score_adjustment<0);
  for(const override of [{series_name:'other'},{race_key:target.race_key},{venue_code:'03'},{race_number:8}])
    assert.equal(form({...history,races:[{...race,...override}]}).key,'NONE');
  assert.equal(form({...history,results:[{...result,updated_date:'2026-12-03T03:01:00Z'}]}).key,'NONE');
  assert.equal(form({...history,results:[{...result,result_trifecta:'3-2-1'}]}).key,'NONE');
  assert.equal(form(history,target,current.map(e=>({...e,motor_number:'99'}))).key,'NONE');
  const oldDate={...race,race_date:'2026-12-02',race_key:'2026-12-02_02_01',deadline:'2026-12-02T00:30:00Z'};
  assert.equal(form({...history,races:[oldDate]},{...target,series_day:1}).key,'NONE');
});
test('race clocks are invariant to a common offset and reduced-lap/rough heats have no timing term',()=>{
  const shift=seconds=>({...history,results:[{...result,boats:boats.map((b,i)=>({...b,race_time:"1'"+(seconds+i)+'"0'}))}]});
  assert.deepEqual(form(shift(48)),form(shift(41)));
  const reduced=form({...history,races:[{...race,race_name:'第1R 1200m'}]});
  assert.equal(reduced.boats[1].runs,1);assert.equal(reduced.boats[1].timed_runs,0);
  assert.equal(form({...history,results:[{...result,conditions:{wind_speed:8}}]}).boats[2].timed_runs,0);
  assert.equal(raceSeconds("1'48\"6"),108.6);assert.equal(raceSeconds(''),null);
});
test('form changes the published head and trifecta probabilities through the normal forecast entry',()=>{
  const input={race:target,entries:current,stage:'PRE',now};
  const previous=buildRaceForecast(input).record,record=buildRaceForecast({...input,meetForm:form()}).record;
  assert.ok(record.probability_model.head.find(x=>x.boat_number===1).probability>previous.probability_model.head.find(x=>x.boat_number===1).probability);
  assert.notDeepEqual(record.probability_model.combinations,previous.probability_model.combinations);
  assert.equal(record.provenance.meet_form_key,form().key);
  assert.equal(record.boats[0].meet_form.runs,1);
  assert.deepEqual(buildRaceForecast({...input,meetForm:{...form(),available_at:'2026-12-03T03:01:00Z'}}).record.probability_model.head,previous.probability_model.head);
});
test('one competitive runner-up ticket displaces the last ticket only at the half-leader threshold',()=>{
  const rows=[];
  for(let a=1;a<=6;a++)for(let b=1;b<=6;b++)for(let c=1;c<=6;c++)if(new Set([a,b,c]).size===3)rows.push({ticket:[a,b,c].join('-'),probability:0});
  const candidates=ratio=>rows.map((r,i)=>({...r,probability:i<6?1:i>=20&&i<40?ratio/20:0})).sort((a,b)=>b.probability-a.probability||a.ticket.localeCompare(b.ticket));
  const close=candidates(3.2),far=candidates(2.9);
  assert.deepEqual(competitiveTickets(far,6),far.slice(0,6));
  assert.deepEqual(competitiveTickets(close,6),[...close.slice(0,5),close.find(r=>r.ticket[0]==='2')]);
  assert.deepEqual(competitiveTickets(close,9),close.slice(0,9));
});
