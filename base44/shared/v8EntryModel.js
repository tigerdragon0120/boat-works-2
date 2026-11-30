// Pre-exhibition entry hypotheses from observed frame-to-course transitions.
// Evidence weights rank hypotheses; they are NOT calibrated probabilities.
import {validatedRecentLaneSnapshot} from './v8RecentLaneEvidence.js';
import {classifyRecentLaneFinish} from './v8RecentLaneSource.js';
import {validatedEmpiricalRacerHistory} from './v8EmpiricalHistory.js';

export const ENTRY_MODEL_REVISION='V8_ENTRY_MODEL_1';
export const ENTRY_MODEL_PRIOR_STRENGTH=4;
export const ENTRY_MODEL_MIN_SAME_FRAME=5;
export const ENTRY_MODEL_MIN_OTHER_FRAME=12;
const FRAME=[1,2,3,4,5,6],MAX_HYPOTHESES=3,OTHER_FRAME_WEIGHT=.5;
const round=value=>Math.round(value*1000000)/1000000;
const clone=value=>value==null?value:JSON.parse(JSON.stringify(value));
const course=value=>Number.isInteger(Number(value))&&Number(value)>=1&&Number(value)<=6?Number(value):null;
const reg=entry=>String(entry?.registration_number??entry?.register_number??'').trim();
const count=value=>Number.isInteger(value)&&value>=0&&value<=100000;
const time=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(value)&&Number.isFinite(Date.parse(value))?Date.parse(value):null;
const counts=()=>Object.fromEntries(FRAME.map(n=>[String(n),0]));
const permutation=value=>Array.isArray(value)&&value.length===6&&value.every(n=>course(n)===n)&&new Set(value).size===6;
const sameOrder=(a,b)=>a?.join('-')===b?.join('-');
const normalizedTime=value=>time(value)==null?null:new Date(time(value)).toISOString();
const sourceTimes=(row,at)=>['created_date','updated_date'].every(key=>row?.[key]==null||(time(row[key])!=null&&time(row[key])<=at));

function validEntries(entries,race,at){
  return Array.isArray(entries)&&entries.length===6&&entries.every(entry=>course(entry?.boat_number)!=null&&/^\d{4}$/.test(reg(entry))
    &&(entry.registration_number==null||entry.register_number==null||String(entry.registration_number)===String(entry.register_number))
    &&(entry.race_id==null||entry.race_id===race?.id)&&(entry.race_key==null||entry.race_key===race?.race_key)
    &&(entry.race_date==null||entry.race_date===race?.race_date)&&sourceTimes(entry,at))
    &&new Set(entries.map(entry=>Number(entry.boat_number))).size===6&&new Set(entries.map(reg)).size===6;
}

export function isFixedEntryRace(race){
  // These are existing official program fields. A racer name is never a rule.
  return ['race_name','race_phase','program_role'].some(key=>typeof race?.[key]==='string'&&/進入固定/.test(race[key]));
}

function aggregateRecords(records,boat){
  const out=counts(),inward=counts();
  for(const row of records){out[String(row.actual_course)]++;if(row.actual_course<boat&&row.actual_course<row.boat_number)inward[String(row.actual_course)]++;}
  return {sample_size:records.length,course_counts:out,
    inward_count:Object.values(inward).reduce((sum,n)=>sum+n,0),front_move_course_counts:inward,
    source_ids:[...new Set(records.map(row=>row.evidence_id))].sort(),
    source_available_at:records.length?new Date(Math.max(...records.map(row=>time(row.available_at)))).toISOString():null};
}

function emptyBoat(entry,reason='HISTORY_UNAVAILABLE'){
  const boat=course(entry?.boat_number);
  return {boat_number:boat,registration_number:reg(entry),expected_course:boat,observed_course:null,selected_course:boat,
    basis:'FRAME_ORDER_ASSUMPTION',sample_size:0,inward_count:0,course_counts:counts(),
    front_move_course_counts:counts(),
    source:null,source_ids:[],source_available_at:null,history_scope:'NONE',supported_front_move:false,
    evidence_weight:0,reason,deep_start_distance:null};
}

