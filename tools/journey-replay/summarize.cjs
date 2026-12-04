const fs = require('node:fs');
const html = fs.readFileSync(process.argv[2], 'utf8');
const data = JSON.parse(html.split('const data=')[1].split(';\nconst $=')[0]);
const count = (obj,k) => obj[k]=(obj[k]??0)+1;
const out={journeys:data.journeys.length,sessions:data.sources.length,ttl:{}};
for(const ttl of [180,240]){
  const summary=out.ttl[ttl]={frames:0,unique:0,arms:{A:{},B:{},C:{}},losses:{},localities:{}};
  const keys=new Set();
  const lossJourneys=new Set();
  for(const j of data.journeys) for(const d of j.frames[ttl]??[]){
    summary.frames++;
    keys.add(JSON.stringify([j.date,j.line,j.trip,j.bus,d.sourceAt]));
    const vm=d.vm.map(i=>j.vm[i]).filter(r=>r.received>d.receivedAt&&r.direction&&r.quay);
    const evidence=new Set(vm.map(r=>r.direction.toLowerCase()+'|'+r.quay));
    for(const arm of ['A','B','C']){
      const m=d[arm], q=m.diagnostics?.quays??[], s=summary.arms[arm];
      if(m.locked)count(s,'locks');
      if(m.sequenceConflict)count(s,'conflicts');
      if(m.accepted&&q.length===1&&m.direction&&evidence.size===1)
        count(s,evidence.has(m.direction+'|'+q[0])?'supported':'opposed');
      else count(s,'unknown');
    }
    if(d.A.locked&&!d.C.locked){
      lossJourneys.add(JSON.stringify([j.date,j.line,j.trip,j.bus]));
      count(summary.losses,d.C.diagnostics?.reason??'Uavklart');
      if(d.C.sequenceConflict)count(summary.losses,'Sekvenskonflikt (overlapp)');
      if(evidence.size===1)count(summary.losses,'VM med samtidig passering');
    }
    for(const location of ['Tonstadkrysset','Lerkendal']){
      const localA=d.A.diagnostics?.quays.some(q=>data.nodes[q]?.some(n=>n.name===location));
      const localC=d.C.diagnostics?.quays.some(q=>data.nodes[q]?.some(n=>n.name===location));
      if(!localA&&!localC)continue;
      const s=summary.localities[location]??=( {});
      if(localA&&d.A.locked)count(s,'A');
      if(localC&&d.C.locked)count(s,'C');
      if(evidence.size===1)count(s,'VM med samtidig passering');
    }
  }
  summary.unique=keys.size;
  summary.lossJourneys=lossJourneys.size;
}
console.log(JSON.stringify(out,null,2));
