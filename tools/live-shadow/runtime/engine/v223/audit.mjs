import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {SiriHistory,stopPairs} from './recovery.mjs';
const load = p=>JSON.parse(readFileSync(p,'utf8'));

export function assess(lock, pairs, ttl) {
  const concurrent = pairs.filter(p=>p.availableAt<=lock.at && p.end>=lock.at-ttl);
  const later = pairs.filter(p=>p.start>lock.at);
  const same = list=>list.find(p=>p.direction===lock.direction)??null;
  const incompatible = [...concurrent,...later].filter(p=>p.direction!==lock.direction);
  const concurrentSupport=same(concurrent), laterSupport=same(later);
  const category = incompatible.length ? 'ubekreftet' : concurrentSupport ? 'samtidig' : laterSupport ? 'etterfolgende' : 'ubekreftet';
  return {category,concurrentSupport,laterSupport,conflict:incompatible[0]??null,
    mixedEvidence:Boolean(incompatible.length&&(concurrentSupport||laterSupport))};
}

export function runAudit(input, replay, config) {
  const ordered=input.packets.filter(p=>p.service==='vm').sort((a,b)=>a.receivedAt-b.receivedAt);
  return replay.results.map(r=>{
    const start=Date.parse(r.start)/1000, end=Date.parse(r.end)/1000;
    const line=r.line.split('_').at(-1);
    const patterns=config.lines[line].patterns.filter(p=>['inbound','outbound'].includes(p.directionType)
      && p.quays.length>=2 && p.quays.every(q=>/^NSR:Quay:\d+$/.test(q)));
    const h=new SiriHistory(r), events=new Set();
    const sameVehicle=row=>row.vehicle===r.vehicle&&row.line===r.line;
    for (const packet of ordered) {
      if(packet.receivedAt<start||packet.receivedAt>end) continue;
      const rows=packet.rows.filter(sameVehicle);
      const conflicts=rows.filter(row=>row.recordedAt>=h.latest&&row.recordedAt<=packet.receivedAt
        &&(row.trip!==r.trip||row.day!==r.day||row.cancelled));
      if(conflicts.length){h.ingest(conflicts.at(-1),packet);continue;}
      for(const row of rows) h.ingest(row,packet);
      for(const call of h.calls.values()) events.add(call);
    }
    const excluded=new Set(r.recoveries.flatMap(x=>[x.first.quay,x.second.quay]));
    const calls=[...events].filter(c=>!excluded.has(c.quay));
    const pairs=calls.flatMap(a=>calls.flatMap(b=>{
      const pair=stopPairs(a,b,patterns)[0];
      return pair ? [{direction:patterns[pair[0]].directionType,
        availableAt:Math.max(a.receivedAt,b.receivedAt),start:a.arrival,end:b.departure,
        quays:[a.quay,b.quay],files:[a.file,b.file]}] : [];
    })).sort((a,b)=>a.availableAt-b.availableAt);
    const firstGps=r.decisions[0]??null;
    const rawGps = input.packets.filter(p=>p.service==='gps'&&p.receivedAt>=start&&p.receivedAt<=end)
      .sort((a,b)=>a.receivedAt-b.receivedAt).flatMap(p=>p.rows.filter(g=>{
        const sj=g.serviceJourney, dj=g.datedServiceJourney;
        const ids=[sj?.id,dj?.id,dj?.serviceJourney?.id].filter(Boolean);
        const dates=[sj?.date,dj?.operatingDay].filter(Boolean);
        return g.vehicleId===r.vehicle&&g.line?.publicCode===line
          &&ids.length&&ids.every(x=>x===r.trip)&&dates.length&&dates.every(x=>x===r.day);
      }).map(g=>({file:p.file,receivedAt:p.receivedAt,sourceAt:g.lastUpdated??null})))[0]??null;
    const arms={};
    for(const arm of ['A','B']){
      const locks=r.decisions.filter(d=>d[arm].accepted&&d[arm].locked).map(d=>({
        at:d.receivedAt,direction:d[arm].direction,kind:'GPS',file:d.file}));
      if(arm==='B') locks.push(...r.recoveries.map(x=>({at:x.receivedAt,direction:x.direction,kind:'recovery'})));
      locks.sort((a,b)=>a.at-b.at);
      const evaluated=locks.map(l=>({...l,...assess(l,pairs,r.ttl)}));
      arms[arm]={firstAcceptedGps:r.decisions.find(d=>d[arm].accepted)??null,
        firstLock:evaluated[0]??null,firstSupported:evaluated.find(l=>l.category!=='ubekreftet')??null,
        firstRetrospectivelySupported:evaluated.find(l=>l.category==='etterfolgende')??null,
        categories:Object.fromEntries(['samtidig','etterfolgende','ubekreftet'].map(k=>[k,evaluated.filter(l=>l.category===k).length])),
        conflicts:evaluated.filter(l=>l.conflict).length,
        subsequentSupportedGps:evaluated.filter(l=>l.kind==='GPS'&&l.category!=='ubekreftet'
          &&l.at>(locks[0]?.at??Infinity)).length, accepted:r.totals[arm].accepted, locks:evaluated};
    }
    const recoveryAt=r.recoveries[0]?.receivedAt;
    return {window:r.window,vehicle:r.vehicle,trip:r.trip,day:r.day,line,ttl:r.ttl,firstRawGpsObservation:rawGps,firstQualifiedGps:firstGps,
      firstIndependentSiriSupport:pairs[0]??null,
      earlierEvidenceAtRecovery:recoveryAt===undefined?null:pairs.filter(p=>p.availableAt<=recoveryAt),
      firstGpsAfterRecovery:recoveryAt===undefined?null:r.decisions.find(d=>d.receivedAt>recoveryAt)??null,
      supportedGpsAfterRecovery:recoveryAt===undefined?null:Object.fromEntries(['A','B'].map(arm=>[
        arm,arms[arm].locks.filter(l=>l.kind==='GPS'&&l.category!=='ubekreftet'&&l.at>recoveryAt).length])),
      candidates:r.candidates,recoveries:r.recoveries,arms};
  });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [input,replay,output]=process.argv.slice(2);
  const config=load(new URL('./TransitCore/config/gps/atb-journey-patterns-1-11.json',import.meta.url));
  const rows=runAudit(load(input),load(replay),config);
  writeFileSync(output,JSON.stringify({session:load(input).session??null,radiusMeters:85,rows},null,2));
}
