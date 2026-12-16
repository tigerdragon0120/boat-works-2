// 選手研究室の公開読み取り。参照表(RacerLabStat)と登録番号で絞った履歴だけを読み、
// 全履歴・予想・全選手詳細の走査は行わない。作成者IDなどの内部項目は返さない。
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {readV8Rows, jstDate, publicRow} from '../../shared/v8Repository.js';
import {VENUE_NAME} from '../../shared/venueLab.js';
import {summarize, recentWindows, meetSummary, buildFindings, RACER_LAB_REVISION, toNumber, dedupeHistory} from '../../shared/racerLab.js';
import {selectProfile, termOrderOf} from '../../shared/racerProfileSelect.js';
import {loadLatestRacerDataset} from '../../shared/latestRacerStore.js';
import {selectRacerDisplay, displayProfileOf, matchSnapshotRegs, RACER_PROFILE_CONTRACT} from '../../shared/racerDisplayProfile.js';

const HEADERS = {'Cache-Control': 'public, max-age=60'};
const RACE_FIELDS = ['id', 'race_key', 'race_date', 'venue_code', 'venue_name', 'race_number', 'deadline', 'status', 'series_name'];
const ENTRY_FIELDS = ['race_id', 'boat_number', 'registration_number', 'register_number', 'racer_name', 'player_name', 'player_class'];
const HIST_FIELDS = ['registration_number', 'race_date', 'venue_code', 'race_number', 'boat_number', 'course',
  'finish_order', 'st', 'winning_method', 'is_absent', 'is_disqualified', 'finish_status'];
const PROFILE_FIELDS = ['registration_number', 'racer_name', 'player_name', 'player_class', 'grade_class', 'branch_name',
  'national_win_rate', 'national_2rate', 'national_3rate', 'avg_st', 'f_count', 'l_count', 'age', 'weight', 'updated_at',
  'term_key', 'term_start_date', 'term_end_date', 'profile_basis', 'observed_at'];
const TERM_FIELDS = ['registration_number', 'racer_name', 'term_key', 'term_year', 'term_half', 'term_start_date', 'term_end_date',
  'player_class', 'branch_name', 'race_count', 'first_count', 'second_count', 'yusho_count', 'win_rate', 'fukusho_rate', 'avg_st', 'source_file'];
const MEET_FIELDS = ['registration_number', 'racer_name', 'venue_code', 'venue_name', 'race_date', 'races_observed', 'races_scored',
  'condition_score', 'confidence', 'status', 'as_of', 'revision', 'last_race_number', 'adjusted', 'raw'];
const RACE_KEY_FIELDS = ['race_key', 'race_date', 'venue_code', 'race_number', 'series_name', 'series_day', 'grade', 'is_final_day'];
// プロフィールの対象期を決めるためだけに読む期別成績の最小項目。
const TERM_BASIS_FIELDS = ['registration_number', 'racer_name', 'term_key', 'term_start_date', 'term_end_date', 'player_class',
  'branch_name', 'win_rate', 'fukusho_rate', 'avg_st', 'race_count', 'first_count', 'second_count', 'yusho_count', 'age'];
// 欠損(null/空文字)を0に変換しない。0は「0だった」という値としてのみ扱う。
const numOrNull = (value: any) => (value == null || value === '' || typeof value === 'boolean'
  ? null : Number.isFinite(Number(value)) ? Number(value) : null);

const escapeToken = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 氏名は全角スペース入り(吉　田　拡　郎)で保存されているため、文字間を1文字ワイルドカードで
// 照合する(このクエリ層は文字クラス付きの正規表現を受け付けない)。
const namePattern = (query: string) => query.trim().split(/[\s\u3000]+/).filter(Boolean)
  .map((token) => escapeToken(token).split('').join('.'))
  .join('.');
