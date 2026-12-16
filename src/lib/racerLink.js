// 選手研究室への導線で使う共通ルール。
// 登録番号は出走表(RaceEntry)と保存予想(V8RaceForecast.boats)の実フィールドだけを読み、
// 氏名や艇番から登録番号を推測しない。両方に値がある場合は一致を必須とする。
import {parseRacerIdentity} from './racerIdentity.js';

// 選手研究室クライアントと同じ正規化(全角数字・空白の除去)。表示にも同じ値を使う。
export const normalizeRacerNumber = (value) => String(value ?? '')
  .replace(/[\s\u3000]/g, '')
  .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

const regOf = (row) => normalizeRacerNumber(row?.registration_number ?? row?.register_number ?? '');
const nameOf = (row) => parseRacerIdentity(row?.player_name ?? row?.racer_name ?? '');

/**
 * 同じrace_id/艇番の出走表と保存予想から、表示する選手と登録番号を決める。
 * status: matched(一致) / entry_only(出走表のみ) / snapshot_only(予想のみ・出走表なし)
 *         / unverified(予想にだけ登録番号があり出走表にない) / conflict(不一致) / missing(どちらも無し)
 * リンクに使うのは、現在の出走表の登録番号を根拠にできる場合だけ。
 */
export function resolveRacerIdentity({entry = null, snapshot = null} = {}) {
  const entryReg = regOf(entry), snapReg = regOf(snapshot);
  const status = entryReg && snapReg ? (entryReg === snapReg ? 'matched' : 'conflict')
    : entryReg ? 'entry_only'
      : snapReg ? (entry ? 'unverified' : 'snapshot_only') : 'missing';
  const registration = status === 'matched' || status === 'entry_only' ? entryReg
    : status === 'snapshot_only' ? snapReg : '';
  // 氏名は現在の出走表を優先する(予想時の氏名で別人を表示しない)。
  const row = entry || snapshot || null, parsed = nameOf(row);
  return {
    registration,
    linkable: !!registration,
    status,
    name: parsed.name || '',
    branch: String(row?.branch_name ?? row?.branch ?? '').trim() || parsed.branch,
    birthplace: parsed.birthplace,
    playerClass: String(row?.player_class ?? row?.grade_class ?? '').trim(),
    entryName: nameOf(entry).name,
    snapshotName: nameOf(snapshot).name,
  };
}

/** 遷移元のレースURL。開催場画面では日付とレース番号まで固定して同じレースへ戻す。 */
export function raceReturnPath(race, location) {
  const code = String(race?.venue_code ?? '').padStart(2, '0');
  if (String(location?.pathname || '').startsWith('/venue/') && /^\d{2}$/.test(code)
    && race?.race_date && race?.race_number) {
    return `/venue/${code}?date=${race.race_date}&race=${Number(race.race_number)}`;
  }
  return race?.id ? `/race/${race.id}` : '/';
}

/** 選手研究室へのリンク。戻り先と表示タブを状態に持たせ、戻った時に同じ表示へ復元する。 */
export function racerLabLink(registration, {race = null, tab = null, location = null} = {}) {
  const reg = normalizeRacerNumber(registration);
  if (!/^\d{3,5}$/.test(reg)) return null;
  const from = raceReturnPath(race, location);
  return {to: `/racer-lab/${reg}?from=${encodeURIComponent(from)}`, state: {flowReturn: {from, tab}}};
}