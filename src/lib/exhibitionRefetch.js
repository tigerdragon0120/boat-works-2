import { base44 } from "@/api/base44Client";

// 管理者の対象指定: 表示中の1レースだけ展示を取り直す。
// 実在照合・締切判定・排他・取得元クールダウンはサーバー(fetchOnlineData の対象指定モード)が行う。
// 保存済みの再読込はここを使わず、各画面の保存読取だけで行う。
export async function refetchRaceExhibition(race) {
  if (!race?.id) throw new Error("対象レースを確認できません");
  try {
    const response = await base44.functions.invoke("fetchOnlineData", {
      fetch_type: "exhibition",
      targeted: true,
      race_id: race.id,
      race_date: race.race_date,
      venue_code: race.venue_code,
      race_number: race.race_number,
    });
    return response?.data || response;
  } catch (error) {
    // 対象外・締切後・実行中などは応答本文で理由を返す(例外として扱わない)。
    const data = error?.response?.data;
    if (data && typeof data.status === "string") return data;
    throw error;
  }
}