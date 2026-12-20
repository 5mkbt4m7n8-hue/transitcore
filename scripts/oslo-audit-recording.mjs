import fs from 'node:fs';
import {createGunzip} from 'node:zlib';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
import {selectMetroEstimatedCalls} from '../core/engines/metro-arrival-estimates.mjs';
import {buildPixelFrame} from '../core/frame/build-frame.mjs';

import {journeyAudit} from './oslo-journey-audit.mjs';
const dir=process.argv[2];
const read=file=>JSON.parse(fs.readFileSync(dir+'/'+file+'.json'));
const manifest=read('manifest');
const {board,hardware,profiles,signalPolicy}=manifest;
const audit=journeyAudit(manifest);
const stats=read('summary');
board.hardware=hardware;
let source,frames=0,replayed=0,requests=0;
const lines=Object.fromEntries(profiles.map(p=>[p.line.publicCode,{calls:0,selected:0,ambiguous:0,unknown:0}]));
const journeys=new Set();
const input=fs.createReadStream(dir+'/ticks.ndjson.gz').pipe(createGunzip());
for await(const line of createInterface({input})){
  const row=JSON.parse(line);
  assert.equal(row.seq,frames++);
  if(row.source){source=row.source;requests++;}
  assert.equal(source.id,row.sourceId);
  audit.tick(row,source);
  if(row.error){assert.equal(row.frame,null);continue;}
  const decisions=[];
  const estimatedCalls=selectMetroEstimatedCalls(board,profiles,source.payload,row.now,{
    stationWindowSeconds:Math.max(...profiles.map(p=>p.positioning.stationWindowSeconds||45)),
    approachWindowSeconds:board.render?.approachWindowSeconds||120,
    diagnostics:{onDecision:item=>decisions.push(item)}
  });
  const frame=buildPixelFrame({board,profiles,hardware,estimatedCalls,now:row.now,signalPolicy},
    {strategy:'estimated-calls',validate:true});
  assert.deepEqual(JSON.parse(JSON.stringify(frame)),row.frame,'Frame replay mismatch');
  assert.deepEqual(decisions,row.decisions,'Decision replay mismatch');
  replayed++;
  for(const d of decisions){
    const call=source.payload.data['q'+d.index].estimatedCalls[d.offset];
    const code=call.serviceJourney?.journeyPattern?.line?.publicCode;
    if(!Object.hasOwn(lines,code))continue;
    const counts=lines[code];
    counts.calls++;
    if(d.reason==='selected'){
      counts.selected++;
      journeys.add(JSON.stringify([code,call.date,call.serviceJourney.id]));
    }
    if(d.reason==='directionAmbiguous')counts.ambiguous++;
    if(d.reason==='directionUnknown')counts.unknown++;
  }
}
assert.equal(requests,stats.requests);
assert.equal(frames,stats.planned);
assert.equal(replayed,stats.valid);
assert.equal(replayed+stats.failures,frames);
fs.writeFileSync(dir+'/audit.json',JSON.stringify({frames,replayed,requests,selectedJourneys:journeys.size,lines},null,2));
console.log('Verified replay',replayed,'of',frames);

fs.writeFileSync(dir+'/quality.json',JSON.stringify(audit.result(),null,2));
fs.writeFileSync(dir+'/journeys.ndjson',audit.events.map(e=>JSON.stringify(e)).join('\n')+'\n',{mode:0o600});
