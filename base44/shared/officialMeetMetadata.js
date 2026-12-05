// Meeting labels are display metadata. Never derive the meeting day from a
// calendar-date difference: an explicitly postponed day is not a racing day.
const REVISION='BOAT_MEET_METADATA_1';
const ORIGINS=new Set(['https://boatrace.jp','https://www.boatrace.jp']);
const PATH='/owpc/pc/race/racelist';
const DAY=86400000;
const FIELDS=['grade','series_day','series_total_days','is_final_day','series_start_date','series_end_date'];
const POSTPONED=new Set(['順延','中止順延']);
const dateValid=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)
  &&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const decode=value=>String(value||'').replace(/&(?:amp|nbsp|quot|apos|lt|gt);/gi,entity=>
  ({'&amp;':'&','&nbsp;':' ','&quot;':'"','&apos;':"'",'&lt;':'<','&gt;':'>'}[entity.toLowerCase()]))
  .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi,(entity,hex,decimal)=>{
    const code=parseInt(hex||decimal,hex?16:10);
    return code>0&&code<=0x10ffff?String.fromCodePoint(code):entity;
  });
const attribute=(tag,name)=>tag.match(new RegExp('(?:^|\\s)'+name+'\\s*=\\s*["\']([^"\']*)["\']','i'))?.[1]??null;
const classes=tag=>(attribute(tag,'class')||'').split(/\s+/).filter(Boolean);
const hasClass=(tag,name)=>classes(tag).includes(name);
const text=value=>decode(value.replace(/<[^>]*>/g,' ')).normalize('NFKC').replace(/[\s\u3000]+/g,'').trim();
const asDate=(year,month,day)=>{
  const value=String(year).padStart(4,'0')+'-'+String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
  return dateValid(value)?value:null;
};
const observedTime=value=>typeof value==='string'&&dateValid(value.slice(0,10))
  &&/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)
  &&Number.isFinite(Date.parse(value));

function raceUrl(value,venueCode,raceDate=null){
  if(typeof value!=='string'||!value.trim())return null;
  let url;try{url=new URL(decode(value),'https://boatrace.jp');}catch{return null;}
  if(!ORIGINS.has(url.origin)||url.username||url.password||url.hash||url.pathname!==PATH)return null;
  if([...url.searchParams].length!==3||['rno','jcd','hd'].some(key=>url.searchParams.getAll(key).length!==1)
    ||url.searchParams.get('jcd')!==venueCode||!/^([1-9]|1[0-2])$/.test(url.searchParams.get('rno')||''))return null;
  const hd=url.searchParams.get('hd');
  if(!/^\d{8}$/.test(hd||''))return null;
  const date=hd.slice(0,4)+'-'+hd.slice(4,6)+'-'+hd.slice(6,8);
  if(!dateValid(date)||raceDate!==null&&date!==raceDate)return null;
  return {date,number:Number(url.searchParams.get('rno'))};
}

function racingDay(label){
  if(label==='初日')return 1;
  const match=/^([1-9]|[12]\d|3[01])日目$/.exec(label);
  return match?Number(match[1]):null;
}

function gradeFromHeading(document){
  const headings=[...document.matchAll(/<(?:div|h[1-6])\b([^>]*)>/gi)]
    .filter(match=>hasClass(match[1],'heading2_title'));
  if(headings.length!==1)return null;
  // Unknown styling is not evidence for an ordinary meeting. In particular,
  // the explicit is-ippan marker is required before returning 一般.
  // is-G1a is PG1: the official 2026 Masters Championship card uses that class
  // (/owpc/pc/race/racelist?rno=1&jcd=17&hd=20260426), and the official schedule
  // (/owpc/pc/site/news/2025/07/44240/) explicitly lists that event as プレミアムG1.
  const markers=classes(headings[0][1]).filter(value=>/^is-(?:SG|PG1|G[123]|ippan)/i.test(value));
  const known={
    'is-sg':'SG','is-sga':'SG','is-sgb':'SG',
    'is-pg1':'PG1','is-pg1a':'PG1','is-pg1b':'PG1',
    'is-g1':'G1','is-g1a':'PG1','is-g1b':'G1',
    'is-g2':'G2','is-g2a':'G2','is-g2b':'G2',
    'is-g3':'G3','is-g3a':'G3','is-g3b':'G3','is-ippan':'一般',
  };
  if(!markers.length||markers.some(value=>!known[value.toLowerCase()]))return null;
  const grades=new Set(markers.map(value=>known[value.toLowerCase()]));
  return grades.size===1?[...grades][0]:null;
}

function readTabs(document){
  const groups=[...document.matchAll(/<ul\b([^>]*)>([\s\S]*?)<\/ul\s*>/gi)]
    .filter(match=>hasClass(match[1],'tab2_tabs'));
  if(groups.length!==1||/<ul\b/i.test(groups[0][2]))return null;
  const body=groups[0][2],items=[...body.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li\s*>/gi)];
  if(!items.length||items.length>32||items.length!==(body.match(/<li\b/gi)||[]).length
    ||items.length!==(body.match(/<\/li\s*>/gi)||[]).length)return null;
  const tabs=[];
  for(const item of items){
    const inners=[...item[2].matchAll(/<(a|span)\b([^>]*)>/gi)].filter(match=>hasClass(match[2],'tab2_inner'));
    const label=/^(\d{1,2})月(\d{1,2})日(.*)$/.exec(text(item[2]));
    if(inners.length!==1||!label)return null;
    const href=attribute(inners[0][2],'href');
    if(inners[0][1].toLowerCase()==='a'&&href===null)return null;
    tabs.push({month:Number(label[1]),day:Number(label[2]),label:label[3],active:hasClass(item[1],'is-active2'),href});
  }
  return tabs;
}

