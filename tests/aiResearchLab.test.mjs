// AIデータ研究室の研究ロジックのテスト。
// 少数母数・欠損・比較群の重複・時系列漏洩・訂正・再実行・部分レポート・参照元・負荷上限を確認する。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  MIN_FINDING_N, REFERENCE_N, MAX_PER_CATEGORY, AI_LAB_DEFINITION_VERSION,
  stableHash, findingKey, comparisonMetric, findingLevel, makeFinding,
  venueCourseFindings, environmentFindings, racerFindings, motorObservations, meetFindings,
  accumulationLines, reportStatus, nextFindingStatus, advanceFinding, categoryBlocks,
  evidenceKeyOf, asOfGate, revisionPlan,
} from '../base44/shared/aiResearchLab.js';

const courseRow = (course, runs, first) => ({course, runs, first, second: 0, third: 0});
const venueStat = (code, course, extra = {}) => ({
  venue_code: code, venue_name: `会場${code}`, data_status: 'READY',
  samples: {races: 100, first_date: '2026-12-01', last_date: '2026-12-14'},
  course, ...extra,
});
const period = {from: '2026-12-14', to: '2026-12-14', kind: 'DATE'};

test('stableHash は同じ入力から同じ短いIDを作る', () => {
  assert.equal(stableHash('VENUE|01|COURSE|COURSE:1|OTHER'), stableHash('VENUE|01|COURSE|COURSE:1|OTHER'));
  assert.notEqual(stableHash('a'), stableHash('b'));
  assert.equal(stableHash('a').length, 8);
});

test('comparisonMetric は割合の差と95%区間を返し、母数が無ければnull', () => {
  const metric = comparisonMetric({hits: 60, n: 100}, {hits: 40, n: 100});
  assert.equal(metric.diff_pt, 20);
  assert.ok(metric.ci_low_pt > 0 && metric.ci_high_pt > 20);
  assert.equal(metric.significant, true);
  assert.equal(metric.condition_rate, 60);
  assert.equal(metric.baseline_rate, 40);
  assert.equal(comparisonMetric({hits: 1, n: 0}, {hits: 1, n: 10}), null);
  assert.equal(comparisonMetric({hits: 1, n: 10}, {hits: null, n: null}), null);
});

test('割合だけ分かる場合も区間を出し、母数0は扱わない', () => {
  const metric = comparisonMetric({rate: 60, n: 100}, {rate: 40, n: 100});
  assert.equal(metric.diff_pt, 20);
  assert.equal(metric.condition_hits, null);
  assert.equal(comparisonMetric({rate: 60, n: 0}, {rate: 40, n: 100}), null);
});

test('findingLevel は双方10件未満を除外し、30件未満を参考値にする', () => {
  assert.equal(findingLevel(MIN_FINDING_N - 1, 100), null);
  assert.equal(findingLevel(100, MIN_FINDING_N - 1), null);
  assert.equal(findingLevel(MIN_FINDING_N, 100), 'REFERENCE');
  assert.equal(findingLevel(REFERENCE_N, REFERENCE_N), 'OK');
  assert.equal(findingLevel(29, 1000), 'REFERENCE');
});

test('場のコース比較は同じコースの他場を比較群にし、条件群を含めない', () => {
  const rows = [venueStat('01', [courseRow(1, 100, 60)]), venueStat('02', [courseRow(1, 100, 40)])];
  const findings = venueCourseFindings(rows, period);
  const target = findings.find((finding) => finding.scope.venue_code === '01');
  assert.ok(target);
  assert.equal(target.metric.condition_n, 100);
  assert.equal(target.metric.condition_hits, 60);
  // 比較群 = 全体(200走/100勝) - 自場(100走/60勝) = 100走/40勝。自場は入らない。
  assert.equal(target.metric.baseline_n, 100);
  assert.equal(target.metric.baseline_hits, 40);
  assert.equal(target.metric.diff_pt, 20);
  assert.deepEqual(target.comparison.exclude, ['01']);
  assert.equal(target.level, 'OK');
});

