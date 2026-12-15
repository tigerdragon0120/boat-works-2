// 選手研究室の公開読み取り。参照表(RacerLabStat)と登録番号で絞った履歴だけを読み、
// 全履歴・予想・全選手詳細の走査は行わない。作成者IDなどの内部項目は返さない。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {readV8Rows, jstDate, publicRow} from '../../shared/v8Repository.js';
import {VENUE_NAME} from '../../shared/venueLab.js';
import {summarize, recentWindows, meetSummary, buildFindings, RACER_LAB_REVISION} from '../../shared/racerLab.js';

const HEADERS = {'Cache-Control': 'public, max-age=60'};
const RACE_FIELDS = ['id', 'race_key', 'race_date', 'venue_code', 'venue_name', 'race_number', 'deadline', 'status', 'series_name'];
const ENTRY_FIELDS = ['race_id', 'boat_number', 'registration_number', 'register_number', 'racer_name', 'player_name', 'player_class'];
const HIST_FIELDS = ['registration_number', 'race_date', 'venue_code', 'race_number', 'boat_number', 'course',
  'finish_order', 'st', 'winning_method', 'is_absent', 'is_disqualified', 'finish_status'];
const PROFILE_FIELDS = ['registration_number', 'racer_name', 'player_name', 'player_class', 'grade_class', 'branch_name',
  'national_win_rate', 'national_2rate', 'national_3rate', 'avg_st', 'f_count', 'l_count', 'age', 'weight', 'updated_at'];
const TERM_FIELDS = ['registration_number', 'racer_name', 'term_key', 'term_year', 'term_half', 'term_start_date', 'term_end_date',
  'player_class', 'branch_name', 'race_count', 'first_count', 'second_count', 'yusho_count', 'win_rate', 'fukusho_rate', 'avg_st', 'source_file'];
const MEET_FIELDS = ['registration_number', 'racer_name', 'venue_code', 'venue_name', 'race_date', 'races_observed', 'races_scored',
  'condition_score', 'confidence', 'status', 'as_of', 'revision', 'last_race_number', 'adjusted', 'raw'];
const RACE_KEY_FIELDS = ['race_key', 'race_date', 'venue_code', 'race_number', 'series_name', 'series_day', 'grade', 'is_final_day'];

const escapeToken = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const namePattern = (query: string) => query.trim().split(/[\s\u3000]+/).filter(Boolean).map(escapeToken).join('[\\s\\u3000]*');
const pad = (value: any) => String(value ?? '').padStart(2, '0');
const raceKeyOf = (row: any) => `${row.race_date}_${pad(row.venue_code)}_${pad(Number(row.race_number))}`;
const sortRecent = (rows: any[]) => [...rows].sort((a, b) => String(b.race_date).localeCompare(String(a.race_date))
  || Number(b.race_number) - Number(a.race_number));

