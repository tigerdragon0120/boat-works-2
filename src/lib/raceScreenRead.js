// レース画面(開催場・レース詳細)の読み取り専用モジュール。
// 予想エンジン(predictionService)を画面へ読み込まないよう、出走表の正規化・
// 重複除去と場×日付のレース一覧だけをここに置く(処理内容は従来と同一)。
import { base44 } from "@/api/base44Client";
import { listTodayRaces, todayStr, withRetry } from "@/lib/raceListRead";

function entryCompleteness(e) {
  return (e?.registration_number || e?.register_number ? 20 : 0) +
    (e?.player_name || e?.racer_name ? 10 : 0) +
    (e?.exhibition_time != null ? 8 : 0) +
    (e?.national_win_rate != null ? 4 : 0) +
    (e?.section_points != null || e?.section_finishes ? 2 : 0);
}

// 同じ艇番が複数行あっても、情報量の多い行を1件だけ残す。
export function dedupeEntries(entries) {
  const byBoat = new Map();
  for (const entry of entries || []) {
    const boat = Number(entry.boat_number);
    if (!Number.isFinite(boat) || boat < 1 || boat > 6) continue;
    const current = byBoat.get(boat);
    if (!current || entryCompleteness(entry) > entryCompleteness(current) ||
        (entryCompleteness(entry) === entryCompleteness(current) &&
         String(entry.updated_date || "") > String(current.updated_date || ""))) {
      byBoat.set(boat, entry);
    }
  }
  return [...byBoat.values()].sort((a, b) => Number(a.boat_number) - Number(b.boat_number));
}

// レース詳細。race_idに紐づく行が欠けている場合は共通race_keyから6艇を復元する。
export async function getRaceEntries(raceId, raceKey = null) {
  const byId = await withRetry(() => base44.entities.RaceEntry.filter({ race_id: raceId }, "boat_number", 50));
  const uniqueById = dedupeEntries(byId);
  if (uniqueById.length >= 6 || !raceKey) return uniqueById;
  const byKey = await withRetry(() => base44.entities.RaceEntry.filter({ race_key: raceKey }, "-updated_date", 100));
  return dedupeEntries([...(byId || []), ...(byKey || [])]);
}

// 場×日付のレース一覧(当日は共有キャッシュ、過去日は日付指定で読む)。
export async function readVenueRaceList({ venueCode, raceDate, force = false } = {}) {
  const venue = String(venueCode ?? "").padStart(2, "0");
  const date = raceDate || todayStr();
  const currentDay = date === todayStr();
  const all = currentDay
    ? await listTodayRaces({ includeFinished: true, raceDate: date, force })
    : await base44.entities.Race.filter(
        { race_date: date, venue_code: { $in: [venue, String(Number(venue))] } }, "race_number", 100);
  if (!Array.isArray(all) || (!currentDay && all.length >= 100)) throw new Error("レース情報を最後まで確認できませんでした");
  return all
    .filter((r) => r.race_date === date && String(r.venue_code).padStart(2, "0") === venue)
    .sort((a, b) => a.race_number - b.race_number);
}