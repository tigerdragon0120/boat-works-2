// 24場研究室の公開読み取り。場別参照表(24行)だけを読み、全レースは走査しない。
// 公開ページのため、作成者IDなどの内部項目は返さない。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {readV8Rows, jstDate, publicRow} from '../../shared/v8Repository.js';
import {VENUE_LIST, VENUE_NAME} from '../../shared/venueLab.js';
import {compactVenueRow} from '../../shared/venueLabStore.js';

const CODES = VENUE_LIST.map(venue => venue.code);
const MEET_FIELDS = ['race_date', 'registration_number', 'racer_name', 'races_observed', 'races_scored',
  'condition_score', 'confidence', 'status', 'as_of', 'revision'];
const RACE_FIELDS = ['race_key', 'race_date', 'race_number', 'venue_code', 'deadline', 'status'];
const FACT_FIELDS = ['venue_code', 'category', 'label', 'value', 'note', 'value_type', 'data', 'metric',
  'period_from', 'period_to', 'sample_size', 'source_name', 'source_url', 'confirmed_at', 'revision'];
const HEADERS = {'Cache-Control': 'public, max-age=60'};

export default async function (req: Request): Promise<Response> {
  const base44 = createClientFromRequest(req);
  let body: any = {};
  try { body = await req.json(); } catch { return Response.json({ok: false, error: 'INVALID_JSON'}, {status: 400}); }
  const mode = body?.mode || 'index';
  const sr = base44.asServiceRole.entities;
  const budget = Date.now() + 20000;
  const today = jstDate();

  try {
    if (mode === 'index') {
      const [stats, todayRaces] = await Promise.all([
        readV8Rows(base44.entities.VenueLabStat, {}, {budget, maxPages: 2, fields: ['venue_code', 'venue_name', 'data_status',
          'samples', 'course', 'outside', 'payouts', 'weather', 'built_at']}),
        readV8Rows(base44.entities.Race, {race_date: today}, {budget, maxPages: 3, fields: RACE_FIELDS}).catch(() => []),
      ]);
      const running = new Map();
      for (const race of todayRaces) {
        if (['finished', 'cancelled'].includes(race.status)) continue;
        const code = String(race.venue_code).padStart(2, '0');
        const row = running.get(code) || {races: 0, next_deadline: null};
        row.races += 1;
        if (race.deadline && (!row.next_deadline || String(race.deadline) < row.next_deadline)) row.next_deadline = race.deadline;
        running.set(code, row);
      }
      const byCode = new Map(stats.map(row => [String(row.venue_code).padStart(2, '0'), row]));
      const venues = CODES.map(code => {
        const row = byCode.get(code);
        const live = running.get(code) || null;
        return {
          ...(row ? compactVenueRow(row) : {venue_code: code, venue_name: VENUE_NAME[code], data_status: 'NO_SAMPLE', samples: {races: 0}, built_at: null}),
          today: {date: today, races: live?.races || 0, next_deadline: live?.next_deadline || null},
        };
      });
      return Response.json({ok: true, mode, generated_at: new Date().toISOString(), today, venues,
        summary: {
          venues: venues.length,
          with_data: venues.filter(row => row.data_status === 'READY').length,
          running_today: venues.filter(row => row.today.races > 0).length,
          races: venues.reduce((sum, row) => sum + (Number(row.samples?.races) || 0), 0),
          period_from: venues.map(row => row.samples?.first_date).filter(Boolean).sort()[0] || null,
          period_to: venues.map(row => row.samples?.last_date).filter(Boolean).sort().at(-1) || null,
          built_at: venues.map(row => row.built_at).filter(Boolean).sort().at(-1) || null,
        }}, {headers: HEADERS});
    }

    if (mode === 'venue') {
      const code = String(body?.venue_code || '').padStart(2, '0');
      if (!CODES.includes(code)) return Response.json({ok: false, error: 'INVALID_VENUE'}, {status: 400});
      const [stats, facts, meets, schedule] = await Promise.all([
        readV8Rows(base44.entities.VenueLabStat, {venue_code: code}, {budget, maxPages: 1}),
        readV8Rows(base44.entities.VenueLabFact, {venue_code: code}, {budget, maxPages: 1, fields: FACT_FIELDS}).catch(() => []),
        readV8Rows(sr.V9MeetCondition, {venue_code: code, race_date: {$gte: jstDate(-3)}},
          {budget, maxPages: 2, sort: '-race_date', fields: MEET_FIELDS}).catch(() => []),
        readV8Rows(base44.entities.Race, {venue_code: code, race_date: {$in: [today, jstDate(1)]}},
          {budget, maxPages: 2, fields: RACE_FIELDS}).catch(() => []),
      ]);
      const stat = stats.find(row => String(row.venue_code).padStart(2, '0') === code) || null;
      // 公式情報は出典URLと確認日が揃った行だけを掲載する(未確認は載せない)。
      const published = facts
        .filter(row => typeof row.source_url === 'string' && row.source_url.startsWith('http')
          && typeof row.confirmed_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.confirmed_at))
        .map(row => publicRow({category: row.category, label: row.label, value: row.value, note: row.note || null,
          source_name: row.source_name || null, source_url: row.source_url, confirmed_at: row.confirmed_at,
          value_type: row.value_type || 'TEXT', data: row.data || null, metric: row.metric || null,
          period_from: row.period_from || null, period_to: row.period_to || null,
          sample_size: Number.isFinite(row.sample_size) ? row.sample_size : null}));
      const latestMeet = meets.map(row => row.race_date).filter(Boolean).sort().at(-1) || null;
      const racers = meets.filter(row => row.race_date === latestMeet && Number(row.races_observed) > 0)
        .sort((a, b) => Number(b.races_observed) - Number(a.races_observed))
        .slice(0, 12)
        .map(row => ({racer_name: row.racer_name || null, registration_number: row.registration_number || null,
          races_observed: Number(row.races_observed) || 0, condition_score: Number.isFinite(row.condition_score) ? row.condition_score : null,
          status: row.status || null, as_of: row.as_of || null}));
      const days = [today, jstDate(1)];
      const raceDays = days.map(day => ({
        date: day,
        races: schedule.filter(row => row.race_date === day && !['finished', 'cancelled'].includes(row.status)).length,
        next_deadline: schedule.filter(row => row.race_date === day && !['finished', 'cancelled'].includes(row.status))
          .map(row => row.deadline).filter(Boolean).sort()[0] || null,
      }));
      return Response.json({
        ok: true, mode, generated_at: new Date().toISOString(), venue_code: code,
        venue_name: stat?.venue_name || VENUE_NAME[code],
        stat: stat ? publicRow(stat) : null,
        facts: published,
        facts_status: published.length ? 'PUBLISHED' : 'NOT_REGISTERED',
        meet: {race_date: latestMeet, racers, status: latestMeet ? 'READY' : 'NO_MEET'},
        schedule: raceDays,
      }, {headers: HEADERS});
    }

    return Response.json({ok: false, error: 'INVALID_MODE'}, {status: 400});
  } catch (error: any) {
    console.error('[VENUE_LAB_READ]', String(error?.message || error).slice(0, 160));
    return Response.json({ok: false, error: 'READ_FAILED', message: '場別データを読み取れませんでした。時間を置いて再読込してください。'}, {status: 503});
  }
}