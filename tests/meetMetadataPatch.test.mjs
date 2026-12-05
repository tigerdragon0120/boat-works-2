import test from 'node:test';
import assert from 'node:assert/strict';
import {meetMetadataPatch} from '../base44/shared/meetMetadataPatch.js';

const race={race_date:'2026-12-05',venue_code:'11',deadline:'2026-12-05T10:28:00+09:00',status:'pre'};
const observed={grade:'G3',series_day:4,series_total_days:6,is_final_day:false,
  series_metadata_source:{provider:'BOATRACE_OFFICIAL',revision:'BOAT_MEET_METADATA_1',race_date:race.race_date,
    venue_code:'11',source_url:'https://www.boatrace.jp/owpc/pc/race/racelist?hd=20261205&jcd=11&rno=1',
    fetched_at:'2026-12-05T00:00:00Z',verified_fields:['grade','series_day','series_total_days','is_final_day']}};

test('only verified metadata changes, with no deadline or status side effects',()=>{
  const patch=meetMetadataPatch(race,observed);
  assert.deepEqual(Object.keys(patch).sort(),['grade','is_final_day','series_day','series_metadata_source','series_total_days']);
  assert.equal(patch.series_day,4);assert.equal(patch.series_total_days,6);assert.equal(patch.is_final_day,false);
  const saved={...race,...patch};
  assert.equal(saved.deadline,race.deadline);assert.equal(saved.status,race.status);
  const later={...observed,series_metadata_source:{...observed.series_metadata_source,fetched_at:'2026-12-05T00:05:00Z'}};
  assert.deepEqual(meetMetadataPatch(saved,later),{},'a newer fetch alone does not rewrite twelve races');
  assert.equal(meetMetadataPatch(saved,{...later,series_total_days:7}).series_total_days,7);
});

test('absent or mismatched official observations cannot update a race',()=>{
  for(const invalid of [null,{},...[
    {provider:'OTHER'},{revision:'old'},{race_date:'2026-12-04'},{venue_code:'02'},{verified_fields:[]},
  ].map(change=>({...observed,series_metadata_source:{...observed.series_metadata_source,...change}}))]){
    assert.deepEqual(meetMetadataPatch(race,invalid),{});
  }
});

test('partial observations preserve stored fields without asserting they were newly verified',()=>{
  const partial={...observed,series_day:null,series_total_days:null,is_final_day:null,
    series_metadata_source:{...observed.series_metadata_source,verified_fields:['grade']}};
  const patch=meetMetadataPatch({...race,series_day:4,series_total_days:6,is_final_day:false},partial);
  assert.deepEqual(Object.keys(patch).sort(),['grade','series_metadata_source']);
  assert.deepEqual(patch.series_metadata_source.verified_fields,['grade']);
  assert.equal({...race,series_day:4,...patch}.series_day,4);
  assert.equal(meetMetadataPatch({...race,...observed,series_metadata_source:undefined},observed).grade,'G3',
    'matching legacy values still gain confirmed provenance once');
});
