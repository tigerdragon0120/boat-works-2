import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {readV8Rows} from '../base44/shared/v8Repository.js';
import {planRaceCardEntries} from '../base44/shared/raceCardEntryPlan.js';
import {hasConfirmedOfficialDeadline} from '../base44/shared/officialLiveDeadlines.js';
import {meetMetadataPatch} from '../base44/shared/meetMetadataPatch.js';

const source=readFileSync(new URL('../base44/functions/runDailyAutoUpdate/entry.ts',import.meta.url),'utf8');
const start=source.indexOf('async function fetchAndSaveRaceCards('),end=source.indexOf('\n}',start)+2;
const code=stripTypeScriptTypes(source.slice(start,end));
const DATE='2026-12-05',VENUE='02',NOW=Date.parse(DATE+'T00:00:00Z');
const fields=['grade','series_day','series_total_days','is_final_day','series_start_date','series_end_date'];
const expected={grade:'G3',series_day:3,series_total_days:6,is_final_day:false,series_start_date:'2026-12-03',series_end_date:'2026-12-08'};
const key=rno=>DATE+'_'+VENUE+'_'+String(rno).padStart(2,'0');
const rows=()=>Array.from({length:12},(_,i)=>({id:'race-'+(i+1),race_key:key(i+1),race_date:DATE,venue_code:VENUE,race_number:i+1,
  race_name:i>=9?'準優勝戦 1800m':'予選 1800m',race_type:i>=9?'優勝戦':'予選',grade:'GENERAL',
  series_name:'テスト開催',is_womens:false,status:i===10?'finished':i===11?'cancelled':'scheduled',
  deadline:DATE+'T'+String(10+Math.floor(i/2)).padStart(2,'0')+':15:00+09:00',updated_date:DATE+'T00:00:00Z'}));
const entriesFor=rno=>Array.from({length:6},(_,i)=>({id:'entry-'+rno+'-'+(i+1),race_id:'race-'+rno,race_key:key(rno),
  race_date:DATE,venue_code:VENUE,race_number:rno,boat_number:i+1,registration_number:String(4001+i),national_win_rate:6}));
const matches=(row,query)=>Object.entries(query).every(([name,value])=>value&&typeof value==='object'&&'$in'in value
  ?value.$in.includes(row[name]):row[name]===value);

function setup(t){
  t.mock.timers.enable({apis:['Date'],now:NOW});
  const store={Race:rows(),RaceEntry:Array.from({length:12},(_,i)=>entriesFor(i+1)).flat()};
  const writes=[],requests=[],observations=[],errors=[];let mode='valid';
  const entity=name=>({
    async filter(query){return {items:structuredClone(store[name].filter(row=>matches(row,query))),has_more:false,next_cursor:null};},
    async bulkUpdate(patches){
      assert.equal(name,'Race','complete entrants must not be rewritten for meeting metadata');
      writes.push(structuredClone(patches));
      for(const patch of patches)Object.assign(store[name].find(row=>row.id===patch.id),structuredClone(patch));
    },
    async updateMany(){assert.fail('meeting metadata must not change a deadline or status');},
    async update(){assert.fail('complete race cards must use the one metadata batch only');},
    async create(){assert.fail('meeting metadata must not create a duplicate race');},
    async bulkCreate(){assert.fail('complete entrants must not be inserted again');},
  });
  const dependencies={readV8Rows,planRaceCardEntries,hasConfirmedOfficialDeadline,meetMetadataPatch,
    buildRaceKey:(_date,_venue,rno)=>key(rno),
    buildUrl:(kind,date,venue,rno)=>`https://boatrace.jp/owpc/pc/race/${kind}?rno=${rno}&jcd=${venue}&hd=${date.replaceAll('-','')}`,
    fetchHtml:async url=>{
      const parsed=new URL(url),kind=parsed.pathname.split('/').at(-1),rno=Number(parsed.searchParams.get('rno'));
      requests.push({kind,rno});
      return mode==='fetch-failure'&&kind==='racelist'?{ok:false,status:503}:{ok:true,html:'official-meeting-card'};
    },
    parseRaceIndex:()=>[{venue_code:VENUE,venue_name:'戸田'}],parseDeadlineTimes:()=>[],
    parseSeriesName:()=> 'テスト開催',isWomensRace:()=>false,
    parseOfficialMeetMetadata:(_html,context)=>{
      observations.push(structuredClone(context));
      assert.equal(context.raceDate,DATE);assert.equal(context.venueCode,VENUE);
      assert.equal(new URL(context.sourceUrl).searchParams.get('rno'),'1');
      if(mode==='parse-failure')throw new Error('unavailable markup');
      if(mode==='no-metadata')return null;
      const value={...expected,series_metadata_source:{provider:'BOATRACE_OFFICIAL',revision:'BOAT_MEET_METADATA_1',
        race_date:DATE,venue_code:VENUE,source_url:context.sourceUrl,fetched_at:context.fetchedAt,verified_fields:[...fields]}};
      if(mode==='wrong-date')value.series_metadata_source.race_date='2026-12-04';
      if(mode==='wrong-venue')value.series_metadata_source.venue_code='03';
      if(mode==='wrong-provider')value.series_metadata_source.provider='OTHER';
      if(mode==='partial')return {grade:expected.grade,series_metadata_source:{...value.series_metadata_source,verified_fields:['grade']}};
      return value;
    },
    parseRaceCard:()=>assert.fail('six complete entrants must not trigger any per-race card parsing'),
    withRateLimitRetry:async fn=>fn(),
  };
  const fn=new Function(...Object.keys(dependencies),code+'\nreturn fetchAndSaveRaceCards;')(...Object.values(dependencies));
  const client={asServiceRole:{entities:{Race:entity('Race'),RaceEntry:entity('RaceEntry')}}};
  return {store,writes,requests,observations,errors,setMode:value=>{mode=value;},run:()=>fn(client,DATE,80000,[],errors)};
}

