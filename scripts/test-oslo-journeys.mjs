import assert from 'node:assert/strict';
import {journeyAudit} from './oslo-journey-audit.mjs';
const names=['A','B','C'];
const board={nodes:names.map(name=>({name,id:name,stopIds:['q'+name]}))};
const profiles=['2','5'].map(publicCode=>({line:{publicCode},stops:names.map(name=>({name}))}));
const audit=journeyAudit({board,profiles,quays:['qA']});
let seq=0;
function step(node,reason='selected',fresh=true,date='2026-12-20',publicCode='2'){
 const call={date,serviceJourney:{id:'PRIVATE',journeyPattern:{line:{publicCode}}}};
 const source={payload:{data:{q0:{estimatedCalls:[call]}}}};
 const row={seq,now:10000*seq++,source:fresh?source:undefined,error:node==='fail',
 decisions:node?[{index:0,offset:0,node,reason}]:[]};
 audit.tick(row,source);
}
step('A','directionAmbiguous');
step('A','directionAmbiguous',false);
step('A','directionUnknown');
step('A');step(null);step('C');step('A');
step('fail');step('C');
step('A','directionAmbiguous',true,null);
step('A','directionAmbiguous',true,'2026-12-21');
for(const n of ['A','C'])step(n,'selected',true,'2026-12-20','5');
const report=audit.result(),c=report.lines['2'];
assert.deepEqual([c.evaluations,c.fresh,c.missingDate,c.affectedTrips,c.distinctCalls,c.alsoSelected],[5,4,1,2,2,1]);
assert.deepEqual([c.skips,c.returns,c.reappearances],[2,1,1]);
assert.equal(report.lines['5'].unclassified,1);
assert.equal(report.lines['5'].skips,0);
assert.equal(report.hotspots[0].station,'A');
assert(!JSON.stringify(report).includes('PRIVATE'));
assert(audit.events.some(e=>e.absent));
console.log('Oslo journey audit PASS');