test('場のコース比較は片側が10件未満なら発見にしない', () => {
  const rows = [venueStat('01', [courseRow(1, 5, 3)]), venueStat('02', [courseRow(1, 100, 40)])];
  assert.equal(venueCourseFindings(rows, period).length, 0);
});

test('気象条件の比較群は同じ場のその他の条件で、重複しない', () => {
  const rows = [venueStat('01', [courseRow(1, 200, 100)], {
    weather: {
      status: 'READY', baseline: {sample_size: 200, head1_rate: 50},
      groups: [{key: 'WIND|OFFICIAL_ICON:1', label: '公式風向1', sample_size: 100, head1_rate: 60}],
    },
  })];
  const findings = environmentFindings(rows, period);
  assert.equal(findings.length, 1);
  const metric = findings[0].metric;
  assert.equal(metric.condition_n, 100);
  assert.equal(metric.baseline_n, 100);
  // 比較群 = 全体(200×50% = 100勝) - 条件(100×60% = 60勝) = 100走/40勝
  assert.equal(metric.baseline_rate, 40);
  assert.equal(metric.diff_pt, 20);
  assert.ok(findings[0].caveats.some((text) => text.includes('変換は行いません')));
});

test('気象条件はその他の母数が10件未満なら発見にしない', () => {
  const rows = [venueStat('01', [courseRow(1, 200, 100)], {
    weather: {status: 'READY', baseline: {sample_size: 105, head1_rate: 50}, groups: [{key: 'K', label: '強風', sample_size: 100, head1_rate: 60}]},
  })];
  assert.equal(environmentFindings(rows, period).length, 0);
});

test('選手の比較は同じ選手の条件外を比較群にし、最も強い観点を選ぶ', () => {
  const rows = [{
    registration_number: '4321', racer_name: 'テスト選手',
    period_from: '2026-01-01', period_to: '2026-12-14',
    counters: {
      runs: 100, wins: 30,
      venue: {'01': {runs: 40, wins: 20}},
      course: {'1': {runs: 50, wins: 25}},
    },
  }];
  const findings = racerFindings(rows, period);
  assert.equal(findings.length, 1);
  const finding = findings[0];
  assert.equal(finding.dimension, 'COURSE');
  assert.equal(finding.metric.condition_n, 50);
  assert.equal(finding.metric.baseline_n, 50);
  assert.equal(finding.metric.condition_hits, 25);
  assert.equal(finding.metric.baseline_hits, 5);
  assert.equal(finding.scope.registration_number, '4321');
});

test('選手の比較は母数が少ない選手を出さない', () => {
  const rows = [{registration_number: '4322', racer_name: 'B', counters: {runs: 9, wins: 3, course: {'1': {runs: 9, wins: 3}}}}];
  assert.equal(racerFindings(rows, period).length, 0);
});

test('モーターは少数走でも観測事実として残し、区間推定はしない', () => {
  const meets = [{
    meet_key: '01|2026-12-14|abc', venue_code: '01', meet_start: '2026-12-14',
    meet_avg_finish: 3.5, identity_level: 'PROVISIONAL_MEET', period_key: 'UNCONFIRMED',
  }];
  const motors = [
    {meet_key: '01|2026-12-14|abc', motor_number: 5, stats: {runs: 6, avg_finish: 2}, relative: {meet_avg_finish: 3.5, diff: -1.5}},
    {meet_key: '01|2026-12-14|abc', motor_number: 6, stats: {runs: 2, avg_finish: 1}, relative: {meet_avg_finish: 3.5, diff: -2.5}},
  ];
  const findings = motorObservations(meets, motors, period);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, 'OBSERVATION');
  assert.equal(findings[0].scope.motor_number, 5);
  assert.equal(findings[0].metric.ci_low_pt, null);
  assert.ok(findings[0].caveats.some((text) => text.includes('分離できません')));
  assert.ok(findings[0].caveats.some((text) => text.includes('同一開催内')));
});

