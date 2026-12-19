import {readFileSync} from 'node:fs';
import board from '../../config/boards/trondheim-city-lines-catalog.json' with {type:'json'};
import patterns from '../../config/gps/atb-journey-patterns-1-11.json' with {type:'json'};
import {createTrondheimTracker} from '../../core/engines/trondheim-tracker.mjs';
import {combinedResolver} from '../../core/engines/trondheim-sequence.mjs';
import {interpretStationVehicles} from '../../core/engines/position-interpretation.mjs';
import {normalizeEnturVehicle} from '../../core/providers/entur/entur-normalizer.mjs';

const profiles=board.routes.map(id=>JSON.parse(readFileSync(new URL('../../config/routes/'+id+'.json',import.meta.url))))
  .filter(p=>p.provider?.codespaceId==='ATB');
const nodes=new Map(board.nodes.map(n=>[n.led,n]));
const key=(id,line,trip)=>JSON.stringify([id,line,trip]);
const pilot=line=>line==='1'||line==='11';
const verdict=(led,q)=>led==null?'unknown':nodes.get(led)?.quayId===q?'agree':'disagree';

export function monitor(log=()=>{}) {
  const tracker=recovery=>createTrondheimTracker({board,profiles,resolveSequence:combinedResolver(board,patterns.lines,recovery)});
  const current=tracker(false), candidate=tracker(true);
  const state={gps:0,vm:0,errors:0,first:0,last:0,lastVM:0,rows:[],changes:0,corrections:0,
    scores:Object.fromEntries(['catalog','v239','v2391'].map(k=>[k,{agree:0,disagree:0,unknown:0}])),recent:[]};
  let pending=[],reports=new Map(),seen=new Map();
  function record(event) {
    log(event);
    state.recent.unshift(event);
    state.recent.length=Math.min(50,state.recent.length);
  }
  function ingest({kind,rows,at,error}) {
    pending=pending.filter(p=>at-p.at<=240000);
    if (error) {
      state.errors++;
      state[kind+'Error']=error;
      record({at,type:kind+' feil '+error});
      return;
    }
    state[kind+'Error']=null;
    state[kind]++;
    if (kind==='vm') {
      state.lastVM=at;
      reports=new Map();
      for (const r of rows) {
        if (!r.day||!r.trip||!r.vehicle||r.cancelled||!r.quay) continue;
        const line=r.line.split('_').at(-1), trip=r.day+'/'+r.trip;
        const k=key(r.vehicle,line,trip);
        if (!reports.has(k)) reports.set(k,[]);
        reports.get(k).push({line,trip,id:r.vehicle,quay:r.quay,received:at,source:Date.parse(r.recordedAt),
          arrival:Date.parse(r.actualArrival),departure:r.actualDeparture==null?null:Date.parse(r.actualDeparture)});
      }
      pending=pending.filter(p=>{
        if (p.at>=at) return true;
        const qs=new Set((reports.get(p.k)??[]).filter(r=>r.departure!=null && r.arrival<=p.time &&
          p.time<=r.departure && r.departure<=at).map(r=>r.quay));
        if (qs.size!==1) return true;
        const [quay]=qs;
        for (const name of Object.keys(state.scores)) state.scores[name][verdict(p[name],quay)]++;
        if (verdict(p.v2391,quay)==='disagree') record({...p,k:undefined,type:'SIRI-avvik',quay,checked:at});
        return false;
      });
      return;
    }
    state.first ||= at;
    state.last=at;
    const vehicles=rows.map(raw=>{
      const v=normalizeEnturVehicle(raw),j=raw.serviceJourney;
      v.trip=j?.date&&j.id?j.date+'/'+j.id:'';
      const matches=reports.get(key(v.id,v.publicCode,v.trip))??[];
      if (matches.length===1) v.stopReport=matches[0];
      return v;
    });
    const catalog=new Map();
    const legacy=interpretStationVehicles({board,profiles,vehicles,now:at});
    for (const [led,buses] of legacy.occupantsByLed) for (const b of buses) catalog.set(b.vehicleId,led);
    const old=new Map(current(vehicles,at).visible.map(p=>[p.id,p.led]));
    const latest=new Map(vehicles.map(v=>[v.id,Date.parse(v.timestamp)]));
    const valid=new Set();
    state.rows=candidate(vehicles,at).visible.map(p=>{
      const n=nodes.get(p.led);
      const row={at,id:p.id,line:p.line,time:p.time,station:n?.name,catalog:catalog.get(p.id),
        v239:old.get(p.id),v2391:p.led,reason:p.reason,listed:p.listed};
      valid.add(p.id);
      if (seen.get(p.id)!==p.time && latest.get(p.id)===p.time && pilot(p.line)) {
        seen.set(p.id,p.time);
        if (p.trip) pending.push({...row,k:key(p.id,p.line,p.trip)});
        if (row.v239!==row.v2391) state.corrections++;
        if (row.catalog!==p.led && p.led!=null && row.catalog!=null || row.v239!==p.led) {
          state.changes++;
          record({...row,type:'Ulikt valg'});
        }
      }
      return row;
    });
    for (const id of seen.keys()) if (!valid.has(id)) seen.delete(id);
  }
  return {ingest,view:now=>({...state,now,rows:state.rows.filter(p=>now-p.time<=30000),
    pending:pending.filter(p=>now-p.at<=240000).length})};
}
