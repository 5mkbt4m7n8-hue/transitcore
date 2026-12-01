// Oslo V2 live contract probe. ONE read-only Entur request, no deployment.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {metroQuayTargets, selectMetroEstimatedCalls} from '../core/engines/metro-arrival-estimates.mjs';
import osloStaging from '../deploy/oslo-staging/entry.mjs';
import {validatePixelFrame} from '../core/models/pixel-frame.mjs';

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
const fields='realtime cancellation predictionInaccurate date aimedArrivalTime expectedArrivalTime actualArrivalTime aimedDepartureTime expectedDepartureTime actualDepartureTime destinationDisplay{frontText} serviceJourney{id directionType journeyPattern{line{id publicCode}}}';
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
    // End-to-end local Oslo staging execution with the SAME real provider
    // response; no extra network request, no Cloudflare deploy or credentials.
    const originalFetch=globalThis.fetch,originalNow=Date.now;
    try {
      Date.now=()=>now;
      globalThis.fetch=async (url,options)=>{
        assert.equal(String(url),profiles[0].positioning.endpoint,
          'Staging must never reach another external endpoint');
        assert.equal(options?.method,'POST');
        return Response.json(payload);
      };
      const stageResponse=await osloStaging.fetch(new Request(
        'https://local-staging.test/api/v1/frame/oslo-metro-wizard-separate',{
          headers:{authorization:'Bearer local-only-oslo-test'}
        }),{
          OSLO_STAGING_ACCESS_TOKEN:'local-only-oslo-test',
          OSLO_STAGING_COMMIT_SHA:'a'.repeat(40)
        });
      assert.equal(stageResponse.status,200,'Local Oslo staging must render real provider response');
      const frame=await stageResponse.json();
      const checked=validatePixelFrame(frame,{
        expectedBoardProfile:board.id,expectedLedCount:201,now});
      assert.equal(checked.valid,true,'PixelFrame validator must accept the Oslo frame');
      assert.equal(frame.ledCount,201);
      assert.equal(frame.leds.length,leds.length,
        'Staging rendering must retain the same active LED count');
      safe.pixelFrame={valid:true,ledCount:frame.ledCount,activeLeds:frame.leds.length,
        outcome:stageResponse.headers.get('x-transitcore-source-outcome')};
    } finally {
      globalThis.fetch=originalFetch;Date.now=originalNow;
    }

    Object.assign(safe,{
      stage:'validated',outcome:diagnostics.outcome,
      quaysAccepted:diagnostics.quaysAccepted,
      callsReceived:diagnostics.callsReceived,acceptedCalls:diagnostics.acceptedCalls,
      uniqueJourneys:diagnostics.uniqueJourneys,activeLeds:diagnostics.activeLeds,
      states:diagnostics.states,rejected:diagnostics.rejected,
      elapsedMs:Date.now()-started
    });
    // Read-only diagnostic details for the unclear Oslo direction mappings.
    // Station names and displayed destinations are public. No journey ID or raw
    // provider response is emitted. 'directionType' is not assumed to map to A/B.
    const byLine=new Map(profiles.flatMap(p=>[[String(p.line.id),p],[String(p.line.publicCode),p]]));
    const folded=x=>String(x||'').trim().toLocaleLowerCase('nb-NO');
    const score=(node,profile,destination)=>{
      const rule=node.routeDirections?.[profile.id];
      if(!rule)return 1;
      const txt=folded(destination);
      if(!txt)return 0;
      if((rule.headsigns||[]).some(x=>folded(x)===txt))return 1000;
      if((rule.destinationMatches||[]).some(x=>folded(x)===txt))return 900;
      const parts=(rule.destinationMatches||[]).map(folded)
        .filter(x=>x&&(txt.startsWith(x+' ')||txt.endsWith(' '+x)||txt.includes(' '+x+' ')));
      return parts.length?100+Math.max(...parts.map(x=>x.length)):0;
    };
    const directionCases=new Map();
    targets.forEach(({quayId,nodes},index)=>{
      for(const call of payload.data['q'+index].estimatedCalls){
        const hasActual=Number.isFinite(Date.parse(call.actualArrivalTime||''))||
          Number.isFinite(Date.parse(call.actualDepartureTime||''));
        if(call.cancellation===true||(call.realtime!==true&&!hasActual)||
          (call.predictionInaccurate===true&&!hasActual))continue;
        const line=call.serviceJourney?.journeyPattern?.line;
        const profile=byLine.get(String(line?.id||''))||byLine.get(String(line?.publicCode||''));
        if(!profile||!call.serviceJourney?.id)continue;
        const destination=call.destinationDisplay?.frontText||'';
        const ranked=nodes.filter(n=>n.routes.includes(profile.id))
          .map(node=>({node,score:score(node,profile,destination)}))
          .filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
        const reason=!ranked.length?'directionUnknown':
          ranked[1]?.score===ranked[0].score?'directionAmbiguous':null;
        if(reason){
          const station=nodes[0]?.name||'unknown';
          const dt=call.serviceJourney.directionType||'unspecified';
          const key=[reason,station,profile.line.publicCode,destination,dt].join('|');
          const previous=directionCases.get(key);
          directionCases.set(key,{reason,station,line:profile.line.publicCode,
            displayedDestination:destination,sourceDirectionType:dt,count:(previous?.count||0)+1});
        }
      }
    });
    const allDirectionCases=[...directionCases.values()].sort((a,b)=>b.count-a.count);
    assert.equal(allDirectionCases.reduce((n,x)=>n+x.count,0),
      diagnostics.rejected.directionUnknown+diagnostics.rejected.directionAmbiguous,
      'Read-only direction audit must agree with motor rejections');
    safe.directionCases=allDirectionCases.slice(0,15);
    safe.directionCasesOmitted=Math.max(0,allDirectionCases.length-15);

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
