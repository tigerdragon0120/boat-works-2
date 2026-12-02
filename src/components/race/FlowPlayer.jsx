import React,{useLayoutEffect,useState,useRef} from 'react';
import {Pause,Play,RotateCcw} from 'lucide-react';
import {paint,routes} from '@/components/race/flowTrack';
import FlowWater from '@/components/race/FlowWater';

export default function FlowPlayer({data,scenario,slit}){
  const svg=useRef(null), slider=useRef(null);
  const [playing,play]=useState(()=>!slit&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const progress=useRef(playing||slit?0:1);
  function seek(v){progress.current=v;paint(svg.current,v);if(slider.current)slider.current.value=v;}
  useLayoutEffect(()=>{
    if(slit)return;
    seek(progress.current);
    if(!playing)return;
    let frame,last=performance.now();
    function tick(now){
      seek(Math.min(1,progress.current+Math.max(0,Math.min(60,now-last))/7400));
      last=now;
      if(progress.current===1)play(false);
      else frame=requestAnimationFrame(tick);
    }
    frame=requestAnimationFrame(tick);
    return ()=>cancelAnimationFrame(frame);
  },[playing,data,slit]);
  if(!data.ordered.length)return <p className="p-4 text-sm">出走艇と進入コースの確認待ちです。</p>;
  return <>
    <p className="mb-2 text-xs font-semibold text-sky-800">{data.layout.label}　{data.layout.order.join(' → ')}　{data.final?'展示ST':'平均ST'}</p>
    <FlowWater ref={svg} boats={routes(data,scenario)} slit={slit} final={data.final} label={slit?'STと進入コース':scenario.label+'の展開予想'}/>
    {!slit&&<div className="mx-auto flex max-w-2xl items-center gap-3 py-2">
      <button type="button" className="flex h-11 w-24 shrink-0 items-center justify-center gap-1 rounded-lg bg-sky-700 text-sm font-bold text-white" onClick={()=>{if(progress.current>=1)seek(0);play(!playing);}}>
        {playing?<><Pause size={16}/>一時停止</>:<><Play size={16}/>再生</>}
      </button>
      <input aria-label="再生位置" className="min-w-0 flex-1 accent-sky-700" type="range" min="0" max="1" step=".001" ref={slider} defaultValue={progress.current} onInput={e=>{play(false);seek(Number(e.currentTarget.value));}}/>
      <button type="button" aria-label="最初から再生" className="grid size-11 place-items-center rounded-lg border" onClick={()=>{seek(0);play(true);}}><RotateCcw size={18}/></button>
    </div>}
    <p className="mt-1 text-xs text-slate-600">{slit?'ST差を拡大表示。':'金枠は選んだ展開の中心艇。航跡と艇間はイメージです。'}{data.ordered.some(b=>b.timing==null)&&'ST未取得・Lの艇は仮の位置です。'}</p>
  </>;
}
