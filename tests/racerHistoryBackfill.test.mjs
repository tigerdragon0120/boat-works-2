// 選手履歴の自動補完ロジックのテスト。
// 照合の厳格さ(不一致・重複・欠場・空結果)、冪等、部分失敗、並行収集、締切前除外、
// 登録番号の誤り、欠損値の扱い、既存行の訂正隔離を確認する。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  BACKFILL_REVISION, MAX_ROWS_PER_RUN, normalizeRacerName, samePersonName, naturalKeyOf, auditKeyOf,
  resultSignature, raceEligibility, planRace, takeWrites, summarizeDay, verifyPlans, hash32, canSkipHistoryDay, missingResultTargets,
} from '../base44/shared/racerHistoryBackfill.js';

const NOW = Date.parse('2026-12-15T00:00:00Z');
const race = (over = {}) => ({
  id: 'race1', race_key: '2026-12-14_15_12', race_date: '2026-12-14', venue_code: '15', race_number: 12,
  status: 'finished', deadline: '2026-12-14T20:45:00+09:00', grade: '一般', series_day: 2, ...over,
});
const entry = (boat, reg, name, over = {}) => ({
  id: `e${boat}`, race_id: 'race1', boat_number: boat, registration_number: reg, racer_name: name,
  motor_number: 10 + boat, is_absent: false, ...over,
});
const boat = (n, finish, over = {}) => ({
  boat_number: n, finish_order: finish, racer_name: `選手${n}`, race_time: '1\'48"6', st: 0.1 + n / 100,
  course: n, winning_method: finish === 1 ? '逃げ' : null, result_status: null, ...over,
});
const result = (boats, over = {}) => ({ id: 'res1', race_id: 'race1', result_trifecta: '1-2-3', payout: 1200, boats, ...over });
const sixEntries = () => [1, 2, 3, 4, 5, 6].map((n) => entry(n, String(4000 + n), `選手${n}東京/東京`));
const sixBoats = () => [1, 2, 3, 4, 5, 6].map((n) => boat(n, n));
const historyRow = (boatNumber, reg, over = {}) => ({
  id: `h${boatNumber}`, registration_number: reg, race_date: '2026-12-14', venue_code: '15', race_number: 12,
  boat_number: boatNumber, course: boatNumber, finish_order: boatNumber, st: 0.1 + boatNumber / 100, ...over,
});

test('氏名の正規化は全角空白の除去と確実な支部トークンの除去だけを行う', () => {
  assert.equal(normalizeRacerName('平田忠則福岡/福岡').base, '平田忠則');
  assert.equal(normalizeRacerName('三好勇人香川/愛媛').base, '三好勇人');
  assert.equal(normalizeRacerName('選手　１').base, '選手1');
  assert.equal(normalizeRacerName('山田太郎').base, '山田太郎');
  // 名前そのものを削らない(残り2文字未満になる場合は支部として落とさない)
  assert.equal(normalizeRacerName('大阪').base, '大阪');
  assert.equal(normalizeRacerName('').base, '');
});

test('同一人物の判定は完全一致のみ(前方一致・部分一致は不可)', () => {
  assert.equal(samePersonName('平田忠則福岡/福岡', '平田忠則'), true);
  assert.equal(samePersonName('山田太郎東京/東京', '山田太'), false);
  assert.equal(samePersonName('山田太郎東京/東京', '山田太郎2'), false);
  assert.equal(samePersonName('', '山田太郎'), false);
});

test('自然キーは日付+場+R+艇番で場コードを0詰めする', () => {
  assert.equal(naturalKeyOf({ race_date: '2026-12-14', venue_code: '5', race_number: 12, boat_number: 3 }), '2026-12-14|05|12|3');
  assert.equal(auditKeyOf(race({ venue_code: '5' })), '2026-12-14|05|12');
});

