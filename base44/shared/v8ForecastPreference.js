// Display selection only. Never infer a model generation from arbitrary digits.
// Add an exact revision here when a new V8 model is released. A replay uses the
// same model generation, but callers keep its cohort separate from LIVE.
const RELEASES = Object.freeze({
  V8_FORECAST_1: 1,
  V8_FORECAST_2_SUM: 2,
  V8_FORECAST_3_SCENARIOS: 3,
  V8_FORECAST_4_RACER_PARAMETERS: 4,
  V8_FORECAST_5_RECENT_LANE: 5,
  V8_FORECAST_6_FINAL_SELECTION: 6,
  V8_FORECAST_7_HEAD_BALANCE: 7,
  V8_FORECAST_7_HEAD_COVERAGE: 7,
  V8_FORECAST_8_VENUE_SUJI: 8,
  V8_FORECAST_9_VENUE_WEATHER: 9,
  V8_FORECAST_10_EMPIRICAL_ENTRY: 10,
  V8_FORECAST_11_COURSE_FIRST: 11,
  V8_FORECAST_12_PLACEMENT_CALIBRATED: 12,
  V8_FORECAST_13_CONTEXT_JOINT: 13,
  V8_FORECAST_14_COURSE_MIXTURE: 14,
  V8_FORECAST_15_MEET_FORM: 15,
  V8_FORECAST_16_HIT_FIRST_12: 16,
  V9_FORECAST_1_ADAPTIVE: 17,
});
const GENERATIONS = new Map(Object.entries(RELEASES).flatMap(([revision, generation]) =>
  [[revision, generation], [revision + '_REPLAY_1', generation]]));
export const v8ForecastGeneration = revision => GENERATIONS.get(revision) ?? null;

const time = value => {
  if (typeof value !== 'string' || !value.trim()) return 0;
  let text = value.trim().replace(/(\.\d{3})\d+/, '$1');
  if (!/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) text += 'Z';
  const at = Date.parse(text);
  return Number.isFinite(at) ? at : 0;
};
export const forecastDisplayChronology = (a, b) =>
  time(a?.generated_at || a?.recorded_at || a?.created_date) - time(b?.generated_at || b?.recorded_at || b?.created_date)
  || time(a?.created_date) - time(b?.created_date)
  || String(a?.id).localeCompare(String(b?.id));
const displayKey = row => {
  const race = row?.race_key || row?.race_id;
  return race && row.stage ? `${row.record_mode === 'REPLAY' ? 'REPLAY' : 'LIVE'}:${race}:${row.stage}` : row?.id;
};

// A stale producer can append an older model after the current model. Within
// each race/stage, retain the newest explicitly known model, then its latest
// saved input. Unknown revisions cannot displace a known release. If a group
// contains only unknown/legacy revisions, preserve chronological selection.
// Generic external forecasts and first-BUY/settlement selectors do not use this.
export function preferredV8ForecastRows(rows, keyFn = displayKey, chronological = forecastDisplayChronology) {
  const selected = new Map();
  for (const row of [...(rows || [])].filter(row => row?.id).sort(chronological)) {
    const key = keyFn(row);
    if (key == null || key === '') continue;
    const current = selected.get(key);
    const generation = v8ForecastGeneration(row.revision), previous = v8ForecastGeneration(current?.revision);
    if (!current || (generation !== null && (previous === null || generation > previous))
      || generation === previous) selected.set(key, row);
  }
  return [...selected.values()];
}

// Views call this with one race/stage. Group first so accidental mixed-race
// inputs never compare unrelated model generations against each other.
export function preferredV8Forecast(rows) {
  return preferredV8ForecastRows(rows).sort(forecastDisplayChronology).at(-1) || null;
}
