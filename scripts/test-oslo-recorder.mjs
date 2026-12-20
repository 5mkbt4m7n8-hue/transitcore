import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {gunzipSync} from 'node:zlib';
import {record} from './oslo-recorder.mjs';

const tmp=fs.mkdtempSync(os.tmpdir()+'/oslo-test-');
const dir=tmp+'/session';
const clock=Date.now,original=globalThis.fetch;
let now=Date.parse('2026-12-01T13:00:00Z'),requests=0;
try{
  Date.now=()=>now;
  const request=async(url,options)=>{
    const {quays}=JSON.parse(fs.readFileSync(dir+'/manifest.json'));
    assert.equal(quays.length,205);
    assert.equal(JSON.parse(options.body).query.match(/:quay\(/g).length,205);
    const data=Object.fromEntries(quays.map((_,i)=>['q'+i,{estimatedCalls:[]}]));
    requests++;
    if(requests===1){
      const call={realtime:true,date:'2026-12-01',actualDepartureTime:new Date(now-1000).toISOString(),
        destinationDisplay:{frontText:'Østerås'},serviceJourney:{id:'fixture',journeyPattern:{line:{id:'RUT:Line:2',publicCode:'2'}}}};
      data['q'+quays.indexOf('NSR:Quay:6658')].estimatedCalls=[call,{...call,cancellation:true}];
    }
    if(requests===2)data.q0=null;
    if(requests===3)throw Error('offline');
    return Response.json({data});
  };
  const report=await record({dir,samples:6,request,wait:async ms=>{now+=ms;}});
  assert.equal(globalThis.fetch,original);
  const rows=gunzipSync(fs.readFileSync(dir+'/ticks.ndjson.gz')).toString().trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(r=>r.sourceId),[1,1,2,2,3,4]);
  assert.deepEqual(rows.map(r=>r.error||r.diagnostics.outcome),['ACTIVE','FILTERED_EMPTY','INVALID_SOURCE','INVALID_SOURCE','FETCH_ERROR','VALID_EMPTY']);
  assert.equal(rows[0].frame.leds[0].id,rows[0].decisions.find(x=>x.reason==='selected').led);
  assert.equal(Object.keys(rows[0].source.payload.data).length,205);
  assert.equal(rows[1].source,undefined);
  assert.equal(rows[1].ageMs,10000);
  assert.deepEqual(rows[1].decisions.map(x=>x.reason),['actualDepartureExpired','cancellation']);
  assert(rows.slice(2,5).every(r=>r.frame===null));
  execFileSync(process.execPath,["scripts/oslo-audit-recording.mjs",dir]);
  assert.equal(JSON.parse(fs.readFileSync(dir+"/audit.json")).selectedJourneys,1);
  assert.equal(report.valid,3);
  assert.equal(report.requests,4);
  assert.equal(report.rejected.cancellation,2);
  await assert.rejects(record({dir,samples:1,request}),{code:'EEXIST'});
  console.log('Oslo V2.1 recording, cache, expiry, outage and recovery PASS');
}finally{Date.now=clock;fs.rmSync(tmp,{recursive:true,force:true});}
