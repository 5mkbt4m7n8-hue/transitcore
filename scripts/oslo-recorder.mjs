// Standalone shadow process. No bindings, production router or device writes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';
import {liveMetroStationArrivals, SIGNAL_POLICY, validateConfiguration, attachProfileIdentity} from '../worker/led-feed-worker.mjs';
import {buildPixelFrame} from '../core/frame/build-frame.mjs';
import {validatePixelFrame} from '../core/models/pixel-frame.mjs';
import {metroQuayTargets} from '../core/engines/metro-arrival-estimates.mjs';

const read = path => JSON.parse(fs.readFileSync(new URL('../config/'+path+'.json',import.meta.url)));
const endpoint='https://api.entur.io/journey-planner/v3/graphql';
export async function record({dir,samples,request=globalThis.fetch,wait=sleep}){
  assert(Number.isInteger(samples) && samples>0 && samples<=8640);
  const board=read('boards/oslo-metro-wizard-separate');
  const hardware=read('hardware/oslo-metro-wizard-separate-hardware');
  const profiles=board.routes.map(id=>read('routes/'+id));
  validateConfiguration(board,profiles,hardware);
  await attachProfileIdentity(board,hardware);
  const quays=metroQuayTargets(board).map(x=>x.quayId);
  assert.deepEqual([profiles.length,quays.length,board.nodes.length,new Set(board.nodes.map(n=>n.stationId)).size],[5,205,201,101]);
  fs.mkdirSync(dir,{mode:0o700});
  const save=(name,data)=>fs.writeFileSync(dir+'/'+name,JSON.stringify(data),{flag:'wx',mode:0o600});
  save('manifest.json',{version:'2.2',commit:process.env.GITHUB_SHA||'local',intervalMs:10000,
    simulated:true,quays,board,hardware,profiles,signalPolicy:SIGNAL_POLICY});
  board.hardware=hardware;
  const stats={planned:samples,frames:0,valid:0,requests:0,failures:0,outcomes:{},rejected:{},started:Date.now()};
  const original=globalThis.fetch;
  let source;
  globalThis.fetch=async(url,options)=>{
    assert.equal(String(url),endpoint);
    assert.equal(options.method,'POST');
    source={id:++stats.requests,started:Date.now()};
    try{
      const response=await request(url,{...options,redirect:'error'});
      source.status=response.status;
      if(response.ok) source.payload=await response.clone().json();
      return response;
    }finally{source.received=Date.now();}
  };
  try{
    for(let seq=0;seq<samples;seq++){
      const now=Date.now(),previous=source,decisions=[];
      const diagnostics={onDecision:item=>decisions.push(item)};
      let frame=null,error=null;
      try{
        const estimatedCalls=await liveMetroStationArrivals(board,profiles,now,diagnostics);
        const next=buildPixelFrame({board,profiles,hardware,estimatedCalls,now,signalPolicy:SIGNAL_POLICY},
          {strategy:'estimated-calls',validate:true});
        assert(validatePixelFrame(next,{expectedBoardProfile:board.id,expectedLedCount:201,now:Date.now()}).valid);
        assert.equal(decisions.length,diagnostics.callsReceived);
        frame=next;
        stats.valid++;
      }catch{
        error=['INVALID_SOURCE','FETCH_ERROR'].includes(diagnostics.outcome)?diagnostics.outcome:'FRAME_ERROR';
        stats.failures++;
      }
      const outcome=error||diagnostics.outcome;
      stats.outcomes[outcome]=(stats.outcomes[outcome]||0)+1;
      for(const [key,n] of Object.entries(diagnostics.rejected||{})) stats.rejected[key]=(stats.rejected[key]||0)+n;
      assert(source && (source!==previous || diagnostics.cacheHit),'Missing source association');
      const row={seq,now,completed:Date.now(),sourceId:source.id,source:source!==previous?source:undefined,
        ageMs:Math.max(0,now-source.received),diagnostics,decisions,frame,error};
      // Independent gzip members keep completed ticks readable after interruption.
      fs.appendFileSync(dir+'/ticks.ndjson.gz',gzipSync(JSON.stringify(row)+'\n'),{mode:0o600});
      stats.frames++;
      if(seq+1<samples) await wait(Math.max(0,10000-(Date.now()-now)));
    }
  }finally{
    globalThis.fetch=original;
    stats.ended=Date.now();
    save('summary.json',stats);
  }
  return stats;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const result=await record({dir:process.argv[2]||'oslo-recording',samples:Number(process.argv[3]||180)});
  console.log(JSON.stringify(result));
  if(result.failures) process.exitCode=1;
}
