// レース画面の主表示(段階・判定・買い目・展開・出走表共有スナップショット)は、
// 同一レースの「V9の保存LIVE」だけから選ぶ。
// 旧V8の保存や締切後REPLAYで欠けた段階を埋めない。それらは研究記録として別枠に分離する。
import {isReplay} from './v8StudyView.js';
import {selectJourneyBaseline} from './v8RacerEvidenceView.js';

export const isV9Revision = row => String(row?.revision ?? '').startsWith('V9_');
// REPLAYは同じモデル版でもLIVE判定に混ぜない。
export const isV9LiveRow = row => isV9Revision(row) && !isReplay(row);

const chronology = row => Date.parse(row?.generated_at || row?.created_date || 0) || 0;
// V9 LIVEだけを対象にするため、同一段階では最後に保存された1件を採る。
const latestStage = (rows, stage) => [...rows.filter(row => row?.id && row.stage === stage)]
  .sort((a, b) => chronology(a) - chronology(b)).at(-1) || null;
// 展示後の予想は、展示が揃い買い目が保存された完全な記録だけを主表示に使う。
const completeFinal = row => row?.stage === 'FINAL' && row.exhibition_complete === true
  && Array.isArray(row.research_tickets) && row.research_tickets.length > 0;
const forRace = (rows, raceId) => (raceId ? rows.filter(row => row.race_id === raceId) : rows);

export function selectV9LiveJourney({forecasts = [], replayForecasts = [], baseMode = 'AUTO', raceId = null} = {}) {
  const live = forRace(forecasts || [], raceId).filter(isV9LiveRow);
  const dayBefore = latestStage(live, 'DAY_BEFORE');
  const pre = latestStage(live, 'PRE');
  const final = latestStage(live.filter(completeFinal), 'FINAL');
  const referenceId = final?.comparison?.baseline_id || final?.baseline_id;
  // 比較元も同じレースのV9 LIVEに限る(旧版やREPLAYのIDは採用しない)。
  const linked = (referenceId && live.find(row => row.id === referenceId)) || null;
  const baseline = selectJourneyBaseline({mode: baseMode, linked, pre, dayBefore});
  const used = new Set([dayBefore, pre, final, linked, baseline].filter(Boolean).map(row => row.id));
  const legacy = [...forRace(forecasts || [], raceId), ...forRace(replayForecasts || [], raceId)]
    .filter(row => row?.id && !isV9LiveRow(row) && !used.has(row.id))
    .sort((a, b) => chronology(b) - chronology(a));
  return {live, dayBefore, pre, final, linked, baseline, legacy};
}

// V9が無い段階は「未保存・取得待ち」を明示する。旧版や締切後の再計算で埋めたとは書かない。
export function v9EmptyState({race, now = Date.now(), unavailable = false, stage = 'PRE'} = {}) {
  if (unavailable) return {title: 'V9予想の保存状況を確認できません', detail: '保存記録を取得できていません。時間を置いて再読込してください。', step: '確認待ち'};
  if (race?.status === 'cancelled') return {title: 'レースは中止になりました', detail: 'このレースのV9予想は保存されていません。', step: '中止'};
  if (stage === 'FINAL') {
    if (race?.status === 'finished') return {title: 'V9の展示後予想は未保存です', detail: '確定済みのレースです。V9の保存が確認できるまで表示しません（旧版・締切後の再計算では埋めません）。', step: '未保存'};
    if (race?.exhibition_ready === true) return {title: 'V9の展示後予想の保存を待っています', detail: '展示情報は取得済みです。定期収集でV9が保存され次第表示します。', step: '保存待ち'};
    return {title: '展示情報を待っています', detail: '展示の進入・ST・タイムを取得後、V9の展示後予想を保存して表示します。', step: '展示待ち'};
  }
  return {title: 'V9の事前予想は未保存です', detail: '定期収集でV9が保存され次第表示します。旧版や締切後の再計算では埋めません。', step: '未保存'};
}