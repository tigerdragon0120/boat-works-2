// The save window must stay narrower than the archive eligibility cutoff.
// A 90-second guard previously discarded races whose exhibition landed 98s
// before the deadline, so no FINAL could ever be archived for them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {FORECAST_CAPTURE_CUTOFF_MS,FORECAST_ELIGIBILITY_MS,forecastCaptureOpen} from '../base44/shared/v8CaptureWindow.js';

const deadline='2026-12-14T09:35:00+09:00';
const at=offsetMs=>Date.parse(deadline)-offsetMs;

test('capture stays open inside the eligibility cutoff plus save margin', () => {
  assert.equal(FORECAST_CAPTURE_CUTOFF_MS,FORECAST_ELIGIBILITY_MS+10000);
  assert.equal(forecastCaptureOpen(deadline,at(98000)),true);
  assert.equal(forecastCaptureOpen(deadline,at(90000)),true);
  assert.equal(forecastCaptureOpen(deadline,at(71000)),true);
  assert.equal(forecastCaptureOpen(deadline,at(70000)),false);
  assert.equal(forecastCaptureOpen(deadline,at(30000)),false);
});

test('a missing or closed deadline never opens the window', () => {
  assert.equal(forecastCaptureOpen(null),false);
  assert.equal(forecastCaptureOpen('not-a-time'),false);
  assert.equal(forecastCaptureOpen(deadline,at(-1000)),false);
});