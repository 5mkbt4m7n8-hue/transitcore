import {readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createTrondheimTracker,renderTrackingPreview} from '../../core/engines/trondheim-tracker.mjs';
import {normalizeEnturVehicle} from '../../core/providers/entur/entur-normalizer.mjs';
import board from '../../config/boards/trondheim-city-lines-catalog.json' with {type:'json'};

import patterns from '../../config/gps/atb-journey-patterns-1-11.json' with {type:'json'};
import {sequenceResolver,combinedResolver} from '../../core/engines/trondheim-sequence.mjs';
const args=process.argv.slice(2);
import {distance} from '../../core/frame/mapping-support.mjs';
const recover=args.includes('--recover');
const audit=args.includes('--audit');
const cases=[];
const compare=recover || audit || args.includes('--abc');
const [root,output]=args.filter(a=>a!=='--abc' && a!=='--audit' && a!=='--recover');
const strategies=['base','ab','abc','combined'];
const stats=Object.fromEntries(strategies.map(k=>[k,{chosen:0,agree:0,disagree:0,unknown:0,fixed:0,broken:0,addedRight:0,addedWrong:0}]));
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
const make=(ttl,depth)=>createTrondheimTracker({board,profiles,audit:audit && depth===4 && ttl===240,memoryMs:ttl*1000,
  resolveSequence:depth===4 ? combinedResolver(board,patterns.lines,recover) : depth && sequenceResolver(board,patterns.lines,depth)});
const trackers=compare?[make(180,4),make(240,4),make(240),make(240,2),make(240,3)]:[make(180),make(240)];
const report={sessions,packets:packets.length,observations:0,sharedLedFrames:0,secondary:0,
  offRouteCandidates:0,unlistedLine:0,reasons:{},vmReasons:{},vm:{agree:0,disagree:0,unresolved:0},ttlDifferences:0};
const days={};
const delta={changed:0,corrected:0,regressed:0,unverified:0};
const previous=recover && makePrevious();
function makePrevious() {
  return createTrondheimTracker({board,profiles,resolveSequence:combinedResolver(board,patterns.lines)});
}
const names=new Map(board.nodes.map(n=>[n.stationId,n.name]));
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
  const [short,snapshot,base,ab,abc]=trackers.map(update=>update(vehicles,at));
  const alternatives=[base,ab,abc].map(s=>new Map(s?.visible.map(p=>[p.id,p])));
  const prior=recover && new Map(previous(vehicles,at).visible.map(v=>[v.id,v]));
  const shortLed=new Map(short.visible.map(v=>[v.id,v.led]));
  const frame=renderTrackingPreview(board,hardware,snapshot);
  for (const led of frame.leds) if (led.occupants.length>1) {
    report.sharedLedFrames++;
    report.secondary+=led.occupants.length-1;
  }
  for (const p of snapshot.visible) {
    if (shortLed.get(p.id)!==p.led) report.ttlDifferences++;
    if (compare) p.original=alternatives[0].get(p.id)?.led;
    if (seen.get(p.id)===p.time) continue;
    seen.set(p.id,p.time);
    report.observations++;
    report.reasons[p.reason]=(report.reasons[p.reason]??0)+1;
    if (p.listed===false) report.offRouteCandidates++;
    if (p.led!=null && p.listed==null) report.unlistedLine++;
    const rows=vm.get(key(p.id,p.line,p.trip))??[];
    const quays=new Set(rows.filter(r=>r.at>at && r.start<=p.time && p.time<=r.end).map(r=>r.quay));
    if (compare && ['1','11'].includes(p.line)) {
      const variants=[...alternatives.map(m=>m.get(p.id)),p];
      const before=variants[0];
      if (before.listed===false && variants.some(v=>v.led!==before.led)) throw Error('Detour changed');
      const day=new Date(at).toLocaleDateString('sv-SE',{timeZone:'Europe/Oslo'});
      const daily=days[day]??={before:0,after:0,changed:0,added:0};
      if (before.led!==p.led) daily[before.led==null?'added':'changed']++;
      const check=v=>v.led==null?'unknown':quays.has(byLed.get(v.led).quayId)?'agree':'disagree';
      if (recover) {
        const old=prior.get(p.id);
        if (old.led!==p.led) {
          if (old.led==null || p.led==null || old.listed===false) throw Error('Coverage changed');
          delta.changed++;
          if (quays.size===1 && check(p)==='agree') delta.corrected++;
          else if (quays.size===1 && check(old)==='agree') delta.regressed++;
          else delta.unverified++;
        }
      }
      if (audit && quays.size===1 && check(p)==='disagree') {
        const target=board.nodes.find(n=>n.quayId===[...quays][0]);
        const selected=byLed.get(p.led);
        const prior=p.samples.slice(0,-1).map(q=>{
          const n=board.nodes.reduce((a,b)=>distance(q,a)<distance(q,b)?a:b);
          return [n.name,Math.round(distance(q,n)),Math.round((p.time-q.time)/1000)];
        });
        cases.push({utc:new Date(p.time).toISOString(),line:p.line,station:selected.name,
          chosen:p.led,reported:target?.led,meters:Math.round(distance(p,selected)),
          reportedMeters:target && Math.round(distance(p,target)),reason:p.reason,prior,
          vmDelaySeconds:Math.round((Math.min(...rows.filter(r=>r.at>at && r.start<=p.time && p.time<=r.end).map(r=>r.at))-at)/1000)});
      }
      variants.forEach((v,i)=>{
        const row=stats[strategies[i]];
        if (v.led!=null) row.chosen++;
        if (quays.size!==1) return;
        const verdict=check(v);
        row[verdict]++;
        if (verdict==='disagree' && (i===0 || i===3)) daily[i===0?'before':'after']++;
        if (check(before)==='disagree' && verdict==='agree') row.fixed++;
        if (check(before)==='agree' && verdict==='disagree') row.broken++;
        if (check(before)==='unknown' && verdict!=='unknown') row[verdict==='agree'?'addedRight':'addedWrong']++;
      });
    }
    if (quays.size===1) {
      const verdict=p.led==null?'unresolved':quays.has(byLed.get(p.led).quayId)?'agree':'disagree';
      if (verdict==='disagree') p.vmMismatch=[...quays][0];
      report.vm[verdict]++;
      const k=p.reason+'-'+verdict;
      report.vmReasons[k]=(report.vmReasons[k]??0)+1;
    }
  }
  if (output) frames.push([at,snapshot.visible.map(p=>[p.id,p.line,p.lat,p.lon,p.reason,p.led,p.listed,p.time,p.vmMismatch,
    ...(compare?[p.original,p.trail?.map(id=>names.get(id)),p.direction]:[])])]);
}
if (compare) Object.assign(report,{pilot:stats,days});
if (recover) report.v239Delta=delta;
if (audit) report.cases=cases;
console.log(JSON.stringify(report,null,2));
if (output) {
  const nodes=board.nodes.map(n=>[n.led,n.name,n.lat,n.lon,n.quayId]);
  let template=readFileSync(new URL('./preview.html',import.meta.url),'utf8');
  if (compare) template=template.replaceAll('V2.38',recover?'V2.39.1':'V2.39');
  else template=template.replace(/<optgroup[^>]*>.*?<\/optgroup>/,'');
  writeFileSync(output,template.replace('/*DATA*/null',()=>JSON.stringify({nodes,frames}).replaceAll('<','\\u003c')));
}
