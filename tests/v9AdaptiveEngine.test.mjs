import test from 'node:test';
import assert from 'node:assert/strict';
import {buildV9Distribution,compareV9Plans,V9_COUNTS} from '../base44/shared/v9AdaptiveEngine.js';
const boats=Array.from({length:6},(_,i)=>({boat_number:i+1,expected_course:i+1,observed_course:i+1,national_win_rate:7-i*.3,local_win_rate:6,motor_2rate:30+i,avg_st:.15,exhibition_st:.12,sum_speed_score:50,active:true}));
const race={id:'race1',deadline:'2026-12-10T03:00:00Z',status:'scheduled'};
const now='2026-12-10T02:55:00Z';
const oddsFor=(rows)=>({id:'snapshot1',race_id:race.id,stage:'FINAL',captured_at:'2026-12-10T02:53:00Z',fetched_at:'2026-12-10T02:53:01Z',created_date:'2026-12-10T02:53:02Z',available_at:'2026-12-10T02:53:02Z',odds_map:Object.fromEntries(rows.map((r,i)=>[r.ticket,i===0?5:i===1?120:20+i]))});
const dist=buildV9Distribution({boats,stage:'FINAL',exhibitionComplete:true});
const input={boats,stage:'FINAL',exhibitionComplete:true,race,now,odds:oddsFor(dist.combinations)};
test('all 120 unique outcomes, normalized with exact head marginal',()=>{
  assert.equal(dist.combinations.length,120);assert.equal(new Set(dist.combinations.map(r=>r.ticket)).size,120);
  assert.ok(Math.abs(dist.diagnostics.sum-1)<1e-10);
  for(const h of dist.head)assert.ok(Math.abs(h.probability-dist.combinations.filter(r=>r.ticket[0]===String(h.boat_number)).reduce((s,r)=>s+r.probability,0))<1e-10);
  assert.equal(dist.probability_calibrated,false);
});
test('scratch reduces to 60 outcomes, no invented entrants',()=>{
  const d=buildV9Distribution({boats:boats.map((b,i)=>i===5?{...b,active:false}:b)});
  assert.equal(d.combinations.length,60);assert.ok(d.combinations.every(r=>!r.ticket.includes('6')));
});
test('invalid duplicate course and incomplete exhibition fail closed',()=>{
  assert.equal(buildV9Distribution({boats:boats.map(b=>({...b,expected_course:1}))}).status,'INSUFFICIENT');
  assert.equal(buildV9Distribution({boats,stage:'FINAL'}).status,'INSUFFICIENT');
});
test('all allowed point counts and arithmetic, high payout evidence',()=>{
  const r=compareV9Plans(input);
  assert.equal(r.quote_status,'COMPLETE');assert.deepEqual(r.plans.slice(0,8).map(p=>p.ticket_count),V9_COUNTS);
  assert.equal(r.plans.length,16);assert.equal(r.auto_buy,false);
  for(const p of r.plans){assert.equal(p.tickets.length,p.ticket_count);assert.equal(p.stake_yen,p.ticket_count*100);
    const q=p.tickets.map(t=>input.odds.odds_map[t]);
    assert.ok(Math.abs(p.composite_odds-1/q.reduce((a,b)=>a+1/b,0))<1e-10);
    assert.ok(Math.abs(p.hypothetical_equal_stake_return_ratio-p.tickets.reduce((a,t,i)=>a+dist.combinations.find(r=>r.ticket===t).probability*q[i]/p.ticket_count,0))<1e-10);
  }
  assert.ok(r.plans.some(p=>p.high_payout_count>0));
});
test('missing, stale, future, wrong race, synthetic or late odds never scored',()=>{
  const missing={...input.odds,odds_map:{...input.odds.odds_map}};delete missing.odds_map[dist.combinations[0].ticket];
  for(const odds of [missing,{...input.odds,captured_at:'2026-12-10T02:40:00Z'},{...input.odds,available_at:'2026-12-10T02:56:00Z'},{...input.odds,race_id:'other'},{...input.odds,synthetic:true}]){
    const r=compareV9Plans({...input,odds});
    assert.notEqual(r.quote_status,'COMPLETE');assert.equal(r.plans.length,8);assert.ok(r.plans.every(p=>p.composite_odds===null));assert.equal(r.auto_buy,false);
  }
  assert.notEqual(compareV9Plans({...input,now:'2026-12-10T02:59:00Z'}).quote_status,'COMPLETE');
});
test('odds do not alter outcome probability',()=>{
  const r=compareV9Plans(input),s=compareV9Plans({...input,odds:undefined});
  assert.deepEqual(r.model.combinations,s.model.combinations);
});
test('no BUY before own model validation even when hypothetical return high',()=>{
  assert.equal(compareV9Plans({...input,odds:{...input.odds,odds_map:Object.fromEntries(dist.combinations.map(r=>[r.ticket,1000]))}}).auto_buy,false);
});
test('legacy LOCAL collector uses actual server creation time without invented timestamps',()=>{
  const legacy={...input.odds,source:'LOCAL',fetched_at:null,available_at:null};
  assert.equal(compareV9Plans({...input,odds:legacy}).quote_status,'COMPLETE');
  for(const change of [{source:'UNKNOWN'},{created_date:'2026-12-10T02:56:00Z'},{created_date:'2026-12-10T02:52:00Z'},{captured_at:'2026-12-10T02:50:00Z'},{available_at:'bad'},{synthetic:true}]){
    const result=compareV9Plans({...input,odds:{...legacy,...change}});
    assert.notEqual(result.quote_status,'COMPLETE');assert.equal(result.auto_buy,false);
  }
});
