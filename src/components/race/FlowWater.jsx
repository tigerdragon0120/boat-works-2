import React,{useId,forwardRef} from 'react';
import {colors,ink,stLabel} from '@/components/race/flowData';

const FlowWater=forwardRef(function FlowWater({boats,slit,final,label},ref){
  const id='water'+useId().replace(/:/g,'');
  const stroke=n=>n===1?'#657e99':n===5?'#bb8111':colors[n];
  return <svg ref={ref} role="img" aria-label={label} className="mx-auto block w-full max-w-2xl rounded-xl border border-sky-200" viewBox={slit?'0 155 405 252':'0 0 640 410'}>
    <defs>
      <linearGradient id={id} x2=".25" y2="1"><stop stopColor="#e7f7fc"/><stop offset="1" stopColor="#addfeb"/></linearGradient>
      <pattern id={id+'g'} width="32" height="32" patternUnits="userSpaceOnUse"><path d="M0 32V0H32" stroke="#fff" strokeOpacity=".46" fill="none"/></pattern>
    </defs>
    <rect width="640" height="410" fill={'url(#'+id+')'}/><rect width="640" height="410" fill={'url(#'+id+'g)'}/>
    {!slit&&<g transform="translate(464 161)">
      <ellipse rx="27" ry="10" fill="#68aec7" stroke="white" strokeWidth="3"/>
      <path d="M-14 0 L0 -34 L14 0 Q0 6 -14 0" fill="#e43e4c" stroke="#95313d" strokeWidth="2"/>
      <path d="M-6 -20 H6 L10 -11 H-10Z" fill="white"/>
      <text x="-36" y="6" textAnchor="end" fontSize="21" fill="#154361" fontWeight="800">1マーク</text>
    </g>}
    <path d="M171 185V397" stroke="#225672" strokeWidth="3" strokeDasharray="7 5"/>
    <text x="171" y="178" textAnchor="middle" fontSize="18" fontWeight="800" fill="#164662">スタート</text>
    {slit&&<text x="305" y="178" fontSize="16" fill="#164662">{final?'展示ST':'平均ST'}</text>}
    {boats.map(b=><g key={b.n}>
      {slit?<><path d={'M15 '+b.y+' H'+b.x} stroke={stroke(b.n)} strokeWidth="3"/>
        <text x="362" y={b.y+6} textAnchor="end" fill={b.timing<0?'#a20d26':'#123354'} fontSize="20" fontWeight="800">{b.late?'L':stLabel(b.timing)}</text></>:
      <path d={b.path} data-trail={b.n} data-lag={b.delay} fill="none" stroke={stroke(b.n)} strokeOpacity={b.focus?1:.68} strokeWidth={b.focus?6:3.5} strokeLinecap="round"/>}
    </g>)}
    {[...boats].sort((a,b)=>Number(a.focus)-Number(b.focus)).map(b=><g key={b.n} data-hull={b.n} transform={'translate('+b.x+' '+b.y+')'}>
      <g>
        <path d="M-38 -9 L-16 -6 V6 L-38 9 L-24 0Z" fill="#fff" opacity=".75"/>
        {b.focus&&!slit&&<ellipse rx="30" ry="20" fill="none" stroke="#b67108" strokeWidth="3"/>}
        <path d="M-21 -13 H0 Q14 -12 23 0 Q14 12 0 13 H-21Z" fill={colors[b.n]} stroke="#193a57" strokeWidth="2"/>
      </g>
      <text x="0" y="7.5" textAnchor="middle" fill={ink(b.n)} fontWeight="900" fontSize="22">{b.n}</text>
    </g>)}
  </svg>;
});
export default FlowWater;