test('節間は評価60以上と60未満を独立に比較し、観測事実も残す', () => {
  const rows = [];
  for (let i = 0; i < 3; i += 1) {
    rows.push({registration_number: `100${i}`, racer_name: `高${i}`, venue_code: '01', condition_score: 70, races_observed: 20, raw: {wins: 10, finish_delta: -0.4}});
    rows.push({registration_number: `200${i}`, racer_name: `低${i}`, venue_code: '01', condition_score: 40, races_observed: 20, raw: {wins: 2, finish_delta: 0.6}});
  }
  rows.push({registration_number: '3001', racer_name: '実走', venue_code: '02', condition_score: 55, races_observed: 5, raw: {wins: 1, finish_delta: -1.2, avg_finish: 2.4}});
  const findings = meetFindings(rows, period);
  const comparison = findings.find((finding) => finding.kind === 'COMPARISON');
  assert.ok(comparison);
  assert.equal(comparison.metric.condition_n, 60);
  // 比較群は評価60未満のすべて: 20走×3名(6勝) + 評価55の5走1勝 = 65走/7勝。
  assert.equal(comparison.metric.baseline_n, 65);
  assert.equal(comparison.metric.condition_hits, 30);
  assert.equal(comparison.metric.baseline_hits, 7);
  // 節間評価は同じ実走から作るため、同時点の比較は循環的な記述統計であることを明示する。
  assert.ok(comparison.caveats.some((text) => text.includes('循環的')));
  assert.ok(comparison.caveats.some((text) => text.includes('予測能力の証拠ではありません')));
  const observation = findings.find((finding) => finding.kind === 'OBSERVATION');
  assert.ok(observation);
  assert.equal(observation.scope.registration_number, '3001');
  assert.ok(observation.caveats.some((text) => text.includes('気象補正は未実施')));
});

test('発見IDは日付を含めず、比較条件が変われば別IDになる', () => {
  const base = {
    category: 'VENUE', scope_key: 'VENUE:01', dimension: 'COURSE',
    condition_key: 'COURSE:1', comparison_key: 'OTHER_VENUES:COURSE:1',
  };
  assert.equal(findingKey(base), findingKey({...base}));
  assert.notEqual(findingKey(base), findingKey({...base, comparison_key: 'SAME_VENUE_OTHER_CONDITIONS'}));
  assert.notEqual(findingKey(base), findingKey({...base, condition_key: 'COURSE:2'}));
});

test('時系列の漏洩を避ける: 同じ条件の発見は日付が変わっても同じIDで推移する', () => {
  const rows = [venueStat('01', [courseRow(1, 100, 60)]), venueStat('02', [courseRow(1, 100, 40)])];
  // 2日目は根拠(数値)が進んだ状態。IDは日付を含まないので同じIDのまま推移する。
  const rows2 = [venueStat('01', [courseRow(1, 100, 62)]), venueStat('02', [courseRow(1, 100, 40)])];
  const day1 = venueCourseFindings(rows, {from: '2026-12-13', to: '2026-12-13', kind: 'DATE'});
  const day2 = venueCourseFindings(rows2, {from: '2026-12-14', to: '2026-12-14', kind: 'DATE'});
  const key = day1.find((finding) => finding.scope.venue_code === '01').finding_key;
  assert.equal(day2.find((finding) => finding.scope.venue_code === '01').finding_key, key);
  const first = advanceFinding(null, day1.find((finding) => finding.scope.venue_code === '01'), '2026-12-13', '2026-12-13|AI_LAB_1');
  assert.equal(first.status, 'NEW');
  assert.equal(first.first_seen_date, '2026-12-13');
  const second = advanceFinding(first, day2.find((finding) => finding.scope.venue_code === '01'), '2026-12-14', '2026-12-14|AI_LAB_1');
  assert.equal(second.first_seen_date, '2026-12-13');
  assert.equal(second.last_confirmed_date, '2026-12-14');
  assert.equal(second.occurrences, 2);
  assert.equal(second.status, 'SUPPORTED');
  assert.equal(second.transitions.length, 2);
});