export default async function (req: Request): Promise<Response> {
  const base44 = createClientFromRequest(req);
  let body: any = {};
  try { body = await req.json(); } catch { return Response.json({ok: false, error: 'INVALID_JSON'}, {status: 400}); }
  const mode = body?.mode || 'index';
  const sr = base44.asServiceRole.entities;
  const budget = Date.now() + 22000;
  const today = jstDate();

  try {
    if (mode === 'index') {
      const query = String(body?.q || '').trim();

      if (query) {
        // 登録番号は完全一致、氏名は部分一致(空白は全角/半角どちらでも当たる)。
        const isNumber = /^\d{3,5}$/.test(query);
        const [profiles, stats] = await Promise.all([
          readV8Rows(sr.RacerProfile, isNumber ? {registration_number: query} : {racer_name: {$regex: namePattern(query)}},
            {budget, maxPages: 2, sort: '-updated_date', fields: PROFILE_FIELDS}).catch(() => []),
          readV8Rows(sr.RacerLabStat, isNumber ? {registration_number: query} : {racer_name: {$regex: namePattern(query)}},
            {budget, maxPages: 2, sort: '-built_at', fields: ['registration_number', 'racer_name', 'data_status', 'period_from', 'period_to', 'counters']}).catch(() => []),
        ]);
        const byReg = new Map<string, any>();
        for (const row of profiles) {
          const reg = String(row.registration_number || '');
          if (!reg || byReg.has(reg)) continue;
          byReg.set(reg, {
            registration_number: reg,
            racer_name: row.racer_name || row.player_name || null,
            player_class: row.player_class || row.grade_class || null,
            branch_name: row.branch_name || null,
            national_win_rate: Number.isFinite(Number(row.national_win_rate)) ? Number(row.national_win_rate) : null,
            avg_st: Number.isFinite(Number(row.avg_st)) ? Number(row.avg_st) : null,
            in_lab: false, lab_runs: null, lab_period: null,
          });
        }
        for (const row of stats) {
          const reg = String(row.registration_number || '');
          if (!reg) continue;
          const current = byReg.get(reg) || {
            registration_number: reg, racer_name: row.racer_name || null, player_class: null, branch_name: null,
            national_win_rate: null, avg_st: null,
          };
          current.in_lab = row.data_status === 'READY';
          current.lab_runs = Number(row.counters?.runs) || 0;
          current.lab_period = {from: row.period_from || null, to: row.period_to || null};
          byReg.set(reg, current);
        }
        const results = [...byReg.values()]
          .sort((a, b) => (b.lab_runs || 0) - (a.lab_runs || 0) || String(a.registration_number).localeCompare(String(b.registration_number)))
          .slice(0, 20);
        return Response.json({ok: true, mode, query, results, total: results.length}, {headers: HEADERS});
      }

      // 当日出走選手: 会場とレース数だけを返す。出走表は会場を開いたときだけ読む(初期表示を軽くする)。
      const races = await readV8Rows(sr.Race, {race_date: today}, {budget, maxPages: 4, fields: RACE_FIELDS}).catch(() => []);
      const venues = new Map<string, any>();
      for (const race of races) {
        const code = pad(race.venue_code);
        const group = venues.get(code) || {
          venue_code: code,
          venue_name: VENUE_NAME[code] || race.venue_name || code,
          series_name: race.series_name || null,
          race_count: 0,
          first_deadline: null,
        };
        group.race_count += 1;
        if (race.deadline && (!group.first_deadline || String(race.deadline) < group.first_deadline)) group.first_deadline = race.deadline;
        venues.set(code, group);
      }
      const list = [...venues.values()].sort((a, b) => a.venue_code.localeCompare(b.venue_code));

      // 集計の進捗。履歴の全件取得はせず、日別参照表の件数と再計測値だけを返す。
      const [buildRows, dayRows] = await Promise.all([
        readV8Rows(sr.RacerLabBuild, {name: 'default'}, {
          budget: Math.min(budget, Date.now() + 8000), maxPages: 1,
          fields: ['last_date', 'first_date', 'status', 'built_at', 'processed_dates', 'last_audit', 'last_summary', 'measured_unique_rows', 'backfill_cursor', 'revision'],
        }).catch(() => []),
        readV8Rows(sr.RacerLabDay, {}, {
          budget: Math.min(budget, Date.now() + 8000), maxPages: 4,
          fields: ['race_date', 'unique_rows', 'racer_count', 'revision_count', 'status'],
        }).catch(() => []),
      ]);
      const build: any = buildRows[0] || null;
      const audit: any = build?.last_audit || null;
      const days = dayRows || [];
      const measuredUnique = days.reduce((sum: number, row: any) => sum + (Number(row.unique_rows) || 0), 0);
      const progress = {
        last_updated: build?.built_at || null,
        status: build?.status || null,
        revision: build?.revision || RACER_LAB_REVISION,
        period_from: build?.first_date || null,
        period_to: build?.last_date || null,
        dates_processed: days.length,
        // 再計測時点の日数と、日別参照表から数えた実測の日数を区別して返す。
        dates_processed_audit: audit?.dates_processed ?? null,
        unique_measured_rows: measuredUnique || (Number(build?.measured_unique_rows) || 0),
        corrected_days: days.filter((row: any) => Number(row.revision_count) > 0).length,
        backfill_cursor: build?.backfill_cursor || null,
        history_total_rows: audit?.history_total_rows ?? null,
        history_confirmed_rows: audit?.history_confirmed_rows ?? null,
        history_rows_without_finish: audit?.history_rows_without_finish ?? null,
        dates_with_data: audit?.dates_with_data ?? null,
        dates_unprocessed: audit?.dates_unprocessed ?? null,
        rows_unprocessed: audit?.rows_unprocessed ?? null,
        progress_rate: audit?.progress_rate ?? null,
        progress_rate_audit: audit?.progress_rate ?? null,
        // 分母の違う2種類を分けて返す(日数=データのある日、行数=履歴の総件数)。
        progress_rate_date: audit?.dates_with_data
          ? Math.round((days.length / Number(audit.dates_with_data)) * 1000) / 10 : null,
        progress_rate_rows: audit?.history_total_rows
          ? Math.round((1 - (Number(audit.rows_unprocessed) || 0) / Number(audit.history_total_rows)) * 1000) / 10 : null,
        audited_at: audit?.audited_at || null,
        date_distribution_measured: audit?.date_distribution_measured ?? false,
        last_run: build?.last_summary ? {
          action: build.last_summary.action || null,
          applied: build.last_summary.applied ?? null,
          unchanged: build.last_summary.unchanged ?? null,
          corrected: build.last_summary.corrected ?? null,
          stopped: build.last_summary.stopped || null,
          elapsed_ms: build.last_summary.elapsed_ms ?? null,
        } : null,
      };

      return Response.json({
        ok: true, mode, today, venues: list, progress,
        summary: {venues: list.length, races: races.length, complete: races.length > 0},
      }, {headers: HEADERS});
    }

    if (mode === 'today_venue') {
      const code = pad(body?.venue_code);
      if (!/^\d{2}$/.test(code)) return Response.json({ok: false, error: 'INVALID_VENUE'}, {status: 400});
      const races = await readV8Rows(sr.Race, {race_date: today, venue_code: code}, {budget, maxPages: 2, fields: RACE_FIELDS}).catch(() => []);
      const ids = races.map((race: any) => race.id).filter(Boolean);
      const entries = ids.length
        ? await readV8Rows(sr.RaceEntry, {race_id: {$in: ids}}, {budget, maxPages: 4, fields: ENTRY_FIELDS}).catch(() => [])
        : [];
      const byRace = new Map<string, any[]>();
      for (const entry of entries) {
        const list = byRace.get(entry.race_id) || [];
        list.push(entry);
        byRace.set(entry.race_id, list);
      }
      const lineup = [...races].sort((a: any, b: any) => Number(a.race_number) - Number(b.race_number)).map((race: any) => ({
        race_number: Number(race.race_number) || null,
        deadline: race.deadline || null,
        status: race.status || null,
        entries: (byRace.get(race.id) || [])
          .sort((a: any, b: any) => Number(a.boat_number) - Number(b.boat_number))
          .map((entry: any) => ({
            boat_number: Number(entry.boat_number) || null,
            registration_number: String(entry.registration_number || entry.register_number || '') || null,
            racer_name: entry.racer_name || entry.player_name || null,
          })),
      }));
      return Response.json({
        ok: true, mode, today, venue_code: code,
        venue_name: VENUE_NAME[code] || races[0]?.venue_name || code,
        races: lineup,
      }, {headers: HEADERS});
    }

    if (mode === 'racer') {
      const reg = String(body?.registration_number || '').trim();
      if (!/^\d{3,5}$/.test(reg)) return Response.json({ok: false, error: 'INVALID_REGISTRATION_NUMBER'}, {status: 400});

      const [profiles, terms, statRows, historyRows] = await Promise.all([
        readV8Rows(sr.RacerProfile, {registration_number: reg}, {budget, maxPages: 1, fields: PROFILE_FIELDS}).catch(() => []),
        readV8Rows(sr.RacerTermStats, {registration_number: reg}, {budget, maxPages: 1, sort: '-term_start_date', fields: TERM_FIELDS}).catch(() => []),
        readV8Rows(sr.RacerLabStat, {registration_number: reg}, {budget, maxPages: 1}).catch(() => []),
        readV8Rows(sr.RacerRaceHistory, {registration_number: reg}, {budget, maxPages: 1, sort: '-race_date', fields: HIST_FIELDS}).catch(() => []),
      ]);
      const profile = [...profiles].sort((a: any, b: any) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))[0] || null;
      const term = [...terms].sort((a: any, b: any) => String(b.term_start_date || '').localeCompare(String(a.term_start_date || '')))[0] || null;
      const stat = statRows[0] || null;
      const recent = sortRecent(historyRows).slice(0, 90);

      // 同一開催の識別はRaceのseries_nameを使う(推測しない)。
      const latestVenue = recent[0] ? pad(recent[0].venue_code) : null;
      const meetKeys = latestVenue
        ? recent.filter((row: any) => pad(row.venue_code) === latestVenue).map(raceKeyOf)
        : [];
      const meetRaces = meetKeys.length
        ? await readV8Rows(sr.Race, {race_key: {$in: [...new Set(meetKeys)]}}, {budget, maxPages: 2, fields: RACE_KEY_FIELDS}).catch(() => [])
        : [];
      const meet = meetSummary(recent, meetRaces);

      const meetCondition = meet
        ? await readV8Rows(sr.V9MeetCondition, {registration_number: reg, race_date: {$gte: meet.race_date}}, {budget, maxPages: 1, sort: '-race_date', fields: MEET_FIELDS})
          .then((rows: any[]) => rows.map((row) => publicRow({
            race_date: row.race_date, venue_code: row.venue_code, venue_name: row.venue_name,
            races_observed: Number(row.races_observed) || 0, races_scored: Number(row.races_scored) || 0,
            last_race_number: row.last_race_number ?? null,
            condition_score: Number.isFinite(row.condition_score) ? row.condition_score : null,
            confidence: Number.isFinite(row.confidence) ? row.confidence : null,
            status: row.status || null, as_of: row.as_of || null, revision: row.revision || null,
            adjusted: row.adjusted ? {applied: row.adjusted.applied === true, env_bias: row.adjusted.env_bias ?? null, band_samples: row.adjusted.band_samples ?? null} : null,
            raw: row.raw ? {finish_delta: row.raw.finish_delta ?? null, avg_finish: row.raw.avg_finish ?? null, st_mean: row.raw.st_mean ?? null, wins: row.raw.wins ?? null, top3: row.raw.top3 ?? null} : null,
          })))
          .catch(() => [])
        : [];

      const summary = summarize(stat?.counters);
      const officialName = profile?.racer_name || profile?.player_name || null;
      const statName = stat?.racer_name || null;
      return Response.json({
        ok: true, mode, registration_number: reg, revision: RACER_LAB_REVISION, generated_at: new Date().toISOString(),
        identity: {
          registration_number: reg,
          official_name: officialName,
          reference_name: statName,
          name_matched: !officialName || !statName ? null : officialName.replace(/[\s\u3000]/g, '') === statName.replace(/[\s\u3000]/g, ''),
        },
        profile: profile ? {
          racer_name: officialName,
          player_class: profile.player_class || profile.grade_class || null,
          branch_name: profile.branch_name || null,
          national_win_rate: Number.isFinite(Number(profile.national_win_rate)) ? Number(profile.national_win_rate) : null,
          national_2rate: Number.isFinite(Number(profile.national_2rate)) ? Number(profile.national_2rate) : null,
          national_3rate: Number.isFinite(Number(profile.national_3rate)) ? Number(profile.national_3rate) : null,
          avg_st: Number.isFinite(Number(profile.avg_st)) ? Number(profile.avg_st) : null,
          f_count: Number.isFinite(Number(profile.f_count)) ? Number(profile.f_count) : null,
          l_count: Number.isFinite(Number(profile.l_count)) ? Number(profile.l_count) : null,
          age: Number.isFinite(Number(profile.age)) ? Number(profile.age) : null,
          weight: Number.isFinite(Number(profile.weight)) ? Number(profile.weight) : null,
          fetched_at: profile.updated_at || null,
          period_from: null, period_to: null,
          source: 'RacerProfile(既存プロフィール)',
        } : null,
        term: term ? {
          term_key: term.term_key || null, term_year: term.term_year ?? null, term_half: term.term_half || null,
          period_from: term.term_start_date || null, period_to: term.term_end_date || null,
          player_class: term.player_class || null, branch_name: term.branch_name || null,
          race_count: Number.isFinite(Number(term.race_count)) ? Number(term.race_count) : null,
          first_count: Number.isFinite(Number(term.first_count)) ? Number(term.first_count) : null,
          second_count: Number.isFinite(Number(term.second_count)) ? Number(term.second_count) : null,
          yusho_count: Number.isFinite(Number(term.yusho_count)) ? Number(term.yusho_count) : null,
          win_rate: Number.isFinite(Number(term.win_rate)) ? Number(term.win_rate) : null,
          fukusho_rate: Number.isFinite(Number(term.fukusho_rate)) ? Number(term.fukusho_rate) : null,
          avg_st: Number.isFinite(Number(term.avg_st)) ? Number(term.avg_st) : null,
          source: `期別成績取込(${term.source_file || '既存取込'})`,
        } : null,
        stat: stat ? {
          data_status: stat.data_status || 'NO_SAMPLE',
          period_from: stat.period_from || null,
          period_to: stat.period_to || null,
          built_at: stat.built_at || null,
          revision: stat.revision || null,
          source: stat.source || null,
          ...summary,
        } : null,
        recent: {
          ...recentWindows(recent),
          rows: recent.slice(0, 30).map((row: any) => ({
            race_date: row.race_date, venue_code: pad(row.venue_code),
            venue_name: VENUE_NAME[pad(row.venue_code)] || null,
            race_number: Number(row.race_number) || null, boat_number: Number(row.boat_number) || null,
            course: Number.isFinite(Number(row.course)) ? Number(row.course) : null,
            finish: Number.isFinite(Number(row.finish_order)) ? Number(row.finish_order) : null,
            st: Number.isFinite(Number(row.st)) ? Number(row.st) : null,
            winning_method: row.winning_method || null,
            excluded: row.is_absent === true ? 'ABSENT' : row.is_disqualified === true ? 'DISQUALIFIED' : null,
          })),
        },
        meet: meet ? { ...meet, condition: meetCondition } : null,
        findings: stat ? buildFindings(summary) : [],
      }, {headers: HEADERS});
    }

    return Response.json({ok: false, error: 'INVALID_MODE'}, {status: 400});
  } catch (error: any) {
    console.error('[RACER_LAB_READ]', String(error?.message || error).slice(0, 160));
    return Response.json({ok: false, error: 'READ_FAILED', message: '選手データを読み取れませんでした。時間を置いて再読込してください。'}, {status: 503});
  }
}