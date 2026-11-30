import test from 'node:test';
import assert from 'node:assert/strict';
import {empiricalScenarioEvidenceView} from '../src/components/liveV8/v8ScenarioEvidenceView.js';
const revision='V8_EMPIRICAL_SCENARIOS_1',forecast={empirical_evidence:{revision}};
const scenario={leader:5,method:'MAKURISASHI',empirical_evidence:{revision,course:4,course_sample_size:12,recent_course_first_rate:25,
 official_course_sample_size:40,official_course_first_rate:30,course_first_rate:28.9,own_method_wins:2,own_known_method_wins:3,
 method_sample_size:3,method_rate:66.667,venue_method_rate:18.5,method_basis:'RACER_AND_VENUE_HISTORY'}};
test('raw recent and official course rates keep separate denominators from winning-method composition',()=>{
 const before=structuredClone(scenario),view=empiricalScenarioEvidenceView(forecast,scenario);
 assert.equal(view.course,4);assert.equal(view.recentLabel,'25.0% · 12走');assert.equal(view.officialLabel,'30.0% · 40走');
 assert.equal(view.methodLabelCount,'2 / 3勝');assert.equal(view.venueMethodLabel,'18.5%');
 assert.ok(view.notes.some(note=>note.includes('12走と少数')));
 assert.doesNotMatch(JSON.stringify(view),/28\.9|66\.667/);assert.deepEqual(scenario,before);
});
test('missing evidence is shown as insufficient rather than zero and valid observed zero remains zero',()=>{
 const missing=empiricalScenarioEvidenceView(forecast,{leader:2,method:'SASHI',empirical_evidence:{revision,course:2,course_sample_size:0,official_course_sample_size:0,own_method_wins:0,own_known_method_wins:0,method_sample_size:0,method_basis:'UNAVAILABLE'}});
 assert.equal(missing.recentLabel,'未取得');assert.equal(missing.methodLabelCount,'記録不足');assert.equal(missing.notes.length,3);
 const observed=empiricalScenarioEvidenceView(forecast,{...scenario,empirical_evidence:{...scenario.empirical_evidence,recent_course_first_rate:0,own_method_wins:0}});
 assert.equal(observed.recentLabel,'0.0% · 12走');assert.equal(observed.methodLabelCount,'0 / 3勝');
});
test('legacy records gain no retrospective evidence and inconsistent method denominators stay unknown',()=>{
 assert.equal(empiricalScenarioEvidenceView({},scenario),null);
 assert.equal(empiricalScenarioEvidenceView(forecast,{}).unavailable,true);
 const invalid=empiricalScenarioEvidenceView(forecast,{...scenario,empirical_evidence:{...scenario.empirical_evidence,method_sample_size:4}});
 assert.equal(invalid.methodLabelCount,'記録不足');
});