function collectBoatEvidence(entry,race,now,replay){
  const boat=Number(entry.boat_number),out=emptyBoat(entry,replay?'REPLAY_CURRENT_SOURCE_EXCLUDED':'HISTORY_UNAVAILABLE');
  if(replay)return out;
  const recent=validatedRecentLaneSnapshot(entry.v8_recent_lane,{race,entry,asOf:now});
  const actualRecent=recent?.history.filter(row=>row.course_inferred===false&&course(row.course)!=null
    &&['NORMAL','SPECIAL'].includes(classifyRecentLaneFinish(row.finish_order??row.finish_status).kind))||[];
  const recentCounts=counts();for(const row of actualRecent)recentCounts[String(row.course)]++;
  const recentInward=Object.fromEntries(FRAME.map(n=>[String(n),n<boat?recentCounts[String(n)]:0]));
  const recentEvidence=recent&&actualRecent.length?{sample_size:actualRecent.length,course_counts:recentCounts,
    inward_count:actualRecent.filter(row=>row.course<boat).length,front_move_course_counts:recentInward,source:'BOATCAST_WAKU10',
    source_ids:[recent.snapshot_id],source_available_at:normalizedTime(recent.available_at),history_scope:'SAME_FRAME',
    history_dates_available:false,source_key:recent.snapshot_key,source_row_hash:recent.row_hash}:null;
  const empirical=validatedEmpiricalRacerHistory(entry.v8_frame_tendencies,{registrationNumber:reg(entry),race,asOf:now});
  const records=Array.isArray(empirical?.records)?empirical.records:[];
  const same=records.filter(row=>Number(row.boat_number)===boat);
  const sameEvidence=same.length?{...aggregateRecords(same,boat),source:'V8PatternEvidence',history_scope:'SAME_FRAME',history_dates_available:true}:null;
  // Current-frame history takes precedence. Sources can overlap and are never pooled.
  let selected=recentEvidence?.sample_size>=ENTRY_MODEL_MIN_SAME_FRAME?recentEvidence
    :sameEvidence?.sample_size>=ENTRY_MODEL_MIN_SAME_FRAME?sameEvidence
    :(recentEvidence?.sample_size||0)>=(sameEvidence?.sample_size||0)?recentEvidence:sameEvidence;
  if((selected?.sample_size||0)<ENTRY_MODEL_MIN_SAME_FRAME){
    // Other frames give weaker evidence of a habitual move. Inner-frame starts
    // do not establish that the racer can move in from an outside assignment.
    const other=records.filter(row=>Number(row.boat_number)!==boat&&Number(row.boat_number)>=Math.max(2,boat-1));
    const inward=other.filter(row=>row.actual_course<row.boat_number&&row.actual_course<boat);
    if(other.length>=ENTRY_MODEL_MIN_OTHER_FRAME&&inward.length>=4){
      selected={...aggregateRecords(other,boat),source:'V8PatternEvidence',history_scope:'OTHER_FRAME',history_dates_available:true};
    }
  }
  if(!selected)return out;
  const n=selected.sample_size,min=selected.history_scope==='SAME_FRAME'?ENTRY_MODEL_MIN_SAME_FRAME:ENTRY_MODEL_MIN_OTHER_FRAME;
  const support=n>=min&&selected.inward_count>=(selected.history_scope==='SAME_FRAME'?3:4)
    &&FRAME.some(n=>n<boat&&selected.front_move_course_counts[String(n)]>=2);
  return {...out,...selected,basis:'HISTORY_ESTIMATE',supported_front_move:support,
    evidence_weight:selected.history_scope==='SAME_FRAME'?1:OTHER_FRAME_WEIGHT,
    reason:support?'OBSERVED_INWARD_TRANSITIONS':n<min?'SAMPLE_INSUFFICIENT':'NO_SUPPORTED_INWARD_MOVE'};
}

