// Shadow replay only. In board convention B runs from Sognsvann toward Vestli.
const path='Sognsvann|Kringsjå|Holstein|Østhorn|Tåsen|Berg|Ullevål stadion|Forskningsparken|Blindern|Majorstuen|Nationaltheatret|Stortinget|Jernbanetorget|Grønland|Tøyen|Carl Berners plass|Sinsen|Storo|Nydalen|Ullevål stadion|Forskningsparken|Blindern|Majorstuen|Nationaltheatret|Stortinget|Jernbanetorget|Grønland|Tøyen|Carl Berners plass|Hasle|Økern|Risløkka|Vollebekk|Linderud|Veitvet|Rødtvet|Kalbakken|Ammerud|Grorud|Romsås|Rommen|Stovner|Vestli'.split('|');
const edges=new Set(path.slice(1).map((b,i)=>path[i]+'|'+b));
export function resolver(targets,ttl){
  const memory=new Map();
  return (payload,now)=>{
    for(const [id,items] of memory){
      for(const [k,v] of items)if(!ttl||now<v.now||now-v.now>ttl)items.delete(k);
      if(!items.size)memory.delete(id);
    }
    const current=new Map();
    for(const [index,{nodes}] of targets.entries()){
      const names=new Set(nodes.filter(n=>n.routes.includes('rut-metro-5-live')).map(n=>n.name));
      if(names.size!==1)continue;
      const [name]=names;
      for(const call of payload.data['q'+index].estimatedCalls){
        const j=call.serviceJourney,line=j?.journeyPattern?.line;
        if(!call.date||!j?.id||String(line?.publicCode)!=='5'||line.id!=='RUT:Line:5')continue;
        const time=Date.parse(call.aimedDepartureTime||call.aimedArrivalTime);
        if(!Number.isFinite(time))continue;
        const id=JSON.stringify([call.date,j.id]),key=name+'|'+time;
        if(!memory.has(id))memory.set(id,new Map());
        const items=memory.get(id);
        if(call.cancellation||call.predictionInaccurate||!call.realtime){items.delete(key);continue;}
        const point={name,time,now};
        items.set(key,point);
        current.set(call,{point,items});
      }
    }
    return (call,nodes)=>{
      const entry=current.get(call);
      if(!entry)return;
      const {point,items}=entry,sides=new Set();
      for(const other of items.values()){
        const delta=other.time-point.time;
        if(!delta||Math.abs(delta)>240000)continue;
        const [a,b]=delta>0?[point.name,other.name]:[other.name,point.name];
        if(edges.has(a+'|'+b))sides.add('B');
        if(edges.has(b+'|'+a))sides.add('A');
      }
      if(sides.size!==1)return;
      const candidates=nodes.filter(n=>n.name===point.name&&sides.has(n.directionSide)&&n.routes.includes('rut-metro-5-live'));
      if(candidates.length===1)return candidates[0];
    };
  };
}
