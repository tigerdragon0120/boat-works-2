// Public forecast inputs are read with the authenticated invoking principal.
// Archive/projection writes and private evidence retain service-role permissions.
// This prevents public reads, generation, and background research from all
// exhausting the same service-role read quota. No RLS rule is widened.
const PUBLIC_INPUTS=new Set(['Race','RaceEntry','RaceResult','OddsSnapshot','V8RaceForecast','V8ForecastReadModel']);
const READ_METHODS=new Set(['get','list','filter','count','aggregate']);
export function operationalReadClient(client){
  if(!client?.entities||!client?.asServiceRole?.entities)return client;
  const original=client.asServiceRole,cache=new Map();
  const entities=new Proxy(original.entities,{get(target,name){
    if(!PUBLIC_INPUTS.has(name))return target[name];
    if(!cache.has(name))cache.set(name,new Proxy(target[name],{get(entity,method){
      const owner=READ_METHODS.has(method)?client.entities[name]:entity;
      const value=owner[method];return typeof value==='function'?value.bind(owner):value;
    }}));
    return cache.get(name);
  }});
  const service=new Proxy(original,{get(target,name){return name==='entities'?entities:Reflect.get(target,name);}});
  return new Proxy(client,{get(target,name){return name==='asServiceRole'?service:Reflect.get(target,name);}});
}