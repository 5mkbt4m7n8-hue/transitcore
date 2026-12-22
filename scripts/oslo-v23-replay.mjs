import {journeyAudit} from './oslo-journey-audit.mjs';
import fs from 'node:fs';
import {createGunzip} from 'node:zlib';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
import {metroQuayTargets,selectMetroEstimatedCalls} from '../core/engines/metro-arrival-estimates.mjs';
import {resolver} from './oslo-v23.mjs';
const dir=process.argv[2];
const {board,hardware,profiles}=JSON.parse(fs.readFileSync(dir+'/manifest.json'));
board.hardware=hardware;
const targets=metroQuayTargets(board);
const modes=[null,resolver(targets,0),resolver(targets,180000)];
const audits=modes.map(()=>journeyAudit(JSON.parse(fs.readFileSync(dir+"/manifest.json"))));
const totals=modes.map(()=>({ambiguous:0,unknown:0,extra:0,changed:0,conflicts:0,checks:0}));
let source,frames=0,resolve=[];
const input=fs.createReadStream(dir+'/ticks.ndjson.gz').pipe(createGunzip());
for await(const line of createInterface({input})){
  const row=JSON.parse(line);
  assert.equal(row.seq,frames++);
  if(row.error)throw Error('Requires uninterrupted session');
  if(row.source){
    source=row.source;
    resolve=modes.map(f=>f?.(source.payload,row.now));
  }
  assert.equal(row.sourceId,source.id);
  let base;
  for(const [i,t] of totals.entries()){
    const decisions=[],chosen=new Map();
    selectMetroEstimatedCalls(board,profiles,source.payload,row.now,{resolveDirection:resolve[i],diagnostics:{onDecision:d=>decisions.push(d)}});
    audits[i].tick({...row,decisions},source);
    if(!i)assert.deepEqual(decisions,row.decisions,'Baseline mismatch');
    for(const d of decisions){
      const call=source.payload.data['q'+d.index].estimatedCalls[d.offset];
      if(call.serviceJourney?.journeyPattern?.line?.publicCode!=='5')continue;
      if(row.source){
        if(d.reason==='directionAmbiguous')t.ambiguous++;
        if(d.reason==='directionUnknown')t.unknown++;
        if(i&&d.node&&base.accepted.has(call)){
          const node=resolve[i](call,targets[d.index].nodes);
          if(node){t.checks++;if(node.id!==d.node)t.conflicts++;}
        }
      }
      if(d.reason==='selected')chosen.set(JSON.stringify([call.date,call.serviceJourney.id]),d.node);
    }
    if(!i)base={chosen,accepted:new Set(decisions.filter(d=>d.node).map(d=>source.payload.data['q'+d.index].estimatedCalls[d.offset]))};
    for(const [id,node] of chosen){
      if(!base.chosen.has(id))t.extra++;
      else if(base.chosen.get(id)!==node)t.changed++;
    }
    for(const id of base.chosen.keys())assert(chosen.has(id));
  }
}
assert.equal(frames,JSON.parse(fs.readFileSync(dir+'/summary.json')).planned);
for(const [i,a] of audits.entries()){const {returns,reappearances}=a.result().lines["5"];Object.assign(totals[i],{returns,reappearances});}
console.log({frames,totals});
