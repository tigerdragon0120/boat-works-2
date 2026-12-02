import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTrifectaProbability,buildScenarioHeadBaseline,validateTrifectaDistribution,
  TRIFECTA_PROBABILITY_REVISION,PROBABILITY_FEATURE_REVISION,HEAD_BASELINE_REVISION} from '../base44/shared/v8TrifectaProbability.js';
import {applyVenueToScenarios} from '../base44/shared/v8FinalTickets.js';
import {applyVenueWeatherToScenarios} from '../base44/shared/v8VenueWeather.js';

const clone=x=>structuredClone(x);
const approx=(actual,expected,tol=1e-10)=>assert.ok(Math.abs(actual-expected)<tol,`${actual} != ${expected}`);
const defaultRates=[58,14,12,8,5,3];
const makeBoats=(rates=defaultRates,qualities=rates.map(()=>50))=>rates.map((r,i)=>({
  boat_number:i+1,active:true,expected_course:i+1,observed_course:i+1,score:50,
  quality_without_course_finish:qualities[i],course_first_evidence:{course_first_score:r},
  racer_parameters:{adjusted:{first_rate:r}},
}));
const scenario=(boats,leader,method,weight=1,adjustment=0)=>{
  const b=boats.find(b=>b.boat_number===leader),rate=b.course_first_evidence.course_first_score;
  const head=.45*b.quality_without_course_finish+.55*rate;
  return {key:`${leader}_${method}`,leader,method,score:head+adjustment,
    empirical_evidence:{revision:'V8_EMPIRICAL_SCENARIOS_1',head_score:head,course_first_score:rate,
      course_first_used:true,method_share:weight,method_score_adjustment:adjustment}};
};
const makeScenarios=boats=>boats.map(b=>scenario(boats,b.boat_number,b.boat_number===1?'ESCAPE':'SASHI'));
const build=(boats=makeBoats(),scenarios=makeScenarios(boats),extra={})=>buildTrifectaProbability({boats,scenarios,stage:'PRE',...extra});
const head=(model,n)=>model.head.find(h=>h.boat_number===n).probability;
const conditional=(model,ticket)=>model.combinations.find(t=>t.ticket===ticket).probability/head(model,Number(ticket[0]));

test('equal non-course ability preserves a 58 percent course prior without exponential sharpening',()=>{
  const model=build();
  assert.equal(model.revision,TRIFECTA_PROBABILITY_REVISION);
  assert.equal(model.revision,'V8_TRIFECTA_PROB_4_JOINT');
  assert.ok(PROBABILITY_FEATURE_REVISION.startsWith('V8_CONTEXT_JOINT_2|'));
  defaultRates.forEach((r,i)=>approx(head(model,i+1),r/100));
  assert.equal(model.probability_calibrated,false);
  assert.equal(validateTrifectaDistribution(model).ok,true);
  // A different head is not forced into the buy order simply to mirror 42%.
  assert.ok(model.top12.every(t=>t.startsWith('1-')));
});

test('non-course quality changes head odds once while rates remain an explicit multiplicative anchor',()=>{
  const rates=[58,14,12,8,5,3],q=[50,60,50,50,50,50],boats=makeBoats(rates,q);
  const model=build(boats);
  approx(head(model,2)/head(model,1),(14/58)*Math.exp(.45*(60-50)/7));
  assert.ok(head(model,2)>.14);
  assert.equal(model.head.find(h=>h.boat_number===2).prior_source,'ADJUSTED_COURSE_FIRST_RATE');
});

test('legacy venue mixing cannot sharpen the course anchor when national fallback is used',()=>{
  const boats=makeBoats();
  const venueProfile={snapshot_id:'venue-test',courses:Object.fromEntries(defaultRates.map((first_rate,i)=>[i+1,{first_rate}]))};
  const scenarios=makeScenarios(boats).map(s=>({...s,empirical_evidence:{...s.empirical_evidence,course_prior_source:'NATIONAL_COURSE'}}));
  const mixed=applyVenueToScenarios({scenarios,boats,venueEvidence:{profile:venueProfile},stage:'PRE'});
  assert.ok(mixed.every(s=>s.venue_evidence.used&&!s.venue_evidence.deduped));
  const model=build(boats,mixed,{venueProfile});
  defaultRates.forEach((r,i)=>approx(head(model,i+1),r/100));
  assert.ok(model.conditional_evidence.every(row=>row.method_components.some(c=>c.removed_venue_score!==0)));
});

