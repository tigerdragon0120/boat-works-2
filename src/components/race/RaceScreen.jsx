import React, { useState } from "react";
import RaceFlowSimulation from "@/components/race/RaceFlowSimulation";
import EntryTable from "@/components/race/EntryTable";
import RaceResultCard from "@/components/race/RaceResultCard";
import UnifiedRaceView from "@/components/liveV7/UnifiedRaceView";

// 開催場画面と /race/:id が同じレース画面になるよう、表示の並びをここに集約する。
// 予想は保存済みのV9予想(V8RaceJourney)だけを読み、この画面からは生成しない。
export default function RaceScreen({ race, entries = [], raceResult = null, nextOpenRace = null, onSelectNextRace = () => {}, onReloadSaved = null }) {
  // V8RaceJourneyが読み込んだ保存予想を、出走表と展開表示で共有する(二重読取なし)。
  const [snapshots, setSnapshots] = useState(null);
  if (!race?.id) return null;
  const current = snapshots?.race_id === race.id ? snapshots : null;
  return (
    <div className="space-y-3">
      <RaceFlowSimulation key={"flow-" + race.id} race={race} entries={entries} snapshots={current}>
        <EntryTable race={race} entries={entries} v8Forecasts={current} />
      </RaceFlowSimulation>
      <RaceResultCard race={race} entries={entries} raceResult={raceResult} />
      <UnifiedRaceView
        key={race.id}
        race={race}
        entries={entries}
        nextOpenRace={nextOpenRace}
        onSelectNextRace={onSelectNextRace}
        onForecastSnapshots={setSnapshots}
        onReloadSaved={onReloadSaved}
      />
    </div>
  );
}