function permutations(values){
  if(values.length<2)return [values];
  return values.flatMap((value,index)=>permutations(values.filter((_,j)=>index!==j)).map(rest=>[value,...rest]));
}

function buildOrders(boats){
  const candidates=new Map([['1-2-3-4-5-6',{order:[...FRAME],score:0,moves:[],basis:'FRAME_ORDER_ASSUMPTION'}]]);
  const movers=boats.filter(row=>row.supported_front_move).map(row=>{
    const still=row.sample_size-row.inward_count,noMove=still*row.evidence_weight+ENTRY_MODEL_PRIOR_STRENGTH;
    const choices=FRAME.filter(n=>n<row.boat_number&&row.front_move_course_counts[String(n)]>=2)
      .sort((a,b)=>row.front_move_course_counts[String(b)]-row.front_move_course_counts[String(a)]||a-b).slice(0,2)
      .map(target=>({boat:row.boat_number,target,score:Math.log(row.front_move_course_counts[String(target)]*row.evidence_weight/noMove)}));
    return [null,...choices];
  });
  const combinations=movers.reduce((all,choices)=>all.flatMap(list=>choices.map(choice=>choice?[...list,choice]:list)),[[]]);
  for(const moves of combinations){
    if(!moves.length)continue;
    const groups=[...new Set(moves.map(move=>move.target))].sort((a,b)=>a-b)
      .map(target=>permutations(moves.filter(move=>move.target===target)));
    const placements=groups.reduce((all,group)=>all.flatMap(list=>group.map(part=>[...list,...part])),[[]]);
    for(const placement of placements){
      const order=Array(6).fill(null),chosen=[],passive=FRAME.filter(boat=>!moves.some(move=>move.boat===boat));
      let score=0,valid=true;
      for(const move of placement){
        const index=order.findIndex((value,index)=>value===null&&index>=move.target-1);
        if(index<0||index+1>=move.boat){valid=false;break;}
        order[index]=move.boat;
        // A competing mover can occupy an adjacent course; disclose that the
        // assigned course differs from the empirically observed target.
        score+=move.score-(index+1-move.target)*.35;
        chosen.push({boat_number:move.boat,target_course:move.target,assigned_course:index+1});
      }
      if(!valid)continue;
      for(let index=0;index<6;index++)if(order[index]===null)order[index]=passive.shift();
      const key=order.join('-'),old=candidates.get(key);
      if(!old||score>old.score)candidates.set(key,{order,score,moves:chosen,basis:'HISTORY_ESTIMATE'});
    }
  }
  const sort=(a,b)=>b.score-a.score||a.moves.length-b.moves.length||a.order.join('').localeCompare(b.order.join(''));
  // Keep frame order visible as an alternative; retain at most two changed orders.
  const selected=[candidates.get(FRAME.join('-')),...[...candidates.values()].filter(row=>row.moves.length).sort(sort).slice(0,MAX_HYPOTHESES-1)].sort(sort);
  const max=Math.max(...selected.map(row=>row.score)),sum=selected.reduce((total,row)=>total+Math.exp(row.score-max),0);
  return selected.map((row,index)=>({...row,id:ENTRY_MODEL_REVISION+':'+row.order.join(''),score:round(row.score),
    weight:round(Math.exp(row.score-max)/sum),evaluated_for_forecast:index===0}));
}