test('6艇すべて照合が成立すれば6行を候補にし、原典の値を保持する', () => {
  const plan = planRace({ race: race(), entries: sixEntries(), results: [result(sixBoats())], history: [], nowMs: NOW });
  assert.equal(plan.status, 'READY');
  assert.equal(plan.counts.joinable, 6);
  assert.equal(plan.counts.missing, 6);
  assert.equal(plan.rows.length, 6);
  const first = plan.rows[0];
  assert.equal(first.registration_number, '4001');
  assert.equal(first.motor_number, 11);
  assert.equal(first.race_time, 108.6);
  assert.equal(first.course, 1);
  assert.equal(first.start_order, 1);
  assert.equal(first.grade, '一般');
  assert.equal(first.series_day, 2);
  assert.equal(first.winning_method, '逃げ');
});

test('既存行がある艇は追記せず、再実行は冪等(不足0)', () => {
  const history = sixEntries().map((row, index) => historyRow(index + 1, row.registration_number));
  const plan = planRace({ race: race(), entries: sixEntries(), results: [result(sixBoats())], history, nowMs: NOW });
  assert.equal(plan.status, 'COMPLETE');
  assert.equal(plan.counts.already, 6);
  assert.equal(plan.counts.missing, 0);
  assert.equal(plan.rows.length, 0);
});

test('氏名が一致しない艇は隔離し、書かない', () => {
  const boats = sixBoats();
  boats[2] = boat(3, 3, { racer_name: '別人物' });
  const plan = planRace({ race: race(), entries: sixEntries(), results: [result(boats)], history: [], nowMs: NOW });
  assert.equal(plan.rows.length, 5);
  const excluded = plan.exclusions.find((item) => item.boat === 3);
  assert.equal(excluded.reason, 'NAME_MISMATCH');
  assert.equal(plan.counts.excluded, 1);
});

test('結果側に登録番号がある場合は出走表との一致が必須', () => {
  const boats = sixBoats();
  boats[1] = boat(2, 2, { registration_number: '9999' });
  const plan = planRace({ race: race(), entries: sixEntries(), results: [result(boats)], history: [], nowMs: NOW });
  assert.equal(plan.rows.length, 5);
  assert.equal(plan.exclusions[0].reason, 'REGISTRATION_MISMATCH');
});

test('出走表の登録番号が4桁でなければ書かない', () => {
  const entries = sixEntries();
  entries[0] = entry(1, '123', '選手1東京/東京');
  const plan = planRace({ race: race(), entries, results: [result(sixBoats())], history: [], nowMs: NOW });
  assert.equal(plan.rows.length, 5);
  assert.equal(plan.exclusions[0].reason, 'ENTRY_REGISTRATION_INVALID');
});

test('欠場が確認できている艇は欠場行として残し、着順を埋めない', () => {
  const entries = sixEntries();
  entries[5] = entry(6, '4006', '選手6東京/東京', { is_absent: true });
  const boats = sixBoats().slice(0, 5);
  const plan = planRace({ race: race(), entries, results: [result(boats)], history: [], nowMs: NOW });
  const absentRow = plan.rows.find((row) => row.boat_number === 6);
  assert.ok(absentRow);
  assert.equal(absentRow.is_absent, true);
  assert.equal(absentRow.finish_order, null);
  assert.equal(absentRow.finish_status, 'ABSENT');
  assert.equal(plan.counts.absent, 1);
  assert.equal(plan.rows.length, 6);
});

test('結果の艇別データが空のレースは書かず、理由を残す', () => {
  const plan = planRace({ race: race(), entries: sixEntries(), results: [result([])], history: [], nowMs: NOW });
  assert.equal(plan.status, 'PARTIAL');
  assert.equal(plan.reason, 'RESULT_BOATS_EMPTY');
  assert.equal(plan.rows.length, 0);
  assert.equal(plan.exclusions.filter((item) => item.reason === 'RESULT_BOATS_EMPTY').length, 6);
});

test('内容が完全一致する重複結果は統合し、矛盾する重複は除外する', () => {
  const same = planRace({
    race: race(), entries: sixEntries(),
    results: [result(sixBoats(), { id: 'res1' }), result(sixBoats(), { id: 'res2' })],
    history: [], nowMs: NOW,
  });
  assert.equal(same.duplicates_merged, 1);
  assert.equal(same.rows.length, 6);
  assert.equal(resultSignature(result(sixBoats(), { id: 'a' })), resultSignature(result(sixBoats(), { id: 'b' })));

  const boats = sixBoats();
  boats[0] = boat(1, 3);
  const conflicting = planRace({
    race: race(), entries: sixEntries(),
    results: [result(sixBoats(), { id: 'res1' }), result(boats, { id: 'res2' })],
    history: [], nowMs: NOW,
  });
  assert.equal(conflicting.status, 'CONFLICT');
  assert.equal(conflicting.rows.length, 0);
  assert.equal(conflicting.exclusions[0].reason, 'DUPLICATE_RESULT_CONFLICT');
});

