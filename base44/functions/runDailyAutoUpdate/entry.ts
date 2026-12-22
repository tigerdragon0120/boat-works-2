// V8_FORECAST_15_MEET_FORM: use the shared meet-form forecast and selection policy.
// 共通取得処理はページ形式({items,next_cursor,has_more})を使うため0.8.60で実行する
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.60';
import { fetchHtml, parseRaceIndex, parseRaceCard, parseDeadlineTimes, parseSeriesName, parseResult, parseBeforeInfo, parseOdds3t, buildUrl, VENUE_MAP } from '../../shared/boatraceOfficialParser.js';
import { upsertRace, upsertEntry, dedupRace, dedupEntriesForRace, upsertResultOnly, upsertBoatcastResultAndVerify, collapseDuplicateRaceResults } from '../../shared/predictionService.js';
import { isWomensRace } from '../../shared/womensRace.js';
import { resolveRaceResult } from '../../shared/resultResolver.js';
import { computeLanePast10Stats } from '../../shared/lanePast10Engine.js';
import { buildRaceKey } from '../../shared/raceKey.js';
import { runV8LiveGeneration } from '../../shared/v8LiveGeneration.js';
import { selectLiveInputRaces, isSavedExhibitionComplete } from '../../shared/liveInputPriority.js';
import { forecastCaptureOpen } from '../../shared/v8CaptureWindow.js';
import { readV8Rows } from '../../shared/v8Repository.js';
import { planRaceCardEntries } from '../../shared/raceCardEntryPlan.js';
import { fetchOriginalExhibition } from '../../shared/originalExhibition.js';
import { buildCommittedExhibitionKey } from '../../shared/exhibitionInputKey.js';
import { fetchExhibitionSource } from '../../shared/exhibitionSource.js';
import { recordForecastMisses } from '../../shared/v8ForecastMiss.js';
import { readSourceAccess, saveSourceAccess, isProviderBlocked, noteProviderResult } from '../../shared/sourceAccessGate.js';
import { saveV8WeatherObservation } from '../../shared/v8WeatherEvidenceStore.js';
import { refreshOfficialDeadlines, hasConfirmedOfficialDeadline } from '../../shared/officialLiveDeadlines.js';
import { readResultCollectionPlan } from '../../shared/resultCollectionPlan.js';
import { syncFinishedRace } from '../../shared/resultRaceState.js';
import { isValidTrifecta } from '../../shared/resultEvidenceRules.js';
import { acquireLock, releaseLock } from '../../shared/concurrencyLock.js';
import { collectLiveOddsObservations } from '../../shared/v8OddsCollection.js';
import { createRunReadCache } from '../../shared/runReadCache.js';
import { parseOfficialMeetMetadata } from '../../shared/officialMeetMetadata.js';
import { meetMetadataPatch } from '../../shared/meetMetadataPatch.js';
import { runDailyAutoTick } from '../../shared/dailyAutoTick.js';
import { runCombinedLiveTick } from '../../shared/v8CombinedLiveTick.js';
import { runWithInlineResearch } from '../../shared/v8InlineResearchTick.js';
import { runV8ResearchObservations } from '../../shared/v8ResearchObservations.js';
import { runV7CollectWeather } from '../../shared/v7CollectWeather.js';
import { runResearchWithOptionalWeather } from '../../shared/creditSavingResearchTick.js';
import { runTwoStageTick } from '../../shared/v8TwoStageTick.js';
import { prepareForecastReferences } from '../../shared/v8ForecastOperations.js';
import { liveResponseStatus } from '../../shared/v8LiveStatus.js';
import { confirmFinalSaves } from '../../shared/finalRetryEvidence.js';
import { confirmedFetchKey, refetchDecision } from '../../shared/exhibitionRefetchGate.js';
import { V9_FORECAST_REVISION } from '../../shared/v9LiveForecast.js';

// final_retry の保存確認で読む項目。現行V9 LIVE正本の判定に必要な最小限だけを投影する。
const FINAL_EVIDENCE_FIELDS = ['id', 'race_key', 'race_id', 'race_date', 'stage', 'revision', 'record_mode',
  'deadline', 'generated_at', 'created_date', 'exhibition_complete', 'research_tickets', 'provenance'];
const RACE_EVIDENCE_FIELDS = ['id', 'race_key', 'deadline', 'exhibition_input_key', 'final_refresh_required'];
// 再読取(最大6秒)を final_retry の15秒枠の内側に必ず残す。
const FINAL_EVIDENCE_RESERVE_MS = 6500;

const num = (v: any) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const str = (v: any) => (v != null ? String(v).trim() : '');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Base44 Entity APIのRate limit(429)を指数バックオフで吸収
async function withRateLimitRetry<T>(fn: () => Promise<T>, maxRetries = 8, deadlineMs = Infinity): Promise<T> {
  let lastError: any;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (Date.now() >= deadlineMs) throw new Error('COLLECTOR_TIME_BUDGET');
    try {
      return await fn();
    } catch (e: any) {
      lastError = e;
      const msg = String(e?.message || e?.response?.data?.error || e || '');
      const isRateLimit = /rate\s*limit|too many requests|429/i.test(msg);
      if (!isRateLimit || attempt === maxRetries) throw e;
      const delay = Math.min(30000, 1000 * Math.pow(2, attempt));
      const wait = delay + Math.floor(Math.random() * 500);
      if (Date.now() + wait >= deadlineMs) throw e;
      await sleep(wait);
    }
  }
  throw lastError;
}

