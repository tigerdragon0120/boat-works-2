import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {useAuth} from '@/lib/AuthContext';
import {sharedReadRequests} from '@/lib/sharedReadRequests';
import {jstDate,readV8Dashboard} from './v8Client';
import {formatDashboardReadError} from './v8ReadErrors';
import {combineVerificationDays,validateVerificationDay} from './v8VerificationDays';

export function useV8VerificationDashboard(period,selectedDate,enabled) {
  const {user,isAuthenticated,isLoadingAuth}=useAuth();
  const active=enabled&&isAuthenticated&&!isLoadingAuth&&user?.role==='admin';
  const scope=sharedReadRequests.scopeFor(user,isAuthenticated);
  const today=jstDate();
  const dates=useMemo(()=>period==='ALL'?Array.from({length:7},(_,i)=>jstDate(-i)):[selectedDate],[period,selectedDate,today]);
  const key=JSON.stringify([scope,dates]);
  const cache=useRef({scope,days:new Map()});
  const [state,setState]=useState({key,days:{},errors:{},loading:true});
  const [attempt,setAttempt]=useState(0);
  const force=useRef(false);
  const refresh=useCallback(()=>{force.current=true;setAttempt(value=>value+1)},[]);
  useEffect(()=>{
    if(cache.current.scope!==scope)cache.current={scope,days:new Map()};
    if(!active)return;
    let cancelled=false,started=false;
    const requestedForce=force.current;force.current=false;
    const run=async()=>{
      if(cancelled||started||document.hidden)return;
      started=true;
      const days={},errors={};
      const fresh=(date,entry)=>entry&&Date.now()-entry.at<(date===today?300000:900000);
      const mustRead=date=>requestedForce||!fresh(date,cache.current.days.get(date));
      const pending=dates.filter(mustRead);
      for(const date of dates){const entry=cache.current.days.get(date);if(!pending.includes(date)&&entry)days[date]=entry.data;}
      const publish=loading=>{if(!cancelled)setState({key,days:{...days},errors:{...errors},loading});};
      publish(pending.length>0);
      for(const date of pending){
        if(cancelled)return;
        try{
          const parameters={mode:'verification',days:1,race_date:date};
          const result=await sharedReadRequests.request(scope,'v8ReadDashboard',parameters,readV8Dashboard);
          if(cancelled)return;
          validateVerificationDay(result,date);
          cache.current.days.set(date,{at:Date.now(),data:result});
          days[date]=result;
        }catch(error){
          if(cancelled)return;
          cache.current.days.delete(date);
          errors[date]=formatDashboardReadError(error);
          const status=error?.response?.status??error?.status;
          if(status===401||status===403){cache.current.days.clear();for(const d of Object.keys(days))delete days[d];break;}
        }
        publish(true);
      }
      publish(false);
    };
    setState({key,days:{},errors:{},loading:true});
    void run();
    document.addEventListener('visibilitychange',run);
    return()=>{cancelled=true;document.removeEventListener('visibilitychange',run);};
  },[active,scope,key,dates,today,attempt]);
  useEffect(()=>{
    if(!active||period!=='TODAY')return;
    const timer=setInterval(()=>{if(!document.hidden)refresh();},300000);
    return()=>clearInterval(timer);
  },[active,period,refresh]);
  const current=active&&state.key===key?state:{days:{},errors:{},loading:!!active};
  const data=useMemo(()=>combineVerificationDays(current.days,dates),[current.days,dates]);
  return {data,loading:current.loading,error:Object.entries(current.errors).map(([date,message])=>date+'：'+message).join(' / '),refresh,loadedDates:dates.filter(date=>!!current.days[date]),requestedDates:dates};
}