test('the venue prior remains the sole course term when racer course rates are absent',()=>{
  const boats=makeBoats().map(b=>({...b,course_first_evidence:null,racer_parameters:{}}));
  const venueProfile={snapshot_id:'venue-test',courses:Object.fromEntries(defaultRates.map((first_rate,i)=>[i+1,{first_rate}]))};
  const scenarios=boats.map(b=>({key:`${b.boat_number}_${b.boat_number===1?'ESCAPE':'SASHI'}`,
    leader:b.boat_number,method:b.boat_number===1?'ESCAPE':'SASHI',score:50,
    empirical_evidence:{revision:'V8_EMPIRICAL_SCENARIOS_1',head_score:50,course_first_score:null,
      course_prior_source:'UNAVAILABLE',method_share:1,method_score_adjustment:0}}));
  const mixed=applyVenueToScenarios({scenarios,boats,venueEvidence:{profile:venueProfile},stage:'PRE'});
  const model=build(boats,mixed,{venueProfile});
  defaultRates.forEach((r,i)=>approx(head(model,i+1),r/100));
  assert.ok(model.head.every(row=>row.prior_source==='VENUE_COURSE_PRIOR_FALLBACK'));
});

test('removing legacy venue mixing preserves measured weather, placement and other non-course residuals',()=>{
  const boats=makeBoats(),venueProfile={snapshot_id:'venue-test',courses:Object.fromEntries(defaultRates.map((first_rate,i)=>[i+1,{first_rate}]))};
  const original=makeScenarios(boats).map(s=>({...s,score:s.score+(s.leader===3?1.75:0),
    empirical_evidence:{...s.empirical_evidence,course_prior_source:'NATIONAL_COURSE'}}));
  const mixed=applyVenueToScenarios({scenarios:original,boats,venueEvidence:{profile:venueProfile},stage:'FINAL',exhibitionComplete:true});
  const weather=applyVenueWeatherToScenarios({scenarios:mixed,boats,stage:'FINAL',exhibitionComplete:true,
    evidence:{status:'READY',score_adjustments:{'3_SASHI':2}}});
  const placed=weather.map(s=>({...s,score_before_placement:s.score,score:s.score+(s.leader===3?3:0),
    placement_adjustment:s.leader===3?3:0}));
  const model=build(boats,placed,{stage:'FINAL',exhibitionComplete:true,venueProfile});
  approx(head(model,3)/head(model,1),(12/58)*Math.exp((1.75+2+3)/7));
  const baseline=buildScenarioHeadBaseline({boats,scenarios:placed,stage:'FINAL',exhibitionComplete:true,venueProfile});
  const baselineHead=n=>baseline.head.find(row=>row.boat_number===n).probability;
  approx(baselineHead(3)/baselineHead(1),(12/58)*Math.exp((1.75+2)/7));
  const audit=model.conditional_evidence.find(row=>row.boat_number===3).method_components[0];
  approx(audit.weather_score_adjustment,2);
  approx(audit.placement_score_adjustment,3);
  approx(audit.non_course_score,.45*50+1.75+2+3);
});

test('independent racer rates are normalized together and not mistaken for an already normalized field',()=>{
  const rates=[61.282,6.958,26.397,10.02,4.611,.217];
  const quality=[48.717,42.467,48.878,51.548,48.74,37.472];
  const model=build(makeBoats(rates,quality));
  approx(head(model,3)/head(model,1),(rates[2]/rates[0])*Math.exp(.45*(quality[2]-quality[0])/7));
  assert.ok(head(model,1)>.5&&head(model,1)<.65);
  assert.ok(head(model,3)>.2&&head(model,3)<.35);
  assert.equal(validateTrifectaDistribution(model).ok,true);
});

test('a genuine zero rate is a legal zero head mass rather than a missing value',()=>{
  const boats=makeBoats([58,14,12,8,8,0]);
  const model=build(boats);
  assert.equal(head(model,6),0);
  assert.equal(model.combinations.filter(t=>t.ticket.startsWith('6-')).length,20);
  assert.ok(model.combinations.filter(t=>t.ticket.startsWith('6-')).every(t=>t.probability===0));
  assert.equal(validateTrifectaDistribution(model).ok,true);
});

test('six explicit zero rates do not silently become a uniform prediction',()=>{
  const model=build(makeBoats([0,0,0,0,0,0]));
  assert.equal(model.status,'UNAVAILABLE');assert.equal(model.reason,'ALL_HEAD_PRIORS_ZERO');
  assert.equal(model.combinations.length,0);
});

