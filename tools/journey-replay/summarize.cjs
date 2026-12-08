const fs = require('node:fs');
const html = fs.readFileSync(process.argv[2], 'utf8');
const start = html.indexOf('const data=') + 'const data='.length;
const end = html.indexOf('const $=', start);
const data = JSON.parse(html.slice(start,end).trimEnd().slice(0,-1));
const count = (obj,k) => obj[k]=(obj[k]??0)+1;
const out={journeys:data.journeys.length,sessions:data.sources.length,ttl:{}};
const losses=[];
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
      const a=d.A.diagnostics?.quays??[];
      const support=evidence.size===1&&a.length===1&&d.A.direction
        ? (evidence.has(d.A.direction+'|'+a[0])?'VM stotter A':'VM motsier A'):'A uavklart';
      count(summary.losses,support);
      if(d.C.accepted)count(summary.losses,'C aksepterer uten l�s (overlapp)');
      losses.push({date:j.date,line:j.line,bus:j.bus,trip:j.trip,ttl,support,...d,vm});
    }
    for(const location of ['Tonstadkrysset','Lerkendal']){
      const localA=d.A.diagnostics?.quays.some(q=>data.nodes[q]?.some(n=>n.name===location));
      const localC=d.C.diagnostics?.quays.some(q=>data.nodes[q]?.some(n=>n.name===location));
      if(!localA&&!localC)continue;
      const s=summary.localities[location]??=( {});
      for(const arm of ['A','B','C']){
        const m=d[arm], q=m.diagnostics?.quays??[];
        if(!q.some(x=>data.nodes[x]?.some(n=>n.name===location)))continue;
        if(m.locked)count(s,arm);
        if(m.accepted&&q.length===1&&m.direction&&evidence.size===1){
          count(s,arm+(evidence.has(m.direction+'|'+q[0])?' stottet':' motsagt'));
        }
      }
      if(evidence.size===1)count(s,'VM med samtidig passering');
    }
  }
  summary.unique=keys.size;
  summary.lossJourneys=lossJourneys.size;
}
console.log(JSON.stringify(out,null,2));
if(process.argv[3])fs.writeFileSync(process.argv[3],JSON.stringify(data.priority ?? losses,null,2)+'\n');
