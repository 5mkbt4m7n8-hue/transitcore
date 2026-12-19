// Trondheim V2.38. One caller-owned tracker per ATB stream, before LED grouping.
import {catalogIndex} from './catalog-index.mjs';
import {distance} from '../frame/mapping-support.mjs';
import {mapLedStates} from '../frame/led-mapper.mjs';
import {renderStationFrame} from '../frame/frame-renderer.mjs';

const vector = (a,b) => [(b.lon-a.lon)*111195*Math.cos(a.lat*Math.PI/180), (b.lat-a.lat)*111195];
const valid = p => Number.isFinite(p.lat) && Number.isFinite(p.lon) &&
  Math.abs(p.lat)<=90 && Math.abs(p.lon)<=180;
const last = a => a.at(-1);

function locate(index, history) {
  const p=last(history);
  const near=index.candidates(p.lat,p.lon,0.001,0.003)
    .map(node=>({node,m:distance(node,p)})).filter(x=>x.m<=85)
    .sort((a,b)=>a.m-b.m || a.node.led-b.node.led);
  const [first,second,third]=near;
  if (!first) return {reason:'outside'};
  const result=(candidate,reason)=>({reason,nearest:first.node.led,nearestMeters:first.m,
    node:candidate?.node,meters:candidate?.m});
  // Only a fresh report for the same dated trip may override proximity.
  const reported=near.filter(x=>p.quay && x.node.quayId===p.quay && x.m<=45);
  if (reported.length===1) return result(reported[0],'vm');
  if (first.m>30) return {reason:'outside'};
  // Keep moving points on the map. A GPS visit is an estimate, never proof of boarding.
  const recent=history.filter(q=>p.time-q.time<=90000);
  const dwell=recent.some(q=>p.time-q.time>=5000 && distance(q,p)<=10);
  if (!dwell && first.m>12) return result(null,'approach');
  if (!second || second.m-first.m>=12) return result(first,'proximity');
  if (third && third.m-first.m<12 || first.node.stationId!==second.node.stationId)
    return result(null,'ambiguous');
  // For a close pair, right-hand traffic is useful only with a clear approach
  // and opposing platforms straddling the path. No line-membership filter.
  const prev=recent.findLast(q=>distance(q,p)>=22 && distance(q,p)<=180);
  if (prev && p.time-prev.time<=55000 && second.m-first.m<6) {
    const [x,y]=vector(prev,p), len=Math.hypot(x,y);
    const right=({node})=>{
      const [u,v]=vector(p,node);
      return (y*u-x*v)/len;
    };
    const a=right(first), b=right(second);
    // Do not move a vehicle across a road on the basis of a long diagonal.
    if (Math.abs(a-b)<0.85*distance(first.node,second.node)) return result(null,'ambiguous');
    const suggestion=a>=3 && b<=-3 ? first : b>=3 && a<=-3 && second.m<=30 ? second : null;
    if (suggestion) {
      // An independent recent fix on the same side is required. A bearing alone
      // proved unreliable on sparse samples at bends and intersections.
      const corroborated=recent.some(q=>q.time<p.time && p.time-q.time<=30000 &&
        distance(q,suggestion.node)<=12 &&
        distance(q,suggestion===first ? second.node : first.node)-distance(q,suggestion.node)>=12);
      if (corroborated) return result(suggestion,'motion');
      return {...result(null,'ambiguous'),suggested:suggestion.node.led};
    }
  }
  return result(null,'ambiguous');
}

