// 第5タブ「展開データ」の結線: 既存4タブの維持、共有の事前/展示後、戻り導線、
// 追加取得をしないこと、予想・買い目・展示再取得に触れないことを確認する。
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const simulation = read('src/components/race/RaceFlowSimulation.jsx');
const panel = read('src/components/race/RaceMethodPanel.jsx');
const journey = read('src/components/liveV8/V8RaceJourney.jsx');
const dashboard = read('base44/functions/v8ReadDashboard/entry.ts');
const methodLib = read('src/lib/raceMethodStats.js');
const serverLib = read('base44/shared/v8ActualCourseMethod.js');

test('既存4タブを残したまま第5タブを追加する', () => {
  for (const label of ['出走表', 'スタート', '1マーク', '予想順位', '展開データ']) {
    assert.match(simulation, new RegExp(`'${label}'`), `${label}タブ`);
  }
  assert.match(simulation, /grid-cols-5/, '5列に並べる');
  assert.doesNotMatch(simulation, /grid-cols-4/, '旧4列の指定は残さない');
  assert.match(simulation, /import RaceMethodPanel from '@\/components\/race\/RaceMethodPanel'/);
});

test('第5タブは表示中の予想(事前/展示後)を共有し、同じ読取結果だけを使う', () => {
  assert.match(simulation, /\{tab===4&&<RaceMethodPanel race=\{race\} entries=\{entries\} forecast=\{f\} blocks=\{snapshots\?\.methods\|\|\[\]\} labBlocks=\{snapshots\?\.labMethods\|\|\[\]\} labStatus=\{snapshots\?\.labStatus\|\|null\}\/>\}/);
  assert.match(simulation, /const f=\(pre\?snapshots\?\.baseline:snapshots\?\.final\)\|\|snapshots\?\.baseline;/, '事前/展示後の切替を共有');
  assert.match(journey, /methods:methodBlocks\|\|\[\]/);
  assert.match(journey, /const methodBlocks=data\?\.actual_course_methods;/);
});

test('選手研究室へは登録番号を照合した行だけリンクし、第5タブへ戻す', () => {
  assert.match(panel, /export const METHOD_TAB_INDEX = 4;/);
  assert.match(panel, /racerLabLink\(id\.registration, \{race, tab: METHOD_TAB_INDEX, location\}\)/);
  assert.match(panel, /resolveRacerIdentity\(\{entry, snapshot: boat \? \{registration_number: boat\.registration_number\} : null\}\)/);
  assert.match(simulation, /Number\.isInteger\(t\)&&t>=0&&t<=4\?t:0/, '第5タブから戻れる');
  assert.match(panel, /min-h-11/, 'タップ領域を確保する');
});

test('表示用の率は母数から計算し、0%と未取得を区別する', () => {
  assert.match(methodLib, /denom > 0\s*\n?\s*\? Math\.round/, '母数があるときだけ率を出す');
  assert.match(methodLib, /return Number\.isFinite\(rate\) \? `\$\{rate\.toFixed\(1\)\}%` : '—';/);
  assert.match(methodLib, /course === 1 \? boat\.losses : boat\.wins/, '1コースは敗因、2〜6コースは自分の決まり手');
  assert.match(methodLib, /course === 2\s*\n?\s*\? \{hits: escapeHits/, '逃がしは2コースのみ');
  assert.match(methodLib, /SMALL_SAMPLE_RUNS = 20/);
  assert.match(serverLib, /block\.method_known_races/, '決まり手の分母は確認済み有効出走数');
  assert.match(serverLib, /record\.winner_course === 1\s*\n?\s*&& record\.race_winning_method === ESCAPE_METHOD/, '逃がしは実1コースの逃げ勝利');
});

test('新しい外部取得・全履歴走査・個別APIを追加しない', () => {
  for (const [name, source] of [['panel', panel], ['lib', methodLib]]) {
    assert.doesNotMatch(source, /base44|entities\.|functions\.invoke|fetch\(|useEffect/, `${name}は取得しない`);
  }
  const block = dashboard.slice(dashboard.indexOf('展開データ(表示専用)'), dashboard.indexOf("phase='BUILD_RESPONSE'"));
  assert.match(block, /buildActualCourseMethodStats\(body\)/);
  // 追加の読み取りは研究室実測の1回だけ(対象6人の登録番号で絞る)。全履歴走査・外部取得はしない。
  assert.equal((block.match(/readV8Rows\(/g) || []).length, 1, 'DB読み取りは1回だけ');
  assert.match(block, /readV8Rows\(sr\.RacerLabStat,\{registration_number:\{\$in:registrations\}\}/);
  assert.doesNotMatch(block, /V8PatternEvidence|RacerRaceHistory|RaceResult|fetch\(|functions\.invoke/, '全履歴走査・外部取得をしない');
  assert.match(dashboard, /actual_course_methods:actualCourseMethods/);
  assert.match(dashboard, /lab_actual_course_methods:labCourseMethods/);
  assert.match(dashboard, /lab_method_status:labMethodStatus/);
  assert.match(journey, /labMethods:labMethodBlocks\|\|\[\]/, '研究室実測も同じ読取結果から渡す');
});

test('予想モデル・買い目・展示再取得・公開設定を変更しない', () => {
  for (const path of ['base44/shared/v8ForecastEngine.js', 'base44/shared/v8FinalTickets.js', 'base44/shared/v9LiveForecast.js', 'base44/shared/v9BuyGate.js']) {
    assert.doesNotMatch(read(path), /v8ActualCourseMethod|raceMethodStats/, path);
  }
  assert.match(journey, /refetchRaceExhibition/, '展示再取得は残す');
  assert.match(journey, /refetch=\{\{available:admin/, '管理者の展示再取得ボタンは残す');
  assert.doesNotMatch(dashboard, /V8RaceForecast\.(create|update|delete)/, '保存予想を書き換えない');
});