test('再実行しても同じ根拠なら新規支持・確認回数を増やさない', () => {
  const rows = [venueStat('01', [courseRow(1, 100, 60)]), venueStat('02', [courseRow(1, 100, 40)])];
  const finding = venueCourseFindings(rows, period).find((item) => item.scope.venue_code === '01');
  let row = advanceFinding(null, finding, '2026-12-14', '2026-12-14|AI_LAB_1');
  assert.equal(row.occurrences, 1);
  row = advanceFinding(row, finding, '2026-12-14', '2026-12-14|AI_LAB_1');
  assert.equal(row.first_seen_date, '2026-12-14');
  assert.equal(row.last_confirmed_date, '2026-12-14');
  assert.equal(row.occurrences, 1);
  assert.equal(row.evidence_repeats, 1);
  assert.equal(row.transitions.length, 2);
  assert.equal(row.transitions[1].same_evidence, true);
});

test('同じスナップショットを別の日付のレポートで使い回しても確認回数を増やさない', () => {
  // 24場研究室のスナップショット期間(to=2026-12-14)が同じなら、レポート日が違っても同じ根拠。
  const rows = [venueStat('01', [courseRow(1, 100, 60)]), venueStat('02', [courseRow(1, 100, 40)])];
  const snapshot = {from: '2026-12-01', to: '2026-12-14', kind: 'SNAPSHOT'};
  const finding = venueCourseFindings(rows, snapshot).find((item) => item.scope.venue_code === '01');
  let row = advanceFinding(null, finding, '2026-12-14', '2026-12-14|AI_LAB_1');
  row = advanceFinding(row, finding, '2026-12-15', '2026-12-15|AI_LAB_1');
  assert.equal(row.occurrences, 1);
  assert.equal(row.evidence_repeats, 1);
  assert.equal(row.last_confirmed_date, '2026-12-14');
  assert.equal(row.status, 'NEW');
});

test('訂正・弱まり・未確認の状態を区別する', () => {
  const previous = {metric: {diff_pt: 12}};
  assert.equal(nextFindingStatus(previous, {diff_pt: 11, significant: true}), 'SUPPORTED');
  assert.equal(nextFindingStatus(previous, {diff_pt: -11, significant: true}), 'WEAKENED');
  assert.equal(nextFindingStatus(previous, {diff_pt: 2, significant: false}), 'WEAKENED');
  assert.equal(nextFindingStatus(previous, null), 'UNCONFIRMED');
  assert.equal(nextFindingStatus(null, {diff_pt: 1}), 'NEW');
});

test('前提が未完了なら部分レポートとして理由を返す', () => {
  const partial = reportStatus({
    racer_lab: {ready: false, last_date: '2026-12-10'},
    motor_lab: {ready: true},
    venue_lab: {ready: true},
  });
  assert.equal(partial.status, 'PARTIAL');
  assert.equal(partial.reasons.length, 1);
  assert.ok(partial.reasons[0].includes('2026-12-10'));
  assert.equal(reportStatus({racer_lab: {ready: true}, motor_lab: {ready: true}, venue_lab: {ready: true}}).status, 'COMPLETE');
});

test('蓄積件数は未取得を0ではなく未取得として扱う', () => {
  const lines = accumulationLines({races_unique_keys: 0, racer_history_unique_rows: null, weather_unique_races: 12});
  const races = lines.find((line) => line.label === '確定レース');
  const racer = lines.find((line) => line.label === '選手履歴(ユニーク)');
  assert.equal(races.value, 0);
  assert.ok(races.text.includes('0R'));
  assert.equal(racer.value, null);
  assert.ok(racer.text.includes('未取得'));
});

