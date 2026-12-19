// AIデータ研究室の日次レポート生成。
//  - 前日(JST)の確定データと、参照表の「利用可能時点のスナップショット」だけを使う
//  - 全履歴の一括走査・閲覧時の再集計はしない(軽量フィールド投影+ページ上限+予算上限)
//  - 決定論的な集計とテンプレート文のみ。LLM・外部API・連携クレジットを使わない
//  - 日付+定義版で冪等。確定済みレポートは書き換えず、訂正は別revisionと変更理由で残す
//  - 予想・BUY判定・展示・環境学習・履歴・公開設定には一切書き込まない
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {readV8Rows, jstDate} from '../../shared/v8Repository.js';
import {shiftDate, RATE_HINT} from '../../shared/labWindow.ts';
import {meetIdentity, MOTOR_LAB_REVISION} from '../../shared/motorLab.js';
import {acquireLock, releaseLock} from '../../shared/concurrencyLock.js';
import {
  AI_LAB_DEFINITION_VERSION, venueCourseFindings, environmentFindings, racerFindings,
  motorObservations, meetFindings, accumulationLines, reportStatus, advanceFinding,
  categoryBlocks, venueName, asOfGate, revisionPlan, stableHash,
} from '../../shared/aiResearchLab.js';

const num = (value: any) => (value === null || value === undefined || value === '' ? null : (Number.isFinite(Number(value)) ? Number(value) : null));
const RACER_CAP = 200;

