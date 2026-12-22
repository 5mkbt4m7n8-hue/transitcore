import assert from 'node:assert/strict';
import {resolver} from './oslo-v23.mjs';
const targets=['Kalbakken','Rødtvet','Ammerud'].map(name=>({nodes:['A','B'].map(directionSide=>({name,directionSide,routes:['rut-metro-5-live']}))}));
const call=minute=>({realtime:true,date:'2026-12-21',aimedDepartureTime:'2026-12-21T09:0'+minute+':00Z',
  serviceJourney:{id:'test',journeyPattern:{line:{id:'RUT:Line:5',publicCode:'5'}}}});
const probe=(engine,now,a,b,c)=>{
  const data=Object.fromEntries([a,b,c].map((x,i)=>['q'+i,{estimatedCalls:x?[x]:[]}]));
  return engine({data},now)(a,targets[0].nodes)?.directionSide;
};
const memory=resolver(targets,180000),fresh=resolver(targets,0);
assert.equal(probe(memory,0,call(2),call(3)),'A');
assert.equal(probe(memory,10000,call(2)),'A');
assert.equal(probe(memory,190000,call(2)),undefined);
assert.equal(probe(fresh,0,call(2),call(1)),'B');
assert.equal(probe(fresh,1,call(2)),undefined);
assert.equal(probe(fresh,2,call(2),call(3),call(3)),undefined);
assert.equal(probe(fresh,3,call(2),{...call(3),date:'2026-12-22'}),undefined);
assert.equal(probe(fresh,4,call(2),{...call(3),cancellation:true}),undefined);
console.log('Oslo V2.3 PASS');
