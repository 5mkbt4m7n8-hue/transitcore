/**
 * Oslo live soak: REAL Entur calls through the existing isolated Oslo staging
 * adapter and PixelFrame renderer, executed locally in Actions.
 *
 * Intentionally NEVER deploys, never calls a Cloudflare URL, and never writes
 * raw provider responses, journey identifiers, or access tokens.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import osloStaging from '../deploy/oslo-staging/entry.mjs';
import {validatePixelFrame} from '../core/models/pixel-frame.mjs';

const board=JSON.parse(fs.readFileSync(
  new URL('../config/boards/oslo-metro-wizard-separate.json',import.meta.url),'utf8'));
const hardware=JSON.parse(fs.readFileSync(
  new URL('../config/hardware/oslo-metro-wizard-separate-hardware.json',import.meta.url),'utf8'));
const profiles=[1,2,3,4,5].map(n=>JSON.parse(fs.readFileSync(
  new URL('../config/routes/rut-metro-'+n+'-live.json',import.meta.url),'utf8')));
const endpoint='https://api.entur.io/journey-planner/v3/graphql';
assert.equal(board.nodes.length,201);
assert.equal(new Set(board.nodes.map(x=>x.stationId)).size,101);
assert.equal(hardware.assignments.length,201);
assert(profiles.every(p=>p.positioning.endpoint===endpoint));
const samples=Number(process.env.OSLO_SOAK_SAMPLES||'15');
const intervalMs=Number(process.env.OSLO_SOAK_INTERVAL_MS||'10000');
assert(Number.isInteger(samples)&&samples>=3&&samples<=30);
assert(Number.isInteger(intervalMs)&&intervalMs>=5000&&intervalMs<=60000);

const start=new Date().toISOString();
const localEnv={
  OSLO_STAGING_ACCESS_TOKEN:'local-only-oslo-soak',
  OSLO_STAGING_COMMIT_SHA:'f'.repeat(40)
};
const url='https://local-oslo-soak.test/api/v1/frame/oslo-metro-wizard-separate';
const nativeFetch=globalThis.fetch;
let providerCalls=0,providerFailures=0;
const readings=[];
globalThis.fetch=async (...args)=>{
  // Guard against any accidental external destination from the staging code.
  if(String(args[0])!==endpoint)throw Error('OSLO_SOAK_UNEXPECTED_UPSTREAM');
  providerCalls++;
  try {
    const response=await nativeFetch(...args);
    if(!response.ok)providerFailures++;
    return response;
  }catch(e){providerFailures++;throw e;}
};
const addSummary=report=>{
  const file=process.env.GITHUB_STEP_SUMMARY;
  if(file)fs.appendFileSync(file,[
    '### Oslo live staging soak (no deploy)',
    '',
    '| Metric | Result |','|---|---:|',
    '| Frames requested | '+report.requests+' |',
    '| Frames valid | '+report.valid+' |',
    '| Frame failures | '+report.failures+' |',
    '| Entur requests | '+report.enturRequests+' |',
    '| Entur upstream errors | '+report.enturErrors+' |',
    '| Minimum active LED signals | '+report.minActiveLeds+' |',
    '| Maximum active LED signals | '+report.maxActiveLeds+' |',
    '| Number of physical LED positions in profile | 201 |',
    '| Runtime | '+report.durationSeconds+' s |',''
  ].join('\n')+'\n');
};
try {
  for(let i=0;i<samples;i++){
    // Keep start-to-start samples ~10s apart, matching existing web client cadence.
    const tick=Date.now();
    const row={sample:i+1,at:new Date(tick).toISOString(),httpStatus:0,
      latencyMs:null,sourceOutcome:null,activeLeds:0,valid:false};
    try {
      const response=await osloStaging.fetch(new Request(url,{
        headers:{authorization:'Bearer '+localEnv.OSLO_STAGING_ACCESS_TOKEN}
      }),localEnv);
      row.httpStatus=response.status;
      row.latencyMs=Date.now()-tick;
      row.sourceOutcome=response.headers.get('x-transitcore-source-outcome');
      assert.equal(response.headers.get('x-transitcore-environment'),'isolated-oslo-staging');
      if(!response.ok)throw Error('STAGING_STATUS_'+response.status);
      const frame=await response.json();
      assert.equal(frame.boardProfile,board.id);
      assert.equal(frame.ledCount,201);
      const validation=validatePixelFrame(frame,{
        expectedBoardProfile:board.id,expectedLedCount:201,now:tick
      });
      assert.equal(validation.valid,true,'PixelFrame rejected');
      assert(['ACTIVE','VALID_EMPTY','FILTERED_EMPTY'].includes(row.sourceOutcome));
      for(const led of frame.leds){
        assert(Number.isInteger(led.id)&&led.id>=0&&led.id<201,
          'Active LED id outside profile');
      }
      row.activeLeds=frame.leds.length;
      row.valid=true;
    }catch(error){
      // No secrets, raw provider response, or service journey IDs in log/output.
      row.error=/^STAGING_STATUS_\d{3}$/.test(error.message)?error.message:
        error.message==='OSLO_SOAK_UNEXPECTED_UPSTREAM'?'BAD_UPSTREAM':
        'FRAME_VALIDATION_OR_FETCH_ERROR';
    }
    readings.push(row);
    console.log(JSON.stringify({event:'oslo_soak_sample',...row}));
    if(i+1<samples)await sleep(Math.max(0,intervalMs-(Date.now()-tick)));
  }
}finally{
  globalThis.fetch=nativeFetch;
}
const active=readings.filter(x=>x.valid).map(x=>x.activeLeds);
const errors=readings.filter(x=>!x.valid);
const jumps=readings.slice(1).filter((x,i)=>x.valid&&readings[i].valid&&
  Math.abs(x.activeLeds-readings[i].activeLeds)>=20).length;
const report={
  kind:'oslo-v2-live-soak',startedAt:start,endedAt:new Date().toISOString(),
  durationSeconds:Math.round((Date.now()-Date.parse(start))/1000),
  source:'real Entur JourneyPlanner v3',execution:'GitHub runner, local Oslo staging',
  deployed:false,requests:samples,valid:readings.length-errors.length,
  failures:errors.length,enturRequests:providerCalls,enturErrors:providerFailures,
  minActiveLeds:active.length?Math.min(...active):0,
  maxActiveLeds:active.length?Math.max(...active):0,
  suddenLedCountJumps:jumps,readings
};
fs.writeFileSync('oslo-live-soak-report.json',JSON.stringify(report,null,2)+'\n');
addSummary(report);
console.log(JSON.stringify({event:'oslo_soak_summary',...Object.fromEntries(
  Object.entries(report).filter(([k])=>k!=='readings'))}));
assert.equal(readings.length,samples);
assert.equal(errors.length,0,'Staging frames were invalid or unavailable; see report');
assert.equal(providerFailures,0,'Entur returned an error or failed');
console.log('Oslo V2 live soak PASS: real Entur -> staging -> PixelFrame');