export default async function (req: Request): Promise<Response> {
  const client = createClientFromRequest(req);
  let user: any = null;
  try { user = await client.auth.me(); } catch {}
  if (user?.role !== 'admin') return Response.json({ok: false, error: 'Forbidden: admin only'}, {status: 403});

  let body: any = {};
  try { body = await req.json(); } catch {}
  const sr = client.asServiceRole.entities;
  const started = Date.now();
  const budget = Date.now() + Math.min(50000, Math.max(15000, Number(body?.budget_ms) || 40000));
  const today = jstDate();
  const requested = String(body?.date || '');
  const reportDate = /^\d{4}-\d{2}-\d{2}$/.test(requested) ? requested : shiftDate(today, -1);
  const force = body?.force === true;
  const changeReason = String(body?.reason || '').trim().slice(0, 200) || null;
  const missing: string[] = [];
  let readIncomplete = false;
  let lock: any = null;

  if (reportDate > today) return Response.json({ok: false, error: 'FUTURE_DATE'}, {status: 400});

  // 読み取り失敗は「未取得」として残し、429だけは停止して次回に回す。
  const softRead = async (label: string, run: () => Promise<any[]>) => {
    try { return await run(); } catch (error: any) {
      const message = String(error?.message || error);
      if (RATE_HINT.test(message) || error?.http_status === 429) throw new Error('RATE_LIMITED');
      readIncomplete = true;
      missing.push(`${label}: 読み取れませんでした（未取得。0件ではありません）`);
      return null;
    }
  };

  try {
    // 冪等: 同じ日付+定義版の確定済みレポートがあれば作り直さない。
    const existing = await readV8Rows(sr.AiResearchReport,
      {report_date: reportDate, definition_version: AI_LAB_DEFINITION_VERSION},
      {budget: Math.min(budget, Date.now() + 8000), maxPages: 1, sort: '-revision',
        fields: ['id', 'report_key', 'report_date', 'revision', 'status', 'generated_at', 'history', 'invalid',
          'corrects', 'change_reason', 'correction_state', 'prerequisites']});
    const latest: any = existing[0] || null;
    // 保存の段取り: 確定版は作り直さない。訂正は別revisionにし、旧版は誤りとして残す。
    const plan = revisionPlan(latest, {force, reason: changeReason, reportDate});
    if (plan.action === 'SKIP') {
      return Response.json({ok: true, skipped: 'ALREADY_GENERATED', report_key: plan.report_key, report_date: reportDate});
    }
    if (plan.action === 'REASON_REQUIRED') {
      return Response.json({ok: false, error: 'REASON_REQUIRED', message: '確定済みレポートの訂正には変更理由が必要です。'}, {status: 400});
    }
    if (body?.action === 'retry' && latest?.status === 'PARTIAL' && !force) {
      const [racerDays, motorDays] = await Promise.all([
        readV8Rows(sr.RacerLabDay, {race_date: reportDate}, {budget, maxPages: 1, fields: ['status', 'write_state', 'checked_at', 'applied_at']}),
        readV8Rows(sr.MotorLabDay, {race_date: reportDate}, {budget, maxPages: 1, fields: ['status', 'checked_at', 'applied_at']}),
      ]);
      if (racerDays.length !== 1 || motorDays.length !== 1 || racerDays[0].status !== 'APPLIED'
        || racerDays[0].write_state !== 'CONFIRMED' || motorDays[0].status !== 'APPLIED') {
        return Response.json({ok: true, status: 'PARTIAL', skipped: 'WAIT_PREREQUISITES', report_date: reportDate});
      }
    }
    // 訂正のときだけ旧版の発見キーを読み、台帳に訂正根拠を残す。
    let supersededKeys: string[] = [];
    if (plan.action === 'CORRECT' && latest?.id) {
      const oldDoc: any = await sr.AiResearchReport.get(latest.id).catch(() => null);
      supersededKeys = (oldDoc?.findings || []).map((finding: any) => String(finding.finding_key)).filter(Boolean).slice(0, 80);
    }

    lock = await acquireLock(client, `AI_RESEARCH_LAB_${reportDate}`, 'aiResearchLabBuild', 180000);
    if (!lock) return Response.json({ok: true, skipped: 'locked', message: 'other run in progress'});

    // 参照表は「使う項目だけ」を投影して読む。
    const [venueRows, racerBuildRows, motorBuildRows, racerDayRows] = await Promise.all([
      softRead('VENUE', () => readV8Rows(sr.VenueLabStat, {}, {budget: Math.min(budget, Date.now() + 12000), maxPages: 2, sort: '-built_at',
        fields: ['venue_code', 'venue_name', 'data_status', 'built_at', 'samples', 'course', 'frame', 'weather', 'temperature', 'overall', 'methods', 'payouts', 'outside', 'findings', 'revision']})),
      softRead('PREREQ:RACER', () => readV8Rows(sr.RacerLabBuild, {name: 'default'}, {budget: Math.min(budget, Date.now() + 6000), maxPages: 1,
        fields: ['last_date', 'first_date', 'status', 'built_at', 'last_audit', 'processed_dates']})),
      softRead('PREREQ:MOTOR', () => readV8Rows(sr.MotorLabBuild, {name: 'default'}, {budget: Math.min(budget, Date.now() + 6000), maxPages: 1,
        fields: ['last_date', 'first_date', 'status', 'built_at', 'processed_dates', 'unprocessed_dates', 'pending_meets', 'motor_count', 'meet_count']})),
      softRead('RACER_DAY', () => readV8Rows(sr.RacerLabDay, {race_date: reportDate}, {budget: Math.min(budget, Date.now() + 6000), maxPages: 1,
        fields: ['race_date', 'status', 'race_count', 'history_rows', 'unique_rows', 'dedup_removed', 'racers', 'racer_count', 'weather_joined', 'weather_missing', 'applied_at', 'revision', 'write_state']})),
    ]);

    const raceRows = await softRead('RACE', () => readV8Rows(sr.Race, {race_date: reportDate},
      {budget: Math.min(budget, Date.now() + 12000), maxPages: 5,
        fields: ['race_key', 'race_date', 'venue_code', 'race_number', 'series_name', 'series_start_date', 'status']}));
    const weatherRows = await softRead('WEATHER', () => readV8Rows(sr.V7WeatherObservation, {race_date: reportDate, kind: 'RESULT_ACTUAL'},
      {budget: Math.min(budget, Date.now() + 10000), maxPages: 8, fields: ['race_key', 'quality']}));
    const meetRows = await softRead('MOTOR_MEET', () => readV8Rows(sr.MotorLabMeet, {},
      {budget: Math.min(budget, Date.now() + 10000), maxPages: 3, sort: '-meet_start',
        fields: ['meet_row_key', 'venue_code', 'venue_name', 'meet_key', 'meet_start', 'race_dates', 'measured_from', 'measured_to',
          'measured_races', 'period_key', 'identity_level', 'status', 'motor_count', 'slot_count', 'race_count', 'meet_avg_finish', 'built_at', 'revision']}));
    // 節間評価は研究専用の参照表だけを読む(予想用の校正・activationとは別系統)。
    const conditionRows = await softRead('MEET_CONDITION', () => readV8Rows(sr.MeetConditionResearch, {race_date: reportDate},
      {budget: Math.min(budget, Date.now() + 14000), maxPages: 6,
        fields: ['research_key', 'registration_number', 'racer_name', 'venue_code', 'race_date', 'condition_score', 'confidence',
          'status', 'races_observed', 'races_scored', 'raw', 'adjusted', 'measured_from', 'measured_to', 'as_of', 'revision', 'meet_key', 'meet_identity']}));
    // モーター研究室の日別完了台帳(受領書)。開催ごとに処理済みか・研究行があるかを判定する。
    const motorDayRows = await softRead('MOTOR_DAY', () => readV8Rows(sr.MotorLabDay, {race_date: reportDate},
      {budget: Math.min(budget, Date.now() + 6000), maxPages: 1,
        fields: ['race_date', 'status', 'revision', 'meet_keys', 'per_meet_receipts', 'meets_expected', 'meets_processed',
          'slots', 'research_rows', 'research_status', 'reason', 'checked_at']}));
    const motorDay: any = motorDayRows?.length === 1 ? motorDayRows[0] : null;

    // 対象日のRaceから求めた開催キーで全場を判定する(取得件数では判定しない)。
    const MEET_CAP = 24;
    const expectedMeetKeys = [...new Set((raceRows || []).map((race: any) => meetIdentity(race).meet_key))].sort();
    const expectedVenues = [...new Set((raceRows || []).map((race: any) => String(race.venue_code || '').padStart(2, '0')))].sort();
    const targetMeetKeys = expectedMeetKeys.slice(0, MEET_CAP);
    const meetsCapped = Math.max(0, expectedMeetKeys.length - targetMeetKeys.length);
    const meetByKey = new Map((meetRows || []).map((meet: any) => [String(meet.meet_key), meet]));
    const activeMeets = targetMeetKeys.map((key: string) => meetByKey.get(key)).filter(Boolean);
    const meetsMissing = targetMeetKeys.filter((key: string) => !meetByKey.has(key)).length;
    const meetKeys = targetMeetKeys;
    const motorRows = meetKeys.length
      ? (await softRead('MOTOR_STAT', () => readV8Rows(sr.MotorLabStat, {meet_key: {$in: meetKeys}},
        {budget: Math.min(budget, Date.now() + 14000), maxPages: 6,
          fields: ['motor_key', 'meet_key', 'venue_code', 'motor_number', 'period_key', 'identity_level', 'stats', 'relative', 'official', 'data_status']}))) || []
      : [];

    // 前日に出走した選手の参照表だけを、100名ずつ区切って読む。
    const racerDay: any = racerDayRows?.[0] || null;
    const racerRegs = [...new Set((Array.isArray(racerDay?.racers) ? racerDay.racers : [])
      .map((value: any) => String(value || '')).filter((value: string) => /^\d{3,5}$/.test(value)))].slice(0, RACER_CAP);
    const racerStatRows: any[] = [];
    for (let i = 0; i < racerRegs.length; i += 100) {
      if (Date.now() > budget - 12000) { missing.push('RACER: 時間予算のため一部の選手を読み取っていません'); break; }
      const chunk = racerRegs.slice(i, i + 100);
      const rows = await softRead('RACER', () => readV8Rows(sr.RacerLabStat, {registration_number: {$in: chunk}},
        {budget: Math.min(budget, Date.now() + 12000), maxPages: 2,
          fields: ['registration_number', 'racer_name', 'counters', 'period_from', 'period_to', 'day_count', 'data_status']}));
      if (rows) racerStatRows.push(...rows);
    }

    // 集計期間は発見ごとに実際の範囲を残す。24場研究室は90日のスナップショットなので、
    // 対象日そのものの集計と混同しないよう kind を分ける。
    const datePeriod = {from: reportDate, to: reportDate, kind: 'DATE', definition_version: AI_LAB_DEFINITION_VERSION};
    const venueSamples = (venueRows || []).map((row: any) => row?.samples || {});
    const venuePeriod = {
      from: venueSamples.map((sample: any) => sample.first_date).filter(Boolean).sort()[0] || null,
      to: venueSamples.map((sample: any) => sample.last_date).filter(Boolean).sort().at(-1) || null,
      kind: 'SNAPSHOT', definition_version: AI_LAB_DEFINITION_VERSION,
    };
    const buildCategory = (key: string, run: () => any[]) => {
      try { return run() || []; } catch { missing.push(`${key}: 集計できませんでした（未取得。0件ではありません）`); return []; }
    };
    // 参照元の同一性: 内容ハッシュ・期間・最大実測日を残し、対象日より後の実測は使わない。
    const maxOf = (values: any[]) => values.filter(Boolean).map((value) => String(value)).sort().at(-1) || null;
    const minOf = (values: any[]) => values.filter(Boolean).map((value) => String(value)).sort()[0] || null;
    const venueMaxDate = maxOf((venueRows || []).map((row: any) => row?.samples?.last_date));
    const venueFirstDate = minOf((venueRows || []).map((row: any) => row?.samples?.first_date));
    const venueHash = stableHash((venueRows || []).map((row: any) => [
      row?.venue_code, row?.samples?.last_date,
      ...(row?.course || []).map((item: any) => `${item?.course}:${item?.runs}:${item?.first}`),
      `${row?.weather?.baseline?.sample_size}:${row?.weather?.baseline?.head1_rate}`,
      ...(row?.weather?.groups || []).map((group: any) => `${group?.key}:${group?.sample_size}:${group?.head1_rate}`),
    ].join(',')).sort().join(';'));
    const racerMaxDate = maxOf(racerStatRows.map((row: any) => row?.period_to));
    const racerFirstDate = minOf(racerStatRows.map((row: any) => row?.period_from));
    const racerHash = stableHash(racerStatRows.map((row: any) => [
      row?.registration_number, row?.period_to, row?.counters?.runs, row?.counters?.wins,
    ].join(',')).sort().join(';'));
    // 実測の最終日。開催予定日(race_dates)ではなく、着順が確定した走の日付だけを使う。
    const motorMaxDate = maxOf(activeMeets.map((meet: any) => meet?.measured_to));
    const motorMinDate = minOf(activeMeets.map((meet: any) => meet?.measured_from));
    const motorHash = stableHash(motorRows.map((row: any) => [
      row?.motor_key, row?.stats?.runs, row?.stats?.avg_finish, row?.relative?.diff,
    ].join(',')).sort().join(';'));
    const meetMaxDate = maxOf((conditionRows || []).map((row: any) => row?.measured_to));
    const meetMinDate = minOf((conditionRows || []).map((row: any) => row?.measured_from));
    const meetHash = stableHash((conditionRows || []).map((row: any) => [
      row?.research_key, row?.condition_score, row?.races_observed, row?.raw?.wins, row?.measured_to,
    ].join(',')).sort().join(';'));

    // 対象日時点のスナップショットが無いカテゴリは比較しない(後日の値で代用しない)。
    const venueGate = asOfGate({maxMeasuredDate: venueMaxDate, reportDate});
    const racerGate = asOfGate({maxMeasuredDate: racerMaxDate, reportDate});
    const motorGate = asOfGate({maxMeasuredDate: motorMaxDate, reportDate});
    const meetGate = asOfGate({maxMeasuredDate: meetMaxDate, reportDate});
    const unavailable: any = {};
    if (!venueGate.ok) {
      unavailable.VENUE = `${venueGate.reason}。対象日時点の集計は未取得で、履歴検証の対象外です。`;
      unavailable.ENVIRONMENT = unavailable.VENUE;
    }
    if (!racerGate.ok) unavailable.RACER = `${racerGate.reason}。対象日時点の累積は未取得で、履歴検証の対象外です。`;
    // 対象日のRaceから求めた開催キーと日別の完了台帳で、全場が実測済みかを判定する。
    const motorCoveredMeets = targetMeetKeys.filter((key: string) => {
      const meet: any = meetByKey.get(key);
      return !!meet && String(meet.measured_to || '') >= reportDate && Number(meet.motor_count || 0) > 0;
    }).length;
    const motorDayKeys = new Set<string>(Array.isArray(motorDay?.meet_keys) ? motorDay.meet_keys : []);
    const motorDayComplete = !!motorDay && motorDay.status === 'APPLIED'
      && String(motorDay.revision || '') === MOTOR_LAB_REVISION
      && expectedMeetKeys.every((key: string) => motorDayKeys.has(key));
    const motorReady = motorGate.ok && expectedMeetKeys.length > 0 && motorRows.length > 0
      && motorCoveredMeets === targetMeetKeys.length && meetsCapped === 0 && meetsMissing === 0 && motorDayComplete;
    // 研究用の節間評価は、対象日より前の実測だけで作られたREADY行がある時だけ使う。
    const meetReadyRows = (conditionRows || []).filter((row: any) => row?.status === 'READY'
      && !!row?.measured_to && String(row.measured_to) < reportDate).length;
    const meetReady = meetGate.ok && meetReadyRows > 0 && !!meetMaxDate && String(meetMaxDate) < reportDate;
    // 初日開催は前日サンプル0が正常。受領書があり研究行0=確定したサンプル不足、受領書なし=未取得として分ける。
    const receipts: any = motorDay?.per_meet_receipts && typeof motorDay.per_meet_receipts === 'object' ? motorDay.per_meet_receipts : {};
    const meetKeysWithReceipt = expectedMeetKeys.filter((key: string) => !!receipts[key]);
    const venuesInsufficient = meetKeysWithReceipt.filter((key: string) => Number(receipts[key]?.research_rows || 0) === 0).length;
    const venuesUnavailable = expectedMeetKeys.length - meetKeysWithReceipt.length;
    if (!motorReady) {
      unavailable.MOTOR = !motorGate.ok
        ? `${motorGate.reason}。対象日時点の開催内集計は未取得で、履歴検証の対象外です。`
        : `対象日(${reportDate})の実測が揃っていない開催があります（実測${motorCoveredMeets}/${targetMeetKeys.length}開催・実測最終日${motorMaxDate || '未取得'}${meetsCapped ? `・未読取${meetsCapped}開催` : ''}${meetsMissing ? `・行なし${meetsMissing}開催` : ''}${motorDayComplete ? '' : `・日別台帳${motorDay?.status || '未作成'}`}）。履歴検証の対象外です。`;
    }
    if (!meetReady) {
      unavailable.MEET = !meetGate.ok
        ? `${meetGate.reason}。対象日時点の節間評価は未取得です。`
        : !meetReadyRows
          ? venuesUnavailable
            ? `対象日(${reportDate})の研究用節間評価が未取得です（受領書なし${venuesUnavailable}開催）。`
            : `対象日(${reportDate})の研究用節間評価は全開催で実走サンプル不足です（初日など前日サンプル0の${venuesInsufficient}開催は正常）。`
          : `研究用節間評価が対象日以降の実測を含みます（${meetMaxDate}）。対象日より前の実測だけで作られた行のみ使います。`;
    }
    for (const [key, reason] of Object.entries(unavailable)) missing.push(`${key}: ${reason}`);

    const findings: any[] = [
      ...(venueGate.ok ? buildCategory('VENUE', () => venueCourseFindings(venueRows || [], venuePeriod)) : []),
      ...(venueGate.ok ? buildCategory('ENVIRONMENT', () => environmentFindings(venueRows || [], venuePeriod)) : []),
      ...(racerGate.ok ? buildCategory('RACER', () => racerFindings(racerStatRows, datePeriod)) : []),
      ...(motorReady ? buildCategory('MOTOR', () => motorObservations(activeMeets, motorRows, datePeriod)) : []),
      ...(meetReady ? buildCategory('MEET', () => meetFindings(conditionRows || [], datePeriod)) : []),
    ];

    // 蓄積件数は実測。読めなかった項目は null(0件ではない)として残す。
    const raceKeys = new Set<string>();
    let duplicateKeys = 0;
    for (const race of raceRows || []) {
      const key = String(race?.race_key || '');
      if (!key) continue;
      if (raceKeys.has(key)) duplicateKeys += 1;
      else raceKeys.add(key);
    }
    const weatherKeys = new Set((weatherRows || []).map((row: any) => String(row?.race_key || '')).filter(Boolean));
    const venueBuiltAt = (venueRows || []).map((row: any) => row?.built_at).filter(Boolean).sort().at(-1) || null;
    const motorMeetBuiltAt = activeMeets.map((meet: any) => meet?.built_at).filter(Boolean).sort().at(-1) || null;
    const racerBuild: any = racerBuildRows?.[0] || null;
    const motorBuild: any = motorBuildRows?.[0] || null;

    const accumulation: any = {
      report_date: reportDate,
      races_scope: raceRows ? `Race(race_date=${reportDate})` : null,
      races_rows: raceRows ? raceRows.length : null,
      races_unique_keys: raceRows ? raceKeys.size : null,
      races_duplicate_keys: raceRows ? duplicateKeys : null,
      races_finished: raceRows ? (raceRows || []).filter((row: any) => row?.status === 'finished').length : null,
      racer_history_scope: racerDay ? `RacerLabDay(${reportDate})` : null,
      racer_history_rows: racerDay ? num(racerDay.history_rows) : null,
      racer_history_unique_rows: racerDay ? num(racerDay.unique_rows) : null,
      racer_history_racers: racerDay ? num(racerDay.racer_count) : null,
      racer_history_status: racerDay?.status || null,
      weather_scope: weatherRows ? `V7WeatherObservation kind=RESULT_ACTUAL(${reportDate})` : null,
      weather_rows: weatherRows ? weatherRows.length : null,
      weather_unique_races: weatherRows ? weatherKeys.size : null,
      meet_condition_scope: conditionRows ? `MeetConditionResearch(${reportDate})` : null,
      meet_condition_rows: conditionRows ? conditionRows.length : null,
      meet_condition_ready_rows: conditionRows ? meetReadyRows : null,
      meet_condition_measured_from: meetMinDate,
      meet_condition_measured_to: meetMaxDate,
      meet_condition_venues_expected: expectedVenues.length,
      meet_condition_venues_with_receipt: meetKeysWithReceipt.length,
      meet_condition_venues_insufficient: venuesInsufficient,
      meet_condition_venues_unavailable: venuesUnavailable,
      motor_scope: targetMeetKeys.length ? `MotorLabStat(${targetMeetKeys.length}開催)` : null,
      motor_rows: targetMeetKeys.length ? motorRows.length : null,
      motor_meets: targetMeetKeys.length,
      motor_meets_expected: expectedMeetKeys.length,
      motor_meets_covered: motorCoveredMeets,
      motor_meets_capped: meetsCapped,
      motor_meets_missing_rows: meetsMissing,
      motor_day_status: motorDay?.status || null,
      motor_day_processed: motorDay?.meets_processed ?? null,
      motor_measured_from: motorMinDate,
      motor_measured_to: motorMaxDate,
      motor_venues: expectedVenues,
      lab_updates: {
        venue_lab_built_at: venueBuiltAt,
        racer_lab_built_at: racerBuild?.built_at || null,
        racer_lab_last_date: racerBuild?.last_date || null,
        motor_lab_built_at: motorBuild?.built_at || null,
        motor_lab_last_date: motorBuild?.last_date || null,
        motor_meet_built_at: motorMeetBuiltAt,
        racer_day_applied_at: racerDay?.applied_at || null,
      },
    };
    // 確定レース数から期待出走艇数を出し、実績(選手履歴)との差を隠さない。
    const expectedSlots = raceRows ? raceKeys.size * 6 : null;
    const historyUnique = racerDay ? num(racerDay.unique_rows) : null;
    accumulation.expected_slots = expectedSlots;
    accumulation.racer_history_missing_slots = expectedSlots != null && historyUnique != null
      ? Math.max(0, expectedSlots - historyUnique) : null;
    accumulation.racer_history_coverage_pct = expectedSlots && historyUnique != null
      ? Math.round((historyUnique / expectedSlots) * 1000) / 10 : null;
    accumulation.coverage_note = accumulation.racer_history_coverage_pct != null && accumulation.racer_history_coverage_pct < 90
      ? `確定${raceKeys.size}Rの期待出走${expectedSlots}艇に対して選手履歴は${historyUnique}行（${accumulation.racer_history_coverage_pct}%）で、原履歴の取りこぼしがあります。選手別の比較は母数不足です。`
      : null;
    if (accumulation.coverage_note) missing.push(`RACER: ${accumulation.coverage_note}`);
    accumulation.lines = accumulationLines(accumulation);

    const prerequisites: any = {
      racer_lab: {
        ready: !!racerBuild && racerDayRows?.length === 1 && racerDay?.status === 'APPLIED' && racerDay?.write_state === 'CONFIRMED' && racerGate.ok,
        day_confirmed: racerDayRows?.length === 1 && racerDay?.status === 'APPLIED' && racerDay?.write_state === 'CONFIRMED',
        last_date: racerBuild?.last_date || null, built_at: racerBuild?.built_at || null,
        status: racerBuild?.status || null, as_of_ok: racerGate.ok, max_measured_date: racerMaxDate,
      },
      motor_lab: {
        // 対象日のRaceから求めた全開催が実測済みで、日別台帳もAPPLIEDであることを前提とする。
        ready: motorReady, day_confirmed: motorDayComplete,
        last_date: motorBuild?.last_date || null, built_at: motorBuild?.built_at || null, status: motorBuild?.status || null,
        meets: targetMeetKeys.length, meets_expected: expectedMeetKeys.length, meets_covered: motorCoveredMeets,
        meets_capped: meetsCapped, meets_missing_rows: meetsMissing, motors: motorRows.length,
        day_status: motorDay?.status || null, day_complete: motorDayComplete,
        as_of_ok: motorGate.ok, max_measured_date: motorMaxDate,
      },
      meet_condition: {
        // 研究専用の参照表(対象日より前の実測のみ)。予想用の校正・activationとは別系統。
        ready: meetReady, source: 'MeetConditionResearch',
        rows: (conditionRows || []).length, ready_rows: meetReadyRows,
        venues: expectedVenues,
        venues_with_receipt: meetKeysWithReceipt.length,
        venues_insufficient: venuesInsufficient,
        venues_unavailable: venuesUnavailable,
        measured_from: meetMinDate, measured_to: meetMaxDate, as_of_ok: meetGate.ok,
      },
      venue_lab: {
        ready: venueGate.ok && (venueRows || []).some((row: any) => row?.data_status === 'READY'),
        built_at: venueBuiltAt, rows: (venueRows || []).length, as_of_ok: venueGate.ok, max_measured_date: venueMaxDate,
      },
      racer_day: {ready: racerDayRows?.length === 1 && racerDay?.status === 'APPLIED' && racerDay?.write_state === 'CONFIRMED', status: racerDay?.status || null, applied_at: racerDay?.applied_at || null},
    };
    const gate = reportStatus(prerequisites);
    const reasons = [...gate.reasons];
    if (!prerequisites.racer_day.ready) reasons.push(`前日(${reportDate})の選手研究室の日別集計が未完了です（${racerDay?.status || '未作成'}）`);
    if (Object.keys(unavailable).length) {
      reasons.push(`対象日時点のスナップショットが無いカテゴリがあります（${Object.keys(unavailable).join('・')}）`);
    }
    if (accumulation.coverage_note) {
      reasons.push(`選手履歴の蓄積が不足しています（カバー率${accumulation.racer_history_coverage_pct ?? '未取得'}%）。次段階の収集補完が必要です`);
    }
    const status = reasons.length || readIncomplete ? 'PARTIAL' : 'COMPLETE';

    // レポートキー: 初版は日付+定義版。訂正は別revisionとして新規保存する(revisionPlan)。
    const revision = plan.revision;
    const reportKey = plan.report_key;

    // 発見台帳: 安定IDで初出日・最終確認日・状態推移を進める(過去レポートは触らない)。
    const ledgerKeys = [...new Set([...findings.map((finding) => String(finding.finding_key)), ...supersededKeys])];
    const previousRows: any[] = [];
    for (let i = 0; i < ledgerKeys.length; i += 100) {
      const chunk = ledgerKeys.slice(i, i + 100);
      const rows = await softRead('FINDINGS', () => readV8Rows(sr.AiResearchFinding, {finding_key: {$in: chunk}},
        {budget: Math.min(budget, Date.now() + 10000), maxPages: 2,
          fields: ['id', 'finding_key', 'first_seen_date', 'last_confirmed_date', 'status', 'occurrences', 'transitions', 'metric', 'corrections', 'evidence_repeats', 'last_evidence_key']}));
      if (rows) previousRows.push(...rows);
    }
    const previousByKey = new Map(previousRows.map((row: any) => [String(row.finding_key), row]));
    const ledgerUpdates: any[] = [];
    const ledgerCreates: any[] = [];
    const correctionOption = plan.action === 'CORRECT'
      ? {reason: changeReason, byReportKey: reportKey, sourceReportKey: latest?.report_key || null} : null;
    const reportFindings = findings.map((finding) => {
      const previous: any = previousByKey.get(finding.finding_key) || null;
      const advanced = advanceFinding(previous, finding, reportDate, reportKey,
        correctionOption ? {correction: correctionOption} : {});
      if (previous?.id) ledgerUpdates.push({id: previous.id, ...advanced});
      else ledgerCreates.push(advanced);
      return {
        ...finding,
        evidence_key: advanced.last_evidence_key,
        evidence: advanced.evidence,
        status: advanced.status,
        first_seen_date: advanced.first_seen_date,
        last_confirmed_date: advanced.last_confirmed_date,
        occurrences: advanced.occurrences,
        evidence_repeats: advanced.evidence_repeats,
        transitions: advanced.transitions.slice(-6),
      };
    });
    // 訂正で消えた発見は、台帳でも「訂正済み・未確認」として残す(行は消さない)。
    const currentKeys = new Set(findings.map((finding) => String(finding.finding_key)));
    const orphanUpdates = supersededKeys.filter((key) => !currentKeys.has(key))
      .map((key) => previousByKey.get(key)).filter(Boolean)
      .map((row: any) => ({
        id: row.id,
        status: 'UNCONFIRMED',
        correction_reason: changeReason,
        corrections: [...(Array.isArray(row.corrections) ? row.corrections : []),
          {date: reportDate, reason: changeReason, corrected_by_report_key: reportKey, source_report_key: latest?.report_key || null}].slice(-10),
        transitions: [...(Array.isArray(row.transitions) ? row.transitions : []),
          {date: reportDate, status: 'CORRECTED', diff_pt: null, report_key: reportKey}].slice(-30),
      }));
    ledgerUpdates.push(...orphanUpdates);
    let ledgerSaved = true;
    try {
      if (ledgerCreates.length) await sr.AiResearchFinding.bulkCreate(ledgerCreates);
      if (ledgerUpdates.length) await sr.AiResearchFinding.bulkUpdate(ledgerUpdates);
    } catch (error: any) {
      ledgerSaved = false;
      missing.push('FINDINGS: 発見台帳を保存できませんでした（レポートは保存済み）');
      console.error('[AI_LAB_LEDGER]', String(error?.message || error).slice(0, 160));
    }

    // 7日以上確認できていない発見は「未確認」に進める(日次レポートの本文は変更しない)。
    const staleRows = await softRead('FINDINGS_SWEEP', () => readV8Rows(sr.AiResearchFinding,
      {definition_version: AI_LAB_DEFINITION_VERSION, status: {$ne: 'UNCONFIRMED'}, last_confirmed_date: {$lte: shiftDate(reportDate, -7)}},
      {budget: Math.min(budget, Date.now() + 8000), maxPages: 2, fields: ['id', 'status', 'transitions']}));
    const sweepUpdates = (staleRows || []).slice(0, 100).map((row: any) => ({
      id: row.id,
      status: 'UNCONFIRMED',
      transitions: [...(Array.isArray(row.transitions) ? row.transitions : []), {date: reportDate, status: 'UNCONFIRMED', diff_pt: null, report_key: reportKey}].slice(-30),
    }));
    if (sweepUpdates.length) await sr.AiResearchFinding.bulkUpdate(sweepUpdates).catch(() => {});

    const categories = categoryBlocks({findings: reportFindings, accumulation, missing, unavailable});
    const comparisons = reportFindings.filter((finding) => finding.kind === 'COMPARISON').length;
    const summaryLines = [
      `${reportDate}の確定データから${reportFindings.length}件を観察しました（条件比較${comparisons}件・観測事実${reportFindings.length - comparisons}件）。`,
      ...accumulation.lines.filter((line: any) => line.value != null).slice(0, 3).map((line: any) => line.text),
      status === 'PARTIAL' ? '前提が未完了のため部分レポートです。次回の実行で再試行します。' : '参照した研究室の前提はすべて揃っています。',
    ];

    const venueLinks = [...new Set(reportFindings.filter((finding) => finding.scope?.venue_code)
      .map((finding) => String(finding.scope.venue_code)))].slice(0, 4)
      .map((code) => ({label: `${venueName(code)}の24場研究室`, path: `/lab/${code}`}));
    const sources = [
      {label: '24場研究室', path: '/lab'},
      {label: '選手研究室', path: '/racer-lab'},
      {label: 'モーター研究室', path: '/motor-lab'},
      {label: '検証（過去の予想との照合）', path: '/verify'},
      ...venueLinks,
    ];

    const doc: any = {
      report_key: reportKey,
      report_date: reportDate,
      definition_version: AI_LAB_DEFINITION_VERSION,
      revision,
      status,
      generated_at: new Date().toISOString(),
      as_of: new Date().toISOString(),
      corrects: plan.corrects || latest?.corrects || null,
      correction_state: 'CURRENT',
      // 参照元の同一性。同じ根拠を繰り返し掲載しても台帳の確認回数は増やさない。
      snapshots: {
        venue_lab: {source: 'VenueLabStat', content_hash: venueHash, period_from: venueFirstDate, period_to: venueMaxDate, max_measured_date: venueMaxDate, built_at: venueBuiltAt, as_of_ok: venueGate.ok, note: venueGate.reason},
        racer_lab: {source: 'RacerLabStat', content_hash: racerHash, period_from: racerFirstDate, period_to: racerMaxDate, max_measured_date: racerMaxDate, built_at: racerBuild?.built_at || null, as_of_ok: racerGate.ok, note: racerGate.reason},
        motor_lab: {source: 'MotorLabStat', content_hash: motorHash, period_from: motorMinDate, period_to: motorMaxDate, max_measured_date: motorMaxDate, built_at: motorMeetBuiltAt, as_of_ok: motorGate.ok, note: unavailable.MOTOR || motorGate.reason},
        meet_condition: {source: 'MeetConditionResearch', content_hash: meetHash, period_from: meetMinDate, period_to: meetMaxDate, max_measured_date: meetMaxDate, as_of_ok: meetGate.ok, note: unavailable.MEET || meetGate.reason},
        accumulation: {source: 'Race/V7WeatherObservation/RacerLabDay', content_hash: null, period_from: reportDate, period_to: reportDate, max_measured_date: reportDate, as_of_ok: true, note: null},
      },
      period: {...datePeriod, venue_snapshot: venuePeriod, as_of_rows: {
        venue_lab: venueBuiltAt, racer_lab: racerBuild?.built_at || null,
        motor_lab: motorBuild?.built_at || null, motor_meet: motorMeetBuiltAt, racer_day: racerDay?.applied_at || null,
      }},
      accumulation,
      prerequisites,
      categories,
      findings: reportFindings,
      summary_lines: summaryLines,
      missing: [...missing, ...reasons.map((reason) => `PREREQ: ${reason}`)],
      sources,
      change_reason: changeReason || latest?.change_reason || null,
      history: [...(Array.isArray(latest?.history) ? latest.history : []),
        {at: new Date().toISOString(), revision, status, reason: changeReason || (latest?.status === 'PARTIAL' ? 'PARTIAL_RETRY' : 'INITIAL'), findings: reportFindings.length}],
      stats: {
        venue_rows: (venueRows || []).length, racer_rows: racerStatRows.length, motor_rows: motorRows.length,
        meet_rows: activeMeets.length, condition_rows: (conditionRows || []).length, races: (raceRows || []).length,
        findings: reportFindings.length, ledger_saved: ledgerSaved, elapsed_ms: Date.now() - started,
      },
    };

    // 部分版は同じ行を更新し、確定版は更新しない(訂正は別revisionで作成)。
    if (plan.action === 'UPDATE_PARTIAL' && latest?.id) {
      await sr.AiResearchReport.update(latest.id, doc);
    } else {
      await sr.AiResearchReport.create(doc);
      // 訂正版を保存したら、旧版は削除せず「誤り」として明示する。
      if (plan.action === 'CORRECT' && latest?.id) {
        await sr.AiResearchReport.update(latest.id, {
          correction_state: 'SUPERSEDED',
          invalid: true,
          invalid_reason: changeReason,
          superseded_by: reportKey,
          superseded_at: new Date().toISOString(),
        });
      }
    }

    return Response.json({
      ok: true, report_date: reportDate, report_key: reportKey, revision, status,
      findings: reportFindings.length, comparisons,
      categories: categories.map((block: any) => ({key: block.key, status: block.status, findings: block.findings})),
      accumulation: {races_unique_keys: accumulation.races_unique_keys, races_finished: accumulation.races_finished,
        expected_slots: accumulation.expected_slots, racer_history_unique_rows: accumulation.racer_history_unique_rows,
        racer_history_coverage_pct: accumulation.racer_history_coverage_pct,
        weather_unique_races: accumulation.weather_unique_races, motor_rows: accumulation.motor_rows},
      unavailable: Object.keys(unavailable),
      snapshots: Object.fromEntries(Object.entries(doc.snapshots).map(([key, value]: any) => [key, {
        max_measured_date: value.max_measured_date, as_of_ok: value.as_of_ok, content_hash: value.content_hash,
      }])),
      prerequisites, missing: doc.missing, elapsed_ms: doc.stats.elapsed_ms,
    });
  } catch (error: any) {
    const message = String(error?.message || error).slice(0, 200);
    console.error('[AI_RESEARCH_LAB_BUILD]', message);
    if (message === 'RATE_LIMITED') {
      return Response.json({ok: false, error: 'RATE_LIMITED', message: '読取上限に達したため中断しました。次回の実行で再試行します。'}, {status: 429});
    }
    return Response.json({ok: false, error: 'BUILD_FAILED', message}, {status: 503});
  } finally {
    if (lock) await releaseLock(client, lock).catch(() => {});
  }
}