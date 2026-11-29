import test from 'node:test';
import assert from 'node:assert/strict';
import {readResearchRows,selectLatestTheoryTrials} from '../src/components/liveV7/v8ResearchPagination.js';

const row = (index, extra={}) => ({id:'record-'+index,race_date:'2026-11-29',...extra});
function cursorEntity(rows, transportSize=200){
  const calls=[];
  return {calls,async filter(query,options){
    calls.push({query:structuredClone(query),options:structuredClone(options),binding:this});
    const offset=Number(options.cursor||0),size=Math.min(options.limit,transportSize);
    const items=rows.slice(offset,offset+size),has_more=offset+items.length<rows.length;
    return {items:structuredClone(items),has_more,next_cursor:has_more?String(offset+items.length):null};
  }};
}

test('more than 500 daily rows are all read and the query/entity binding remains stable',async()=>{
  const rows=Array.from({length:1207},(_,i)=>row(i));
  const entity=cursorEntity(rows),query={race_date:'2026-11-29'},progress=[];
  const actual=await readResearchRows(entity,query,{onProgress:p=>progress.push(p)});
  assert.deepEqual(actual,rows);assert.equal(entity.calls.length,7);
  assert.ok(entity.calls.every(call=>call.binding===entity&&call.query.race_date===query.race_date));
  assert.equal(entity.calls[0].options.cursor,undefined);
  assert.equal(entity.calls[6].options.cursor,'1200');
  assert.deepEqual(progress.at(-1),{pages:7,rowCount:1207,complete:true});
});

test('exactly 500 records with a confirmed last cursor are not treated as truncation',async()=>{
  const rows=Array.from({length:500},(_,i)=>row(i)),entity=cursorEntity(rows,500);
  assert.equal((await readResearchRows(entity,{}, {pageSize:500})).length,500);
  assert.equal(entity.calls.length,1);
});

test('short intermediate pages are continued until the explicit final cursor',async()=>{
  const entity=cursorEntity(Array.from({length:511},(_,i)=>row(i)),73);
  assert.equal((await readResearchRows(entity,{})).length,511);
  assert.equal(entity.calls.length,7);
});

test('identical boundary overlap is deduplicated without losing later records',async()=>{
  const pages=[
    {items:[row(1),row(2,{meta:{x:1,y:2}})],has_more:true,next_cursor:'next'},
    {items:[row(2,{meta:{y:2,x:1}}),row(3)],has_more:false,next_cursor:null},
  ];
  const actual=await readResearchRows({filter:async()=>pages.shift()},{});
  assert.deepEqual(actual.map(r=>r.id),['record-1','record-2','record-3']);
});

test('a duplicate ID with changed contents is never counted as a complete ledger',async()=>{
  const pages=[{items:[row(1)],has_more:true,next_cursor:'next'},
    {items:[row(1,{race_date:'2026-11-28'}),row(2)],has_more:false}];
  await assert.rejects(readResearchRows({filter:async()=>pages.shift()},{}),/内容が一致/);
});

test('malformed successful pages and rows fail instead of fabricating zero or partial totals',async()=>{
  for(const response of [[],null,{}, {items:[],has_more:'false'}, {items:[{}],has_more:false},
    {items:[{id:5}],has_more:false},{items:[],has_more:false,next_cursor:'unexpected'}]){
    await assert.rejects(readResearchRows({filter:async()=>response},{}));
  }
});

test('missing, repeated, and nonadvancing continuations are rejected',async()=>{
  for(const pages of [
    [{items:[row(1)],has_more:true,next_cursor:null}],
    [{items:[row(1)],has_more:true,next_cursor:'next'},{items:[row(2)],has_more:true,next_cursor:'next'}],
    [{items:[row(1)],has_more:true,next_cursor:'next'},{items:[row(1)],has_more:true,next_cursor:'changed'}],
    [{items:[],has_more:true,next_cursor:'next'}],
  ]) await assert.rejects(readResearchRows({filter:async()=>pages.shift()},{}),/次のページ/);
});

test('a failed later page never returns the first page as a successful total',async()=>{
  let reads=0;
  await assert.rejects(readResearchRows({filter:async()=>{
    if(++reads===1)return {items:[row(1)],has_more:true,next_cursor:'next'};
    throw new Error('network unavailable');
  }},{}),/network unavailable/);
});

test('runaway pagination and stalled requests remain bounded',async()=>{
  let reads=0;
  await assert.rejects(readResearchRows({filter:async()=>({items:[row(++reads)],has_more:true,next_cursor:String(reads)})},{},{maxPages:2}),/安全上限/);
  assert.equal(reads,2);
  await assert.rejects(readResearchRows({filter:()=>new Promise(()=>{})},{},{timeoutMs:5}),/時間内/);
});

const trial=(id,changes={})=>({id,race_key:'2026-11-29_06_03',stage:'FINAL',gender_model:'OPEN',
  generated_at:'2026-11-29T01:00:00Z',created_date:'2026-11-29T01:00:01Z',...changes});

test('theory selection retains one race and chooses latest within each stage regardless of transport order',()=>{
  const old=trial('old'),fresh=trial('fresh',{generated_at:'2026-11-29T10:10:00+09:00'}),other=trial('other',{race_key:'2026-11-29_06_04'});
  for(const rows of [[old,fresh,other],[other,fresh,old]]){
    const selected=selectLatestTheoryTrials(rows);
    assert.equal(selected.length,2);assert.equal(selected[0].id,'fresh');
  }
});

test('LOCK stays the preferred final stage and PRE/model filters remain separate',()=>{
  const rows=[trial('final',{generated_at:'2026-11-29T02:00:00Z'}),trial('lock',{stage:'LOCK'}),
    trial('pre',{stage:'PRE'}),trial('women',{gender_model:'WOMENS'}),trial('bad',{race_key:''})];
  assert.deepEqual(selectLatestTheoryTrials(rows).map(r=>r.id),['lock']);
  assert.deepEqual(selectLatestTheoryTrials(rows,{stage:'PRE'}).map(r=>r.id),['pre']);
  assert.deepEqual(selectLatestTheoryTrials(rows,{model:'WOMENS'}).map(r=>r.id),['women']);
});

test('equal generated times use saved time and a stable ID tie break',()=>{
  const rows=[trial('a'),trial('b'),trial('c',{created_date:'2026-11-29T01:01:00Z'})];
  assert.equal(selectLatestTheoryTrials(rows)[0].id,'c');
  assert.equal(selectLatestTheoryTrials(rows.slice(0,2).reverse())[0].id,'b');
});