test('complete six-entrant cards still save metadata to all twelve races using only the existing 1R fetch',async t=>{
  const env=setup(t),before=structuredClone(env.store);
  const result=await env.run();
  assert.equal(result.skipped_venues,1);
  assert.equal(env.writes.length,1);assert.equal(env.writes[0].length,12);
  assert.deepEqual(env.requests,[{kind:'index',rno:0},{kind:'racelist',rno:1}]);
  assert.equal(env.observations.length,1);
  for(const row of env.store.Race){
    for(const field of fields)assert.equal(row[field],expected[field],`${row.race_number}R ${field}`);
    assert.deepEqual(row.series_metadata_source.verified_fields,fields);
    assert.equal(row.deadline,before.Race[row.race_number-1].deadline);
    assert.equal(row.status,before.Race[row.race_number-1].status);
    assert.equal(row.race_type,row.race_number>=10?'準優勝戦':'予選');
  }
  for(const patch of env.writes[0]){
    assert.equal('deadline'in patch,false);assert.equal('status'in patch,false);
  }
  assert.deepEqual(env.store.RaceEntry,before.RaceEntry);assert.deepEqual(env.errors,[]);
});

test('identical metadata does not save again when a later cycle fetches the 1R page anew',async t=>{
  const env=setup(t);await env.run();
  const afterFirst=structuredClone(env.store);
  t.mock.timers.setTime(NOW+5*60000);await env.run();
  assert.equal(env.writes.length,1);
  assert.deepEqual(env.store,afterFirst);
  assert.notEqual(env.observations[0].fetchedAt,env.observations[1].fetchedAt);
  assert.deepEqual(env.requests,[{kind:'index',rno:0},{kind:'racelist',rno:1},{kind:'index',rno:0},{kind:'racelist',rno:1}]);
  assert.deepEqual(env.errors,[]);
});

test('failed, mismatched or partial metadata observations retain already saved meeting data',async t=>{
  const env=setup(t);await env.run();
  const saved=structuredClone(env.store);
  for(const mode of ['wrong-date','wrong-venue','wrong-provider','fetch-failure','parse-failure','no-metadata','partial']){
    env.setMode(mode);await env.run();
    assert.deepEqual(env.store,saved,mode+' must preserve previous metadata, deadlines and results');
    assert.equal(env.writes.length,1,mode+' must not cause a rewrite');
  }
  assert.equal(env.requests.filter(request=>request.kind==='racelist').length,8);
  assert.ok(env.requests.filter(request=>request.kind==='racelist').every(request=>request.rno===1));
  assert.deepEqual(env.errors,[]);
});