test('カテゴリは母数不足と未取得を区別して示す', () => {
  const blocks = categoryBlocks({findings: [], accumulation: {races_unique_keys: null}, missing: ['RACER: 履歴が少ない']});
  const racer = blocks.find((block) => block.key === 'RACER');
  const accumulation = blocks.find((block) => block.key === 'ACCUMULATION');
  assert.equal(racer.status, 'INSUFFICIENT');
  assert.ok(racer.note.includes('10件以上'));
  assert.equal(accumulation.status, 'NO_DATA');
});

test('出力件数に上限があり、閲覧時の負荷を抑える', () => {
  const rows = [];
  for (let i = 1; i <= 30; i += 1) rows.push(venueStat(String(i).padStart(2, '0'), [courseRow(1, 100, 60 - (i % 20))]));
  const findings = venueCourseFindings(rows, period);
  assert.ok(findings.length <= MAX_PER_CATEGORY);
  assert.equal(new Set(findings.map((finding) => finding.finding_key)).size, findings.length);
});

test('発見は比較条件と参照元の情報を保持する', () => {
  const rows = [venueStat('01', [courseRow(1, 100, 60)]), venueStat('02', [courseRow(1, 100, 40)])];
  const finding = venueCourseFindings(rows, period).find((item) => item.scope.venue_code === '01');
  assert.equal(finding.definition.definition_version, AI_LAB_DEFINITION_VERSION);
  assert.equal(finding.definition.comparison_key, 'OTHER_VENUES:COURSE:1');
  assert.equal(finding.scope.venue_code, '01');
  assert.equal(finding.period.from, '2026-12-14');
  assert.ok(finding.statement.includes('95%区間'));
});

test('根拠キーは数値と期間が同じなら一致し、数値が変われば別になる', () => {
  const rows = [venueStat('01', [courseRow(1, 100, 60)]), venueStat('02', [courseRow(1, 100, 40)])];
  const base = venueCourseFindings(rows, period).find((item) => item.scope.venue_code === '01');
  const same = venueCourseFindings(rows, period).find((item) => item.scope.venue_code === '01');
  assert.equal(evidenceKeyOf(base), evidenceKeyOf(same));
  const changed = venueCourseFindings([venueStat('01', [courseRow(1, 100, 61)]), venueStat('02', [courseRow(1, 100, 40)])], period)
    .find((item) => item.scope.venue_code === '01');
  assert.notEqual(evidenceKeyOf(base), evidenceKeyOf(changed));
});

test('前提の前回更新が未完了なら完全版にしない', () => {
  const partial = reportStatus({racer_lab: {ready: true, status: 'partial'}, motor_lab: {ready: true}, venue_lab: {ready: true}});
  assert.equal(partial.status, 'PARTIAL');
  assert.ok(partial.reasons.some((text) => text.includes('partial')));
  const running = reportStatus({racer_lab: {ready: true, status: 'running'}, motor_lab: {ready: true}, venue_lab: {ready: true}});
  assert.equal(running.status, 'PARTIAL');
});

test('対象日より後の実測を含むスナップショットは使わない', () => {
  assert.equal(asOfGate({maxMeasuredDate: '2026-12-14', reportDate: '2026-12-14'}).ok, true);
  const leak = asOfGate({maxMeasuredDate: '2026-12-14', reportDate: '2026-12-13'});
  assert.equal(leak.ok, false);
  assert.ok(leak.reason.includes('2026-12-14'));
  assert.equal(asOfGate({maxMeasuredDate: null, reportDate: '2026-12-13'}).ok, false);
});

