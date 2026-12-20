// Offline only. No changes to the board selector.
export function journeyAudit({board,profiles,quays}){
  const nodes=new Map(board.nodes.map(n=>[n.id,n]));
  const stations=new Map();
  for(const n of board.nodes)for(const q of n.stopIds){
    if(!stations.has(q))stations.set(q,new Set());
    stations.get(q).add(n.name);
  }
  const orders=new Map(profiles.map(p=>[String(p.line.publicCode),p.stops.map(s=>s.name)]));
  const lines={},spots=new Map(),tracks=new Map(),affected=new Set(),visible=new Set();
  const newCounts=()=>({evaluations:0,fresh:0,ambiguous:0,unknown:0,missingDate:0,
    selected:0,reappearances:0,skips:0,returns:0,unclassified:0,openAtEnd:0});
  const group=()=>({trips:new Set(),calls:new Set()});
  const groups=new Map();
  let epoch=0,lastTime;
  const events=[];
  function tick(row,source){
    if(row.error || row.now-lastTime>30000)epoch++;
    lastTime=row.now;
    if(row.error)return;
    const current=new Set();
    for(const d of row.decisions){
      const q=quays[d.index],call=source.payload.data['q'+d.index].estimatedCalls[d.offset];
      const journey=call.serviceJourney;
      const code=String(journey?.journeyPattern?.line?.publicCode);
      if(!orders.has(code))continue;
      const counts=lines[code]??=newCounts();
      const dated=!!(journey.id && call.date);
      const id=dated?JSON.stringify([code,call.date,journey.id]):null;
      const station=stations.get(q)?.size===1?[...stations.get(q)][0]:'?';
      if(!groups.has(code))groups.set(code,group());
      if(d.reason==='directionAmbiguous'||d.reason==='directionUnknown'){
        counts.evaluations++;
        if(!row.source)continue;
        counts.fresh++;
        counts[d.reason==='directionAmbiguous'?'ambiguous':'unknown']++;
        const key=JSON.stringify([code,station,q]);
        if(!spots.has(key))spots.set(key,{...group(),code,station,quay:q,fresh:0});
        const spot=spots.get(key);
        spot.fresh++;
        if(!dated){counts.missingDate++;continue;}
        affected.add(id);
        for(const g of [groups.get(code),spot]){
          g.trips.add(id);
          g.calls.add(JSON.stringify([id,q,call.aimedArrivalTime||call.aimedDepartureTime||null]));
        }
      }
      if(d.reason!=='selected'||!dated)continue;
      counts.selected++;
      current.add(id);
      visible.add(id);
      const node=nodes.get(d.node),name=node.name;
      const prev=tracks.get(id);
      const event={seq:row.seq,now:row.now,id,name,node:d.node,led:d.led,state:d.state,evidence:d.evidence};
      if(prev && prev.epoch===epoch){
        if(prev.missing!=null){
          counts.reappearances++;
          event.missingMs=row.now-prev.missing;
        }
        if(prev.name!==name){
          const order=orders.get(code),a=order.indexOf(prev.name),b=order.indexOf(name);
          if(prev.before===name){counts.returns++;event.returnToPrevious=true;}
          // The canonical line 5 list is incomplete around the ring.
          if(code==='5'||a<0||b<0||order.lastIndexOf(name)!==b||order.lastIndexOf(prev.name)!==a){
            counts.unclassified++;
          }else if(Math.abs(b-a)>1){
            counts.skips++;
            event.intermediateStops=Math.abs(b-a)-1;
          }
        }
      }
      const continuous=prev?.epoch===epoch;
      if(!continuous||prev.node!==d.node||prev.state!==d.state||prev.missing!=null)events.push(event);
      tracks.set(id,{epoch,name,node:d.node,state:d.state,code,
        before:continuous?(prev.name===name?prev.before:prev.name):null});
    }
    for(const [id,t] of tracks){
      if(t.epoch!==epoch){tracks.delete(id);continue;}
      if(!current.has(id)&&t.missing==null){
        t.missing=row.now;
        events.push({seq:row.seq,now:row.now,id,absent:true});
      }
    }
  }
  function result(){
    for(const [code,g] of groups){
      const c=lines[code];
      c.affectedTrips=g.trips.size;
      c.distinctCalls=g.calls.size;
      c.alsoSelected=[...g.trips].filter(id=>visible.has(id)).length;
      c.openAtEnd=[...tracks.values()].filter(t=>t.epoch===epoch&&t.code===code&&t.missing!=null).length;
    }
    const hotspots=[...spots.values()].map(({trips,calls,...meta})=>({...meta,
      affectedTrips:trips.size,distinctCalls:calls.size})).sort((a,b)=>b.distinctCalls-a.distinctCalls);
    return {affectedTrips:affected.size,selectedTrips:visible.size,lines,hotspots};
  }
  return {tick,result,events};
}