test('missing rates prefer the venue source and expose a neutral fallback only when every source is absent',()=>{
  const boats=makeBoats(),scenarios=makeScenarios(boats);
  delete boats[5].course_first_evidence;delete boats[5].racer_parameters;
  delete scenarios[5].empirical_evidence.course_first_score;
  const venue=build(boats,scenarios,{venueProfile:{courses:{6:{first_rate:3}}}});
  assert.equal(venue.head.find(h=>h.boat_number===6).prior_source,'VENUE_COURSE_PRIOR_FALLBACK');
  const missing=build(boats,scenarios);
  assert.equal(missing.head_prior_complete,false);
  assert.deepEqual(missing.head_prior_fallbacks,[6]);
  const sixth=missing.head.find(h=>h.boat_number===6);
  assert.equal(sixth.prior_source,'UNIFORM_MISSING_COURSE_RATE_PRIOR');
  assert.equal(sixth.course_rate,null);
  approx(sixth.course_prior_weight,1/6);
});

test('a known rate is not counted again through an opaque quality score',()=>{
  const boats=makeBoats().map((b,i)=>({...b,quality_without_course_finish:undefined,course_first_evidence:undefined,score:99-i*10}));
  const model=build(boats,[]);
  defaultRates.forEach((r,i)=>approx(head(model,i+1),r/100));
  assert.ok(model.conditional_evidence.every(c=>c.method_components[0].non_course_basis==='COURSE_RATE_ONLY_NON_COURSE_QUALITY_UNAVAILABLE'));
});

test('adding modeled winning methods to a head does not increase its marginal just by method count',()=>{
  const boats=makeBoats(),one=makeScenarios(boats),three=one.filter(s=>s.leader!==3);
  three.push(scenario(boats,3,'SASHI',.2),scenario(boats,3,'MAKURI',.3),scenario(boats,3,'MAKURISASHI',.5));
  const a=build(boats,one),b=build(boats,three);
  for(let n=1;n<=6;n++)approx(head(a,n),head(b,n));
  approx(b.conditional_evidence.find(c=>c.boat_number===3).method_components.reduce((sum,c)=>sum+c.weight,0),1);
});

test('the share-derived method score is removed from the head rather than counted again',()=>{
  const boats=makeBoats(),plain=makeScenarios(boats),changed=clone(plain);
  changed[2].score+=9;changed[2].empirical_evidence.method_score_adjustment+=9;
  const a=build(boats,plain),b=build(boats,changed);
  for(let n=1;n<=6;n++)approx(head(a,n),head(b,n));
  assert.equal(b.conditional_evidence.find(c=>c.boat_number===3).method_components[0].removed_method_score,9);
});

test('both tied methods influence conditional tickets and reordering their keys cannot select a different model',()=>{
  const boats=makeBoats(),scenarios=makeScenarios(boats).filter(s=>s.leader!==2);
  const sashi=scenario(boats,2,'SASHI',.8),makuri=scenario(boats,2,'MAKURI',.2);
  // Exercise the actual scorer with genuinely distinct method-conditioned pairs.
  delete sashi.empirical_evidence.revision;delete makuri.empirical_evidence.revision;
  const mixed=build(boats,[...scenarios,makuri,sashi]);
  const reversed=build(boats,[sashi,makuri,...scenarios].reverse());
  const onlySashi=build(boats,[...scenarios,{...sashi,empirical_evidence:{...sashi.empirical_evidence,method_share:1}}]);
  const onlyMakuri=build(boats,[...scenarios,{...makuri,empirical_evidence:{...makuri.empirical_evidence,method_share:1}}]);
  assert.ok(Math.abs(conditional(onlySashi,'2-1-3')-conditional(onlyMakuri,'2-1-3'))>.001);
  for(const row of mixed.combinations.filter(t=>t.ticket.startsWith('2-'))){
    approx(conditional(mixed,row.ticket),.8*conditional(onlySashi,row.ticket)+.2*conditional(onlyMakuri,row.ticket));
    approx(row.probability,reversed.combinations.find(t=>t.ticket===row.ticket).probability);
    const evidence=mixed.ticket_method_evidence[row.ticket];
    assert.equal(evidence.components.length,2);
    const highest=[...evidence.components].sort((a,b)=>b.weighted_conditional_probability-a.weighted_conditional_probability)[0];
    assert.equal(evidence.representative_scenario_key,highest.scenario_key);
  }
  const e=mixed.conditional_evidence.find(c=>c.boat_number===2);
  assert.equal(e.method,'SASHI');assert.equal(e.representative_only,true);
  assert.equal(e.method_weight_fallback,false);
});

