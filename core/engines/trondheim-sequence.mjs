import {distance} from '../frame/mapping-support.mjs';
import {catalogIndex} from './catalog-index.mjs';

// Use StopPlaces for the sequence. Quays are the output, never the prior votes.
export function sequenceResolver(board, lines, depth=3,skipWeak=false) {
  if (![2,3].includes(depth)) throw Error('Expected AB or ABC');
  const index=catalogIndex(board.nodes);
  const nodes=new Map(board.nodes.map(n=>[n.quayId,n]));
  const boardByLed=new Map(board.nodes.map(n=>[n.led,n]));
  const routes=new Map(Object.entries(lines).map(([line,{patterns}])=>[line,
    patterns.map(p=>({direction:p.directionType, stops:p.quays.map(q=>nodes.get(q))}))]));
  const cache=new WeakMap();
  function station(point) {
    if (cache.has(point)) return cache.get(point);
    let best=85, id;
    for (const n of index.candidates(point.lat,point.lon,.0012,.003)) {
      const d=distance(n,point);
      if (d<best) { best=d; id=n.stationId; }
    }
    // A nearby stop from another line may be alongside the road. Never
    // discard a close fix or a source-reported stop as a detour barrier.
    if (skipWeak && id && best>30 && !point.quay &&
        !index.stations.get(id).some(n=>n.routes.includes('atb-bus-'+point.line+'-live'))) id=undefined;
    cache.set(point,id);
    return id;
  }
  return (history,pos)=>{
    const p=history.at(-1), patterns=routes.get(p.line);
    if (!patterns || !p.trip || p.quay || !['proximity','ambiguous'].includes(pos.reason)) return pos;
    const origin=pos.node??boardByLed.get(pos.nearest);
    if (!origin?.routes.includes('atb-bus-'+p.line+'-live') || (pos.reason==='ambiguous' && pos.nearestMeters>12)) return pos;
    const trail=[origin.stationId];
    for (let i=history.length-2;i>=0 && trail.length<depth;i--) {
      const id=station(history[i]);
      if (id && id!==trail.at(-1)) trail.push(id);
    }
    if (new Set(trail).size!==depth) return pos;
    const votes=new Map();
    for (const {direction,stops} of patterns) {
      for (let i=0;i<stops.length;i++) {
        const target=stops[i];
        if (target?.stationId!==trail[0]) continue;
        let cursor=i;
        for (const id of trail.slice(1)) {
          const prev=cursor;
          while (--cursor>=0 && stops[cursor]?.stationId!==id) {}
          if (cursor<0 || prev-cursor>6) { cursor=-1; break; }
        }
        if (cursor>=0) votes.set(direction+'/'+target.quayId,{target,direction});
      }
    }
    if (votes.size!==1) return pos;
    const [{target,direction}]=votes.values();
    const meters=distance(p,target);
    if (meters>85 || !target.routes.includes('atb-bus-'+p.line+'-live')) return pos;
    return {...pos,node:target,meters,reason:depth===3?'abc':'ab',direction,trail:trail.reverse()};
  };
}

// Prefer three ordered stations. Never count a second observation at the
// same station as progress. A unique pair can supply a provisional direction.
export function combinedResolver(board,lines,allowRecovery=false) {
  const pair=sequenceResolver(board,lines,2);
  const triple=sequenceResolver(board,lines,3);
  const recovery=allowRecovery && sequenceResolver(board,lines,2,true);
  return (history,pos)=>{
    const confirmed=triple(history,pos);
    const result=confirmed===pos ? pair(history,pos) : confirmed;
    if (!recovery || result!==pos || pos.reason!=='proximity') return result;
    const alternative=recovery(history,pos);
    return alternative===pos ? pos : {...alternative,reason:'recovered'};
  };
}