test('締切前・未確定のレースは書かない', () => {
  const pendingDeadline = raceEligibility(race({ deadline: '2026-12-20T20:45:00+09:00' }), NOW);
  assert.equal(pendingDeadline.ok, false);
  assert.equal(pendingDeadline.reason, 'DEADLINE_NOT_PASSED');
  const notFinished = planRace({
    race: race({ status: 'scheduled' }), entries: sixEntries(), results: [], history: [], nowMs: NOW,
  });
  assert.equal(notFinished.status, 'PENDING');
  assert.equal(notFinished.rows.length, 0);
  const noResult = planRace({ race: race(), entries: sixEntries(), results: [], history: [], nowMs: NOW });
  assert.equal(noResult.reason, 'RESULT_MISSING');
});

test('欠損を0で埋めない(ST0は実測として保持し、未取得はnull)', () => {
  const boats = sixBoats();
  boats[0] = boat(1, 1, { st: 0, race_time: '—', winning_method: null });
  const plan = planRace({ race: race(), entries: sixEntries(), results: [result(boats)], history: [], nowMs: NOW });
  const row = plan.rows.find((item) => item.boat_number === 1);
  assert.equal(row.st, 0);
  assert.equal(row.race_time, null);
  assert.equal(row.winning_method, null);
});

test('既存行と着順が食い違う場合は上書きせず要確認として記録する', () => {
  const history = sixEntries().map((row, index) => historyRow(index + 1, row.registration_number, { finish_order: index === 0 ? 5 : index + 1 }));
  const plan = planRace({ race: race(), entries: sixEntries(), results: [result(sixBoats())], history, nowMs: NOW });
  assert.equal(plan.counts.already, 6);
  assert.equal(plan.rows.length, 0);
  assert.equal(plan.mismatch.length, 1);
  assert.equal(plan.mismatch[0].boat, 1);
  assert.deepEqual(plan.mismatch[0].fields, ['finish_order']);
});

test('既存行の登録番号が食い違う場合は隔離する', () => {
  const history = [historyRow(1, '8888')];
  const plan = planRace({ race: race(), entries: sixEntries(), results: [result(sixBoats())], history, nowMs: NOW });
  assert.equal(plan.exclusions[0].reason, 'HISTORY_REGISTRATION_CONFLICT');
  assert.equal(plan.counts.already, 0);
  assert.equal(plan.rows.length, 5);
});

test('並行収集が先に書いた行は既存として扱い、二重追記しない', () => {
  // 収集側は着順と進入だけを持つ部分行を書く。補完側はそれを既存として尊重する。
  const history = sixEntries().map((row, index) => historyRow(index + 1, row.registration_number, { st: null, motor_number: null }));
  const plan = planRace({ race: race(), entries: sixEntries(), results: [result(sixBoats())], history, nowMs: NOW });
  assert.equal(plan.counts.missing, 0);
  assert.equal(plan.rows.length, 0);
  // ST欠損は「食い違い」ではなく未取得なので要確認にはしない
  assert.equal(plan.mismatch.length, 0);
});

test('実行上限を超える分は次回に回し、残数を返す', () => {
  const plans = [1, 2].map((index) => planRace({
    race: race({ id: `race${index}`, race_number: index }),
    entries: sixEntries().map((row) => ({ ...row, race_id: `race${index}` })),
    results: [result(sixBoats(), { race_id: `race${index}` })], history: [], nowMs: NOW,
  }));
  const { writes, remaining } = takeWrites(plans, 8);
  assert.equal(writes.length, 8);
  assert.equal(remaining, 4);
  const full = takeWrites(plans, MAX_ROWS_PER_RUN);
  assert.equal(full.writes.length, 12);
  assert.equal(full.remaining, 0);
});

