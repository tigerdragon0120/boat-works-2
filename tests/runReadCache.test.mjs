import test from 'node:test';
import assert from 'node:assert/strict';
import {createRunReadCache} from '../base44/shared/runReadCache.js';

test('the same ledger is read once per run', async () => {
  const cache=createRunReadCache();
  let calls=0;
  const load=async()=>{calls++;return [{id:'r1'}];};
  const [first,second]=await Promise.all([cache.once('race|2026-12-12',load),cache.once('race|2026-12-12',load)]);
  assert.equal(calls,1);
  assert.equal(first,second);
  await cache.once('race|2026-12-12',load);
  assert.equal(calls,1);
  assert.equal(cache.size(),1);
});

test('a failed read is not cached as an empty ledger', async () => {
  const cache=createRunReadCache();
  let calls=0;
  await assert.rejects(cache.once('entry|2026-12-12',async()=>{calls++;throw new Error('READ_FAILED');}));
  const rows=await cache.once('entry|2026-12-12',async()=>{calls++;return [{id:'e1'}];});
  assert.equal(calls,2);
  assert.equal(rows.length,1);
});