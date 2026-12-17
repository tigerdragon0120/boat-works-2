// ③ 研究スイープの保留: 同じ失敗を無限に繰り返さないため、単位ごとに試行を数え、
// 上限で保留(blocked)へ移して自動再試行から外す。保留は理由と時刻を残す。
import test from 'node:test';
import assert from 'node:assert/strict';
import {recordUnitFailure} from '../base44/shared/v8ResearchTableStore.js';

const UNIT = '2026-12-16_08_03|FINAL';
const meta = {race_key: '2026-12-16_08_03', stage: 'FINAL', reason: 'RESEARCH_READ_FAILED'};

test('失敗は上限(6回)まで再試行し、上限で保留へ移す', () => {
  const failures = new Map();
  const blocked = new Map();
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const out = recordUnitFailure(failures, blocked, UNIT, {...meta, now: 1000});
    assert.equal(out.attempts, attempt);
    assert.equal(out.blocked, false);
    assert.equal(failures.has(UNIT), true);
  }
  const capped = recordUnitFailure(failures, blocked, UNIT, {...meta, now: 2000});
  assert.equal(capped.attempts, 6);
  assert.equal(capped.blocked, true);
  assert.equal(failures.has(UNIT), false, '保留に移した単位は自動再試行の対象から外す');
  assert.equal(blocked.get(UNIT).attempts, 6);
  assert.equal(blocked.get(UNIT).blocked_reason, 'RESEARCH_READ_FAILED');
  assert.equal(blocked.get(UNIT).blocked_at, new Date(2000).toISOString());
  assert.equal(blocked.get(UNIT).race_key, '2026-12-16_08_03');
});

test('再試行の待ち時間は倍々で伸び、単位ごとに独立して数える', () => {
  const failures = new Map();
  const blocked = new Map();
  const now = Date.parse('2026-12-17T00:00:00Z');
  const waits = [];
  for (let attempt = 0; attempt < 4; attempt += 1) {
    recordUnitFailure(failures, blocked, UNIT, {...meta, now});
    waits.push(Date.parse(failures.get(UNIT).next_retry_at) - now);
  }
  assert.deepEqual(waits, [15000, 30000, 60000, 120000]);
  const other = '2026-12-16_08_04|FINAL';
  recordUnitFailure(failures, blocked, other, {...meta, race_key: '2026-12-16_08_04', now});
  assert.equal(failures.get(other).attempts, 1, '別の単位の試行数は混ざらない');
  assert.equal(failures.get(UNIT).attempts, 4);
});

test('保留の記録は理由を差し替えず、最後に失敗した理由を残す', () => {
  const failures = new Map();
  const blocked = new Map();
  for (let attempt = 0; attempt < 6; attempt += 1) {
    recordUnitFailure(failures, blocked, UNIT, {race_key: '2026-12-16_08_03', stage: 'FINAL',
      reason: attempt === 5 ? 'BATCH_READ_EXHAUSTED_BUDGET' : 'RESEARCH_READ_FAILED', now: 5000});
  }
  assert.equal(blocked.get(UNIT).blocked_reason, 'BATCH_READ_EXHAUSTED_BUDGET');
  assert.equal(blocked.size, 1);
});