import {readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createTrondheimTracker,renderTrackingPreview} from '../../core/engines/trondheim-tracker.mjs';
import {normalizeEnturVehicle} from '../../core/providers/entur/entur-normalizer.mjs';
import board from '../../config/boards/trondheim-city-lines-catalog.json' with {type:'json'};

const [root,output]=process.argv.slice(2);
if (!root) throw Error('Expected root containing YYYY-MM-DD/opptak/session/rounds.json');
const read=p=>JSON.parse(readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const profiles=board.routes.map(id=>read(new URL('../../config/routes/'+id+'.json',import.meta.url)));
const hardware={leds:board.leds,assignments:board.nodes.map(n=>({logicalLed:n.led,physicalLed:n.led}))};
const byLed=new Map(board.nodes.map(n=>[n.led,n]));
const packets=[], vm=new Map();
const key=(id,line,trip)=>JSON.stringify([id,line,trip]);
let sessions=0;
for (const day of readdirSync(root).filter(d=>/^\d{4}-\d\d-\d\d$/.test(d))) {
  const base=join(root,day,'opptak');
  for (const folder of readdirSync(base,{withFileTypes:true}).filter(f=>f.isDirectory())) {
    const path=join(base,folder.name);
    sessions++;
    for (const {capture:c} of read(join(path,'rounds.json'))) {
      if (!c?.rawComplete || c.httpStatus!==200) continue;
      const at=Date.parse(c.responseReceivedAt);
      if (!Number.isFinite(at)) continue;
      if (c.service==='gps' && /^gps-\d+\.json$/.test(c.rawFile))
        packets.push({at,path:join(path,c.rawFile)});
      if (c.service==='vm') for (const r of c.observations??[]) {
        if (!r.tripId || !r.serviceDate || !r.quay || !r.actualArrival) continue;
        const k=key(r.vehicleId,r.line?.split('_').at(-1),r.serviceDate+'/'+r.tripId);
        if (!vm.has(k)) vm.set(k,[]);
        vm.get(k).push({at,source:Date.parse(r.sourceAt),departed:r.actualDeparture!=null,start:Date.parse(r.actualArrival),end:Date.parse(r.actualDeparture),quay:r.quay});
      }
    }
  }
}
if (!packets.length) throw Error('No complete GPS packets');
const trackers=[180,240].map(ttl=>createTrondheimTracker({board,profiles,memoryMs:ttl*1000}));
const report={sessions,packets:packets.length,observations:0,sharedLedFrames:0,secondary:0,
  offRouteCandidates:0,unlistedLine:0,reasons:{},vmReasons:{},vm:{agree:0,disagree:0,unresolved:0},ttlDifferences:0};
const seen=new Map(), frames=[];
for (const {at,path} of packets.sort((a,b)=>a.at-b.at)) {
  const vehicles=read(path).data.vehicles.map(raw=>{
    const v=normalizeEnturVehicle(raw);
    const j=raw.serviceJourney;
    v.trip=j?.date && j.id ? j.date+'/'+j.id : '';
    // The later VM interval used for scoring is never fed back to the tracker.
    const known=(vm.get(key(v.id,v.publicCode,v.trip))??[])
      .filter(r=>r.at<=at && at-r.source<=30000 && r.source<=r.at);
    const latest=Math.max(...known.map(r=>r.source));
    const reports=known.filter(r=>r.source===latest);
    if (reports.length && reports.every(r=>!r.departed && r.quay===reports[0].quay)) {
      const r=reports[0];
      v.stopReport={trip:v.trip,id:v.id,line:v.publicCode,source:r.source,received:r.at,
        arrival:r.start,quay:r.quay};
    }
    return v;
  });
  const [short,snapshot]=trackers.map(update=>update(vehicles,at));
  const shortLed=new Map(short.visible.map(v=>[v.id,v.led]));
  const frame=renderTrackingPreview(board,hardware,snapshot);
  for (const led of frame.leds) if (led.occupants.length>1) {
    report.sharedLedFrames++;
    report.secondary+=led.occupants.length-1;
  }
  for (const p of snapshot.visible) {
    if (shortLed.get(p.id)!==p.led) report.ttlDifferences++;
    if (seen.get(p.id)===p.time) continue;
    seen.set(p.id,p.time);
    report.observations++;
    report.reasons[p.reason]=(report.reasons[p.reason]??0)+1;
    if (p.listed===false) report.offRouteCandidates++;
    if (p.led!=null && p.listed==null) report.unlistedLine++;
    const rows=vm.get(key(p.id,p.line,p.trip))??[];
    const quays=new Set(rows.filter(r=>r.at>at && r.start<=p.time && p.time<=r.end).map(r=>r.quay));
    if (quays.size===1) {
      const verdict=p.led==null?'unresolved':quays.has(byLed.get(p.led).quayId)?'agree':'disagree';
      if (verdict==='disagree') p.vmMismatch=[...quays][0];
      report.vm[verdict]++;
      const k=p.reason+'-'+verdict;
      report.vmReasons[k]=(report.vmReasons[k]??0)+1;
    }
  }
  if (output) frames.push([at,snapshot.visible.map(p=>[p.id,p.line,p.lat,p.lon,p.reason,p.led,p.listed,p.time,p.vmMismatch])]);
}
console.log(JSON.stringify(report,null,2));
if (output) {
  const nodes=board.nodes.map(n=>[n.led,n.name,n.lat,n.lon,n.quayId]);
  const template=readFileSync(new URL('./preview.html',import.meta.url),'utf8');
  writeFileSync(output,template.replace('/*DATA*/null',()=>JSON.stringify({nodes,frames}).replaceAll('<','\\u003c')));
}
