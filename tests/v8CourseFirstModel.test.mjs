import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeRecentForm,courseFirstIndex,methodShares,methodAdjustment,buildScenarioModelComparison,
  COURSE_FIRST_MODEL_REVISION} from '../base44/shared/v8CourseFirstModel.js';

const record = (finish, course, method, day) => ({finish,actual_course:course,
  race_winning_method:finish === 1 ? method : null,result_finished_at:`2026-11-${day}T08:00:00Z`});

test('a single winning race does not lift the course-first score like proven form',()=>{
  const once=courseFirstIndex({adjustedFirstRate:40,rawFirstRate:60,recentForm:{first_rate:100,sample_size:1},recentFormWeight:1/21});
  const proven=courseFirstIndex({adjustedFirstRate:40,rawFirstRate:60,recentForm:{first_rate:100,sample_size:10},recentFormWeight:10/30});
  assert.ok(once.after-40<1.5);
  assert.ok(proven.after-once.after>5);
  assert.ok(proven.after<50);
});

test('recent form keeps the last ten finishes, entry courses and winning methods',()=>{
  const records = [record(1,3,'まくり','25'),record(2,2,'逃げ','24'),record(1,3,'まくり差し','23'),
    record(4,1,'差し','22'),record(1,3,'まくり','21')];
  const form = summarizeRecentForm(records);
  assert.equal(form.sample_size,5);assert.equal(form.first_count,3);
  assert.equal(form.first_rate,60);assert.deepEqual(form.entry_courses,[3,2,3,1,3]);
  assert.equal(form.winning_methods.MAKURI,2);assert.equal(form.winning_methods.MAKURISASHI,1);
  assert.equal(form.basis,'OFFICIAL_RESULT_HISTORY');
});

test('course first index records the rate before and after statistical adjustment',()=>{
  const raw = courseFirstIndex({adjustedFirstRate:20,rawFirstRate:30,venueCourseFirstRate:12,
    recentForm:{first_rate:null,sample_size:0},recentFormWeight:0});
  assert.equal(raw.before,30);assert.equal(raw.after,20);assert.equal(raw.score,20);
  assert.equal(raw.edge,8);assert.equal(raw.basis,'STATISTICALLY_ADJUSTED_COURSE_FIRST_RATE');
  const unavailable = courseFirstIndex({});
  assert.equal(unavailable.score,null);assert.equal(unavailable.basis,'UNAVAILABLE');
});

test('observed method shares support an outer-course win above the uniform baseline',()=>{
  const shares = methodShares({stats:{known_method_wins:8,winning_methods:{逃げ:0,差し:1,まくり:7,まくり差し:0}},
    venueCourse:{winning_methods:{逃げ:10,差し:20,まくり:60,まくり差し:10}},methods:['SASHI','MAKURI','MAKURISASHI']});
  assert.ok(shares.MAKURI > shares.SASHI && shares.SASHI > shares.MAKURISASHI);
  assert.ok(methodAdjustment(shares.MAKURI,3) > 0);
  assert.ok(methodAdjustment(shares.MAKURISASHI,3) < 0);
});

test('scenario model comparison reports the leader change and the deduplicated inside prior',()=>{
  const comparison = buildScenarioModelComparison({venueEvidence:{profile:{courses:{'1':{first_rate:59.2}}}},
    scenarios:[
      {key:'1_ESCAPE',label:'1号艇 逃げ',leader:1,method:'ESCAPE',score:62,current_model_score:70},
      {key:'3_MAKURI',label:'3号艇 まくり',leader:3,method:'MAKURI',score:68,current_model_score:64},
    ]});
  assert.equal(comparison.revision,COURSE_FIRST_MODEL_REVISION);
  assert.equal(comparison.current.leader,1);assert.equal(comparison.improved.leader,3);
  assert.equal(comparison.leader_changed,true);
  assert.equal(comparison.rows[0].key,'3_MAKURI');assert.equal(comparison.rows[0].improved_rank,1);
  assert.equal(comparison.inside_advantage.venue_course_first_rate,59.2);
  assert.equal(comparison.probability_calibrated,false);
});