// Asia/Tokyo基準で本日日付取得
function getTodayJST(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
}
function getTomorrowJST(): string {
  // JSTの「今日」文字列を基準に暦日を1日進める。
  // JST時刻をDateへ再解釈してから再度timeZone変換すると、環境によって+9時間が二重適用され
  // 21時以降などに翌々日へずれることがあるため、UTCの暦日演算だけを使う。
  const today = getTodayJST();
  const [y, m, d] = today.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  const yy = next.getUTCFullYear();
  const mm = String(next.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(next.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}
function nowJSTTime(): string {
  return new Date().toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' });
}

function raceQuality(r: any) {
  return (r?.has_final ? 40 : 0) + (r?.exhibition_ready ? 30 : 0) +
    (r?.has_pre ? 20 : 0) + (r?.prediction_grade ? 5 : 0) + (r?.deadline ? 2 : 0);
}

function uniqueRacesByKey(races: any[]) {
  const byKey = new Map<string, any>();
  for (const race of races || []) {
    const key = String(race.race_key || buildRaceKey(race.race_date, race.venue_code, race.race_number));
    const current = byKey.get(key);
    if (!current || raceQuality(race) > raceQuality(current) ||
        (raceQuality(race) === raceQuality(current) &&
         String(race.updated_date || '') > String(current.updated_date || ''))) {
      byKey.set(key, race);
    }
  }
  return [...byKey.values()].sort((a, b) => String(a.deadline || '').localeCompare(String(b.deadline || '')));
}

function entryQuality(e: any) {
  return (e?.registration_number || e?.register_number ? 20 : 0) +
    (e?.player_name || e?.racer_name ? 10 : 0) +
    (e?.exhibition_time != null ? 8 : 0) +
    (e?.section_points != null || e?.section_finishes ? 2 : 0);
}

function uniqueEntriesByBoat(entries: any[]) {
  const byBoat = new Map<number, any>();
  for (const entry of entries || []) {
    const boat = Number(entry.boat_number);
    if (!Number.isFinite(boat) || boat < 1 || boat > 6) continue;
    const current = byBoat.get(boat);
    if (!current || entryQuality(entry) > entryQuality(current) ||
        (entryQuality(entry) === entryQuality(current) &&
         String(entry.updated_date || '') > String(current.updated_date || ''))) {
      byBoat.set(boat, entry);
    }
  }
  return [...byBoat.values()].sort((a, b) => Number(a.boat_number) - Number(b.boat_number));
}

// =====================================================
// STEP 1&6: 指定日付の番組表取得・保存
// =====================================================
async function fetchAndSaveRaceCards(base44: any, raceDate: string, timeBudgetMs: number, logs: string[], errors: string[], warnings: string[] = [], cache: any = null) {
  const sr = base44.asServiceRole.entities;
  const startTime = Date.now();

  const indexUrl = buildUrl('index', raceDate, '', 0);
  const indexRes = await fetchHtml(indexUrl, 0, {timeoutMs:6000, deadlineMs:startTime + timeBudgetMs});
  if (!indexRes.ok) {
    errors.push(`レース指数取得失敗: HTTP ${indexRes.status}`);
    return { venues: 0, races: 0, entries: 0, skipped: 0, errors };
  }
  const venues = parseRaceIndex(indexRes.html);
  logs.push(`${raceDate} 開催場${venues.length}場検出`);

  let totalRaces = 0, totalEntries = 0, skippedVenues = 0;

  // 出走表は日付単位で1回だけ読み、場ごとに振り分ける。場ごとに読むと
  // 開催場数×2回の読取になり、アプリ全体の読取上限(60秒あたり)へ到達していた。
  // どちらかが0件の日は「空の台帳」とみなさず、従来どおり場ごとに読み直す。
  const venueKey = (value: any) => String(value ?? '').padStart(2, '0');
  const racesByVenue = new Map<string, any[]>(), entriesByVenue = new Map<string, any[]>();
  let dayLedgerReady = false;
  try {
    const budget = startTime + timeBudgetMs;
    // 同一実行内の他フェーズが読んだ台帳を再利用する(読取上限対策)。
    const loadLedger = (key: string, entity: any, sort: string, maxPages: number) => {
      const read = () => readV8Rows(entity, {race_date:raceDate}, {budget,maxPages,sort});
      return cache ? cache.once(key, read) : read();
    };
    const [dayRaces, dayEntries] = await Promise.all([
      loadLedger('race|' + raceDate, sr.Race, 'race_number', 6),
      loadLedger('entry|' + raceDate, sr.RaceEntry, 'boat_number', 12),
    ]);
    dayLedgerReady = dayRaces.length > 0 && dayEntries.length > 0;
    for (const row of dayRaces) {
      const key = venueKey(row.venue_code);
      if (!racesByVenue.has(key)) racesByVenue.set(key, []);
      racesByVenue.get(key)!.push(row);
    }
    for (const row of dayEntries) {
      const key = venueKey(row.venue_code);
      if (!entriesByVenue.has(key)) entriesByVenue.set(key, []);
      entriesByVenue.get(key)!.push(row);
    }
    if (dayLedgerReady) logs.push(`${raceDate} 出走表を日付単位で読取（${dayRaces.length}R/${dayEntries.length}艇）`);
  } catch {
    dayLedgerReady = false;
  }

  for (const venue of venues) {
    if (Date.now() - startTime > timeBudgetMs - 5000) {
      logs.push(`時間予算到達 — 残り${venues.length - venues.indexOf(venue)}場は次回継続`);
      break;
    }

    const venueCode = venue.venue_code;
    const venueName = venue.venue_name;
    let existingRaces: any[] = [], existingEntries: any[] = [];
    if (dayLedgerReady) {
      existingRaces = racesByVenue.get(venueKey(venueCode)) || [];
      existingEntries = entriesByVenue.get(venueKey(venueCode)) || [];
    } else {
      try {
        const budget = startTime + timeBudgetMs;
        [existingRaces, existingEntries] = await Promise.all([
          readV8Rows(sr.Race, {race_date:raceDate,venue_code:venueCode}, {budget,maxPages:3,sort:'race_number'}),
          readV8Rows(sr.RaceEntry, {race_date:raceDate,venue_code:venueCode}, {budget,maxPages:8,sort:'boat_number'}),
        ]);
      } catch {
        errors.push(venueName + ': 既存出走表を最後まで確認できないため保存を保留');
        continue;
      }
    }
    const raceKeyCounts = new Map<string, number>();
    for (const race of existingRaces) {
      const key = String(race.race_key || buildRaceKey(raceDate, venueCode, race.race_number));
      raceKeyCounts.set(key, (raceKeyCounts.get(key) || 0) + 1);
    }
    if ([...raceKeyCounts.values()].some((count) => count > 1)) {
      errors.push(venueName + ': レースの重複を確認したため出走表保存を保留');
      continue;
    }
    const entrySlots = new Set<string>(), ambiguousRaceNos = new Set<number>();
    for (const e of existingEntries) {
      const rno = Number(e.race_number), slot = rno + '_' + Number(e.boat_number);
      if(entrySlots.has(slot))ambiguousRaceNos.add(rno);
      entrySlots.add(slot);
    }
    for(const rno of ambiguousRaceNos)errors.push(venueName + ' R' + rno + ': 出走表重複を保持して再保存を保留');

    let deadlineTimes: Array<string | null> = [];
    const validClock = (value: any) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
    let seriesName = '';
    let seriesMetadata: any = null;
    let firstRaceCardHtml: string | null = null;
    try {
      const schedUrl = buildUrl('racelist', raceDate, venueCode, 1);
      const sched = await fetchHtml(schedUrl, 0, {timeoutMs:6000, deadlineMs:startTime + timeBudgetMs});
      if (sched.ok) {
        firstRaceCardHtml = sched.html;
        deadlineTimes = parseDeadlineTimes(sched.html);
        seriesName = parseSeriesName(sched.html);
        seriesMetadata = parseOfficialMeetMetadata(sched.html, {raceDate,venueCode,sourceUrl:schedUrl,fetchedAt:new Date().toISOString()});
      }
    } catch {}
    // 開催大会名から女子戦かどうかを判定する(V6.5の対象判定に使用)
    const venueIsWomens = seriesName ? isWomensRace({ series_name: seriesName }) : false;

    const deadlineFixes: any[] = [];
    for (const er of existingRaces) {
      const rn = Number(er.race_number);
      const t = deadlineTimes[rn - 1];
      if (!rn || !validClock(t)) continue;
      if (['finished','cancelled'].includes(er.status) || hasConfirmedOfficialDeadline(er,{date:raceDate})) continue;
      const correctDeadline = `${raceDate}T${t}:00+09:00`;
      if (Date.parse(er.deadline) !== Date.parse(correctDeadline)) deadlineFixes.push({ race:er, deadline:correctDeadline });
    }
    for (const fix of deadlineFixes) {
      const old=fix.race;
      // A concurrently refreshed live deadline or completed race must win over
      // this HTML snapshot, even when it arrived after the initial card read.
      await sr.Race.updateMany({id:old.id,deadline:old.deadline??null,status:old.status,
        ...(old.updated_date?{updated_date:old.updated_date}:{})},{$set:{deadline:fix.deadline}})
        .catch((e:any)=>errors.push(`${venueName}: 締切補正 ${e.message}`));
    }

    // Reuse the already-fetched 1R page, including when all six entrants are
    // present. Missing values cannot erase prior metadata; unchanged values
    // cause no writes. Deadlines, results and prediction receipts are separate.
    const seriesFixes = existingRaces.flatMap((r: any) => {
      const patch: any = meetMetadataPatch(r,seriesMetadata);
      if (seriesName && (r.series_name !== seriesName || r.is_womens !== venueIsWomens)) {
        patch.series_name=seriesName;patch.is_womens=venueIsWomens;
      }
      if (/準優勝戦/.test(r.race_name||'') && r.race_type==='優勝戦') patch.race_type='準優勝戦';
      return Object.keys(patch).length ? [{id:r.id,...patch}] : [];
    });
    if (seriesFixes.length) {
      await sr.Race.bulkUpdate(seriesFixes).catch((e: any) => errors.push(`${venueName}: 開催情報保存 ${e.message}`));
    }

    // 6艇揃っているレースは再取得しない。
    // 以前は「節間成績が空ならracelistを再取得」としていたが、1Rなど今節成績が
    // まだ存在しないレースは節間値がnullのままなので、5分ごとに12R/72艇を丸ごと
    // 書き直し続けて1日の書き込み上限に達し、自動更新そのものが停止していた。
    // 節間成績は出走表の取得時に取り込み、欠けた分はレースを開いた時の
    // fetchOnlineData('section')で補完する。
    const entriesByRace: Record<string, any[]> = {};
    for (const e of existingEntries) {
      const rn = String(e.race_number);
      if (!entriesByRace[rn]) entriesByRace[rn] = [];
      entriesByRace[rn].push(e);
    }
    // 6艇未満のレースに加えて、全国勝率が欠けているレースも再取得する。
    // 公式出走表は新人など平均ST未公表の選手で「F1 L0 - 2.11 …」とSTが記号になり、
    // 以前はその選手の全国・当地・モーター・ボートの全項目が欠落したまま保存されていた。
    // 値を取得できた時点でこの条件は満たなくなるため、再取得は1回で収束する。
    const targetRaceNos = Array.from({ length: 12 }, (_, i) => i + 1).filter(
      (rno) => {
        if(ambiguousRaceNos.has(rno))return false;
        const rows = entriesByRace[String(rno)] || [];
        return rows.length < 6 || rows.some((e: any) => e.national_win_rate == null);
      },
    );
    if (!targetRaceNos.length) {
      skippedVenues++;
      continue;
    }

    const parsedCards: any[] = [];
    for (let i = 0; i < targetRaceNos.length; i += 4) {
      if (Date.now() - startTime > timeBudgetMs - 5000) break;
      const batch = targetRaceNos.slice(i, i + 4);
      const got = await Promise.all(batch.map(async (rno) => {
        try {
          const res = rno === 1 && firstRaceCardHtml ? {ok:true, html:firstRaceCardHtml, status:200}
            : await fetchHtml(buildUrl('racelist', raceDate, venueCode, rno), 0, {timeoutMs:6000, deadlineMs:startTime + timeBudgetMs});
          if (!res.ok) return { rno, error: `HTTP ${res.status}` };
          const parsed = parseRaceCard(res.html, raceDate, venueCode, venueName, rno);
          const race = parsed.data?.venues?.[0]?.races?.[0];
          if (!parsed.ok || !race || !Array.isArray(race.entries) || race.entries.length !== 6) {
            return { rno, error: `解析失敗 ${(parsed.errors || []).join('; ')}` };
          }
          return { rno, race };
        } catch (e: any) {
          return { rno, error: e.message };
        }
      }));
      for (const g of got) {
        if (g.error) warnings.push(`${venueName} R${g.rno} 番組取得失敗: ${g.error}`);
        else parsedCards.push(g);
      }
    }

    if (!parsedCards.length) continue;

    const existingRaceByNo = new Map(existingRaces.map((r: any) => [Number(r.race_number), r]));
    const raceByNo = new Map<number, any>();

    for (const { rno, race } of parsedCards) {
      const raceKey = buildRaceKey(raceDate, venueCode, rno);
      const t = deadlineTimes[rno - 1] || race.deadline_time;
      const doc: any = {
        ...meetMetadataPatch({race_date:raceDate,venue_code:venueCode},seriesMetadata),
        race_key: raceKey,
        race_date: raceDate,
        venue_code: venueCode,
        venue: venueName,
        venue_name: venueName,
        race_number: rno,
        sync_source: 'online_auto',
        status: existingRaceByNo.get(rno)?.status || 'scheduled',
      };
      if (race.race_name) doc.race_name = race.race_name;
      if (race.race_type) doc.race_type = race.race_type;
      if (validClock(t)) doc.deadline = `${raceDate}T${t}:00+09:00`;
      if (seriesName) {
        doc.series_name = seriesName;
        doc.is_womens = venueIsWomens;
      }
      // 1件の保存失敗(429等)で自動更新の実行全体を落とさない。失敗分は次回実行で補完する。
      let saved: any = null;
      try {
        // Recheck the exact race key; do not call the automatic deletion/merge path.
        const current = await readV8Rows(sr.Race,{race_key:raceKey},{budget:startTime+timeBudgetMs,maxPages:3});
        if(current.length>1)throw new Error('RACE_IDENTITY_AMBIGUOUS');
        const old=current[0];
        if(old&&(old.race_date!==raceDate||String(old.venue_code).padStart(2,'0')!==venueCode||Number(old.race_number)!==rno))throw new Error('RACE_IDENTITY_CONFLICT');
        if(old){
          if(doc.deadline&&!['finished','cancelled'].includes(old.status)&&!hasConfirmedOfficialDeadline(old,{date:raceDate})
            &&Date.parse(old.deadline)!==Date.parse(doc.deadline)){
            await sr.Race.updateMany({id:old.id,deadline:old.deadline??null,status:old.status,
              ...(old.updated_date?{updated_date:old.updated_date}:{})},{$set:{deadline:doc.deadline}});
          }
          // Deadline updates have their own conditional guard. Card metadata
          // cannot undo a live correction or change the race's current status.
          const metadata={...doc};delete metadata.deadline;delete metadata.status;
          saved=await sr.Race.update(old.id,metadata);
        }else saved=await sr.Race.create(doc);
      } catch(e: any) {
        errors.push(venueName + ' R' + rno + ': Race保存を保留 ' + String(e?.message||'READ_OR_WRITE_FAILED').slice(0,100));
      }
      if (saved) raceByNo.set(rno, saved);
    }
    const incomingEntries: any[] = [];

    for (const { rno, race } of parsedCards) {
      const savedRace: any = raceByNo.get(rno);
      if (!savedRace?.id) { errors.push(`${venueName} R${rno}: Race保存確認失敗`); continue; }
      const raceKey = buildRaceKey(raceDate, venueCode, rno);
      for (const e of race.entries) {
        const entryData: any = {
          race_id: savedRace.id, race_key: raceKey, race_date: raceDate, venue_code: venueCode, race_number: rno,
          boat_number: e.boat_number,
          player_name: e.player_name, racer_name: e.player_name,
          register_number: e.registration_number, registration_number: e.registration_number,
          is_absent: false, is_scratched: false,
        };
        const optional: any = {
          player_class: e.player_class, grade_class: e.player_class,
          national_win_rate: e.national_win_rate, local_win_rate: e.local_win_rate,
          national_f2_rate: e.national_2rate, national_2rate: e.national_2rate,
          national_f3_rate: e.national_3rate, national_3rate: e.national_3rate,
          local_f2_rate: e.local_2rate, local_2rate: e.local_2rate,
          local_f3_rate: e.local_3rate, local_3rate: e.local_3rate,
          motor_number: e.motor_number, motor_f2_rate: e.motor_2rate, motor_2rate: e.motor_2rate,
          motor_f3_rate: e.motor_3rate, motor_3rate: e.motor_3rate,
          boat_number_id: e.boat_number_id, boat_f2_rate: e.boat_2rate, boat_2rate: e.boat_2rate,
          boat_f3_rate: e.boat_3rate, boat_3rate: e.boat_3rate,
          f_count: e.f_count, l_count: e.l_count, avg_st: e.avg_st,
          section_points: e.section_points,
          section_finishes: e.section_finishes,
          section_st: e.section_st,
          section_momentum: e.section_momentum,
        };
        for (const [k, v] of Object.entries(optional)) if (v !== null && v !== undefined && v !== '') entryData[k] = v;
        incomingEntries.push(entryData);
      }
    }

    if(!incomingEntries.length)continue;
    let freshEntries: any[] = [];
    try {
      const keys=[...new Set(incomingEntries.map(row=>row.race_key))],ids=[...new Set(incomingEntries.map(row=>row.race_id))];
      const budget=startTime+timeBudgetMs;
      const [byKey,byId]=await Promise.all([
        readV8Rows(sr.RaceEntry,{race_key:{$in:keys}},{budget,maxPages:8}),
        readV8Rows(sr.RaceEntry,{race_id:{$in:ids}},{budget,maxPages:8}),
      ]);
      freshEntries=[...new Map([...byKey,...byId].map(row=>[row.id,row])).values()];
    } catch {
      errors.push(venueName + ': 保存直前の出走表再照合に失敗したため艇の追加・更新を保留');
      continue;
    }
    const entryPlan=planRaceCardEntries(freshEntries,incomingEntries);
    for(const held of entryPlan.held)errors.push(venueName + ': ' + held.race_key + ' ' + held.reason + '（既存行を保持）');
    const entryCreates=entryPlan.creates,entryUpdates=entryPlan.updates;
    if (entryCreates.length) await withRateLimitRetry(() => sr.RaceEntry.bulkCreate(entryCreates), 1, startTime + timeBudgetMs)
      .catch((e: any) => errors.push(`${venueName}: RaceEntry作成 ${e.message}`));
    if (entryUpdates.length) await withRateLimitRetry(() => sr.RaceEntry.bulkUpdate(entryUpdates), 1, startTime + timeBudgetMs)
      .catch((e: any) => errors.push(`${venueName}: RaceEntry更新 ${e.message}`));

    // Preserve raw duplicate history. Ambiguous slots are held, never deleted here.
    totalRaces += new Set([...entryCreates,...entryUpdates].map(row=>row.race_key)).size;
    totalEntries += entryCreates.length + entryUpdates.length;
    logs.push(venueName + ': 出走表 新規' + entryCreates.length + '艇 / 更新' + entryUpdates.length + '艇');
  }

  return { venues: venues.length, races: totalRaces, entries: totalEntries, skipped_venues: skippedVenues, errors };
}

// =====================================================
// STEP 4: 指定日付の結果取得・保存
// =====================================================
async function fetchAndSaveResults(base44: any, raceDate: string, timeBudgetMs: number, logs: string[], errors: string[], warnings: string[] = []) {
  const sr = base44.asServiceRole.entities;
  const startTime = Date.now(), deadlineMs = startTime + timeBudgetMs;
  // A complete ledger is required: an unread page is not an empty result set.
  const plan = await readResultCollectionPlan(base44, {raceDate, deadlineMs, now:startTime});
  const races = plan.candidates;
  let fetched = 0, boatcastCount = 0, localCount = 0, repaired = 0, attempted = 0;
  let pending = 0;
  logs.push(`結果取得: 対象${plan.total}R・取得候補${races.length}R・状態同期${plan.status_repairs.length}R・中止/順延除外${plan.cancelled}R`);
  for (const held of plan.held) {
    warnings.push(`${held.race_key}: 結果の照合を保留（${held.reason}）`);
  }

  // A previous result save may have succeeded while Race.status failed.
  // Repair only from a matching official result, preserving cancellation state.
  for (const {race, result} of plan.status_repairs) {
    if (Date.now() >= deadlineMs) break;
    try { await syncFinishedRace(sr, race, result); repaired++; }
    catch (e: any) { errors.push(`${race.race_key}: 確定結果の状態同期を再試行（${e?.message || 'SAVE_FAILED'}）`); }
  }

  for (const race of races) {
    if (Date.now() >= deadlineMs) {
      logs.push(`結果取得: 時間予算到達 — 残り${races.length - attempted}Rは次回再取得`);
      break;
    }
    attempted++;
    const venueCode = race.venue_code, raceNumber = race.race_number;
    const venueName = race.venue_name || race.venue || VENUE_MAP[venueCode] || venueCode;
    const boatcastResult = await resolveRaceResult(race, {deadlineMs, timeoutMs:6000});
    const completeBoatcast = boatcastResult.source === 'BOATCAST'
      && boatcastResult.complete !== false
      && isValidTrifecta(boatcastResult.result?.result_trifecta)
      && Number.isFinite(Number(boatcastResult.result?.payout)) && Number(boatcastResult.result.payout) > 0;
    if (completeBoatcast) {
      try {
        const saved = await upsertBoatcastResultAndVerify(base44, race, boatcastResult, {verifyLegacy:false});
        if (!saved?.saved) throw new Error('RESULT_NOT_SAVED');
        fetched++; boatcastCount++;
        logs.push(`${venueName} R${raceNumber}: BOATCAST結果 ${boatcastResult.result.result_trifecta} ¥${boatcastResult.result.payout} (${boatcastResult.result.popular_trifecta || '-'})`);
      } catch (e: any) {
        // A storage failure must not trigger another source/write in the same pass.
        errors.push(`${venueName} R${raceNumber}: 結果の保存・状態同期を再試行（${e?.message || 'SAVE_FAILED'}）`);
      }
      continue;
    }

    // Only acquisition gaps fall back to the official result HTML.
    const url = buildUrl('raceresult', raceDate, venueCode, raceNumber);
    const res = await fetchHtml(url, 0, {timeoutMs:6000, deadlineMs});
    if (!res.ok) {
      pending++;
      warnings.push(`${venueName} R${raceNumber}: 確定結果を再取得待ち（BOATCAST: ${boatcastResult.reason || 'RESULT_INCOMPLETE'} / 公式: ${res.status ? 'HTTP_' + res.status : 'FETCH_FAILED'}）`);
      continue;
    }
    const parsed = parseResult(res.html, raceDate, venueCode, venueName);
    const result = parsed.ok ? parsed.data?.venues?.[0]?.results?.[0] : null;
    if (!result || !isValidTrifecta(result.result_trifecta) || !(Number(result.payout) > 0)) {
      pending++;
      logs.push(`${venueName} R${raceNumber}: 確定結果の公開待ち（次回再取得）`);
      continue;
    }
    result.race_number = raceNumber;
    try {
      const saved = await upsertResultOnly(base44, race, {
        result_trifecta: result.result_trifecta,
        finish_order: result.finish_order || [], payout: result.payout,
        payouts: result.payouts || null, fetched_at: new Date().toISOString(),
      });
      if (!saved) throw new Error('RESULT_NOT_SAVED');
        // RacerRaceHistory蓄積(LOCAL)
        const raceEntries = await sr.RaceEntry.filter({ race_id: race.id }, 'boat_number', 6).catch(() => []);
        const entryByBoat = new Map(raceEntries.map((e: any) => [e.boat_number, e]));
        const histCreates: any[] = [];
        const histUpdates: any[] = [];

        const existingHists = await sr.RacerRaceHistory.filter({ race_date: raceDate, venue_code: venueCode, race_number: raceNumber }, 'race_number', 10).catch(() => []);
        const histByReg = new Map(existingHists.map((h: any) => [h.registration_number, h]));

        for (const pe of result.entries || []) {
          const bn = num(pe.boat_number);
          if (!bn) continue;
          const re = entryByBoat.get(bn);
          const reg = str(re?.registration_number || re?.register_number || pe.registration_number);
          if (!reg || !/^\d{4}$/.test(reg)) continue;

          const histDoc: any = {
            registration_number: reg, race_date: raceDate, venue_code: venueCode, race_number: raceNumber,
            boat_number: bn, finish_order: num(pe.finish_order) || undefined,
            st: num(pe.st) ?? undefined, winning_method: str(pe.winning_method) || undefined,
            race_time: str(pe.race_time) || undefined,
          };
          const old = histByReg.get(reg);
          if (old) histUpdates.push({ id: old.id, ...histDoc });
          else histCreates.push(histDoc);
        }

        if (histCreates.length) await sr.RacerRaceHistory.bulkCreate(histCreates).catch(() => {});
        if (histUpdates.length) await sr.RacerRaceHistory.bulkUpdate(histUpdates).catch(() => {});

        // 天候情報でRace更新
        if (result.weather || result.wind_speed != null || result.water_temp != null) {
          const raceUpdate: any = {};
          if (result.weather) raceUpdate.weather = result.weather;
          if (result.wind_speed != null) raceUpdate.wind_speed = result.wind_speed;
          if (result.water_temp != null) raceUpdate.water_temp = result.water_temp;
          if (result.air_temp != null) raceUpdate.air_temp = result.air_temp;
          if (result.wave_height != null) raceUpdate.wave_height = result.wave_height;
          await sr.Race.update(race.id, raceUpdate).catch(() => {});
        }

      fetched++; localCount++;
      logs.push(`${venueName} R${raceNumber}: LOCAL結果 ${result.result_trifecta} ¥${result.payout}`);
    } catch (e: any) {
      errors.push(`${venueName} R${raceNumber}: 結果の保存・状態同期を再試行（${e?.message || 'SAVE_FAILED'}）`);
    }
  }
  const deferred = races.length - attempted + plan.status_repairs.length - repaired;
  if (pending || deferred) logs.push(`結果取得: 公開/再取得待ち${pending}R・次回処理${deferred}R`);
  logs.push(`結果取得: BOATCAST=${boatcastCount}R LOCAL=${localCount}R 状態同期=${repaired}R`);
  return {total:plan.total, fetched, skipped:plan.skipped, boatcast:boatcastCount, local:localCount,
    repaired, attempted, pending, deferred, cancelled:plan.cancelled, partial:pending > 0 || deferred > 0 || plan.held.length > 0, errors};
}

// =====================================================
// STEP 2: 展示データ取得(FINAL生成はしない・オッズ取得後に生成)
// =====================================================
async function fetchAndSaveExhibition(base44: any, raceDate: string, timeBudgetMs: number, logs: string[], errors: string[], options: any = {}, warnings: string[] = []) {
  const sr = base44.asServiceRole.entities;
  const startTime = Date.now();

  // 同一実行内の他フェーズが読んだ台帳を再利用する(読取上限対策)。
  const cache = options.cache || null;
  const readRaces = () => sr.Race.filter({ race_date: raceDate }, 'deadline', 5000);
  const allRaces = uniqueRacesByKey(await (cache ? cache.once('race|' + raceDate, readRaces) : readRaces()));
  // 締切間近のレースへ取得枠を集中させる。予定収集の対象期間は既定より狭く取る。
  const races = options.liveOnly
    ? selectLiveInputRaces(allRaces, startTime, {horizonMinutes: Number(options.horizonMinutes) || 60})
    : allRaces;
  // 締切前にFINALを保存できなかった原因を1レース1件で残す(事後検証とは分離)。
  const misses: any[] = [];
  const noteMiss = (race: any, reason: string, detail: any = {}) => {
    const deadlineMs = Date.parse(race?.deadline || '');
    misses.push({race_key: race?.race_key, race_date: raceDate, venue_code: race?.venue_code,
      race_number: race?.race_number, deadline: race?.deadline || null, reason,
      seconds_before_deadline: Number.isFinite(deadlineMs) ? Math.round((deadlineMs - Date.now()) / 1000) : null,
      ...detail});
  };

  // 出走表は対象レース分を1回だけまとめて読み、レースごとの再読取を廃止する。
  // 台帳で確認できないレースだけ個別に読み直す(空を空と決めつけない)。
  let entryIndex: Map<string, any[]> | null = null;
  const readRaceEntries = async (raceKey: string): Promise<any[]> => {
    if (entryIndex == null) {
      const keys = [...new Set(races.map((race: any) => String(race.race_key || '')).filter(Boolean))];
      const rows = keys.length
        ? await readV8Rows(sr.RaceEntry, {race_key:{$in:keys}},
            {budget:Math.min(startTime + timeBudgetMs, Date.now() + 12000), maxPages:12, sort:'boat_number'})
        : [];
      entryIndex = new Map();
      for (const row of rows) {
        const key = String(row.race_key || '');
        if (!key) continue;
        if (!entryIndex.has(key)) entryIndex.set(key, []);
        entryIndex.get(key)!.push(row);
      }
    }
    const hit = entryIndex.get(raceKey) || [];
    if (hit.length) return hit;
    const single = await readV8Rows(sr.RaceEntry, {race_key:raceKey},
      {budget:Math.min(startTime + timeBudgetMs, Date.now() + 8000), maxPages:2, sort:'-updated_date'});
    entryIndex.set(raceKey, single);
    return single;
  };
  let fetched = 0;
  // 展示が揃ったレースは、この回の最後にV8のFINAL判定へ回す。
  // 締切15分以内に展示が揃ったレースは、次回を待たずこの場で生成する。
  const forecastReadyKeys = new Set<string>();
  const URGENT_FINAL_WINDOW_MS = 15 * 60 * 1000;
  let urgentFinalRaces = 0;
  // 取得先ごとのアクセス状態。403を受けた取得先はクールダウン中スキップし、
  // 全レースで同じ拒否を繰り返さない(公式のアクセス制限に従う)。
  const access = await readSourceAccess(sr, raceDate);
  let primaryAccessDenied = isProviderBlocked(access.map, 'BOATRACE', startTime);
  let backupBlocked = isProviderBlocked(access.map, 'BOATCAST', startTime);
  const outcomeCounts: any = { blocked: 0, not_published: 0, failed: 0 };
  // 同一実行内で「取得窓内に取得し、保存を確認できた」レース。統合候補(step=auto_tick)が
  // この set を全レーンで共有し、重複要求だけを省略する。失敗・未公開・429/503は入らない。
  const fetchedKeys: Set<string> | null = options.fetched || null;
  // 即時FINALの保存結果は入力keyとは別に持つ。未保存のレースは2回目で必ず再取得し、
  // 統合tickの final_retry で予想を作り直す(pendingFinal)。保存できたら finalSaved に入れる。
  const finalSavedKeys: Set<string> | null = options.finalSaved || null;
  const pendingFinalKeys: Set<string> | null = options.pendingFinal || null;
  let alreadyFetched = 0;

  for (const race of races) {
    if (Date.now() - startTime > timeBudgetMs) {
      warnings.push('展示取得の時間枠に達したため、残りのレースは次回に再取得します');
      break;
    }
    if (race.status === 'finished' || race.status === 'cancelled') continue;

    // 直前情報は締切の60分前〜締切30分後まで取得する（遅延・復旧時も回収）。
    // 一度展示READYになったレースも、FINAL生成直前は再取得する。
    // 進入変更・展示ST修正があれば、この直後のオッズ+FINAL処理で全予想を作り直す。
    if (!race.deadline) continue;
    const deadlineMs = new Date(race.deadline).getTime();
    if (!Number.isFinite(deadlineMs)) continue;
    const nowMs = Date.now();
    if (options.liveOnly && !forecastCaptureOpen(race.deadline, nowMs)) continue;
    if (nowMs < deadlineMs - 60 * 60 * 1000 || nowMs > deadlineMs + 30 * 60 * 1000) continue;
    const inFinalRefreshWindow = nowMs >= deadlineMs - 12 * 60 * 1000 && nowMs <= deadlineMs - 1 * 60 * 1000;
    // Page/manual collection can have saved values before the commit marker was
    // introduced. READY alone must not postpone the source-confirmed repair.
    const savedCommitAt = Date.parse(race.exhibition_committed_at || '');
    const hasSavedCommit = typeof race.exhibition_input_key === 'string' && race.exhibition_input_key.length > 0
      && Number.isFinite(savedCommitAt) && savedCommitAt <= nowMs;
    if (race.exhibition_ready && hasSavedCommit && !inFinalRefreshWindow) continue;
    // 取得窓内で取得し、保存まで確認できたレースは同じ実行の中で再要求しない。
    // ただし締切が変わり得る最終更新窓(12分前〜1分前)は、取得済みでも公式を再取得する。
    if (fetchedKeys && fetchedKeys.has(race.race_key)) {
      const gate = refetchDecision({ alreadyFetched: true, inFinalRefreshWindow,
        raceSaved: true, sourceCommitted: true, complete: true });
      if (gate.skip) { alreadyFetched++; continue; }
    }

    const venueCode = race.venue_code;
    const raceNumber = race.race_number;
    const venueName = race.venue_name || race.venue || VENUE_MAP[venueCode] || venueCode;

    let entries: any[];
    try {
      const stored = await readRaceEntries(race.race_key);
      // A failed/partial read is not an empty ledger. Do not downgrade READY or
      // replace the saved original exhibition when its stored inputs are unknown.
      if (!stored.length || stored.length>6 || stored.some((entry: any) => entry.race_id !== race.id || entry.race_key !== race.race_key
          || !Number.isInteger(Number(entry.boat_number)) || Number(entry.boat_number)<1 || Number(entry.boat_number)>6)
        || new Set(stored.map((entry: any) => Number(entry.boat_number))).size !== stored.length) {
        errors.push(`${venueName} R${raceNumber}: 保存済み展示の出走者対応を確認できないため更新を保留`);
        continue;
      }
      entries = stored;
    } catch (e: any) {
      const status = Number(e?.http_status ?? e?.response?.status ?? e?.status);
      if ([401,403].includes(status) || ['TypeError','ReferenceError','SyntaxError','RangeError'].includes(e?.name)) throw e;
      errors.push(`${venueName} R${raceNumber}: 保存済み展示の読取に失敗したため既存データを保持（次回再取得）`);
      continue;
    }
    const acquired = await fetchExhibitionSource({race,entries,
      deadlineMs:startTime + timeBudgetMs,skipPrimary:primaryAccessDenied,skipBackup:backupBlocked});
    const officialStatus = Number(acquired.primary_http_status);
    if (officialStatus === 401 || officialStatus === 403) {
      primaryAccessDenied = true;
      noteProviderResult(access.map, 'BOATRACE', {http_status: officialStatus});
    } else if (officialStatus === 200 || officialStatus === 404) {
      noteProviderResult(access.map, 'BOATRACE', {http_status: officialStatus});
    }
    const backupStatus = Number(acquired.backup_http_status);
    if (backupStatus === 401 || backupStatus === 403) {
      backupBlocked = true;
      noteProviderResult(access.map, 'BOATCAST', {http_status: backupStatus});
    } else if (backupStatus === 200) {
      noteProviderResult(access.map, 'BOATCAST', {http_status: 200});
    }
    if (!acquired.ok) {
      // 取得失敗・未公開・アクセス拒否を区別して記録する。代替取得先が停止中で
      // 公式がまだ公開していない場合は「未公開」であり、アクセス拒否とは別物。
      const status = Number(acquired.http_status) || officialStatus;
      const backupBlocked = /BACKUP_BLOCKED/.test(String(acquired.reason || ''));
      // 取得元がクールダウン中で一度も要求していない場合も「拒否」として区別する。
      const cooldownSkip = primaryAccessDenied && /BACKUP_BLOCKED/.test(String(acquired.reason || ''));
      const outcome = status === 401 || status === 403 || cooldownSkip ? 'BLOCKED'
        : status === 404 || backupBlocked || /NOT_PUBLISHED|UNPUBLISHED/.test(String(acquired.reason || '')) ? 'NOT_PUBLISHED'
          : /TIME_BUDGET/.test(String(acquired.reason || '')) ? 'DEFERRED' : 'FAILED';
      if (outcome === 'BLOCKED') outcomeCounts.blocked++;
      else if (outcome === 'NOT_PUBLISHED') outcomeCounts.not_published++;
      else if (outcome !== 'DEFERRED') outcomeCounts.failed++;
      const label = outcome === 'BLOCKED' ? 'は取得先がアクセスを拒否（クールダウン中は再試行しません）'
        : outcome === 'NOT_PUBLISHED' ? (backupBlocked ? 'は未公開（代替取得先は停止中）' : 'は未公開')
          : outcome === 'DEFERRED' ? 'は取得枠不足で保留' : 'の取得に失敗';
      warnings.push(`${venueName} R${raceNumber}: 展示${label}（${acquired.reason}・次回再取得）`);
      noteMiss(race, outcome === 'BLOCKED' ? 'SOURCE_BLOCKED' : outcome === 'NOT_PUBLISHED' ? 'NOT_PUBLISHED'
        : outcome === 'DEFERRED' ? 'FETCH_DEFERRED' : 'FETCH_FAILED',
        {source_provider: acquired.source?.provider || null,
          http_status: Number.isFinite(status) ? status : null,
          detail: String(acquired.reason || '').slice(0, 120)});
      continue;
    }
    const parsed = {data:acquired.data};
    const url = acquired.source.url;
    const exhibitionCapturedAt = acquired.source.captured_at;
    if (acquired.source.provider === 'BOATCAST') logs.push(`${venueName} R${raceNumber}: BOATCASTの標準展示を照合して取得`);
    if (!acquired.complete) {
      outcomeCounts.not_published++;
      warnings.push(`${venueName} R${raceNumber}: 展示が未公開または一部不足（取得済みの値を保持し次回再取得）`);
    }
    const entryByBoat = new Map(entries.map((e: any) => [Number(e.boat_number), e]));
    const registration = (entry: any) => String(entry?.registration_number ?? entry?.register_number ?? '').trim();
    if (parsed.data.entries.some((entry: any) => {
      const stored = entryByBoat.get(Number(entry.boat_number)), sourceRegistration = registration(entry);
      return !stored || (sourceRegistration && sourceRegistration !== registration(stored));
    })) {
      errors.push(`${venueName} R${raceNumber}: 展示元と保存済み選手の対応が異なるため更新を保留`);
      continue;
    }
    // Associate the source with the saved roster, but never fill a missing
    // source measurement from an older stored exhibition.
    const sourceEntries = parsed.data.entries.map((entry: any) => ({
      ...entry, race_id:race.id, race_key:race.race_key,
      registration_number:registration(entryByBoat.get(Number(entry.boat_number))),
      exhibition_st_raw:entry.exhibition_st,
    }));

    let updated = 0;
    let criticalChanged = false;
    let entryWritesConfirmed = true;
    for (const pe of parsed.data.entries) {
      const bn = pe.boat_number;
      const existing = entryByBoat.get(bn);
      if (!existing) continue;

      const update: any = {};
      const changed = (current: any, incoming: any) => {
        if (incoming == null) return false;
        if (current == null || current === '') return true;
        const a = Number(current), b = Number(incoming);
        if (Number.isFinite(a) && Number.isFinite(b)) return Math.abs(a - b) > 0.0001;
        return current !== incoming;
      };
      if (changed(existing.exhibition_time, pe.exhibition_time)) update.exhibition_time = pe.exhibition_time;
      if (changed(existing.exhibition_st, pe.exhibition_st)) {
        update.exhibition_st = pe.exhibition_st;
        update.exhibition_st_raw = pe.exhibition_st;
      }
      if (changed(existing.exhibition_st_raw, pe.exhibition_st)) update.exhibition_st_raw = pe.exhibition_st;
      if (changed(existing.exhibition_course, pe.exhibition_course)) update.exhibition_course = pe.exhibition_course;
      if (changed(existing.tilt, pe.tilt)) update.tilt = pe.tilt;
      if (pe.is_absent && (!existing.is_absent || !existing.is_scratched)) {
        update.is_absent = true;
        update.is_scratched = true;
      }

      if (Object.keys(update).length) {
        const courseChanged = Object.prototype.hasOwnProperty.call(update, 'exhibition_course');
        const previousCourse = existing.exhibition_course;
        try {
          const savedEntry = await sr.RaceEntry.update(existing.id, update);
          if (savedEntry?.id !== existing.id) throw new Error('ENTRY_SAVE_UNCONFIRMED');
          Object.assign(existing, update); // Only confirmed writes count as saved evidence.
          updated++;
          criticalChanged = true;
          if (courseChanged) {
            logs.push(`${venueName} R${raceNumber}: ${bn}号艇の進入変更を検知 ${previousCourse ?? '未取得'}→${pe.exhibition_course}`);
          }
        } catch (e: any) {
          entryWritesConfirmed = false;
          errors.push(`${venueName} R${raceNumber}: ${bn}号艇の展示更新失敗 ${e.message}`);
        }
      }
    }

    // 欠場艇は今回取得した直前情報から即時反映する。
    // Race.scratched_boats がまだ古くても、parserが検出した欠場艇を優先して
    // ACTIVE_BOATSだけで exhibition_ready を判定する。
    const realCount = parsed.data.real_exhibition_count || 0;
    const parsedScratched = Array.isArray(parsed.data.scratched_boats) ? parsed.data.scratched_boats.map(Number) : [];
    const storedScratched = Array.isArray(race.scratched_boats) ? race.scratched_boats.map(Number) : [];
    const scratchedBoats = [...new Set([...storedScratched, ...parsedScratched])].filter((n: any) => n >= 1 && n <= 6).sort((a: any,b: any) => a-b);
    const activeBoatCount = parsed.data.active_boat_count || Math.max(1, 6 - scratchedBoats.length);
    const complete = isSavedExhibitionComplete(entries, scratchedBoats);
    const commitRace = {...race,scratched_boats:scratchedBoats};
    const sourceKey = buildCommittedExhibitionKey(commitRace, sourceEntries);
    const savedKey = buildCommittedExhibitionKey(commitRace, entries);
    const sourceCommitted = entryWritesConfirmed && sourceKey != null && sourceKey === savedKey;
    const original = await fetchOriginalExhibition({
      race: { ...race, scratched_boats: scratchedBoats }, entries, exhibitionEntries: parsed.data.entries,
      exhibitionSourceUrl: url, exhibitionCapturedAt,
      // Leave time to save normal exhibition values and continue the V8 pipeline.
      deadlineMs: Math.min(startTime + timeBudgetMs - 1500, deadlineMs > Date.now() ? deadlineMs - 65000 : Infinity),
    });
    const raceUpdate: any = {};
    if (sourceCommitted) raceUpdate.exhibition_collection = {
      ...acquired.source,revision:'EXHIBITION_SOURCE_2',input_key:sourceKey,
      primary_http_status:acquired.primary_http_status,
    };
    // The marker and READY flag are one Race write after every required entry
    // write has succeeded. Older markers survive incomplete/failed refreshes.
    const committedAt = Date.parse(race.exhibition_committed_at || '');
    if (sourceCommitted && (race.exhibition_input_key !== sourceKey || !Number.isFinite(committedAt) || committedAt>Date.now())) {
      raceUpdate.exhibition_input_key = sourceKey;
      raceUpdate.exhibition_committed_at = new Date().toISOString();
    }
    if (JSON.stringify(original.snapshot) !== JSON.stringify(race.original_exhibition)) raceUpdate.original_exhibition = original.snapshot;
    if (JSON.stringify(storedScratched) !== JSON.stringify(scratchedBoats)) raceUpdate.scratched_boats = scratchedBoats;
    if (race.exhibition_ready !== complete) raceUpdate.exhibition_ready = complete;
    for (const field of ['weather','wind_speed','water_temp','air_temp','wave_height']) {
      const value = parsed.data[field];
      if (value != null && value !== '' && race[field] !== value) raceUpdate[field] = value;
    }
    if (criticalChanged && race.has_final) {
      raceUpdate.final_refresh_required = true;
      raceUpdate.final_refresh_reason = 'EXHIBITION_CHANGED';
      raceUpdate.final_refresh_requested_at = new Date().toISOString();
    }
    let raceSaved = true;
    if (Object.keys(raceUpdate).length) {
      try {
        const savedRace = await withRateLimitRetry(() => sr.Race.update(race.id, raceUpdate), 1, startTime + timeBudgetMs);
        if (savedRace?.id !== race.id) throw new Error('RACE_SAVE_UNCONFIRMED');
        Object.assign(race, raceUpdate);
      } catch (e: any) {
        raceSaved = false;
        errors.push(`${venueName} R${raceNumber}: 展示保存 ${e.message}`);
      }
    }
    // Exhibition is already durable. Persist the weather from that same HTTP
    // response independently; an optional weather outage cannot undo it.
    // 「取得済み」の記録は、必要なFINALの保存結果が決まった後に行う(下の confirmedFetchKey)。
    if (raceSaved && acquired.weather_evidence && Date.now()+500<startTime+timeBudgetMs) {
      try {
        const weather=await saveV8WeatherObservation(sr,{race,kind:'PRE_REFERENCE',
          parsed:acquired.weather_evidence.parsed,observedAt:acquired.weather_evidence.observed_at,
          sourceUrl:acquired.weather_evidence.source_url,budget:Math.min(startTime+timeBudgetMs,Date.now()+2500)});
        if (!weather.ok) logs.push(`${venueName} R${raceNumber}: 気象の保存は次回確認（${weather.reason}）`);
      } catch (e: any) {
        warnings.push(`${venueName} R${raceNumber}: 展示は保存済み・気象の保存を再試行（${e.message}）`);
      }
    }
    // Recheck complete saved values even when the source has not changed.
    // A FINAL must be archived before deadline-60s: a race whose exhibition
    // lands inside that window is generated now, not left for the next run.
    if (complete && sourceCommitted && raceSaved && !forecastCaptureOpen(race.deadline)) {
      // 締切70秒前を切った展示は事前保存できない。原因を残し、予想は事後検証へ回す。
      noteMiss(race, 'EXHIBITION_AFTER_CUTOFF', {exhibition_committed_at: race.exhibition_committed_at || null,
        source_provider: acquired.source?.provider || null,
        detail: '展示の保存が締切直前のためFINAL対象外'});
      warnings.push(`${venueName} R${raceNumber}: 展示保存が締切${Math.max(0, Math.round((deadlineMs - Date.now()) / 1000))}秒前のため展示後予想は事後検証へ回します`);
    }
    // 締切は文字列のまま渡す(数値では判定できない)。
    let finalRequired = false, finalSavedThisRace = false;
    if (complete && sourceCommitted && raceSaved && forecastCaptureOpen(race.deadline)) {
      const urgent = !options.deferForecasts && deadlineMs - Date.now() <= URGENT_FINAL_WINDOW_MS
        && Date.now() + 8000 < startTime + timeBudgetMs;
      if (!urgent) forecastReadyKeys.add(race.race_key);
      else {
        finalRequired = true;
        const saved = await runV8LiveGeneration(base44, { generation_origin: 'DAILY_AUTO_UPDATE', race_keys: [race.race_key],
          deadlineMs: Math.min(startTime + timeBudgetMs, Date.now() + 45000) });
        if (Number(saved?.v8?.final || 0) > 0) {
          finalSavedThisRace = true;
          finalSavedKeys?.add(race.race_key);
          pendingFinalKeys?.delete(race.race_key);
          urgentFinalRaces++;
          logs.push(`${venueName} R${raceNumber}: 締切間近のため展示後予想を即時保存`);
        } else {
          // 入力は保存済みでもFINALは未保存。2回目の取得と final_retry で必ず再試行する。
          forecastReadyKeys.add(race.race_key);
          pendingFinalKeys?.add(race.race_key);
          if (saved?.result_status !== 'SKIPPED') warnings.push(`${venueName} R${raceNumber}: 展示後予想の即時生成を保留（${saved?.v8?.pending?.[0]?.code || saved?.result_status || 'unknown'}）`);
        }
      }
    }
    // 取得済みキーは「入力keyの保存」と「必要なFINALの保存」を分けて確認できたときだけ記録する。
    if (fetchedKeys && confirmedFetchKey({ raceSaved, sourceCommitted, complete, finalRequired, finalSaved: finalSavedThisRace })) {
      fetchedKeys.add(race.race_key);
    }
    if (updated > 0 || complete) {
      fetched++;
      logs.push(`${venueName} R${raceNumber}: 展示${updated}艇更新 / 保存済み${complete?'全艇確認':'一部不足'} (取得${realCount}/${activeBoatCount}) / SUM元データ ${original.snapshot.status}`);
    }

    await sleep(300);
  }

  // Scheduled collection saves inputs for the independent V8 forecast worker.
  // Manual exhibition collection uses only its remaining budget for saved V8 forecasts.
  let v8: any = null;
  if (forecastReadyKeys.size && !options.deferForecasts) {
    v8 = await runV8LiveGeneration(base44, {generation_origin: 'DAILY_AUTO_UPDATE', 
      race_keys: [...forecastReadyKeys], deadlineMs: startTime + timeBudgetMs,
    });
    logs.push(`V8: 展示後予想 ${Number(v8?.v8?.final || 0)}R保存（うち締切間近の即時生成 ${urgentFinalRaces}R）`);
    if (v8.ok === false) errors.push(`V8予想保存: ${v8.error || 'failed'}`);
  } else if (urgentFinalRaces) logs.push(`V8: 締切間近の即時生成 ${urgentFinalRaces}R`);
  // Access state is kept with the day so the next run does not repeat a refusal.
  await saveSourceAccess(sr, access.day, access.map, raceDate).catch(() => false);
  const missSave = await recordForecastMisses(sr, {raceDate, rows: misses}).catch(() => ({saved: 0}));
  return { total: races.length, fetched, already_fetched: alreadyFetched, ready_keys: [...forecastReadyKeys], forecasts: v8, urgent_finals: urgentFinalRaces,
    misses: misses.slice(0, 50), misses_saved: missSave?.saved || 0,
    source_outcomes: outcomeCounts,
    source_access: { official_blocked: primaryAccessDenied, backup_blocked: backupBlocked }, errors };
}

// =====================================================
// STEP 5: 完全性チェック
// =====================================================
async function checkCompleteness(base44: any, raceDate: string, logs: string[]) {
  const sr = base44.asServiceRole.entities;
  const races = uniqueRacesByKey(await sr.Race.filter({ race_date: raceDate }, 'deadline', 5000).catch(() => []));
  const entries = await sr.RaceEntry.filter({ race_date: raceDate }, 'boat_number', 5000).catch(() => []);
  const results = await sr.RaceResult.filter({ race_id: { $in: races.map((r: any) => r.id) } }, '-finished_at', 600).catch(() => []);
  const raceIdsWithResult = new Set(results.map((r: any) => r.race_id));

  const venueSet = new Set(races.map((r: any) => r.venue_code));
  const entryByRace = {};
  for (const e of entries) {
    const key = `${e.venue_code}_${e.race_number}`;
    entryByRace[key] = (entryByRace[key] || 0) + 1;
  }

  const incompleteRaces = [];
  for (const race of races) {
    const key = `${race.venue_code}_${race.race_number}`;
    const entryCount = entryByRace[key] || 0;
    if (entryCount < 6) incompleteRaces.push(`${race.venue_code} R${race.race_number}(${entryCount}艇)`);
  }

  const finishedCount = races.filter((r: any) => raceIdsWithResult.has(r.id)).length;
  // V8 no longer maintain the retired Race.has_pre flag.
  // Count persisted V8 hypotheses so the admin status matches the current forecast store.
  const savedPre = await readV8Rows(sr.V8RaceForecast,
    {race_date: raceDate, stage: {$in: ['DAY_BEFORE', 'PRE']}},
    {budget: Date.now() + 10000, maxPages: 12, fields:['id','race_id']});
  const raceIds = new Set(races.map((race: any) => race.id));
  const preCount = new Set(savedPre.filter((row: any) => raceIds.has(row.race_id)).map((row: any) => row.race_id)).size;

  logs.push(`${raceDate}: ${venueSet.size}場/${races.length}R/艇${entries.length}/結果${finishedCount}/PRE${preCount}`);
  if (incompleteRaces.length) logs.push(`不足: ${incompleteRaces.slice(0, 10).join(', ')}${incompleteRaces.length > 10 ? ` ほか${incompleteRaces.length - 10}件` : ''}`);

  return {
    venues: venueSet.size,
    races: races.length,
    entries: entries.length,
    results: finishedCount,
    pre_predictions: preCount,
    incomplete: incompleteRaces.length,
  };
}

// =====================================================
// AutoUpdateStatus更新
// =====================================================
async function updateAutoUpdateStatus(base44: any, today: string, tomorrow: string, step: string, result: any, deadlineMs = Infinity) {
  const sr = base44.asServiceRole.entities;
  try {
    // Persist the worker outcome directly. Counting full ledgers after an
    // 80-second collection can prevent the completion record itself being saved.
    const status = result.failed === true || result.severity === 'CRITICAL' ? 'error'
      : result.severity === 'PARTIAL' || result.partial === true ? 'partial' : 'success';
    const doc: any = {
      name: 'default',
      target_date: today,
      tomorrow_date: tomorrow,
      status,
      severity: result.severity || null,
      last_updated: new Date().toISOString(),
      current_step: step,
      error_count: result.errors?.length || 0,
      errors: (result.errors || []).slice(0, 20),
      warning_count: result.warnings?.length || 0,
      warnings: (result.warnings || []).slice(0, 20),
      logs: (result.logs || []).slice(-50),
      job_summary: {phase:step,status,phases:result.phases || [],
        collection_quality:result.collection_quality || null,
        odds_requests:result.http_requests ?? null,
        odds_attempts:result.request_attempts ?? null,
        odds_snapshot_writes:result.snapshot_writes ?? null,
        // 統合tick(step=auto_tick)のときだけ入る。他のstepは従来どおりnull。
        elapsed_ms:result.elapsed_ms ?? null,
        lanes:Array.isArray(result.lanes) ? result.lanes.slice(0, 12) : null,
        pending_finals:result.pending_finals ?? null,
        unresolved_finals:result.unresolved_finals ?? null,
        deadlines_settled:result.deadlines_settled ?? null,
        deferred:result.deferred === true || result.auto_deferred === true,
        next_retry:['auto','odds_capture','auto_tick'].includes(step) && status!=='success' ? 'NEXT_SCHEDULED_RUN' : null},
    };
    // Manual completeness already computed these counts; other workers leave
    // existing count fields untouched. Dashboard readers calculate fresh counts.
    if (step==='completeness' && result.today && result.tomorrow) Object.assign(doc, {
      today_venues:result.today.venues,today_races:result.today.races,today_results:result.today.results,
      tomorrow_venues:result.tomorrow.venues,tomorrow_races:result.tomorrow.races,tomorrow_entries:result.tomorrow.entries,
      pre_predictions:result.today.pre_predictions,
    });
    // Keep the established latest-default policy; never erase older status rows.
    // A failed read must not be treated as absence and create another default.
    // 429は一時的な読取上限であり、ここで諦めると収集自体が成功していても
    // 実行全体が失敗扱いになるため、短い間隔で再試行する。
    // 429の待機は「Retry after 32s」のように数十秒になる。短い再試行では
    // 収集が成功していても実行全体が失敗扱いになるため、待機時間を確保する。
    const retryRateLimit = async (fn: () => Promise<any>) => {
      const delays = [3000, 8000, 15000];
      for (let attempt = 0; ; attempt++) {
        if (Date.now() >= deadlineMs) throw new Error('STATUS_BUDGET_EXHAUSTED');
        try { return await fn(); } catch (e: any) {
          const status = Number(e?.http_status ?? e?.response?.status ?? e?.status);
          const rateLimited = status === 429 || /rate\s*limit|too many requests|429/i.test(String(e?.message || ''));
          if (!rateLimited || attempt >= delays.length || Date.now() + delays[attempt] + 2000 >= deadlineMs) throw e;
          await sleep(delays[attempt]);
        }
      }
    };
    const existing = await retryRateLimit(() => sr.AutoUpdateStatus.filter({ name: 'default' }, '-last_updated', 1));
    if (!Array.isArray(existing) || existing.length>1 || (existing.length && !existing[0]?.id)) throw new Error('STATUS_READ_INVALID');
    let saved;
    if (existing?.[0]) {
      saved = await retryRateLimit(() => sr.AutoUpdateStatus.update(existing[0].id, doc));
    } else {
      saved = await retryRateLimit(() => sr.AutoUpdateStatus.create(doc));
    }
    if (!saved?.id) throw new Error('STATUS_SAVE_UNCONFIRMED');
    return {saved:true};
  } catch {
    console.warn('[AUTO_STATUS_SAVE_FAILED]', JSON.stringify({step,reason:'STATUS_READ_OR_SAVE_FAILED'}));
    return {saved:false};
  }
}

// =====================================================
// STEP 9: 枠番過去10走事前計算
// =====================================================
async function precomputeLanePast10(base44: any, raceDate: string, timeBudgetMs: number, logs: string[], errors: string[]) {
  const sr = base44.asServiceRole.entities;
  const startTime = Date.now();
  const races = await withRateLimitRetry(() => sr.Race.filter({ race_date: raceDate }, 'race_number', 300).catch(() => []));
  let processed = 0, skipped = 0;

  for (const race of races) {
    if (Date.now() - startTime > timeBudgetMs - 5000) {
      logs.push(`事前計算: 時間予算到達 — 残り${races.length - processed - skipped}R`);
      break;
    }
    if (race.status === 'finished' || race.status === 'cancelled') { skipped++; continue; }

    // キャッシュ確認
    try {
      const cached = await withRateLimitRetry(() =>
        sr.RacerLaneRecentStats.filter({ race_id: race.id }, '-updated_at', 6), 2
      ).catch(() => []);
      if (cached && cached.length >= 6) { skipped++; continue; }
    } catch {}

    // 6艇取得
    const entries = await withRateLimitRetry(() =>
      sr.RaceEntry.filter({ race_id: race.id }, 'boat_number', 6), 3
    ).catch(() => []);
    if (!entries || entries.length < 6) { skipped++; continue; }

    const reqEntries = entries
      .map((e: any) => ({
        registration_number: String(e.register_number || e.registration_number || ''),
        lane: Number(e.boat_number),
      }))
      .filter((x: any) => /^\d{4}$/.test(x.registration_number) && x.lane >= 1 && x.lane <= 6);
    if (reqEntries.length < 6) { skipped++; continue; }

    try {
      const raceContext = { race_id: race.id, venue_code: race.venue_code, race_number: race.race_number };
      const { logs: calcLogs } = await computeLanePast10Stats(sr, reqEntries, race.race_date, raceContext);
      for (const l of calcLogs) console.log(l);
      processed++;
      logs.push(`${race.venue_name || race.venue_code} R${race.race_number}: 枠番過去10走事前計算完了`);
    } catch (e: any) {
      errors.push(`事前計算 ${race.venue_code} R${race.race_number}: ${e.message}`);
    }
    await sleep(500);
  }

  logs.push(`事前計算: ${processed}R処理 / ${skipped}Rスキップ`);
  return { total: races.length, processed, skipped, errors };
}

// =====================================================
// メイン: Autoモード
// =====================================================
// Live V8 pricing only. Legacy prediction expansion is not part of this path.
async function fetchLiveOdds(base44: any, raceDate: string, timeBudgetMs: number, logs: string[], errors: string[], warnings: string[] = []) {
  const sr = base44.asServiceRole.entities, started = Date.now();
  const budget = started + Math.max(5000, Math.min(25000, Number(timeBudgetMs) || 20000));
  let lock: any = null;
  try {
    lock = await acquireLock(base44, 'V8_LIVE_ODDS_' + raceDate, 'runDailyAutoUpdate.odds_capture', 45000);
    if (!lock) return { saved:0, ready_keys:[], deferred:true, partial:true, reason:'ODDS_COLLECTION_LEASE_UNAVAILABLE' };
    const raw = await sr.Race.filter({ race_date:raceDate }, 'deadline', 500);
    const rows = Array.isArray(raw) ? raw : raw?.items;
    if (!Array.isArray(rows)) throw new Error('ODDS_RACE_READ_INVALID');
    const allRaces = uniqueRacesByKey(rows);
    const candidates = selectLiveInputRaces(allRaces, Date.now(), { horizonMinutes:25 });
    const result = await collectLiveOddsObservations({
      // Deadline order is preserved by the candidate selection, so a larger
      // request cap still serves the nearest deadlines first.
      sr, raceDate, races:allRaces, candidates, budgetDeadline:budget, maxRequests:20,
      fetchOdds:async (race: any, deadlineMs: number) => {
        const sourceUrl = buildUrl('odds3t', raceDate, race.venue_code, race.race_number);
        const res = await fetchHtml(sourceUrl, 0, { timeoutMs:6000, deadlineMs });
        const fetchedAt = new Date().toISOString();
        if (!res.ok) return { ok:false, reason:'ODDS_HTTP_' + String(res.status || res.error || 'FAILED') };
        return { ok:true, odds_map:parseOdds3t(res.html), fetched_at:fetchedAt, source_url:sourceUrl };
      },
    });
    const messages = (result.errors || []).map((error: any) => `${error.race_key}: ${error.slot} オッズ ${error.reason}`);
    for (const message of messages) warnings.push(message);
    logs.push(`V8: 締切前オッズ ${result.saved}R保存・再利用${result.reused}・未完${result.incomplete}（HTTP取得${result.http_requests}）`);
    // Per-race details live in V8ResearchDay; the shared status keeps the small
    // day/run totals rather than copying every race's state on every run.
    const { races: perRaceQuality, ...qualitySummary } = result.collection_quality || {};
    return { ...result, errors:messages,
      collection_quality:result.collection_quality ? qualitySummary : null };
  } finally {
    if (lock) await releaseLock(base44, lock).catch(() => {});
  }
}

async function autoUpdate(base44: any, today: string, tomorrow: string, timeBudgetMs: number, logs: string[], errors: string[], warnings: string[] = [], options: any = {}) {
  const started = Date.now();
  // この実行で読んだ台帳を後続フェーズで再利用する。統合候補(step=auto_tick)では
  // 展示レーンと同じキャッシュ・取得済みキーを引き継ぐ(既定は従来どおり新規作成)。
  const runCache = options.cache || createRunReadCache();
  const remaining = () => Math.max(0, timeBudgetMs - (Date.now() - started));
  const jstHour = parseInt(nowJSTTime().split(':')[0], 10), steps: string[] = [];
  const phases: any[] = [];
  let collectionQuality: any = null;
  // この実行で取得したオッズの数値(統合tickが先に取得した場合はその値)。
  let oddsSummary: any = null;
  const runPhase = async (phase: string, work: () => Promise<any>, fallback: any) => {
    if (remaining() <= 0) return {...fallback, deferred:true};
    const before = errors.length + warnings.length;
    try {
      const result = await work();
      const after = errors.length + warnings.length;
      phases.push({phase,status:after > before || result?.partial === true || result?.deferred === true ? 'PARTIAL' : 'SUCCESS'});
      return result;
    } catch (e: any) {
      const status = Number(e?.http_status ?? e?.response?.status ?? e?.status);
      // Credentials and programming faults are not routine acquisition gaps.
      if ([401,403].includes(status) || ['TypeError','ReferenceError','SyntaxError','RangeError'].includes(e?.name)) throw e;
      phases.push({phase,status:'FAILED',reason:'READ_OR_SAVE_FAILED'});
      errors.push(`${phase}: 取得・保存を完了できませんでした（次回再取得）`);
      logs.push(`${phase}: 保存済みデータを保持して後続処理へ`);
      return {...fallback,failed:true};
    }
  };

  // Time-sensitive inputs come first. V1-V6 PRE/FINAL expansion is retired from AUTO.
  // 統合tickは締切確認を先に済ませる。その場合だけ同じ確認を繰り返さない(既定は従来どおり)。
  const oddsReserveMs = Math.max(0, Number(options.oddsReserveMs) || 0);
  if (jstHour >= 8 && jstHour <= 22) {
    logs.push('AUTO: 公式の開催状況・締切を確認して展示・オッズを取得（V8）');
    if (options.skipDeadlines === true) {
      steps.push('live_deadlines: 統合tickで確認済み');
    } else {
      const schedule = await runPhase('live_deadlines', async () => {
        const result = await refreshOfficialDeadlines(base44,
          {date:today,deadlineMs:Date.now()+Math.min(8000,remaining())});
        if (result.ok === false) warnings.push(`公式の開催状況・締切の確認を完了できませんでした（${result.reason||'次回再取得'}）`);
        return result;
      }, {ok:false,updated:0,checked:0});
      steps.push(`live_deadlines: 締切${Number(schedule.deadline_updated||0)}R補正・中止/順延${Number(schedule.disruption_updated||0)}R反映`);
      // 締切変更・中止/順延を後続フェーズの読取キャッシュで隠さない(変わった日だけ捨てる)。
      if (Number(schedule.deadline_updated||0) + Number(schedule.disruption_updated||0) > 0) {
        runCache.clear?.('race|' + today);
        runCache.clear?.('entry|' + today);
      }
    }
    // 統合tick(step=auto_tick)が締切前オッズを先に取得済みなら、同じ取得を繰り返さない。
    // 取得できなかった場合だけ、従来どおりこの中で枠を確保して取得する。
    const preOdds = options.skipOdds === true && options.oddsSummary ? options.oddsSummary : null;
    // オッズ取得枠を先に確保し、展示が長引いても締切前オッズを落とさない。
    const exhibitionBudget = Math.min(45000, Math.max(0, remaining() - (preOdds ? 0 : oddsReserveMs)));
    const exhibition = await runPhase('exhibition', () => fetchAndSaveExhibition(base44, today, exhibitionBudget, logs, errors,
      {liveOnly:true,deferForecasts:true,cache:runCache,horizonMinutes:20,fetched:options.fetched,
        finalSaved:options.finalSaved,pendingFinal:options.pendingFinal}, warnings), {fetched:0,ready_keys:[]});
    steps.push(`exhibition: ${exhibition.failed ? '保留' : exhibition.fetched + 'R'}${exhibition.misses?.length ? ` / 締切前未保存${exhibition.misses.length}R` : ''}`);
    const odds = preOdds || (remaining() > 3000
      ? await runPhase('live_odds', () => fetchLiveOdds(base44, today, Math.min(18000, remaining()), logs, errors, warnings), {saved:0,ready_keys:[]})
      : {saved:0,ready_keys:[]});
    steps.push(preOdds ? `live_odds: 統合tickで取得済み ${Number(preOdds.saved||0)}R`
      : `live_odds: ${odds.failed ? '保留' : odds.saved + 'R'}`);
    collectionQuality = odds.collection_quality || null;
    oddsSummary = {saved:Number(odds.saved||0), reused:Number(odds.reused||0), incomplete:Number(odds.incomplete||0),
      http_requests:Number(odds.http_requests||0), request_attempts:Number(odds.request_attempts||0),
      snapshot_writes:Number(odds.snapshot_writes||0), deferred:odds.deferred===true, collection_quality:odds.collection_quality||null};
    const keys = [...new Set([...exhibition.ready_keys, ...(odds.ready_keys || [])])];
    steps.push(`forecast_inputs_ready: ${keys.length}R`);
    // The independent five-minute V8 workflow owns forecast generation.
    // This collector saves inputs only; independent generation also covers PRE and DAY_BEFORE.
  }

  // Maintenance only uses time left after time-sensitive inputs.
  if (remaining() > 8000 && jstHour >= 8) {
    const r = await runPhase('today_results', () => fetchAndSaveResults(base44, today, Math.min(15000, remaining()), logs, errors, warnings), {fetched:0});
    steps.push(`today_results: ${r.failed ? '保留' : r.fetched + 'R'}`);
  }
  if (remaining() > 8000) {
    const r = await runPhase('today_card', () => fetchAndSaveRaceCards(base44, today, Math.min(20000, remaining()), logs, errors, warnings, runCache), {races:0,entries:0});
    steps.push(`today_card: ${r.failed ? '保留' : '+' + r.races + 'R/+' + r.entries + '艇'}`);
  }
  if (remaining() > 8000 && jstHour >= 16) {
    const r = await runPhase('tomorrow_card', () => fetchAndSaveRaceCards(base44, tomorrow, remaining(), logs, errors, warnings), {races:0,entries:0});
    steps.push(`tomorrow_card: ${r.failed ? '保留' : '+' + r.races + 'R/+' + r.entries + '艇'}`);
  }
  return {ok:errors.length===0 && warnings.length===0,
    partial:errors.length>0 || warnings.length>0 || remaining()<=0 || phases.some(row=>row.status==='PARTIAL'),
    critical:errors.length>0,failed:phases.length>0 && phases.every(row=>row.status==='FAILED'),
    phases,steps,logs,errors,warnings,collection_quality:collectionQuality,odds_summary:oddsSummary};
}

// =====================================================
// エントリポイント
// =====================================================
export default async function(req: Request) {
  const requestStarted = Date.now();
  // 失敗時にも「どこまで進んだか」を返せるよう、ログはハンドラの外側で保持する。
  const logs: string[] = [];
  // errors=重大な障害(読取・保存の失敗など) / warnings=未公開・アクセス拒否・保留などの
  // 取得ギャップ。取得ギャップだけで実行全体を失敗扱いにしない。
  const errors: string[] = [];
  const warnings: string[] = [];
  let statusContext: any = null;
  try {
    const base44 = createClientFromRequest(req);

    // 認証: 未認証は401、管理者以外は403
    // 定期実行はワークフローが作成者(管理者)として呼ぶため、この判定で通る。
    let user = null;
    try { user = await base44.auth.me(); } catch {}
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (user.role !== 'admin') {
      return Response.json({ error: 'Forbidden: admin only' }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const { step = 'auto' } = body;

    const today = getTodayJST();
    const tomorrow = getTomorrowJST();
    const TIME_BUDGET = 80000;
    // The new mode is opt-in. The default is a pure plan after the existing admin guard.
    if (step === 'combined_tick' && (body?.execute !== true || body?.plan_only === true)) {
      const out = await runCombinedLiveTick();
      return Response.json(out.body, {status:out.http_status});
    }
    statusContext = {base44,today,tomorrow,step:step === 'combined_tick' ? 'auto_tick' : step};

    let result;
    const finishCollection = async (step: string, result: any, statusDeadline = Infinity) => {
      // Carry phase failures into the admin status instead of reporting a partial run as success.
      const phaseErrors = result?.errors || result?.forecasts?.errors || [];
      if (Array.isArray(phaseErrors)) for (const item of phaseErrors) {
        const message = typeof item === 'string' ? item : `${item?.phase || 'V8'}: ${item?.reason || item?.error || '処理未完了'}`;
        if (!errors.includes(message)) errors.push(message);
      }
      if (result?.ok === false && errors.length === 0 && warnings.length === 0) {
        errors.push(result.error || 'V8予想の一部が未完了です。');
      }

      // 未公開・アクセス拒否・保留などの取得ギャップは実行の失敗ではない。
      // 重大な障害(読取・保存の失敗、実行状況の保存失敗、全フェーズ失敗)だけを
      // 失敗として記録・通知し、取得ギャップでは収集を止めない。
      // 統合tick(step=auto_tick)はレーン自体が失敗・保留・未解決を返すため、
      // errors/warningsが空でも成功として記録しない(既存のauto/exhibition_watchは変えない)。
      const tickFailed = step === 'auto_tick' && result?.ok === false;
      const severity = errors.length ? 'CRITICAL' : warnings.length || tickFailed ? 'PARTIAL' : 'OK';
      const statusDoc = {...result, errors, warnings, severity, logs};
      const statusSave = Number.isFinite(statusDeadline)
        ? await updateAutoUpdateStatus(base44, today, tomorrow, step, statusDoc, statusDeadline)
        : await updateAutoUpdateStatus(base44, today, tomorrow, step, statusDoc);
      if (!statusSave.saved) {
        errors.push('実行状況を保存できませんでした（保存済みの取得データは保持）');
        console.error('[AUTO_UPDATE_CRITICAL]', JSON.stringify({step,reason:'STATUS_SAVE_FAILED'}));
      } else if (errors.length) {
        console.error('[AUTO_UPDATE_CRITICAL]', JSON.stringify({step,errors:errors.slice(0,5)}));
      }
      const fatal = !statusSave.saved || result?.failed === true;

      return { body: {
        ...result,
        ok: !fatal && !tickFailed && errors.length === 0 && warnings.length === 0,
        partial: result?.partial === true || tickFailed || errors.length > 0 || warnings.length > 0,
        severity: fatal ? 'CRITICAL' : severity,
        critical: fatal || errors.length > 0,
        status_saved: statusSave.saved,
        step,
        today,
        tomorrow,
        jst_time: nowJSTTime(),
        logs,
        errors,
        warnings,
      }, http_status: fatal ? 503 : 200 };
    };
    switch (step) {
      case 'today_card':
        result = await fetchAndSaveRaceCards(base44, today, TIME_BUDGET, logs, errors, warnings);
        break;
      case 'today_results':
        result = await fetchAndSaveResults(base44, today, TIME_BUDGET, logs, errors, warnings);
        break;
      case 'tomorrow_card':
        result = await fetchAndSaveRaceCards(base44, tomorrow, TIME_BUDGET, logs, errors, warnings);
        break;
      case 'pre_predictions':
      case 'main_pre':
        // Existing admin actions now use the same V8 engine as scheduled generation.
        if (body.race_date && ![today, tomorrow].includes(body.race_date)) {
          return Response.json({ok:false,error:'過去日の予想は全レース検証の再現処理を使用してください。'}, {status:400});
        }
        result = await runV8LiveGeneration(base44, {generation_origin: 'DAILY_AUTO_UPDATE', timeBudgetMs: TIME_BUDGET});
        logs.push('V8の事前・展示後予想を保存');
        break;
      case 'exhibition':
        result = await fetchAndSaveExhibition(base44, today, TIME_BUDGET, logs, errors, {}, warnings);
        break;
      case 'exhibition_watch': {
        // 締切10分前のレースに絞り、取得→即時生成を短い間隔で最大2回試す。
        // 展示の公開から保存までの遅れを、実行を待たずに縮める。
        const passes: any[] = [];
        for (let pass = 0; pass < 2; pass++) {
          if (pass > 0) await sleep(20000);
          passes.push(await fetchAndSaveExhibition(base44, today, 25000, logs, errors,
            {liveOnly:true,horizonMinutes:10}, warnings));
        }
        result = {...passes[passes.length - 1],
          watch_passes: passes.map(row => ({fetched: row.fetched, urgent_finals: row.urgent_finals,
            ready_keys: row.ready_keys?.length || 0, misses: row.misses?.length || 0}))};
        break;
      }
      case 'combined_tick':
      case 'auto_tick': {
        // 統合候補(明示モード)。既定の 'auto' / 'exhibition_watch' はこの分岐を通らない。
        // 締切確認 → 展示(即時FINAL) → 締切前オッズ → 20秒後の未取得再試行 → 未保存FINALの再試行 → 通常収集 を
        // 1回の関数呼出で、既存実装をそのまま呼んで実行する。
        const sr = base44.asServiceRole.entities;
        // Explicit opt-in only. Research already ran concurrently at :05/:15/...
        // Use the same workers, budgets, and locks, preserving the independent
        // collection status and forecast path. Never run it in plan_only.
        const inlineResearchEnabled = body?.collect_research === true && body?.plan_only !== true;
        const runWithResearch = (primary:()=>Promise<any>) => runWithInlineResearch({
          primary,enabled:inlineResearchEnabled,started:requestStarted,
          research:()=>runResearchWithOptionalWeather({
            research:()=>runV8ResearchObservations(base44),
            weather:()=>runV7CollectWeather(base44),enabled:true,
          }),
          log:(summary:any)=>console.info('[INLINE_RESEARCH]',JSON.stringify(summary)),
        });
        const runCollector = (budgetMs?:number) => runDailyAutoTick({
          budget: typeof budgetMs === 'number' ? {totalMs:budgetMs} : undefined,
          planOnly: body?.plan_only === true,
          jstHour: parseInt(nowJSTTime().split(':')[0], 10),
          exhibition: ({budgetMs, options}: any) => fetchAndSaveExhibition(base44, today, budgetMs, logs, errors, options, warnings),
          // 締切と中止/順延を最優先で確認する(変更があれば当日の読取キャッシュを捨てる)。
          deadlines: async ({budgetMs, cache}: any) => {
            const result = await refreshOfficialDeadlines(base44, {date:today, deadlineMs:Date.now()+budgetMs});
            if (result.ok === false) warnings.push(`公式の開催状況・締切の確認を完了できませんでした（${result.reason||'次回再取得'}）`);
            if (Number(result.deadline_updated||0) + Number(result.disruption_updated||0) > 0) {
              cache?.clear?.('race|' + today);
              cache?.clear?.('entry|' + today);
            }
            return result;
          },
          // 締切前オッズは20秒待機の前に独立して取得する(旧2レーンと同じ取得期限)。
          odds: ({budgetMs}: any) => fetchLiveOdds(base44, today, budgetMs, logs, errors, warnings),
          // 入力は保存済みでFINALだけ未保存のレースを作り直す(取得は繰り返さない)。
          retryFinals: async ({race_keys, budgetMs}: any) => {
            const started = Date.now();
            // 生成は「15秒の枠から再読取(最大6秒)を引いた分」だけで打ち切る。
            // 再読取が0秒になる状態では、保存を確認できず未解決のまま残す(成功に見せない)。
            const generationDeadline = Math.max(started + 2000, started + budgetMs - FINAL_EVIDENCE_RESERVE_MS);
            const out = await runV8LiveGeneration(base44, {generation_origin: 'DAILY_AUTO_UPDATE',
              race_keys, deadlineMs: generationDeadline});
            const pending = Array.isArray(out?.v8?.pending) ? out.v8.pending : [];
            const pendingKeys = new Set(pending.map((row: any) => String(row?.race_key || '')).filter(Boolean));
            // 保存件数ではなく、現行のFINAL正本と現在の展示入力を読み直して確認する。
            // 読めない・行が無い・REPLAY/旧版・展示入力不一致のレースは未解決として残す。
            const readDeadline = Math.min(started + budgetMs, Date.now() + 6000);
            let finalRows: any[] = [], races: any[] = [];
            try {
              [finalRows, races] = await Promise.all([
                readV8Rows(sr.V8RaceForecast, {race_key: {$in: race_keys}, stage: 'FINAL'},
                  {budget: readDeadline, maxPages: 2, fields: FINAL_EVIDENCE_FIELDS}),
                readV8Rows(sr.Race, {race_key: {$in: race_keys}},
                  {budget: readDeadline, maxPages: 1, fields: RACE_EVIDENCE_FIELDS}),
              ]);
            } catch { finalRows = []; races = []; }
            const evidence = confirmFinalSaves({race_keys, finalRows, races, revision: V9_FORECAST_REVISION, pendingKeys});
            return {ok: out?.ok !== false, saved: Number(out?.v8?.final || 0), result_status: out?.result_status || null,
              race_keys: evidence.resolved, unresolved_keys: evidence.unresolved,
              confirmed: evidence.resolved_count, unresolved: evidence.unresolved_count, reasons: evidence.reasons};
          },
          autoUpdate: ({timeBudgetMs, options}: any) => autoUpdate(base44, today, tomorrow, timeBudgetMs, logs, errors, warnings, options),
          sleep,
          createCache: createRunReadCache,
        });
        if (step === 'combined_tick') {
          const runCombined = () => runCombinedLiveTick({
            execute:true,
            started:requestStarted,
            collect:async ({budgetMs,statusBudgetMs,deadlineMs}:any)=>{
              let collected;
              try {
                const tick = await runCollector(budgetMs);
                collected = {...tick.result,budget:tick.budget};
              } catch {
                errors.push('自動取得の実行エラー（保存済みデータを保持）');
                collected = {ok:false,failed:true,error:'COLLECTION_THREW'};
              }
              // Preserve the default collector status before the forecast starts.
              // Combined-only status retries are bounded; legacy status behavior is unchanged.
              return finishCollection('auto_tick',collected,Math.min(deadlineMs,Date.now()+statusBudgetMs));
            },
            forecast:({budget}:any)=>runTwoStageTick({
              budget,
              prepare:(b:any)=>prepareForecastReferences(base44,{budgetMs:b?.budgetMs,deadlineMs:b?.deadlineMs}),
              capture:async(b:any)=>{
                const summary:any=await runV8LiveGeneration(base44,{
                  generation_origin:'SCHEDULED_HTTP',timeBudgetMs:b?.timeBudgetMs,deadlineMs:b?.deadlineMs,
                });
                return {summary,status:liveResponseStatus(summary)};
              },
            }),
          });
          const out = inlineResearchEnabled ? await runWithResearch(runCombined) : await runCombined();
          return Response.json(out.body,{status:out.http_status});
        }
        if (inlineResearchEnabled) {
          const out = await runWithResearch(async()=>{
            const tick = await runCollector();
            // The existing status save runs as soon as the collector finishes,
            // independent of research. It is written once, with the same step.
            return finishCollection('auto_tick',{...tick.result,budget:tick.budget});
          });
          return Response.json(out.body,{status:out.http_status});
        }
        const tick = await runCollector();
        // plan_only は既存サービスも実行状況も書かない(読取・書込なしで計画だけ返す)。
        if (body?.plan_only === true) return Response.json({ok:true, step:'auto_tick', plan_only:true, plan:tick.plan});
        result = {...tick.result, budget: tick.budget};
        break;
      }
      case 'odds_capture': {
        // Bounded input-only entry point. Every window is one scheduler cadence
        // wide, so the final capture always falls inside the last five minutes.
        result = await fetchLiveOdds(base44, today, 20000, logs, errors, warnings);
        result.ok = result.failed === 0 && result.incomplete === 0 && result.deferred === 0;
        break;
      }
      case 'odds_final': {
        const started = Date.now();
        const odds = await fetchLiveOdds(base44, today, 25000, logs, errors, warnings);
        const forecasts = await runV8LiveGeneration(base44, {generation_origin: 'DAILY_AUTO_UPDATE', deadlineMs: started + TIME_BUDGET});
        result = {odds_fetched: odds.saved, forecasts, ok: forecasts.ok, collection_quality:odds.collection_quality || null};
        break;
      }
      case 'completeness':
        const todayStats = await checkCompleteness(base44, today, logs);
        const tomorrowStats = await checkCompleteness(base44, tomorrow, logs);
        result = { today: todayStats, tomorrow: tomorrowStats };
        break;
      case 'precompute_lane':
        result = await precomputeLanePast10(base44, body.race_date || today, TIME_BUDGET, logs, errors);
        break;
      case 'auto':
      default:
        // Each phase reports its own failure. Do not restart a partially saved
        // 80-second run; the next scheduled collection resumes missing inputs.
        result = await autoUpdate(base44, today, tomorrow, TIME_BUDGET, logs, errors, warnings);
        break;
    }

    const finished = await finishCollection(step, result);
    return Response.json(finished.body, {status:finished.http_status});
  } catch (error: any) {
    // 失敗時もログを返し、どのステップで止まったかを追えるようにする。
    const status = Number(error?.http_status ?? error?.response?.status ?? error?.status);
    errors.push('自動取得を完了できませんでした。実行エラーの確認が必要です。');
    const saved = statusContext ? await updateAutoUpdateStatus(statusContext.base44,statusContext.today,statusContext.tomorrow,statusContext.step,
      {ok:false,failed:true,errors,logs}) : {saved:false};
    return Response.json({ ok: false, failed: true, status_saved:saved.saved, error: error.message, logs, errors }, { status: [401,403].includes(status) ? status : 500 });
  }
}