function assignDates(tabs,activeIndex,raceDate,venueCode){
  const current=tabs[activeIndex];
  if(current.month!==Number(raceDate.slice(5,7))||current.day!==Number(raceDate.slice(8,10)))return false;
  current.date=raceDate;
  for(const direction of [-1,1])for(let index=activeIndex+direction;index>=0&&index<tabs.length;index+=direction){
    const adjacent=tabs[index-direction].date;
    let year=Number(adjacent.slice(0,4)),date=asDate(year,tabs[index].month,tabs[index].day);
    if(!date)return false;
    if(direction===1?date<=adjacent:date>=adjacent){year+=direction;date=asDate(year,tabs[index].month,tabs[index].day);}
    if(!date||Math.abs(Date.parse(date)-Date.parse(raceDate))>62*DAY)return false;
    tabs[index].date=date;
  }
  if(Date.parse(tabs.at(-1).date)-Date.parse(tabs[0].date)>62*DAY)return false;
  for(const tab of tabs)if(tab.href!==null){
    const identity=raceUrl(tab.href,venueCode,tab.date);
    if(!identity)return false;
  }
  return true;
}

function currentRaceLinksMatch(document,raceDate,venueCode){
  const headers=[...document.matchAll(/<thead\b[^>]*>([\s\S]*?)<\/thead\s*>/gi)]
    .map(match=>[...match[1].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)])
    .filter(links=>links.some(link=>(attribute(link[1],'href')||'').includes('/race/racelist')));
  if(headers.length!==1||headers[0].length!==12)return false;
  return headers[0].every((link,index)=>{
    const identity=raceUrl(attribute(link[1],'href'),venueCode,raceDate);
    return identity?.number===index+1&&text(link[2])===(index+1)+'R';
  });
}

/** Verified fields only. A missing grade/label never overwrites an existing
 * field with a guess or null. Consumers must honor source.verified_fields. */
export function parseOfficialMeetMetadata(html,{raceDate,venueCode,sourceUrl,fetchedAt}={}){
  const code=typeof venueCode==='string'||Number.isInteger(venueCode)?String(venueCode).padStart(2,'0'):'';
  if(!dateValid(raceDate)||!/^(?:0[1-9]|1\d|2[0-4])$/.test(code)||!observedTime(fetchedAt)
    ||typeof sourceUrl!=='string'||!/^https:\/\//.test(sourceUrl)||!raceUrl(sourceUrl,code,raceDate))return null;
  if(typeof html!=='string'||!html.trim()||html.length>512*1024)return null;
  const document=html.replace(/<!--[\s\S]*?(?:-->|$)/g,'')
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
  const tabs=readTabs(document);
  if(!tabs||!currentRaceLinksMatch(document,raceDate,code))return null;
  const active=tabs.map((tab,index)=>tab.active?index:-1).filter(index=>index>=0);
  if(active.length!==1||!assignDates(tabs,active[0],raceDate,code))return null;
  const selected=tabs[active[0]],currentDay=racingDay(selected.label),out={};
  const grade=gradeFromHeading(document);
  if(grade!==null)out.grade=grade;
  if(currentDay!==null){out.series_day=currentDay;out.is_final_day=false;}
  else if(selected.label==='最終日')out.is_final_day=true;
  const starts=tabs.filter(tab=>racingDay(tab.label)===1),ends=tabs.filter(tab=>tab.label==='最終日');
  if(starts.length===1&&tabs.slice(0,tabs.indexOf(starts[0])).every(tab=>POSTPONED.has(tab.label)))out.series_start_date=starts[0].date;
  if(ends.length===1&&ends[0]===tabs.at(-1))out.series_end_date=ends[0].date;
  const racing=tabs.filter(tab=>!POSTPONED.has(tab.label));
  // The last labelled day contributes one, after a complete 1..N-1 sequence.
  // Unlabelled/cancelled/duplicated days do not supply a guessed total.
  const complete=racing.length>=2&&ends.length===1&&racing.at(-1)===ends[0]&&ends[0]===tabs.at(-1)
    &&racing.slice(0,-1).every((tab,index)=>racingDay(tab.label)===index+1);
  if(complete){
    out.series_total_days=racing.length;
    if(selected.label==='最終日')out.series_day=racing.length;
  }
  const verified=FIELDS.filter(field=>Object.hasOwn(out,field));
  if(!verified.length)return null;
  out.series_metadata_source={provider:'BOATRACE_OFFICIAL',revision:REVISION,race_date:raceDate,venue_code:code,
    source_url:sourceUrl,fetched_at:fetchedAt,verified_fields:verified};
  return out;
}