// 選手識別キーは登録番号の文字列だけを使う。全角数字・空白を除去して正規化し、
// 検索・詳細・出走表・期別・実測で同じ表記に揃える。
const normalizeRegistrationNumber = (value: any) => String(value ?? '')
  .replace(/[\s\u3000]/g, '')
  .replace(/[０-９]/g, (c: string) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
const pad = (value: any) => String(value ?? '').padStart(2, '0');
const raceKeyOf = (row: any) => `${row.race_date}_${pad(row.venue_code)}_${pad(Number(row.race_number))}`;
const sortRecent = (rows: any[]) => [...rows].sort((a, b) => String(b.race_date).localeCompare(String(a.race_date))
  || Number(b.race_number) - Number(a.race_number));
const newestTerm = (rows: any[] = []) => [...rows].sort((a: any, b: any) => termOrderOf(b.term_key) - termOrderOf(a.term_key)
  || String(b.imported_at || '').localeCompare(String(a.imported_at || '')))[0] || null;

// 表示用プロフィールの元データ。取得済みの検証済みスナップショットを再利用し、
// 選手ごとの外部API呼び出しや全件走査はしない。読めなかった理由は握りつぶさない。
const loadOfficialSnapshot = async (sr: any, budget: number) => {
  try {
    const dataset = await loadLatestRacerDataset(sr, {budget: Math.min(budget, Date.now() + 12000)});
    if (!dataset) return {available: false, error: null, records: null, metadata: null};
    return {available: true, error: null, records: dataset.records || [], metadata: dataset.metadata || null};
  } catch (error: any) {
    return {available: false, error: String(error?.message || error).slice(0, 60), records: null, metadata: null};
  }
};
// 現行の級別は当日・直近の公式出走表だけを根拠にする(期別の級別とは別項目で扱う)。
// 古い出走表を「今日確認済み」と断定せず、日付と当日かどうかを返す。
// 同じ日の出走表で級別が食い違う場合は、どちらも採らず未確認として返す。
const pickCurrentClass = (rows: any[], today: string) => {
  const usable = (rows || [])
    .filter((row) => (row.player_class || row.grade_class) && row.race_date && String(row.race_date) <= today)
    .map((row) => ({
      value: String(row.player_class || row.grade_class),
      date: String(row.race_date),
      venue_code: row.venue_code,
      race_number: row.race_number,
    }));
  if (!usable.length) return null;
  const latestDate = usable.map((row) => row.date).sort().at(-1);
  const sameDay = usable.filter((row) => row.date === latestDate);
  const values = [...new Set(sameDay.map((row) => row.value))];
  const basis = `公式出走表 ${pad(sameDay[0].venue_code)}場${Number(sameDay[0].race_number) || ''}R`;
  const isToday = latestDate === today;
  return values.length > 1
    ? {value: null, conflict: true, basis, date: latestDate, is_today: isToday}
    : {value: values[0], conflict: false, basis, date: latestDate, is_today: isToday};
};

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
      const rawQuery = String(body?.q || '').trim();
      // 数字だけの問い合わせは登録番号として正規化する(氏名は元の表記のまま扱う)。
      const query = /^[0-9０-９\s\u3000]+$/.test(rawQuery) ? normalizeRegistrationNumber(rawQuery) : rawQuery;

      if (query) {
        // 登録番号は完全一致、氏名は部分一致(全角/半角の空白を挟んでも当たる)。
        const isNumber = /^\d{3,5}$/.test(query);
        const pattern = namePattern(query);
        const profileQuery = isNumber
          ? {registration_number: query}
          : {$or: [{racer_name: {$regex: pattern}}, {player_name: {$regex: pattern}}]};
        // 1ページだけ読む。氏名検索は一致件数が多く読み切れない場合があるため、
        // 読み切れないことを例外にせず、取得できた行から一覧を作る。
        const readOnePage = async (entity: any, q: any, options: any) => {
          try {
            const page: any = await entity.filter(q, options);
            return page?.items || page || [];
          } catch {
            return [];
          }
        };
        // 一覧も詳細と同じ候補集合(同一登録番号の全行)と、同じ採用規則を使う。
        // 取得済みの公式スナップショットを一度だけ読み、一覧の表示元の第一候補にする。
        const snapshot = await loadOfficialSnapshot(sr, budget);
        const officialByReg = new Map<string, any>();
        for (const record of snapshot.records || []) {
          const reg = String(record.registration_number || '');
          if (reg) officialByReg.set(reg, record);
        }
        // 旧プロフィールが無く、公式スナップショットにしか行が無い選手も検索できるようにする
        // (スナップショットは既に読み込み済みの行だけを使い、新しい取得は行わない)。
        const snapshotRegs = matchSnapshotRegs(snapshot.records, query);
        const matched = isNumber
          ? await readV8Rows(sr.RacerProfile, profileQuery, {budget, maxPages: 2, sort: '-updated_date', fields: PROFILE_FIELDS}).catch(() => [])
          : await readOnePage(sr.RacerProfile, profileQuery, {limit: 200, sort: '-updated_date', fields: PROFILE_FIELDS});
        // 候補は登録番号で統合し、重複を除いたうえで読み取り件数に上限を置く。
        const profileRegs = matched.map((row: any) => String(row.registration_number || '')).filter(Boolean);
        const regs = [...new Set([...snapshotRegs, ...profileRegs])].slice(0, 40);
        const [profiles, terms, stats] = await Promise.all([
          regs.length
            ? readOnePage(sr.RacerProfile, {registration_number: {$in: regs}}, {limit: 500, sort: '-updated_date', fields: PROFILE_FIELDS})
            : [],
          regs.length
            ? readOnePage(sr.RacerTermStats, {registration_number: {$in: regs}}, {limit: 500, sort: '-term_start_date', fields: TERM_BASIS_FIELDS})
            : [],
          readV8Rows(sr.RacerLabStat, isNumber ? {registration_number: query} : {racer_name: {$regex: pattern}},
            {budget, maxPages: 2, sort: '-built_at', fields: ['registration_number', 'racer_name', 'data_status', 'period_from', 'period_to', 'counters']}).catch(() => []),
        ]);
        const byReg = new Map<string, any[]>();
        for (const row of profiles) {
          const reg = String(row.registration_number || '');
          if (!reg) continue;
          const list = byReg.get(reg) || [];
          list.push(row);
          byReg.set(reg, list);
        }
        const termsByReg = new Map<string, any[]>();
        for (const row of terms) {
          const reg = String(row.registration_number || '');
          if (!reg) continue;
          const list = termsByReg.get(reg) || [];
          list.push(row);
          termsByReg.set(reg, list);
        }
        const results: any[] = [];
        for (const reg of regs) {
          const list = byReg.get(reg) || [];
          const picked = selectProfile(list, termsByReg.get(reg) || []);
          const selection = selectRacerDisplay({
            official: officialByReg.get(reg) || null,
            officialMeta: snapshot.metadata,
            savedTerm: newestTerm(termsByReg.get(reg)),
            profilePick: picked,
            dataset: {available: snapshot.available, error: snapshot.error},
            today,
          });
          const display = displayProfileOf(selection, reg);
          const row: any = display || picked?.profile;
          if (!row) continue;
          results.push({
            registration_number: reg,
            racer_name: row.racer_name || row.player_name || null,
            player_class: row.player_class || row.grade_class || null,
            prev_class: row.prev_class || null,
            branch_name: row.branch_name || null,
            national_win_rate: numOrNull(row.win_rate ?? row.national_win_rate),
            win_rate: numOrNull(row.win_rate ?? row.national_win_rate),
            fukusho_rate: numOrNull(row.fukusho_rate),
            avg_st: numOrNull(row.avg_st),
            source_kind: display?.source_kind || picked?.source || null,
            metric_source: display?.metric_source || 'legacy_profile',
            profile_basis: display?.source_kind || picked?.source || null,
            profile_term_key: display?.term_key || picked?.basis?.term_key || null,
            profile_period: {
              from: display?.period_from || picked?.basis?.period_from || null,
              to: display?.period_to || picked?.basis?.period_to || null,
            },
            class_scope: display?.class_scope || (picked?.basis?.kind === 'TERM' ? 'LATEST_TERM' : 'UNKNOWN'),
            class_conflict: display?.class_conflict === true,
            dataset_available: snapshot.available,
            in_lab: false, lab_runs: null, lab_period: null,
          });
        }
        for (const row of stats) {
          const reg = String(row.registration_number || '');
          if (!reg) continue;
          let current = results.find((item) => item.registration_number === reg);
          if (!current) {
            current = {
              registration_number: reg, racer_name: row.racer_name || null, player_class: null, branch_name: null,
              national_win_rate: null, avg_st: null, profile_basis: null, profile_term_key: null, profile_period: null,
            };
            results.push(current);
          }
          current.in_lab = row.data_status === 'READY';
          current.lab_runs = numOrNull(row.counters?.runs);
          current.lab_period = {from: row.period_from || null, to: row.period_to || null};
        }
        const sorted = results
          .sort((a, b) => (b.lab_runs || 0) - (a.lab_runs || 0) || String(a.registration_number).localeCompare(String(b.registration_number)))
          .slice(0, 20);
        return Response.json({ok: true, contract: RACER_PROFILE_CONTRACT, mode, query, results: sorted, total: sorted.length}, {headers: HEADERS});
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
        ok: true, contract: RACER_PROFILE_CONTRACT, mode, today, venues: list, progress,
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
        ok: true, contract: RACER_PROFILE_CONTRACT, mode, today, venue_code: code,
        venue_name: VENUE_NAME[code] || races[0]?.venue_name || code,
        races: lineup,
      }, {headers: HEADERS});
    }

    if (mode === 'racer') {
      // 要求された登録番号を唯一の識別キーにする(表記ゆれは正規化して同一視する)。
      const reg = normalizeRegistrationNumber(body?.registration_number);
      if (!/^\d{3,5}$/.test(reg)) return Response.json({ok: false, error: 'INVALID_REGISTRATION_NUMBER'}, {status: 400});

      const [profiles, terms, statRows, historyRows, snapshot] = await Promise.all([
        readV8Rows(sr.RacerProfile, {registration_number: reg}, {budget, maxPages: 1, fields: PROFILE_FIELDS}).catch(() => []),
        readV8Rows(sr.RacerTermStats, {registration_number: reg}, {budget, maxPages: 1, sort: '-term_start_date', fields: TERM_FIELDS}).catch(() => []),
        readV8Rows(sr.RacerLabStat, {registration_number: reg}, {budget, maxPages: 1}).catch(() => []),
        readV8Rows(sr.RacerRaceHistory, {registration_number: reg}, {budget, maxPages: 1, sort: '-race_date', fields: HIST_FIELDS}).catch(() => []),
        // 取得済みの公式スナップショットを再利用する(新しい取得は行わない)。
        loadOfficialSnapshot(sr, budget),
      ]);
      // 現行の級別の根拠は出走表1ページだけ。並列読取の取り合いで欠けないよう、単独で読む。
      // 読取失敗を空配列へ変換しない(「級別が無い」と「読めなかった」を区別する)。
      let entryClassRows: any[] = [];
      let entryClassError: string | null = null;
      try {
        entryClassRows = await readV8Rows(sr.RaceEntry, {registration_number: reg},
          {budget: Date.now() + 10000, maxPages: 1, sort: '-race_date',
            fields: ['race_date', 'venue_code', 'race_number', 'player_class', 'grade_class']});
      } catch (error: any) {
        entryClassError = String(error?.message || error).slice(0, 80);
      }
      // 旧プロフィールは取込日時ではなく「どの期の値か」で選ぶ。期が分からない行は現在値として扱わない。
      const picked = selectProfile(profiles, terms);
      const legacy: any = picked?.profile || null;
      const term = newestTerm(terms);
      const official = (snapshot.records || []).find((row: any) => String(row.registration_number) === reg) || null;
      const selection = selectRacerDisplay({
        official,
        officialMeta: snapshot.metadata,
        savedTerm: term,
        profilePick: picked,
        currentClass: pickCurrentClass(entryClassRows, today),
        dataset: {available: snapshot.available, error: snapshot.error},
        today,
      });
      const display = displayProfileOf(selection, reg);
      // 応答の選手識別子が要求と一致しない場合は、別人の値を表示せずエラーにする。
      if (display && normalizeRegistrationNumber(display.registration_number) !== reg) {
        return Response.json({ok: false, contract: RACER_PROFILE_CONTRACT, error: 'PROFILE_IDENTITY_MISMATCH',
          message: 'プロフィールの登録番号が要求と一致しないため表示できません。'}, {status: 409});
      }
      // 優先情報(出走表)を読めなかった場合は未確認として理由を残す(空の級別と区別する)。
      if (display && entryClassError) {
        display.current_class_unavailable = true;
        display.current_class_error = entryClassError;
        display.note = `${display.note ? `${display.note} ` : ''}現行級別の根拠（公式出走表）を読み取れませんでした（${entryClassError}）。再読込してください。`;
      }
      const stat = statRows[0] || null;
      // 同一レースの重複行は1回だけ数え、返還は率の分母から外す。
      const history = dedupeHistory(historyRows);
      const recent = sortRecent(history.rows).slice(0, 90);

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
      const officialName = display?.racer_name || legacy?.racer_name || legacy?.player_name || null;
      const statName = stat?.racer_name || null;
      return Response.json({
        ok: true, contract: RACER_PROFILE_CONTRACT, mode, registration_number: reg,
        revision: RACER_LAB_REVISION, generated_at: new Date().toISOString(),
        identity: {
          registration_number: reg,
          official_name: officialName,
          reference_name: statName,
          name_matched: !officialName || !statName ? null : officialName.replace(/[\s\u3000]/g, '') === statName.replace(/[\s\u3000]/g, ''),
        },
        // 表示用プロフィール。出典・適用日・対象期を明示し、期別の級別を現行級別と断定しない。
        profile: display,
        // 公式スナップショットの取得状況(読めなかった理由も返す)。
        official_snapshot: {
          available: snapshot.available,
          error: snapshot.error,
          found: !!official,
          dataset_key: snapshot.metadata?.dataset_key || null,
          term_key: snapshot.metadata?.term_key || null,
          source_file: snapshot.metadata?.source_file || null,
          period_from: snapshot.metadata?.term_start_date || null,
          period_to: snapshot.metadata?.term_end_date || null,
          activated_at: snapshot.metadata?.activated_at || null,
          record_count: snapshot.metadata?.record_count ?? null,
          page_count: snapshot.metadata?.page_count ?? null,
        },
        // 旧プロフィールは書き換えず、別項目として残す。
        profile_legacy: legacy ? {
          racer_name: legacy.racer_name || legacy.player_name || null,
          player_class: legacy.player_class || legacy.grade_class || null,
          national_win_rate: numOrNull(legacy.national_win_rate),
          age: numOrNull(legacy.age),
          basis: picked?.basis?.kind || 'UNKNOWN',
          basis_source: picked?.basis?.matched_by || null,
          term_key: picked?.basis?.term_key || null,
          observed_at: picked?.basis?.observed_at || null,
          fetched_at: legacy.updated_at || null,
          conflict: picked?.conflict === true,
          candidate_count: picked?.candidate_count ?? null,
          note: '旧プロフィールです。上の表示値とは別項目として残しており、現在の値としては扱いません。',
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
          // 保存済みの最新期ではあるが、公式サイトの現行値との照合は行っていない。
          verified_against_official: false,
          note: '取り込み済みの最新期です。公式サイトの現行値との照合は未実施です。',
        } : null,
        stat: stat ? {
          data_status: stat.data_status || 'NO_SAMPLE',
          period_from: stat.period_from || null,
          period_to: stat.period_to || null,
          built_at: stat.built_at || null,
          revision: stat.revision || null,
          source: stat.source || null,
          ...summary,
          // 実測は集計済み期間の確定走だけ。全履歴ではないことを母数と一緒に示す。
          scope: {
            runs: summary.overall.runs,
            days: numOrNull(stat.source?.days),
            period_from: stat.period_from || null,
            period_to: stat.period_to || null,
            coverage: 'PARTIAL',
            note: '集計済み期間の確定走だけを数えた部分集計です（全履歴ではありません）。',
          },
          recent_duplicates_removed: history.removed,
        } : null,
        recent: {
          ...recentWindows(recent),
          rows: recent.slice(0, 30).map((row: any) => ({
            race_date: row.race_date, venue_code: pad(row.venue_code),
            venue_name: VENUE_NAME[pad(row.venue_code)] || null,
            race_number: numOrNull(row.race_number), boat_number: numOrNull(row.boat_number),
            course: numOrNull(row.course),
            finish: numOrNull(row.finish_order),
            st: numOrNull(row.st),
            winning_method: row.winning_method || null,
            excluded: row.is_absent === true ? 'ABSENT' : row.is_disqualified === true ? 'DISQUALIFIED'
              : row.finish_status && /返還|REFUND/i.test(String(row.finish_status)) ? 'REFUND' : null,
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