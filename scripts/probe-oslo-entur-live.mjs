// Oslo V2 live contract probe. ONE read-only Entur request, no deployment.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {metroQuayTargets, selectMetroEstimatedCalls} from '../core/engines/metro-arrival-estimates.mjs';

const read=path=>JSON.parse(fs.readFileSync(new URL('../'+path,import.meta.url),'utf8'));
const board=read('config/boards/oslo-metro-wizard-separate.json');
const hardware=read('config/hardware/oslo-metro-wizard-separate-hardware.json');
const profiles=[1,2,3,4,5].map(i=>read('config/routes/rut-metro-'+i+'-live.json'));
const targets=metroQuayTargets(board);
assert.equal(board.nodes.length,201,'Board profile must have 201 direction LEDs');
assert.equal(targets.length,205,'Full Oslo source must have 205 Quays');
assert.equal(new Set(board.nodes.map(node=>node.stationId)).size,101);
assert.equal(hardware.assignments.length,201);
assert(profiles.every(p=>p.positioning.endpoint===profiles[0].positioning.endpoint));

const now=Date.now();
const lookBehind=Math.max(...profiles.map(p=>p.positioning.lookBehindSeconds||75));
const lookAhead=Math.max(...profiles.map(p=>p.positioning.lookAheadSeconds||600));
const stationWindow=Math.max(...profiles.map(p=>p.positioning.stationWindowSeconds||45));
const approachWindow=Math.max(stationWindow,board.render?.approachWindowSeconds||120);
const start=new Date(now-lookBehind*1000).toISOString();
const timeRange=lookBehind+Math.min(lookAhead,approachWindow);
const fields='realtime cancellation predictionInaccurate date aimedArrivalTime expectedArrivalTime actualArrivalTime aimedDepartureTime expectedDepartureTime actualDepartureTime destinationDisplay{frontText} serviceJourney{id journeyPattern{line{id publicCode}}}';
const aliases=targets.map(({quayId},i)=>
  'q'+i+':quay(id:"'+quayId+'"){estimatedCalls(startTime:"'+start+'",timeRange:'+timeRange+',numberOfDepartures:12,includeCancelledTrips:true){'+fields+'}}');
const query='{'+aliases.join('\n')+'}';
const timeout=new AbortController();
const timer=setTimeout(()=>timeout.abort('timeout'),35000);
const safe={event:'oslo_live_entur_contract',observedAt:new Date(now).toISOString(),
  queryQuays:targets.length,boardNodes:board.nodes.length,stationCount:101,
  endpoint:'journey-planner-v3',stage:'fetch',readOnly:true};
const started=Date.now();
try {
  // Uses the same public upstream endpoint and requested fields as the Oslo Worker.
  const response=await fetch(profiles[0].positioning.endpoint,{
    method:'POST',
    headers:{'Content-Type':'application/json','ET-Client-Name':'lgb-transitcore-led-feed'},
    body:JSON.stringify({query}),
    signal:timeout.signal
  });
  safe.httpStatus=response.status;
  if(!response.ok)throw Error('UPSTREAM_HTTP_'+response.status);
  const payload=await response.json();
  const diagnostics={};
  try {
    const leds=selectMetroEstimatedCalls({...board,hardware},profiles,payload,now,{
      stationWindowSeconds:stationWindow,approachWindowSeconds:approachWindow,diagnostics});
    assert.equal(diagnostics.quaysRequested,205);
    assert.equal(diagnostics.quaysAccepted,205);
    assert.equal(diagnostics.activeLeds,leds.length);
    for(const led of leds)assert(hardware.assignments.some(a=>a.physicalLed===led.id),
      'Invalid hardware LED id');
    Object.assign(safe,{
      stage:'validated',outcome:diagnostics.outcome,
      quaysAccepted:diagnostics.quaysAccepted,
      callsReceived:diagnostics.callsReceived,acceptedCalls:diagnostics.acceptedCalls,
      uniqueJourneys:diagnostics.uniqueJourneys,activeLeds:diagnostics.activeLeds,
      states:diagnostics.states,rejected:diagnostics.rejected,
      elapsedMs:Date.now()-started
    });
    console.log(JSON.stringify(safe));
  } catch(e) {
    Object.assign(safe,{
      stage:'source_validation_failed',outcome:diagnostics.outcome,
      sourceError:diagnostics.sourceError||e.code||'METRO_VALIDATION_ERROR',
      quaysReturned:diagnostics.quaysReturned,quaysAccepted:diagnostics.quaysAccepted,
      missingQuays:diagnostics.missingQuays,nullQuays:diagnostics.nullQuays,
      invalidQuays:diagnostics.invalidQuays,invalidCallLists:diagnostics.invalidCallLists,
      invalidCalls:diagnostics.invalidCalls,graphqlErrors:diagnostics.graphqlErrors,
      elapsedMs:Date.now()-started
    });
    console.error(JSON.stringify(safe));
    process.exitCode=1;
  }
} catch(e) {
  // No raw provider response, journey identifiers, tokens or destinations in CI logs.
  safe.stage='network_or_api_failed';
  safe.reason=e.name==='AbortError'?'TIMEOUT':/^UPSTREAM_HTTP_[0-9]+$/.test(e.message)?e.message:'FETCH_ERROR';
  safe.elapsedMs=Date.now()-started;
  console.error(JSON.stringify(safe));
  process.exitCode=1;
} finally {
  clearTimeout(timer);
}
