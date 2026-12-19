import assert from 'node:assert/strict';
import {monitor} from './compare.mjs';
import board from '../../config/boards/trondheim-city-lines-catalog.json' with {type:'json'};
const t=Date.UTC(2026,11,1,10),n=board.nodes.find(n=>n.led===612);
const bus={vehicleId:'a',line:{publicCode:'1'},lastUpdated:new Date(t).toISOString(),
  location:{latitude:n.lat,longitude:n.lon},serviceJourney:{id:'trip',date:'2026-12-01'}};
const vm={vehicle:'a',line:'ATB:Line:2_1',day:'2026-12-01',trip:'trip',quay:n.quayId,
  recordedAt:new Date(t+3000).toISOString(),actualArrival:new Date(t-1000).toISOString(),
  actualDeparture:new Date(t+2000).toISOString()};
const m=monitor();
m.ingest({kind:'gps',at:t,rows:[bus,{...bus,vehicleId:'b'}]});
assert.equal(m.view(t).rows.length,2);
assert.equal(m.view(t).pending,2);
m.ingest({kind:'gps',at:t+500,rows:[bus]});
assert.equal(m.view(t).pending,2);
m.ingest({kind:'vm',at:t+4000,rows:[vm,{...vm,quay:'other'}]});
m.ingest({kind:'vm',at:t+5000,rows:[{...vm,day:'2026-12-02'}]});
assert.equal(m.view(t+5000).pending,2);
m.ingest({kind:'vm',at:t+6000,rows:[vm]});
m.ingest({kind:'vm',at:t+7000,rows:[vm]});
for (const score of Object.values(m.view(t+7000).scores))assert.equal(score.agree,1);
m.ingest({kind:'gps',at:t+31000,error:'timeout'});
assert.equal(m.view(t+31000).rows.length,0);
assert.equal(m.view(t+31000).errors,1);
assert.equal(m.view(t+240001).pending,0);
console.log('V2.40 OK');
