const count=value=>Number.isInteger(value)&&value>=0?value:null;
const percentage=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=100?value:null;
const percentText=value=>percentage(value)===null?'未取得':`${value.toFixed(1)}%`;
const BASIS={RACER_AND_VENUE_HISTORY:'選手本人と場の同コース実績',RACER_HISTORY:'選手本人の同コース実績',VENUE_HISTORY:'場の同コース実績',UNAVAILABLE:'勝ち方の根拠が不足'};
const METHODS={ESCAPE:'逃げ',SASHI:'差し',MAKURI:'まくり',MAKURISASHI:'まくり差し',NUKI:'抜き',MEGUMARE:'恵まれ'};

export function empiricalScenarioEvidenceView(forecast,scenario){
 if(forecast?.empirical_evidence?.revision!=='V8_EMPIRICAL_SCENARIOS_1')return null;
 const evidence=scenario?.empirical_evidence;
 if(!evidence||evidence.revision!=='V8_EMPIRICAL_SCENARIOS_1')return {unavailable:true};
 const n=count(evidence.course_sample_size),officialN=count(evidence.official_course_sample_size);
 const known=count(evidence.own_known_method_wins),wins=count(evidence.own_method_wins);
 const methodKnown=known!==null&&known>0&&wins!==null&&wins<=known&&count(evidence.method_sample_size)===known;
 const recentKnown=n!==null&&n>0&&percentage(evidence.recent_course_first_rate)!==null;
 const officialKnown=officialN!==null&&officialN>0&&percentage(evidence.official_course_first_rate)!==null;
 const basis=BASIS[evidence.method_basis]?evidence.method_basis:'UNAVAILABLE';
 const notes=[];
 if(!recentKnown&&!officialKnown)notes.push('本人の同コース成績は不足しています。');
 else if(recentKnown&&n<20)notes.push(`直近の同コース実績は${n}走と少数です。`);
 if(!methodKnown)notes.push('本人の同コースで決まり手を確認できた勝利記録は不足しています。');
 if(basis==='UNAVAILABLE')notes.push('勝ち方の実績がないため、勝ち方ごとの優劣は保留です。');
 return {course:Number.isInteger(evidence.course)&&evidence.course>=1&&evidence.course<=6?evidence.course:null,
  methodLabel:METHODS[scenario.method]||'選択した勝ち方',basis,basisLabel:BASIS[basis],notes,
  recentLabel:recentKnown?`${percentText(evidence.recent_course_first_rate)} · ${n}走`:'未取得',
  officialLabel:officialKnown?`${percentText(evidence.official_course_first_rate)} · ${officialN}走`:'未取得',
  methodLabelCount:methodKnown?`${wins} / ${known}勝`:'記録不足',
  venueMethodLabel:percentage(evidence.venue_method_rate)===null?null:percentText(evidence.venue_method_rate)};
}
