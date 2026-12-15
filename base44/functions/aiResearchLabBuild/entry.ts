// AIデータ研究室の日次レポート生成。
//  - 前日(JST)の確定データと、参照表の「利用可能時点のスナップショット」だけを使う
//  - 全履歴の一括走査・閲覧時の再集計はしない(軽量フィールド投影+ページ上限+予算上限)
//  - 決定論的な集計とテンプレート文のみ。LLM・外部API・連携クレジットを使わない
//  - 日付+定義版で冪等。確定済みレポートは書き換えず、訂正は別revisionと変更理由で残す
//  - 予想・BUY判定・展示・環境学習・履歴・公開設定には一切書き込まない
import {createClientFromRequest} from 'npm:@base44/sdk@0.8.60';
import {readV8Rows, jstDate} from '../../shared/v8Repository.js';
import {shiftDate, RATE_HINT} from '../../shared/labWindow.ts';
import {acquireLock, releaseLock} from '../../shared/concurrencyLock.js';
import {
  AI_LAB_DEFINITION_VERSION, venueCourseFindings, environmentFindings, racerFindings,
  motorObservations, meetFindings, accumulationLines, reportStatus, advanceFinding,
  categoryBlocks, venueName,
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
  let lock: any = null;

  if (reportDate > today) return Response.json({ok: false, error: 'FUTURE_DATE'}, {status: 400});

  // 読み取り失敗は「未取得」として残し、429だけは停止して次回に回す。
  const softRead = async (label: string, run: () => Promise<any[]>) => {
    try { return await run(); } catch (error: any) {
      const message = String(error?.message || error);
      if (RATE_HINT.test(message)) throw new Error('RATE_LIMITED');
      missing.push(`${label}: 読み取れませんでした（未取得。0件ではありません）`);
      return null;
    }
  };

  try {
    // 冪等: 同じ日付+定義版の確定済みレポートがあれば作り直さない。
    const existing = await readV8Rows(sr.AiResearchReport,
      {report_date: reportDate, definition_version: AI_LAB_DEFINITION_VERSION},
      {budget: Math.min(budget, Date.now() + 8000), maxPages: 1, sort: '-revision',
        fields: ['report_key', 'report_date', 'revision', 'status', 'generated_at', 'history']}).catch(() => []);
    const latest: any = existing[0] || null;
    if (latest?.status === 'COMPLETE' && !force) {
      return Response.json({ok: true, skipped: 'ALREADY_GENERATED', report_key: latest.report_key, report_date: reportDate});
    }
    if (latest?.status === 'COMPLETE' && force && !changeReason) {
      return Response.json({ok: false, error: 'REASON_REQUIRED', message: '確定済みレポートの訂正には変更理由が必要です。'}, {status: 400});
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
        fields: ['last_date', 'first_date', 'status', 'built_at', 'processed_dates', 'motor_count', 'meet_count']})),
      softRead('RACER_DAY', () => readV8Rows(sr.RacerLabDay, {race_date: reportDate}, {budget: Math.min(budget, Date.now() + 6000), maxPages: 1,
        fields: ['race_date', 'status', 'race_count', 'history_rows', 'unique_rows', 'dedup_removed', 'racers', 'racer_count', 'weather_joined', 'weather_missing', 'applied_at', 'revision']})),
    ]);

    const raceRows = await softRead('RACE', () => readV8Rows(sr.Race, {race_date: reportDate},
      {budget: Math.min(budget, Date.now() + 12000), maxPages: 5, fields: ['race_key', 'venue_code', 'race_number', 'status']}));
    const weatherRows = await softRead('WEATHER', () => readV8Rows(sr.V7WeatherObservation, {race_date: reportDate, kind: 'RESULT_ACTUAL'},
      {budget: Math.min(budget, Date.now() + 10000), maxPages: 8, fields: ['race_key', 'quality']}));
    const meetRows = await softRead('MOTOR_MEET', () => readV8Rows(sr.MotorLabMeet, {},
      {budget: Math.min(budget, Date.now() + 10000), maxPages: 3, sort: '-meet_start',
        fields: ['meet_row_key', 'venue_code', 'venue_name', 'meet_key', 'meet_start', 'race_dates', 'period_key', 'identity_level', 'status', 'motor_count', 'slot_count', 'race_count', 'meet_avg_finish', 'built_at', 'revision']}));
    const conditionRows = await softRead('MEET_CONDITION', () => readV8Rows(sr.V9MeetCondition, {race_date: reportDate},
      {budget: Math.min(budget, Date.now() + 14000), maxPages: 6,
        fields: ['condition_key', 'registration_number', 'racer_name', 'venue_code', 'condition_score', 'confidence', 'status', 'races_observed', 'raw', 'adjusted', 'revision']}));

    // 対象日に開催された節だけを対象にする(開催をまたがない)。
    const activeMeets = (meetRows || []).filter((meet: any) => Array.isArray(meet.race_dates) && meet.race_dates.includes(reportDate)).slice(0, 6);
    const meetKeys = activeMeets.map((meet: any) => String(meet.meet_key)).filter(Boolean);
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
    const findings: any[] = [
      ...buildCategory('VENUE', () => venueCourseFindings(venueRows || [], venuePeriod)),
      ...buildCategory('ENVIRONMENT', () => environmentFindings(venueRows || [], venuePeriod)),
      ...buildCategory('RACER', () => racerFindings(racerStatRows, datePeriod)),
      ...buildCategory('MOTOR', () => motorObservations(activeMeets, motorRows, datePeriod)),
      ...buildCategory('MEET', () => meetFindings(conditionRows || [], datePeriod)),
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
      meet_condition_scope: conditionRows ? `V9MeetCondition(${reportDate})` : null,
      meet_condition_rows: conditionRows ? conditionRows.length : null,
      motor_scope: activeMeets.length ? `MotorLabStat(${activeMeets.length}開催)` : null,
      motor_rows: activeMeets.length ? motorRows.length : null,
      motor_meets: activeMeets.length,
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
    // 蓄積の穴は隠さない(レース数に対して選手履歴が少ない等)。
    accumulation.coverage_note = raceRows && racerDay && num(racerDay.unique_rows) != null && raceKeys.size
      ? (Number(racerDay.unique_rows) < raceKeys.size * 2
        ? `前日の選手履歴(${racerDay.unique_rows}行)がレース数(${raceKeys.size}R)に対して少ないため、選手別の比較は母数不足です。`
        : null)
      : null;
    if (accumulation.coverage_note) missing.push(`RACER: ${accumulation.coverage_note}`);
    accumulation.lines = accumulationLines(accumulation);

    const prerequisites: any = {
      racer_lab: {ready: !!racerBuild && String(racerBuild.last_date || '') >= reportDate, last_date: racerBuild?.last_date || null, built_at: racerBuild?.built_at || null, status: racerBuild?.status || null},
      motor_lab: {
        // 開催×モーターの実測が対象日に存在することを前提とする(日次カーソルの有無では判定しない)。
        ready: activeMeets.length > 0 && motorRows.length > 0,
        last_date: motorBuild?.last_date || null, built_at: motorBuild?.built_at || null, status: motorBuild?.status || null,
        meets: activeMeets.length, motors: motorRows.length,
      },
      venue_lab: {ready: (venueRows || []).some((row: any) => row?.data_status === 'READY'), built_at: venueBuiltAt, rows: (venueRows || []).length},
      racer_day: {ready: racerDay?.status === 'APPLIED', status: racerDay?.status || null, applied_at: racerDay?.applied_at || null},
    };
    const gate = reportStatus(prerequisites);
    const reasons = [...gate.reasons];
    if (!prerequisites.racer_day.ready) reasons.push(`前日(${reportDate})の選手研究室の日別集計が未完了です（${racerDay?.status || '未作成'}）`);
    const status = reasons.length ? 'PARTIAL' : 'COMPLETE';

    // レポートキー: 初版は日付+定義版。訂正は別revisionとして新規保存する。
    const baseKey = `${reportDate}|${AI_LAB_DEFINITION_VERSION}`;
    const revision = latest ? (latest.status === 'PARTIAL' ? Number(latest.revision) || 1 : (Number(latest.revision) || 1) + 1) : 1;
    const reportKey = revision > 1 ? `${baseKey}|r${revision}` : baseKey;

    // 発見台帳: 安定IDで初出日・最終確認日・状態推移を進める(過去レポートは触らない)。
    const previousRows: any[] = [];
    for (let i = 0; i < findings.length; i += 100) {
      const chunk = findings.slice(i, i + 100).map((finding) => finding.finding_key);
      const rows = await softRead('FINDINGS', () => readV8Rows(sr.AiResearchFinding, {finding_key: {$in: chunk}},
        {budget: Math.min(budget, Date.now() + 10000), maxPages: 2,
          fields: ['id', 'finding_key', 'first_seen_date', 'last_confirmed_date', 'status', 'occurrences', 'transitions', 'metric']}));
      if (rows) previousRows.push(...rows);
    }
    const previousByKey = new Map(previousRows.map((row: any) => [String(row.finding_key), row]));
    const ledgerUpdates: any[] = [];
    const ledgerCreates: any[] = [];
    const reportFindings = findings.map((finding) => {
      const previous: any = previousByKey.get(finding.finding_key) || null;
      const advanced = advanceFinding(previous, finding, reportDate, reportKey);
      if (previous?.id) ledgerUpdates.push({id: previous.id, ...advanced});
      else ledgerCreates.push(advanced);
      return {
        ...finding,
        status: advanced.status,
        first_seen_date: advanced.first_seen_date,
        last_confirmed_date: advanced.last_confirmed_date,
        occurrences: advanced.occurrences,
        transitions: advanced.transitions.slice(-6),
      };
    });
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

    const categories = categoryBlocks({findings: reportFindings, accumulation, missing});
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
      change_reason: changeReason,
      history: [...(Array.isArray(latest?.history) ? latest.history : []),
        {at: new Date().toISOString(), revision, status, reason: changeReason || (latest?.status === 'PARTIAL' ? 'PARTIAL_RETRY' : 'INITIAL'), findings: reportFindings.length}],
      stats: {
        venue_rows: (venueRows || []).length, racer_rows: racerStatRows.length, motor_rows: motorRows.length,
        meet_rows: activeMeets.length, condition_rows: (conditionRows || []).length, races: (raceRows || []).length,
        findings: reportFindings.length, ledger_saved: ledgerSaved, elapsed_ms: Date.now() - started,
      },
    };

    // 部分版は同じ行を更新し、確定版は更新しない(訂正は別revisionで作成)。
    if (latest?.status === 'PARTIAL' && latest?.report_key === reportKey) {
      await sr.AiResearchReport.update(latest.id, doc);
    } else {
      await sr.AiResearchReport.create(doc);
    }

    return Response.json({
      ok: true, report_date: reportDate, report_key: reportKey, revision, status,
      findings: reportFindings.length, comparisons,
      categories: categories.map((block: any) => ({key: block.key, status: block.status, findings: block.findings})),
      accumulation: {races_unique_keys: accumulation.races_unique_keys, racer_history_unique_rows: accumulation.racer_history_unique_rows,
        weather_unique_races: accumulation.weather_unique_races, motor_rows: accumulation.motor_rows},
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