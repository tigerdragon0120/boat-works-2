const lane=value=>Number.isInteger(value)&&value>=1&&value<=6;
const count=value=>Number.isInteger(value)&&value>=0?value:null;
const order=value=>Array.isArray(value)&&value.length===6&&value.every(lane)&&new Set(value).size===6?[...value]:null;
const orderLabel=value=>value.join(' → ');
const TITLES={ESTIMATED:'進入履歴からの事前予測',FRAME_ORDER_FALLBACK:'枠なりを仮定',FIXED_ENTRY:'進入固定',EXHIBITION_CONFIRMED:'展示進入を反映'};
const SCOPE_LABELS={SAME_FRAME:'同じ枠の履歴',OTHER_FRAME:'別枠の履歴',NONE:'進入履歴なし'};

/** Present frozen forecast evidence only. Opening the page never re-estimates a
 * saved entry, nor turns uncalibrated hypothesis weights into probabilities. */
export function buildEntryEvidenceView(evidence){
 if(!evidence||typeof evidence!=='object')return null;
 const selected=order(evidence.selected_order),status=evidence.status;
 if(!selected||!TITLES[status])return {unavailable:true,title:'進入の保存根拠を確認できません'};
 const exhibition=status==='EXHIBITION_CONFIRMED';
 // FINAL can contain an estimate assembled then when no frozen PRE exists.
 // Only a validated reused baseline can be called the saved prior prediction.
 const prior=exhibition&&evidence.baseline_reused!==true?null:order(evidence.prior_order);
 const changes=exhibition&&prior?[1,2,3,4,5,6].flatMap(boat=>{
  const from=prior.indexOf(boat)+1,to=selected.indexOf(boat)+1;
  return from===to?[]:[{boat,from,to,label:`${boat}号艇：${from} → ${to}コース`}];
 }):[];
 const rawBoats=Array.isArray(evidence.boats)?evidence.boats:[];
 const boats=[1,2,3,4,5,6].map(boat=>{
  const matches=rawBoats.filter(row=>row?.boat_number===boat),row=matches.length===1?matches[0]:{};
  const n=count(row.sample_size),scope=row.history_scope||'NONE';
  const courseCounts=[1,2,3,4,5,6].map(course=>({course,count:count(row.course_counts?.[course])}));
  const complete=n!==null&&n>0&&courseCounts.every(item=>item.count!==null)&&courseCounts.reduce((sum,item)=>sum+item.count,0)===n;
  const inward=count(row.inward_count),inwardCount=n!==null&&inward!==null&&inward<=n?inward:null;
  return {boat,registration:row.registration_number?String(row.registration_number):null,selectedCourse:selected.indexOf(boat)+1,
   expectedCourse:lane(row.expected_course)?row.expected_course:null,observedCourse:lane(row.observed_course)?row.observed_course:null,
   sampleSize:n,scope,scopeLabel:SCOPE_LABELS[scope]||'履歴の範囲を確認中',inwardCount,
   courseCounts:complete?courseCounts.filter(item=>item.count>0):[],
   historyLabel:n&&complete?`${SCOPE_LABELS[scope]||'進入履歴'} ${n}走`:scope==='NONE'&&n===0?'進入履歴なし':'進入履歴の件数を確認できません',
   source:typeof row.source==='string'?row.source:null};
 });
 const hypotheses=(Array.isArray(evidence.hypotheses)?evidence.hypotheses:[]).flatMap(row=>{
  const candidate=order(row?.order);return candidate?[{order:candidate,label:orderLabel(candidate),selected:candidate.every((boat,i)=>boat===selected[i])}]:[];
 }).filter((row,index,rows)=>rows.findIndex(item=>item.label===row.label)===index).slice(0,3);
 return {title:TITLES[status],status,exhibition,selectedOrder:selected,selectedLabel:orderLabel(selected),priorLabel:prior?orderLabel(prior):null,
  changes,comparison:exhibition?(prior?(changes.length?'CHANGED':'UNCHANGED'):'PRIOR_UNKNOWN'):null,boats,hypotheses,
  fallback:status==='FRAME_ORDER_FALLBACK',baselineReused:evidence.baseline_reused===true};
}