test('確定版の訂正は別revisionにし、旧版を誤りとして残す', () => {
  const latest = {report_key: '2026-12-14|AI_LAB_1', report_date: '2026-12-14', revision: 1, status: 'COMPLETE'};
  assert.equal(revisionPlan(latest, {reportDate: '2026-12-14'}).action, 'SKIP');
  assert.equal(revisionPlan(latest, {reportDate: '2026-12-14', force: true}).action, 'REASON_REQUIRED');
  const plan = revisionPlan(latest, {reportDate: '2026-12-14', force: true, reason: '参照元の取り違え'});
  assert.equal(plan.action, 'CORRECT');
  assert.equal(plan.revision, 2);
  assert.equal(plan.report_key, '2026-12-14|AI_LAB_1|r2');
  assert.equal(plan.corrects, '2026-12-14|AI_LAB_1');
  // 部分版は同じ行を更新する(新しいrevisionを作らない)。
  const partial = revisionPlan({report_key: '2026-12-14|AI_LAB_1', report_date: '2026-12-14', revision: 1, status: 'PARTIAL'}, {reportDate: '2026-12-14'});
  assert.equal(partial.action, 'UPDATE_PARTIAL');
  assert.equal(partial.revision, 1);
});

test('訂正は台帳に訂正根拠を残す', () => {
  const rows = [venueStat('01', [courseRow(1, 100, 60)]), venueStat('02', [courseRow(1, 100, 40)])];
  const finding = venueCourseFindings(rows, period).find((item) => item.scope.venue_code === '01');
  const row = advanceFinding(null, finding, '2026-12-14', '2026-12-14|AI_LAB_1|r2',
    {correction: {reason: '参照元の取り違え', byReportKey: '2026-12-14|AI_LAB_1|r2', sourceReportKey: '2026-12-14|AI_LAB_1'}});
  assert.equal(row.correction_reason, '参照元の取り違え');
  assert.equal(row.corrections.length, 1);
  assert.equal(row.corrections[0].source_report_key, '2026-12-14|AI_LAB_1');
});

test('対象日時点のスナップショットが無いカテゴリは未取得として示す', () => {
  const blocks = categoryBlocks({findings: [], accumulation: {races_unique_keys: 10},
    unavailable: {VENUE: '参照元が対象日より後の実測（2026-12-14）を含みます'}});
  const venue = blocks.find((block) => block.key === 'VENUE');
  assert.equal(venue.status, 'UNAVAILABLE');
  assert.ok(venue.note.includes('2026-12-14'));
});

test('蓄積件数は確定レース数と期待出走艇数・実績を区別する', () => {
  const lines = accumulationLines({
    races_unique_keys: 168, races_finished: 168, expected_slots: 1008,
    racer_history_unique_rows: 12, racer_history_missing_slots: 996, racer_history_coverage_pct: 1.2,
  });
  assert.equal(lines.find((line) => line.label === '期待出走艇数').value, 1008);
  assert.equal(lines.find((line) => line.label === '選手履歴(未取得艇)').value, 996);
  assert.ok(lines.find((line) => line.label === '選手履歴カバー率').text.includes('1.2%'));
});

test('研究ロジックはLLM・外部API・予想ストアに触れない', () => {
  const source = readFileSync(new URL('../base44/shared/aiResearchLab.js', import.meta.url), 'utf8');
  for (const forbidden of ['fetch(', 'InvokeLLM', 'http://', 'https://', 'V8RaceForecast', 'PredictionV7', 'aiGateway']) {
    assert.equal(source.includes(forbidden), false, `${forbidden} を含まない`);
  }
});
test('対象日の書込確認済み台帳が揃えば別日の未完了で止めない', () => {
  assert.equal(reportStatus({racer_lab:{ready:true,status:'partial',day_confirmed:true},motor_lab:{ready:true,status:'partial',day_confirmed:true},venue_lab:{ready:true}}).status,'COMPLETE');
  assert.equal(reportStatus({racer_lab:{ready:false,status:'partial',day_confirmed:false},motor_lab:{ready:true,status:'partial',day_confirmed:true},venue_lab:{ready:true}}).status,'PARTIAL');
});