function savedPrior(baseline,race,entries,at){
  const old=baseline?.entry_evidence??baseline?.entry_model,generated=time(baseline?.generated_at),created=time(baseline?.created_date),deadline=time(race?.deadline);
  if(!baseline?.id||baseline.race_id!==race?.id||baseline.race_key!==race?.race_key||baseline.race_date!==race?.race_date
    ||!['DAY_BEFORE','PRE'].includes(baseline.stage)||baseline.record_mode==='REPLAY'||generated==null||created==null||deadline==null
    ||created<generated||created>at||generated>at||created>=deadline-60000||generated>=deadline-60000
    ||old?.revision!==ENTRY_MODEL_REVISION||time(old.as_of)==null||time(old.as_of)>generated
    ||old.race_id!==race.id||old.race_key!==race.race_key||!permutation(old.selected_order)||!Array.isArray(old.boats)||old.boats.length!==6)return null;
  const rows=[];
  for(const entry of entries){
    const matches=old.boats.filter(row=>row.boat_number===Number(entry.boat_number)&&row.registration_number===reg(entry));
    if(matches.length!==1)return null;
    const row=matches[0],n=row.sample_size,c=row.course_counts,f=row.front_move_course_counts;
    if(!count(n)||!count(row.inward_count)||!c||!FRAME.every(course=>count(c[String(course)]))
      ||FRAME.reduce((sum,course)=>sum+c[String(course)],0)!==n
      ||!f||!FRAME.every(course=>count(f[String(course)])&&f[String(course)]<=c[String(course)]&&(course<row.boat_number||f[String(course)]===0))
      ||FRAME.reduce((sum,course)=>sum+f[String(course)],0)!==row.inward_count
      ||row.history_scope==='SAME_FRAME'&&FRAME.some(course=>course<row.boat_number&&f[String(course)]!==c[String(course)])
      ||!['NONE','SAME_FRAME','OTHER_FRAME'].includes(row.history_scope)
      ||n>0&&(!['BOATCAST_WAKU10','V8PatternEvidence'].includes(row.source)||time(row.source_available_at)==null
        ||time(row.source_available_at)>time(old.as_of)||!Array.isArray(row.source_ids)||!row.source_ids.length
        ||row.source_ids.some(id=>typeof id!=='string'||!id.trim())||new Set(row.source_ids).size!==row.source_ids.length
        ||row.source==='V8PatternEvidence'&&row.source_ids.length!==n||row.source==='BOATCAST_WAKU10'&&row.source_ids.length!==1))return null;
    const minimum=row.history_scope==='SAME_FRAME'?ENTRY_MODEL_MIN_SAME_FRAME:ENTRY_MODEL_MIN_OTHER_FRAME;
    rows.push({...clone(row),evidence_weight:row.history_scope==='SAME_FRAME'?1:row.history_scope==='OTHER_FRAME'?OTHER_FRAME_WEIGHT:0,
      supported_front_move:row.history_scope!=='NONE'&&n>=minimum&&row.inward_count>=(row.history_scope==='SAME_FRAME'?3:4)
        &&FRAME.some(course=>course<row.boat_number&&f[String(course)]>=2)});
  }
  // Recreate hypotheses from frozen, checked counts. Never trust saved weights.
  return {boats:rows,as_of:old.as_of,baseline_id:baseline.id};
}

