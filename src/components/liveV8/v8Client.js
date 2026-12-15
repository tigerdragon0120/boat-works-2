import {useEffect, useState} from 'react';
import {useCreditSavingRead} from '@/hooks/useCreditSavingRead';
import {base44} from '@/api/base44Client';
import {isReplay} from './v8StudyView';
import {dashboardPollInterval} from './v8Polling';
import {dashboardReadErrorState,formatDashboardReadError} from './v8ReadErrors';
import {preferredV8ForecastRows} from '../../../base44/shared/v8ForecastPreference.js';

export const STAGES = {DAY_BEFORE:'前日', PRE:'当日・展示前', FINAL:'展示後'};
export const VENUES = ['','桐生','戸田','江戸川','平和島','多摩川','浜名湖','蒲郡','常滑','津','三国','びわこ','住之江','尼崎','鳴門','丸亀','児島','宮島','徳山','下関','若松','芦屋','福岡','唐津','大村'];
export const FIELD_CLASS = 'w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-100';
export const BUTTON_CLASS = 'inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:border-sky-300 hover:bg-sky-50 disabled:cursor-wait disabled:opacity-50';

export function timeMs(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let text = value.trim().replace(/(\.\d{3})\d+/, '$1');
  if (!/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) text += 'Z';
  const time = Date.parse(text);
  return Number.isFinite(time) ? time : null;
}
export function jstDate(offset=0) {
  const shifted = new Date(Date.now()+offset*86400000);
  return shifted.toLocaleDateString('sv-SE',{timeZone:'Asia/Tokyo'});
}
export function formatTime(value, withDate=false) {
  const parsed=timeMs(value);
  if (parsed==null) return '時刻不明';
  return new Intl.DateTimeFormat('ja-JP', {timeZone:'Asia/Tokyo', ...(withDate?{month:'numeric',day:'numeric'}:{}), hour:'2-digit',minute:'2-digit'}).format(parsed);
}
export function venueName(row) { return row?.venue_name || VENUES[Number(row?.venue_code)] || '会場未確認'; }
export function raceHref(row) { return `/venue/${String(row.venue_code).padStart(2,'0')}?race=${Number(row.race_number)}&date=${encodeURIComponent(row.race_date || jstDate())}`; }
export function safeURL(value) {
  try { const url=new URL(value); return url.protocol==='https:' || url.protocol==='http:' ? url.href : null; } catch { return null; }
}
export function latestRows(rows, keyFn) {
  const selected = new Map();
  for (const row of rows || []) {
    if (!row?.id) continue;
    const key=keyFn(row), current=selected.get(key);
    if (!key) continue;
    const value=timeMs(row.generated_at || row.recorded_at || row.created_date) ?? 0;
    const previous=timeMs(current?.generated_at || current?.recorded_at || current?.created_date) ?? 0;
    if (!current || value>previous || (value===previous && String(row.id).localeCompare(String(current.id))>0)) selected.set(key,row);
  }
  return [...selected.values()];
}
export function latestStage(rows, stage) { return preferredV8ForecastRows((rows||[]).filter(row=>row.stage===stage),row=>row.race_key || row.race_id)[0] || null; }
export function displayDecision(forecast, now=Date.now(), race=null) {
  const sourceDeadline=timeMs(forecast?.deadline),currentDeadline=timeMs(race?.deadline);
  const deadline=sourceDeadline!=null&&currentDeadline!=null?Math.min(sourceDeadline,currentDeadline):currentDeadline ?? sourceDeadline;
  const effective=forecast?.effective_status || forecast?.decision?.effective_status;
  if (race?.status==='cancelled' || effective==='CANCELLED') return {key:'CANCELLED',label:'中止',tone:'slate'};
  if (isReplay(forecast)) return {key:'REPLAY',label:'事後検証',tone:'sky'};
  if (race?.status==='finished' || effective==='CLOSED') return {key:'CLOSED',label:'締切済',tone:'slate'};
  if (deadline!=null && deadline<=now) return {key:'CLOSED',label:'締切済',tone:'slate'};
  if (effective==='WAIT') return {key:'WAIT',label:'再確認待ち',tone:'amber'};
  if (!forecast) return {key:'WAIT',label:'取得待ち',tone:'slate'};
  if (race && ((race.id && forecast.race_id!==race.id) || (race.race_key && forecast.race_key!==race.race_key) || currentDeadline==null || (sourceDeadline!=null&&sourceDeadline!==currentDeadline))) return {key:'WAIT',label:'レース情報の再確認待ち',tone:'amber'};
  if (forecast.stage!=='FINAL') return {key:'PRE',label:'展示待ち',tone:'sky'};
  const status=effective || forecast.decision?.status || 'WAIT';
  if (status==='BUY') {
    const oddsAt=timeMs(forecast.decision?.odds_captured_at);
    const validity=timeMs(forecast.decision?.valid_until);
    if (deadline==null || validity==null || oddsAt==null || oddsAt>now || now-oddsAt>=300000 || now>=deadline-60000 || now>=validity) return {key:'STALE',label:'再確認待ち',tone:'amber'};
    return {key:'BUY',label:forecast.decision?.probability_calibrated===true?'BUY判定':'研究用BUY',tone:'emerald'};
  }
  const candidate=forecast.decision?.candidate==='BUY_CANDIDATE';
  const detail=Array.isArray(forecast.decision?.reasons)
    ?forecast.decision.reasons.filter(row=>typeof row==='string').slice(0,2).join(' / ')||null:null;
  return {
    WATCH:{key:'WATCH',label:candidate?'BUY候補（研究）':'候補・保留',tone:'amber',detail},
    SKIP:{key:'SKIP',label:'見送り',tone:'slate',detail},
    WAIT:{key:'WAIT',label:'情報待ち',tone:'slate',detail},
  }[status] || {key:'WAIT',label:'判定待ち',tone:'slate',detail};
}
// V8 display state describes its own saved forecast, independently of legacy
// decision/BUY fields. READY means saved exhibition tickets, never a BUY signal.
export function displayForecastStatus(forecast, now=Date.now(), race=null, {ambiguous=false, unavailable=false}={}) {
  const wait=label=>({key:'WAIT',label,tone:'amber'});
  if (unavailable) return wait('保存状況の確認待ち');
  if (ambiguous) return wait('レース情報の再確認待ち');
  const sourceDeadline=timeMs(forecast?.deadline),currentDeadline=timeMs(race?.deadline);
  const deadline=currentDeadline ?? sourceDeadline;
  const effective=forecast?.effective_status || forecast?.decision?.effective_status;
  if (race?.status==='cancelled' || effective==='CANCELLED') return {key:'CANCELLED',label:'中止',tone:'slate'};
  if (forecast && race && ((race.id && forecast.race_id!==race.id) || (race.race_key && forecast.race_key!==race.race_key) || currentDeadline==null || sourceDeadline!==currentDeadline)) return wait('レース情報の再確認待ち');
  const closed=()=>({key:'CLOSED',label:deadline!=null&&now<deadline&&race?.status!=='finished'?'締切直前':'締切済',tone:'slate'});
  if (!forecast) return race?.status==='finished'||(deadline!=null&&now>=deadline-60000)?closed():{key:'WAIT',label:'予想の保存待ち',tone:'slate'};
  const generated=timeMs(forecast.generated_at),created=timeMs(forecast.created_date);
  if (!forecast.id || !forecast.race_id || !forecast.race_key || !['DAY_BEFORE','PRE','FINAL'].includes(forecast.stage) || deadline==null || generated==null || created==null || generated>now || created>now || created<generated) return wait('保存記録の再確認待ち');
  const tickets=forecast.research_tickets;
  const ticketsValid=Array.isArray(tickets)&&tickets.length>0&&new Set(tickets).size===tickets.length&&tickets.every(ticket=>typeof ticket==='string'&&/^[1-6]-[1-6]-[1-6]$/.test(ticket)&&new Set(ticket.split('-')).size===3);
  if (isReplay(forecast)) {
    if (generated<deadline || !ticketsValid) return wait('事後検証記録の確認待ち');
    return {key:'REPLAY',label:'事後検証・保存済み',tone:'sky'};
  }
  if ((forecast.record_mode!=null&&forecast.record_mode!=='LIVE') || generated>=deadline-60000 || created>=deadline-60000) return wait('保存時刻の再確認待ち');
  if (race?.status==='finished' || effective==='CLOSED' || now>=deadline-60000) return closed();
  if (!ticketsValid) return wait('買い目の保存待ち');
  if (forecast.quality==='PARTIAL' || (forecast.stage==='FINAL'&&forecast.exhibition_complete!==true)) return {key:'PARTIAL',label:'展示・入力情報の確認待ち',tone:'amber'};
  if (forecast.stage!=='FINAL') return {key:'PRE',label:'事前保存・展示待ち',tone:'sky'};
  return {key:'READY',label:'買い目・保存済み',tone:'emerald'};
}
// 一時的な読取失敗は利用者の再読込を待たずに自動で取り直す。
// 権限・条件の誤り(再試行不可)だけを即座に返す。
const READ_RETRY_DELAYS=[2000,5000];
export async function readV8Dashboard(parameters) {
  const startedAt=Date.now();
  for(let attempt=0;;attempt++){
    try {
      const response=await base44.functions.invoke('v8ReadDashboard',parameters);
      const data=response?.data;
      if (!data || data.ok!==true || data.complete===false) throw new Error(data?.message || '必要な記録をすべて取得できませんでした。時間を置いて再読込してください。');
      return data;
    } catch (error) {
      if(error?.response?.data?.diagnostic) console.warn('[V8 dashboard read]',JSON.stringify(error.response.data.diagnostic));
      const retryable=dashboardReadErrorState(error).retryable;
      // A quota failure is already retried within the bounded server read.
      // Do not multiply it into three complete dashboard requests.
      const status=Number(error?.response?.data?.diagnostic?.http_status||error?.response?.status||error?.status);
      if(status===429 || !retryable || attempt>=READ_RETRY_DELAYS.length || Date.now()-startedAt>40000) throw error;
      await new Promise(resolve=>setTimeout(resolve,READ_RETRY_DELAYS[attempt]));
    }
  }
}
export function useV8Dashboard(parameters, enabled=true) {
  return useCreditSavingRead({operation:'v8ReadDashboard',parameters,enabled,read:readV8Dashboard,interval:dashboardPollInterval,formatError:formatDashboardReadError});
}
export function useClock() {
  const [now,setNow]=useState(Date.now());
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),15000);return()=>clearInterval(timer);},[]);
  return now;
}
export function parseTickets(text) {
  const tokens=String(text||'').normalize('NFKC').replace(/[−―—]/g,'-').trim().split(/[\s,、]+/).filter(Boolean);
  const result=new Set();
  for (let token of tokens) {
    if (/^[1-6]{3}$/.test(token)) token=token.split('').join('-');
    const match=/^([1-6]+)-([1-6]+)-([1-6]+)$/.exec(token);
    if (!match) throw new Error(`買い目「${token}」を確認してください。例：1-2-3、1-234-56`);
    for (const a of match[1]) for (const b of match[2]) for (const c of match[3]) if(new Set([a,b,c]).size===3) result.add(`${a}-${b}-${c}`);
  }
  if (!result.size) throw new Error('重複する艇を除き、有効な買い目を1点以上入力してください');
  return [...result];
}