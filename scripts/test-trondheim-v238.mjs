import assert from 'node:assert/strict';
import {createTrondheimTracker,renderTrackingPreview} from '../core/engines/trondheim-tracker.mjs';
import board from '../config/boards/trondheim-city-lines-catalog.json' with {type:'json'};
import one from '../config/routes/atb-bus-1-live.json' with {type:'json'};
import eleven from '../config/routes/atb-bus-11-live.json' with {type:'json'};
const profiles=[one,eleven], make=(args={})=>createTrondheimTracker({board,profiles,...args});
const node=id=>board.nodes.find(n=>n.led===id);
const t=Date.UTC(2026,11,1,10);
function bus(id,n,dt=0,line='1') {
  return {id,publicCode:line,latitude:n.lat,longitude:n.lon,timestamp:new Date(t+dt).toISOString(),trip:'day/trip'};
}
const tracker=make();
const first=tracker([bus('a',node(614)),bus('b',node(614),0,'11'),bus('c',node(612))],t);
assert.equal(first.visible[0].listed,false);
assert.deepEqual(first.visible.map(p=>p.led),[614,614,612]);
const frame=renderTrackingPreview(board,{leds:board.leds,assignments:[
  {logicalLed:614,physicalLed:7},{logicalLed:612,physicalLed:8}]},first);
assert.deepEqual(frame.leds[0].occupants.map(o=>o.id),['a','b']);
assert.equal(frame.leds[0].id,7);
assert.equal(frame.leds[1].id,8);
assert.equal(tracker([bus('a',node(614),10000)],t+10000).visible[0].history,2);
assert.equal(tracker([bus('a',node(612),-1)],t+11000).visible[0].led,614);
assert.equal(tracker([],t+31000).visible.length,1);
assert.equal(tracker([],t+41000).visible.length,0);
assert.equal(tracker([],t+190000).remembered,3);
assert.equal(tracker([],t+251000).remembered,0);
const short=make({memoryMs:180000});
short([bus('a',node(614))],t);
assert.equal(short([],t+181000).remembered,0);
assert.throws(()=>short([],t));
assert.equal(make()([bus('a',node(1140))],t).visible[0].reason,"ambiguous");
assert.equal(make()([bus('a',node(614),0,'999')],t).visible[0].led,614);
assert.equal(make()([bus('',node(614)),bus('a',node(614),1),bus('b',node(612),-31000)],t).visible.length,0);
assert.equal(make()([bus('a',node(614)),bus('a',node(612))],t).visible[0].reason,'conflict');
const pair={...board,nodes:[-1,1].map((sign,i)=>({...node(612+i),lat:63.4,lon:10.4+sign*0.0002}))};
const mid={lat:63.4,lon:10.4}, point=bus('a',mid);
const two=()=>make({board:pair});
assert.equal(two()([point],t).visible[0].reason,'ambiguous');
const vm={trip:point.trip,id:'a',line:'1',received:t,arrival:t-3000,source:t,quay:node(613).quayId};
const reported=(change)=>two()([{...point,stopReport:{...vm,...change}}],t).visible[0].led;
assert.equal(reported({}),613);
for (const patch of [{received:t+1},{trip:'wrong'},{line:'11'},{id:'b'},{departure:t}])
  assert.equal(reported(patch),undefined);
for (const sign of [-1,1]) {
  const move=two(), expected=sign===1?613:612;
  move([bus('a',{...mid,lat:mid.lat-sign*.0005},-20000)],t-20000);
  move([bus('a',pair.nodes[expected-612],-10000)],t-10000);
  const p=move([point],t).visible[0];
  assert.equal(p.led,expected);
  assert.equal(p.reason,'motion');
  assert.equal(move([{...bus('a',mid,5000),trip:'new'}],t+5000).visible[0].history,1);
}
console.log('V2.38 PASS: detours, collisions, side, ambiguity, VM causality, freshness, trip reset and expiry');
