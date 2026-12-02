// Separate turning arcs. The selected scenario sets the attacking lane and inside/outside line.
export function routes({ordered,layout},scenario){
  const leader=Number(scenario?.leader);
  const chase=[...new Set([leader,...(scenario?.beneficiaries||[]).map(Number)])].filter(n=>layout.order.includes(n)).slice(0,3);
  const others=layout.order.filter(n=>!chase.includes(n));
  return ordered.map((row,i)=>{
    const {n,timing}=row, focus=n===leader;
    const x=timing==null?70:Math.max(44,Math.min(220,148-timing*325));
    const y=208+layout.laneByBoat[n]*34;
    const method=scenario?.method, wide=method==='MAKURI';
    const cut=focus&&(method==='MAKURISASHI'||method==='SASHI');
    const lane=others.indexOf(n);
    const exit=chase.includes(n)?76+chase.indexOf(n)*84:333+(lane%2)*74;
    const endY=chase.includes(n)?65+chase.indexOf(n)*16:38+Math.floor(lane/2)*40;
    const slot=focus?(wide?5:0):ordered.filter(b=>b.n!==leader).findIndex(b=>b.n===n)+(wide?0:1);
    const radius=46+slot*18;
    const late=cut&&method==='MAKURISASHI';
    const arc=' C '+(late?435:357)+' '+y+' '+(late?405:411)+' '+(161+radius)+' 464 '+(161+radius)+
      ' A '+radius+' '+radius+' 0 0 0 464 '+(161-radius)+' C 430 '+(161-radius)+' '+(exit+36)+' '+endY+' '+exit+' '+endY;
    return {...row,x,y,focus,delay:focus?(cut ? .08 : 0):.035+i*.022,
      path:'M '+x+' '+y+' H 275'+arc};
  });
}

// Move the hull along its own path, keeping the number upright even on the return leg.
export function paint(svg,progress){
  if(!svg)return;
  for(const trail of svg.querySelectorAll('[data-trail]')){
    const hull=svg.querySelector('[data-hull="'+trail.dataset.trail+'"]');
    const length=trail.getTotalLength();
    const portion=progress-Number(trail.dataset.lag)*Math.sin(progress*Math.PI);
    const d=length*Math.max(0,Math.min(1,portion));
    const p=trail.getPointAtLength(d), a=trail.getPointAtLength(Math.max(0,d-2)), b=trail.getPointAtLength(Math.min(length,d+2));
    trail.setAttribute('stroke-dasharray',d+' '+(length+2));
    hull.setAttribute('transform','translate('+p.x+' '+p.y+')');
    hull.firstElementChild.setAttribute('transform','rotate('+Math.atan2(b.y-a.y,b.x-a.x)*180/Math.PI+')');
  }
}