/** Course-order arrays contain boat numbers at courses 1..6. */
export function buildEntryModel({race,entries=[],stage='PRE',now,baseline=null,exhibitionComplete=false,replay=false}={}){
  const safeEntries=Array.isArray(entries)?entries:[];
  const at=time(now),valid=at!=null&&!!race?.id&&!!race?.race_key&&validEntries(entries,race,at),fixed=isFixedEntryRace(race);
  const prior=!replay&&stage==='FINAL'&&valid?savedPrior(baseline,race,entries,at):null;
  const boats=valid?(prior?.boats||entries.map(entry=>collectBoatEvidence(entry,race,now,replay))).sort((a,b)=>a.boat_number-b.boat_number)
    :FRAME.map(boat=>emptyBoat(safeEntries.find(entry=>Number(entry?.boat_number)===boat)||{boat_number:boat},'ENTRY_IDENTITY_OR_TIME_INVALID'));
  let hypotheses=fixed?[{id:ENTRY_MODEL_REVISION+':123456',order:[...FRAME],weight:1,score:0,moves:[],basis:'FIXED_ENTRY',evaluated_for_forecast:true}]:buildOrders(boats);
  const priorOrder=[...hypotheses[0].order];
  const observed=valid&&stage==='FINAL'&&exhibitionComplete===true&&entries.every(entry=>course(entry.exhibition_course)!=null)
    &&new Set(entries.map(entry=>Number(entry.exhibition_course))).size===6
    &&(race.exhibition_committed_at==null||time(race.exhibition_committed_at)!=null&&time(race.exhibition_committed_at)<=at)
    ?[...entries].sort((a,b)=>Number(a.exhibition_course)-Number(b.exhibition_course)).map(entry=>Number(entry.boat_number)):null;
  const status=observed?'EXHIBITION_CONFIRMED':fixed?'FIXED_ENTRY':sameOrder(priorOrder,FRAME)?'FRAME_ORDER_FALLBACK':'ESTIMATED';
  const basis=observed?'EXHIBITION_CONFIRMED':fixed?'FIXED_ENTRY':status==='ESTIMATED'?'HISTORY_ESTIMATE':'FRAME_ORDER_ASSUMPTION';
  const selectedOrder=observed||priorOrder;
  const priorHypotheses=clone(hypotheses);
  if(observed)hypotheses=[{id:ENTRY_MODEL_REVISION+':OBSERVED:'+observed.join(''),order:observed,weight:1,score:0,moves:[],basis,evaluated_for_forecast:true}];
  for(const row of boats){
    row.expected_course=priorOrder.indexOf(row.boat_number)+1;
    row.observed_course=observed?observed.indexOf(row.boat_number)+1:null;
    row.selected_course=selectedOrder.indexOf(row.boat_number)+1;
    row.selected_course_basis=basis;
  }
  return {revision:ENTRY_MODEL_REVISION,race_id:race?.id??null,race_key:race?.race_key??null,as_of:normalizedTime(now),
    status,basis,selected_order:selectedOrder,prior_order:priorOrder,hypotheses,prior_hypotheses:priorHypotheses,
    boats,baseline_reused:!!prior,baseline_id:prior?.baseline_id??null,prior_as_of:prior?.as_of??normalizedTime(now),
    fixed_entry:fixed,fixed_entry_conflict:!!observed&&fixed&&!sameOrder(observed,FRAME),
    weight_kind:'UNCALIBRATED_EVIDENCE_WEIGHT',prior_strength:ENTRY_MODEL_PRIOR_STRENGTH,deep_start_distance:null,
    source_rule:'ONE_SOURCE_PER_RACER_NO_POOLING',
    note:observed?'展示で確認した進入を使用。事前の進入予想は比較用に保持しています。'
      :fixed?'公式番組の進入固定に基づき枠なりで評価します。'
      :status==='ESTIMATED'?'枠番と実進入の履歴から推定。候補の重みは未校正の比較値です。深い進入の距離は推定していません。'
      :'枠なりを仮定しています。進入変更の十分な根拠がない場合は選手名や枠別勝率から前付けを作りません。'};
}

/** Non-mutating adapter. FINAL keeps the frozen expected course; the engine
 * independently selects the complete observed exhibition course. */
export function applyEntryHypothesis(entries,hypothesisOrModel){
  const isModel=Array.isArray(hypothesisOrModel?.selected_order),order=isModel
    ?hypothesisOrModel.prior_order??hypothesisOrModel.selected_order:hypothesisOrModel?.order;
  if(!permutation(order))return entries.map(entry=>({...entry}));
  const basis=isModel&&hypothesisOrModel.fixed_entry?'FIXED_ENTRY'
    :sameOrder(order,FRAME)?'FRAME_ORDER_ASSUMPTION':'HISTORY_ESTIMATE';
  return entries.map(entry=>({...entry,expected_entry_course:order.indexOf(Number(entry.boat_number))+1,
    expected_entry_course_basis:basis}));
}
