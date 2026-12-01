import assert from 'node:assert/strict';
import fs from 'node:fs';
import {metroQuayTargets,selectMetroEstimatedCalls} from '../core/engines/metro-arrival-estimates.mjs';

// Synthetic regression inspired by the November CBTC SIRI-ET audit.
// SIRI-ET RecordedCalls are NOT proof of physical train position.
// JourneyPlanner and SIRI-ET can expose different representations of a call.
const board=JSON.parse(fs.readFileSync(new URL('../config/boards/oslo-metro-wizard-separate.json',import.meta.url)));
const hardware=JSON.parse(fs.readFileSync(new URL('../config/hardware/oslo-metro-wizard-separate-hardware.json',import.meta.url)));
const profiles=[1,2,3,4,5].map(line=>JSON.parse(fs.readFileSync(
  new URL('../config/routes/rut-metro-'+line+'-live.json',import.meta.url))));
const boardWithHardware={...board,hardware};
const targets=metroQuayTargets(board);
assert.equal(targets.length,205);
assert.equal(board.nodes.length,201);
const quayIndex=targets.findIndex(t=>t.quayId==='NSR:Quay:6658');
assert(quayIndex>=0);
const t=Date.parse('2026-11-19T04:21:33.000Z');
const ts=value=>new Date(value).toISOString();
const planned=t-17*60*1000-1000;
const reported=t-1000;
const journey={id:'synthetic-revision-1',journeyPattern:{line:{id:'RUT:Line:2',publicCode:'2'}}};
const base={
  realtime:true,cancellation:false,predictionInaccurate:false,
  aimedArrivalTime:ts(planned-15000),expectedArrivalTime:ts(reported-15000),
  aimedDepartureTime:ts(planned),expectedDepartureTime:ts(reported),
  destinationDisplay:{frontText:'Østerås'},serviceJourney:journey
};
const complete=calls=>({data:Object.fromEntries(targets.map((_,i)=>
  ['q'+i,{estimatedCalls:i===quayIndex?calls:[]}]))});
const select=(source,now)=>{const diagnostics={};
  const leds=selectMetroEstimatedCalls(boardWithHardware,profiles,source,now,{diagnostics});
  return {leds,diagnostics};
};
const original=select(complete([{...base,actualDepartureTime:ts(reported)}]),t);
assert.equal(original.leds.length,1);
assert.equal(original.leds[0].state,'PASSED');
assert.equal(original.leds[0].positionType,'reported-actual-departure');
assert.equal(original.leds[0].delaySeconds,17*60);
assert.equal(original.diagnostics.outcome,'ACTIVE');
// 12 minutes later the SAME journey may be republished with actual equal to
// the timetable (as observed in the raw Nov 19 SIRI XML). This must never
// resurrect a departed train or synthesize fresh evidence of its position.
const corrected=select(complete([{...base,actualDepartureTime:ts(planned)}]),t+12*60*1000);
assert.equal(corrected.leds.length,0);
assert.equal(corrected.diagnostics.outcome,'FILTERED_EMPTY');
assert.equal(corrected.diagnostics.rejected.actualDepartureExpired,1);
// A timetable-only call must not light a LED even on a closed line.
const ammerud=targets.findIndex(x=>x.nodes.some(n=>n.name==='Ammerud'));
assert(ammerud>=0);
const scheduled={...base,realtime:false,actualDepartureTime:undefined,
  serviceJourney:{id:'synthetic-closed-4',journeyPattern:{line:{id:'RUT:Line:4',publicCode:'4'}}}};
const closedData=complete([]);closedData.data['q'+ammerud].estimatedCalls=[
  {...scheduled,cancellation:true,realtime:true},
  {...scheduled,serviceJourney:{id:'synthetic-closed-5',journeyPattern:{line:{id:'RUT:Line:5',publicCode:'5'}}}}
];
const closed=select(closedData,t);
assert.deepEqual(closed.leds,[]);
assert.equal(closed.diagnostics.rejected.cancellation,1);
assert.equal(closed.diagnostics.rejected.noRealtime,1);
console.log('Oslo actual-revision / closed-service synthetic regressions: PASS.');
