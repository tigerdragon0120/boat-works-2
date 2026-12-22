// Research observations historically run at :05/:15/... :55 JST, concurrently
// with the five-minute collection worker. Run the same independent worker inside
// that invocation only in the matching half of each 10-minute slot.
// This does not move the observation time or change the forecast or input lanes.
export function inlineResearchDue(started) {
  if (!Number.isFinite(started)) return false;
  const clock = new Date(started);
  if (!Number.isFinite(clock.getTime())) return false;
  const hour = (clock.getUTCHours() + 9) % 24;
  const minute = clock.getUTCMinutes();
  return hour >= 6 && hour <= 23 && minute % 10 >= 5;
}

const numberOrNull = value => value != null && Number.isFinite(Number(value)) ? Number(value) : null;
export function inlineResearchSummary(grouped = {}) {
  const research = grouped.research || {}, weather = grouped.weather || {};
  const features = research.phases?.features || {}, theories = research.phases?.theories || {};
  const weatherSkipped = weather.skipped === 'OUTSIDE_WINDOW';
  const weatherOk = weatherSkipped || (weather.ok === true && weather.complete === true);
  const researchComplete = research.ok === true && research.complete === true && !research.skipped;
  return {
    ok: researchComplete && weatherOk,
    status: research.skipped ? 'DEFERRED' : research.ok === false ? 'FAILED'
      : researchComplete && weatherOk ? 'COMPLETE' : 'PARTIAL',
    day: research.day || null,
    research_ok: research.ok === true,
    research_complete: researchComplete,
    research_skipped: research.skipped || null,
    features_created: numberOrNull(features.created),
    features_candidates: numberOrNull(features.candidates),
    features_ok: typeof features.ok === 'boolean' ? features.ok : null,
    theories_created: numberOrNull(theories.created),
    theories_candidates: numberOrNull(theories.candidates),
    theories_ok: typeof theories.ok === 'boolean' ? theories.ok : null,
    weather_ok: weatherSkipped ? null : typeof weather.ok === 'boolean' ? weather.ok : null,
    weather_status: weather.status || null,
    weather_skipped: weather.skipped || null,
    weather_saved: numberOrNull(weather.saved),
    weather_pending: numberOrNull(weather.pending),
  };
}

export async function runWithInlineResearch({primary, research, enabled = false,
  started = Date.now(), now = Date.now, log = () => {}} = {}) {
  if (typeof primary !== 'function') throw new Error('PRIMARY_REQUIRED');
  if (!enabled) return primary();
  if (!inlineResearchDue(started)) {
    const result = await primary();
    return {...result, body:{...result.body,research_followup:{skipped:'NON_RESEARCH_SLOT'}}};
  }
  const begin = now();
  let researchElapsedMs = null;
  // Both tasks ran concurrently under distinct existing locks before consolidation.
  // Keep failure isolation and await both, including after a primary exception.
  // Do not wait on research before persisting the collector's own completion status.
  const [p, r] = await Promise.allSettled([
    Promise.resolve().then(primary),
    Promise.resolve().then(async()=>{
      const start=now();
      try {
        if (typeof research !== 'function') throw new Error('RESEARCH_REQUIRED');
        return await research();
      } finally { researchElapsedMs=Math.max(0,now()-start); }
    }),
  ]);
  const summary = r.status === 'fulfilled'
    ? inlineResearchSummary(r.value)
    : {ok:false,status:'FAILED',reason:'INLINE_RESEARCH_THREW'};
  summary.elapsed_ms = researchElapsedMs;
  summary.total_elapsed_ms = Math.max(0, now() - begin);
  summary.slot_started_at = new Date(started).toISOString();
  try { log(summary); } catch {}
  if (p.status === 'rejected') throw p.reason;
  // Preserve the primary's HTTP code, status, and all collection/forecast fields.
  // Research is explicitly separate, not silently marked as successful.
  return {...p.value, body:{...p.value.body,research_followup:summary}};
}
