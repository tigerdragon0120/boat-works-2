// The archive accepts a forecast only when it was created before deadline-60s.
// A wider "no work" guard leaves a window in which a FINAL can never be saved,
// so every collector, saver and status check shares this one margin.
import {utcMs} from './v7FeatureObservation.js';

export const FORECAST_ELIGIBILITY_MS = 60000;
// Time for the capture, the write and its read-back receipt to land inside the
// eligibility cutoff. Exhibition published 98 seconds before the deadline must
// still produce a FINAL; a 90-second guard silently discarded that race.
export const FORECAST_SAVE_MARGIN_MS = 10000;
export const FORECAST_CAPTURE_CUTOFF_MS = FORECAST_ELIGIBILITY_MS + FORECAST_SAVE_MARGIN_MS;

export function forecastCaptureOpen(deadline, now = Date.now()) {
  const at = utcMs(deadline);
  return at != null && now < at - FORECAST_CAPTURE_CUTOFF_MS;
}

export function forecastCaptureClosesIn(deadline, now = Date.now()) {
  const at = utcMs(deadline);
  return at == null ? null : at - FORECAST_CAPTURE_CUTOFF_MS - now;
}