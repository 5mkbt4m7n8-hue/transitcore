import assert from 'node:assert/strict';
import {combinedResolver,sequenceResolver} from '../core/engines/trondheim-sequence.mjs';
import {createTrondheimTracker} from '../core/engines/trondheim-tracker.mjs';
import profile from '../config/routes/atb-bus-1-live.json' with {type:'json'};

const nodes=['A','B','C','C','D'].map((stationId,led)=>({
  stationId,led,quayId:'q'+led,lat:63.4,lon:10.4+[0,.004,.008,.0086,.012][led],
  routes:led===4?['other']:[profile.id]
}));
const board={id:'trondheim-city-lines-catalog',nodes};
const routes={1:{patterns:[
  {directionType:'outbound',quays:['q0','q1','q2']},
  {directionType:'inbound',quays:['q3','q1','q0']}
]}};
const combined=combinedResolver(board,routes);
const triple=sequenceResolver(board,routes,3);
const create=(resolveSequence=combined)=>createTrondheimTracker({board,profiles:[profile],resolveSequence});
const point=(n,t,trip='day/trip')=>({id:'bus',publicCode:'1',trip,latitude:nodes[n].lat,
  longitude:nodes[n].lon,timestamp:new Date(t).toISOString()});
function run(list,resolve,interval=40000) {
  const update=create(resolve);
  return list.map((n,i)=>update([point(n,i*interval)],i*interval).visible[0]);
}
const [a,b,c]=run([0,1,3]);
assert.equal(a.direction,undefined);
assert.equal(b.reason,'ab');
assert.equal(c.reason,'abc');
assert.equal(c.led,2);
assert.deepEqual(c.trail,['A','B','C']);
assert.equal(run([3,1,0])[2].direction,'inbound');
assert.equal(run([0,0,3],triple)[2].direction,undefined);
assert.equal(run([0,1,3],triple,125000)[2].direction,undefined);
assert.equal(run([0,1,4])[2].led,4);
assert.equal(run([0,1,4,3])[3].direction,undefined);
const trip=create();
trip([point(0,0)],0);
trip([point(1,30000)],30000);
assert.equal(trip([point(3,60000,'new')],60000).visible[0].led,3);
const live=create();
live([point(0,0)],0);
live([point(1,30000)],30000);
const fix=point(3,60000);
fix.stopReport={id:'bus',line:'1',trip:fix.trip,received:60000,source:59000,arrival:58000,quay:'q3'};
assert.equal(live([fix],60000).visible[0].reason,'vm');
const ambiguous=combinedResolver(board,{1:{patterns:[...routes[1].patterns,
  {directionType:'other',quays:['q0','q1','q3']}]}});
assert.equal(run([0,1,3],ambiguous)[2].led,3);
console.log('V2.39 PASS: ordered stations, duplicate, expiry, reverse, detour, trip change, VM and conflicting patterns');

// A passing observation 55 m from D does not block A -> C. A close
// visit to D still breaks the chain. V2.39 remains available unchanged.
function gap(resolve, offset, reported=false) {
  const update=create(resolve);
  update([point(0,0)],0);
  const passing=point(4,40000);
  passing.latitude+=offset;
  if (reported) passing.stopReport={id:'bus',line:'1',trip:passing.trip,received:40000,
    source:40000,arrival:39000,quay:'q4'};
  update([passing],40000);
  return update([point(3,80000)],80000).visible[0];
}
const recover=combinedResolver(board,routes,true);
assert.equal(gap(combined,.0005).led,3);
assert.equal(gap(recover,.0005).led,2);
assert.equal(gap(recover,.0005).reason,'recovered');
assert.equal(gap(recover,.0001).led,3);
assert.equal(gap(recover,.00035,true).led,3);
