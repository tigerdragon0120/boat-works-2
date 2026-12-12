// Per-source access state for the official collectors.
// A 401/403 is an access restriction, not a transient failure: retrying it on
// every race wastes requests and ignores the source's terms. The refusal is
// remembered for a cooldown so later runs skip that source entirely, while a
// 404 (not published yet) is recorded separately and never blocks the source.
export const SOURCE_ACCESS_REVISION = 'SOURCE_ACCESS_1';
export const ACCESS_BLOCK_COOLDOWN_MS = 30 * 60 * 1000;

export const SOURCE_PROVIDERS = { BOATRACE: 'BOATRACE', BOATCAST: 'BOATCAST' };
export const SOURCE_OUTCOME = {
  ACQUIRED: 'ACQUIRED', NOT_PUBLISHED: 'NOT_PUBLISHED', BLOCKED: 'BLOCKED',
  FAILED: 'FAILED', DEFERRED: 'DEFERRED', REUSED: 'REUSED',
};

const time = value => {
  if (Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

export function emptySourceAccess() {
  return { revision: SOURCE_ACCESS_REVISION, providers: {} };
}

function providerRow(map, provider) {
  map.providers = map.providers || {};
  return map.providers[provider] || (map.providers[provider] = {});
}

/** True while a source that refused access is still inside its cooldown. */
export function isProviderBlocked(map, provider, now = Date.now()) {
  if (!map || map.revision !== SOURCE_ACCESS_REVISION) return false;
  const until = time(map.providers?.[provider]?.blocked_until);
  return until != null && until > now;
}

/**
 * Record one observed source outcome.
 * http_status 401/403 -> BLOCKED and a cooldown; 404 -> NOT_PUBLISHED (no block).
 */
export function noteProviderResult(map, provider, { http_status = null, outcome = null, now = Date.now() } = {}) {
  if (!map || map.revision !== SOURCE_ACCESS_REVISION || !provider) return map;
  const row = providerRow(map, provider);
  const status = Number.isInteger(http_status) ? http_status : null;
  const resolved = outcome || (status === 401 || status === 403 ? SOURCE_OUTCOME.BLOCKED
    : status === 404 ? SOURCE_OUTCOME.NOT_PUBLISHED : status === 200 ? SOURCE_OUTCOME.ACQUIRED : SOURCE_OUTCOME.FAILED);
  row.last_status = resolved;
  row.last_observed_at = new Date(now).toISOString();
  if (resolved === SOURCE_OUTCOME.BLOCKED) {
    row.last_http_status = status;
    row.blocked_until = new Date(now + ACCESS_BLOCK_COOLDOWN_MS).toISOString();
    row.blocked_count = Number(row.blocked_count || 0) + 1;
  } else if (resolved === SOURCE_OUTCOME.ACQUIRED) {
    row.blocked_until = null;
    row.last_success_at = new Date(now).toISOString();
  } else if (resolved === SOURCE_OUTCOME.NOT_PUBLISHED) {
    row.last_not_published_at = new Date(now).toISOString();
  }
  return map;
}

/** Read the day's access map. A failed read returns an empty map (never blocks). */
export async function readSourceAccess(sr, raceDate) {
  try {
    const page = await sr.V8ResearchDay.filter({ race_date: raceDate }, '-created_date', 3);
    const rows = Array.isArray(page) ? page : page?.items;
    const day = Array.isArray(rows) ? rows[0] : null;
    const saved = day?.source_access;
    return {
      day: day || null,
      map: saved?.revision === SOURCE_ACCESS_REVISION
        ? { revision: SOURCE_ACCESS_REVISION, providers: { ...(saved.providers || {}) } }
        : emptySourceAccess(),
    };
  } catch {
    return { day: null, map: emptySourceAccess() };
  }
}

/** Persist the access map beside the day's existing collection state. */
export async function saveSourceAccess(sr, day, map, raceDate) {
  if (!map) return false;
  try {
    if (day?.id) {
      const saved = await sr.V8ResearchDay.update(day.id, { source_access: map });
      return !!saved?.id;
    }
    if (typeof raceDate !== 'string' || !raceDate) return false;
    const created = await sr.V8ResearchDay.create({ race_date: raceDate, status: 'PENDING', source_access: map });
    return !!created?.id;
  } catch {
    return false;
  }
}