test('再確認は期待キーの実在と重複行を数える', () => {
  const plan = planRace({ race: race(), entries: sixEntries(), results: [result(sixBoats())], history: [], nowMs: NOW });
  const after = sixEntries().map((row, index) => historyRow(index + 1, row.registration_number));
  const [verified] = verifyPlans([plan], after);
  assert.equal(verified.expected, 6);
  assert.equal(verified.found, 6);
  assert.equal(verified.missing_after, 0);
  assert.equal(verified.duplicate_rows, 0);
  const [partial] = verifyPlans([plan], after.slice(0, 4));
  assert.equal(partial.missing_after, 2);
});

test('日次サマリは期待艇数・実履歴・未補完・欠損項目を区別する', () => {
  const plans = [planRace({ race: race(), entries: sixEntries(), results: [result(sixBoats())], history: [], nowMs: NOW })];
  const historyRows = sixEntries().slice(0, 4).map((row, index) => historyRow(index + 1, row.registration_number, { race_time: null, motor_number: null }));
  const day = summarizeDay({
    date: '2026-12-14', plans, historyRows, entryRows: sixEntries().map((row) => ({ ...row, exhibition_time: null })),
    weatherRaceKeys: [], runId: 'run1', dryRun: true,
  });
  assert.equal(day.expected_slots, 6);
  assert.equal(day.result_boats, 6);
  assert.equal(day.history_unique, 4);
  assert.equal(day.missing_rows, 2);
  assert.equal(day.coverage_pct, 66.7);
  assert.equal(day.missing_items.race_time, 4);
  assert.equal(day.missing_items.motor, 4);
  assert.equal(day.missing_items.exhibition, 6);
  assert.equal(day.missing_items.weather, 1);
});

test('内容ハッシュは入力を変えると変わり、補完ロジックは外部I/Oを持たない', () => {
  const plan = planRace({ race: race(), entries: sixEntries(), results: [result(sixBoats())], history: [], nowMs: NOW });
  assert.equal(plan.source.content_hash.length, 8);
  assert.notEqual(hash32('a'), hash32('b'));
  assert.equal(BACKFILL_REVISION, 'HIST_BACKFILL_1');
  const source = readFileSync(new URL('../base44/shared/racerHistoryBackfill.js', import.meta.url), 'utf8');
  for (const forbidden of ['fetch(', 'base44', 'PredictionV7', 'V8RaceForecast', 'https://']) {
    assert.equal(source.includes(forbidden), false, `${forbidden} を含まない`);
  }
});
test('日別完了台帳が厳格に一致した自動処理だけ読取を省略する', () => {
  const date='2026-12-14',today='2026-12-15';
  const day={kind:'DAY',audit_key:date+'|DAY',race_date:date,revision:BACKFILL_REVISION,status:'COMPLETE',dry_run:false,
    missing_rows:0,races_pending:0,races_conflict:0,history_unique:6,expected_slots:6,races_total:1,races_complete:1};
  assert.equal(canSkipHistoryDay([day],[race()],date,today),true);
  for (const patch of [{missing_rows:null},{races_pending:1},{dry_run:true},{history_unique:5},{races_complete:0}]) {
    assert.equal(canSkipHistoryDay([{...day,...patch}],[race()],date,today),false);
  }
  assert.equal(canSkipHistoryDay([day,day],[race()],date,today),false);
  assert.equal(canSkipHistoryDay([day],[race({status:'scheduled'})],date,today),false);
});
test('未取得結果の対象は過去日・締切済み・結果無し・重複無しのレースに限定する', () => {
  const date='2026-12-14',today='2026-12-15';
  const target=race({status:'scheduled'});
  assert.deepEqual(missingResultTargets([target],[],date,today,NOW),[target]);
  assert.deepEqual(missingResultTargets([target],[result([])],date,today,NOW),[]);
  assert.deepEqual(missingResultTargets([target,target],[],date,today,NOW),[]);
  assert.deepEqual(missingResultTargets([race({schedule_status:'CANCELLED'})],[],date,today,NOW),[]);
  assert.deepEqual(missingResultTargets([target],[],date,date,NOW),[]);
});
