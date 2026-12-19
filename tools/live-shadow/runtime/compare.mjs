import fs from 'node:fs';
import assert from 'node:assert/strict';
import {SiriHistory,stopPairs} from './engine/v223/recovery.mjs';
import {classify} from './engine/passive-observer.mjs';
const read = p => JSON.parse(fs.readFileSync(p,'utf8'));
const [inputPath, replayPath, diagnosticPath, output] = process.argv.slice(2);
const input=read(inputPath), base=read(replayPath), diagnostic=read(diagnosticPath);
const board=read(new URL('./engine/v223/TransitCore/config/boards/trondheim-city-lines-catalog.json',import.meta.url));
const config=read(new URL('./engine/v223/TransitCore/config/gps/atb-journey-patterns-1-11.json',import.meta.url));
const nodes=Map.groupBy(board.nodes.filter(n=>/^NSR:Quay:\d+$/.test(n.quayId)&&Number.isInteger(n.led)&&Number.isFinite(n.lat)&&Number.isFinite(n.lon)),n=>n.quayId);
const packets=new Map(input.packets.map(p=>[p.file,p]));
const rad=Math.PI/180;
const identity=r=>[r.day,r.line,r.trip,r.vehicle];
const timeOrder=(a,b)=>a.receivedAt-b.receivedAt;
const keys=['lockFirst','lockRepeated','lockQuaySame','lockQuayChanged','lockTonstadShared','lockLerkendalCandidate','NoAfter','NotLocked'];
assert.equal(base.radiusMeters,85);
assert.equal(diagnostic.results.length,base.results.length);
const windows=diagnostic.results.map((r,i)=>{
  const original=base.results[i];
  assert.equal(r.window,original.window);
  assert.equal(r.ttl,original.ttl);
  assert([180,240].includes(r.ttl));
  assert.equal(r.decisions.length,original.decisions.length);
  assert.deepEqual(r.recoveries,original.recoveries);
  const line=r.line.split('_').at(-1);
  const patterns=config.lines[line].patterns.filter(p=>['inbound','outbound'].includes(p.directionType)&&p.quays.length>=2&&p.quays.every(q=>/^NSR:Quay:\d+$/.test(q)));
  const dirs=new Map();
  for(const p of patterns)for(const q of p.quays){
    if(!dirs.has(q))dirs.set(q,new Set());
    dirs.get(q).add(p.directionType);
  }
  const eligible=[...nodes.values()].filter(g=>g.length===1&&g[0].routes?.includes('atb-bus-'+line+'-live')&&dirs.has(g[0].quayId)).map(g=>g[0]);
  function nearby(p){
    return eligible.map(n=>{
      const a=Math.sin((p.latitude-n.lat)*rad/2)**2+Math.cos(p.latitude*rad)*Math.cos(n.lat*rad)*Math.sin((p.longitude-n.lon)*rad/2)**2;
      return {quay:n.quayId,meters:12742000*Math.asin(Math.min(1,Math.sqrt(a))),directions:[...dirs.get(n.quayId)]};
    }).filter(n=>n.meters<=85).sort((a,b)=>a.meters-b.meters);
  }
  const siri=input.packets.filter(p=>p.service==='vm'&&p.receivedAt>=Date.parse(r.start)/1000&&p.receivedAt<=Date.parse(r.end)/1000).sort(timeOrder);
  const history=new SiriHistory(r);
  let cursor=0;
  function evidence(at,direction,includeTie){
    while(cursor<siri.length&&(siri[cursor].receivedAt<at||(includeTie&&siri[cursor].receivedAt===at))){
      const p=siri[cursor++];
      const rows=p.rows.filter(x=>x.vehicle===r.vehicle&&x.line===r.line);
      const conflicts=rows.filter(x=>x.recordedAt>=history.latest&&x.recordedAt<=p.receivedAt&&(x.trip!==r.trip||x.day!==r.day||x.cancelled));
      for(const row of conflicts.length?[conflicts.at(-1)]:rows)history.ingest(row,p);
    }
    const excluded=new Set(r.recoveries.filter(x=>x.receivedAt<at||(includeTie&&x.receivedAt===at)).flatMap(x=>[x.first.quay,x.second.quay]));
    const calls=[...history.calls.values()].filter(x=>!excluded.has(x.quay));
    const pairs=[];
    for(const a of calls)for(const b of calls){
      if(b.departure<at-r.ttl)continue;
      const match=stopPairs(a,b,patterns)[0];
      if(match)pairs.push({direction:patterns[match[0]].directionType,start:a.arrival,end:b.departure,
        availableAt:Math.max(a.receivedAt,b.receivedAt),calls:[a,b].map(c=>({...c,requestAt:packets.get(c.file).requestAt}))});
    }
    pairs.sort((a,b)=>b.end-a.end||a.availableAt-b.availableAt);
    return {same:pairs.find(p=>p.direction===direction)??null,opposite:pairs.find(p=>p.direction!==direction)??null};
  }
  const gpsLocks=arm=>r.decisions.filter(d=>d[arm].locked);
  const locksA=gpsLocks('A');
  let priorB=false;
  const events=[
    ...r.decisions.map((d,j)=>({at:d.receivedAt,d,j})),
    ...r.recoveries.map(c=>({at:c.receivedAt,c}))
  ].sort((a,b)=>a.at-b.at||Number(Boolean(a.c))-Number(Boolean(b.c)));
  const decisions=[],recoveries=[];
  for(const {at,d,j,c} of events){
    if(c){
      const next=locksA.find(g=>g.receivedAt>=at&&g.A.direction===c.direction);
      recoveries.push({type:priorB?'relock':'first',at,direction:c.direction,trigger:c,nextA:next?original.decisions[r.decisions.indexOf(next)]:null,
        gainSeconds:next?next.receivedAt-at:null,evidence:evidence(at,c.direction,true)});
      priorB=true;
      continue;
    }
    const packet=packets.get(d.file);
    const row=packet.rows.find(x=>x.vehicleId===r.vehicle&&x.line?.publicCode===line&&Date.parse(x.lastUpdated)/1000===d.sourceAt);
    assert(row&&packet.requestAt<=at&&d.sourceAt<=at);
    const ids=[row.serviceJourney?.id,row.datedServiceJourney?.id,row.datedServiceJourney?.serviceJourney?.id].filter(Boolean);
    const days=[row.serviceJourney?.date,row.datedServiceJourney?.operatingDay].filter(Boolean);
    assert(ids.length&&ids.every(id=>id===r.trip)&&days.length&&days.every(day=>day===r.day));
    const candidates=nearby(row.location);
    const arms={};
    for(const arm of ['A','B']){
      const {diagnostics,...plain}=d[arm];
      assert.deepEqual(plain,original.decisions[j][arm]);
      const dir=diagnostics.prior?.direction;
      const full=Boolean(dir&&candidates.length&&!candidates.some(x=>x.directions.includes(dir)));
      if(full)assert(!plain.accepted);
      const direction=full?dir:plain.direction;
      const support=direction?evidence(at,direction,false):null;
      arms[arm]={...plain,classes:[...diagnostics.classes,diagnostics.reason].filter(k=>keys.includes(k)),
        fullRejection:full,directionAtDecision:direction,
        evidence:support,label:full?classify({full,direction,at,ttl:r.ttl,...support}):null};
    }
    if(d.B.locked)priorB=true;
    decisions.push({file:d.file,requestAt:packet.requestAt,receivedAt:at,sourceAt:d.sourceAt,
      position:row.location,candidates:arms.A.fullRejection||arms.B.fullRejection?candidates:undefined,...arms});
  }
  return {identity:identity(r),ttl:r.ttl,window:r.window,decisions,recoveries};
});
fs.writeFileSync(output,JSON.stringify({radiusMeters:85,windows},null,2));