test('missing method shares are explicitly mixed neutrally and venue method rates are usable fallbacks',()=>{
  const boats=makeBoats(),scenarios=makeScenarios(boats).filter(s=>s.leader!==2);
  const m=scenario(boats,2,'MAKURI'),s=scenario(boats,2,'SASHI');
  delete m.empirical_evidence.method_share;delete s.empirical_evidence.method_share;
  const unknown=build(boats,[...scenarios,m,s]).conditional_evidence.find(c=>c.boat_number===2);
  assert.equal(unknown.method_weight_fallback,true);
  assert.ok(unknown.reasons.includes('METHOD_SHARES_INCOMPLETE'));
  assert.ok(unknown.method_components.every(c=>c.weight===.5&&c.weight_source==='UNIFORM_MISSING_METHOD_SHARE'));
  const known=build(boats,[...scenarios,m,s],{venueProfile:{courses:{2:{winning_methods:{'差し':75,'まくり':25}}}}});
  const c=known.conditional_evidence.find(c=>c.boat_number===2);
  assert.equal(c.method_weight_fallback,false);
  approx(c.method_components.find(c=>c.method==='SASHI').weight,.75);
  const synthetic=[m,s].map(row=>({...row,empirical_evidence:{...row.empirical_evidence,method_share:.5,method_basis:'UNAVAILABLE'}}));
  const savedUnknown=build(boats,[...scenarios,...synthetic]).conditional_evidence.find(c=>c.boat_number===2);
  assert.equal(savedUnknown.method_weight_fallback,true);
  assert.ok(savedUnknown.method_components.every(c=>c.weight_source==='UNIFORM_MISSING_METHOD_SHARE'));
});

test('the frozen baseline excludes placement while the live head includes its log-odds correction once',()=>{
  const boats=makeBoats(),scenarios=makeScenarios(boats),baseline=buildScenarioHeadBaseline({boats,scenarios,stage:'PRE'});
  assert.equal(baseline.revision,HEAD_BASELINE_REVISION);assert.equal(baseline.revision,'V8_PLACEMENT_BASELINE_2');
  const changed=scenarios.map(s=>({...s,score_before_placement:s.score,score:s.score+(s.leader===3?3:0),placement_adjustment:s.leader===3?3:0}));
  const same=buildScenarioHeadBaseline({boats,scenarios:changed,stage:'PRE'});
  assert.deepEqual(same,baseline);
  const before=build(boats,scenarios),after=build(boats,changed);
  approx((head(after,3)/head(after,1))/(head(before,3)/head(before,1)),Math.exp(3/7));
});

test('entry-course validity controls escape when a different boat moves inside',()=>{
  const boats=makeBoats().map(b=>({...b,observed_course:b.boat_number===1?4:b.boat_number===4?1:b.boat_number}));
  const s=makeScenarios(boats).filter(s=>s.leader!==1&&s.leader!==4);
  s.push(scenario(boats,1,'SASHI'),scenario(boats,4,'ESCAPE'));
  const model=build(boats,s,{stage:'FINAL',exhibitionComplete:true});
  assert.equal(model.status,'READY');
  assert.equal(model.conditional_evidence.find(c=>c.boat_number===4).method,'ESCAPE');
  assert.ok(!model.rejected_scenario_keys.includes('4_ESCAPE'));
  const illegal=build(boats,[...s,scenario(boats,1,'ESCAPE')],{stage:'FINAL',exhibitionComplete:true});
  assert.ok(illegal.rejected_scenario_keys.includes('1_ESCAPE'));
  assert.ok(!illegal.ticket_method_evidence['1-2-3'].components.some(c=>c.method==='ESCAPE'));
});

test('inconsistent embedded rates and duplicate method keys fail instead of depending on input order',()=>{
  const boats=makeBoats(),scenarios=makeScenarios(boats);
  const conflict=clone(scenarios);conflict[0].empirical_evidence.course_first_score=42;
  assert.equal(build(boats,conflict).reason,'HEAD_COURSE_RATE_CONFLICT');
  assert.equal(build(boats,[...scenarios,scenarios[0]]).reason,'DUPLICATE_SCENARIO_KEY');
});