export function createTrondheimTracker({board,profiles,resolveSequence,audit=false,memoryMs=240000,visibleMs=30000}) {
  if (board.id!=='trondheim-city-lines-catalog' || ![180000,240000].includes(memoryMs) ||
      !Number.isFinite(visibleMs) || visibleMs<=0 || visibleMs>30000) throw Error('Invalid tracker config');
  const index=catalogIndex(board.nodes);
  const lines=new Map(profiles.filter(p=>p.provider?.codespaceId==='ATB').map(p=>[String(p.line.publicCode),p]));
  const tracks=new Map();
  let clock=-Infinity;
  return function update(vehicles,now) {
    if (!Number.isFinite(now) || now<clock) throw Error('Invalid or backwards clock');
    clock=now;
    for (const [id,h] of tracks) {
      while (h.length && now-h[0].time>memoryMs) h.shift();
      if (!h.length) tracks.delete(id);
    }
    const batch=new Map();
    for (const v of vehicles) {
      const id=typeof v.id==="string" ? v.id.trim() : "", time=Date.parse(v.timestamp);
      const p={id,time,lat:v.latitude,lon:v.longitude,line:String(v.publicCode??'').trim(),
        destination:v.destination??'',trip:v.trip??''};
      const vm=v.stopReport;
      if (p.trip && vm?.trip===p.trip && vm.id===id && vm.line===p.line &&
          vm.received<=now && vm.source<=vm.received && vm.arrival<=vm.source &&
          vm.arrival<=time && Math.abs(time-vm.source)<=15000 && now-vm.source<=30000 &&
          vm.departure==null) p.quay=vm.quay;
      if (!id || !p.line || !valid(p) || !Number.isFinite(time) || time>now || now-time>visibleMs) continue;
      const old=batch.get(id);
      if (!old || old.time<time) batch.set(id,p);
      else if (old.time===time && (old.line!==p.line || old.trip!==p.trip || distance(old,p)>1))
        old.conflict=true;
    }
    for (const p of batch.values()) {
      let h=tracks.get(p.id)??[];
      const prev=last(h);
      if (prev && p.time<=prev.time) {
        if (p.time===prev.time && (p.conflict || p.line!==prev.line || p.trip!==prev.trip || distance(prev,p)>1))
          prev.conflict=true;
        continue;
      }
      if (prev && (p.trip!==prev.trip || p.line!==prev.line || prev.conflict || p.conflict ||
          distance(prev,p)>40*(p.time-prev.time)/1000+25)) h=[];
      h.push(p);
      tracks.set(p.id,h.slice(-20));
    }
    const strongest=new Map(), occupantsByLed=new Map(), visible=[];
    for (const h of tracks.values()) {
      const p=last(h);
      if (now-p.time>visibleMs) continue;
      let pos=p.conflict ? {reason:'conflict'} : locate(index,h);
      if (resolveSequence) pos=resolveSequence(h,pos);
      const profile=lines.get(p.line)??{id:null,line:{publicCode:p.line,color:'#94a3b8'}};
      const listed=profile.id ? pos.node?.routes.includes(profile.id) : undefined;
      visible.push({...p,...(audit?{samples:h.slice()}:{}),reason:pos.reason,direction:pos.direction,trail:pos.trail,led:pos.node?.led,suggested:pos.suggested,listed,history:h.length});
      if (!pos.node) continue;
      const id=pos.node.led;
      const item={id,profile,vehicleId:p.id,lat:p.lat,lon:p.lon,updated:p.time,destination:p.destination,
        state:'APPROACHING',meters:pos.meters,routeListedHere:listed,platformEvidence:pos.reason,
        nearestQuayLed:pos.nearest,nearestQuayDistanceMeters:pos.nearestMeters,withinStopRadius:true};
      if (!occupantsByLed.has(id)) occupantsByLed.set(id,[]);
      occupantsByLed.get(id).push(item);
      if (!strongest.has(id) || strongest.get(id).meters>item.meters) strongest.set(id,item);
    }
    return {visible,strongest,occupantsByLed,remembered:tracks.size,now,visibleMs};
  };
}

export function renderTrackingPreview(board,hardware,snapshot) {
  const context={board,hardware,now:snapshot.now,signalPolicy:{fullBrightness:32}};
  const frame=renderStationFrame(context,mapLedStates(context,snapshot));
  for (const item of snapshot.occupantsByLed.values()) for (const bus of item) {
    const seconds=Math.floor((bus.updated+snapshot.visibleMs-snapshot.now)/1000);
    frame.ttlSeconds=Math.min(frame.ttlSeconds,Math.max(0,seconds));
  }
  return frame;
}
