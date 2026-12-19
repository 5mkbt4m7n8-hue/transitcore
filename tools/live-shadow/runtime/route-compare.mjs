import fs from 'node:fs';
import assert from 'node:assert/strict';
const [basePath,routePath,out]=process.argv.slice(2);
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const base=read(basePath), route=read(routePath);
assert.equal(base.results.length,route.results.length);
const windows=route.results.map((r,i)=>{
 const b=base.results[i];
 for(const k of ['window','day','line','trip','vehicle','ttl'])assert.equal(r[k],b[k]);
 assert.equal(r.decisions.length,b.decisions.length);
 const decisions=r.decisions.map((d,j)=>{
  const x=b.decisions[j];
  for(const k of ['file','sourceAt','receivedAt'])assert.equal(d[k],x[k]);
  const {diagnostics,...a}=d.A;assert.deepEqual(a,x.A);
  return {file:d.file,sourceAt:d.sourceAt,receivedAt:d.receivedAt,A:x.A,B:x.B,C:d.B};
 });
 return {identity:[r.day,r.line,r.trip,r.vehicle],window:r.window,ttl:r.ttl,decisions,totals:{A:b.totals.A,B:b.totals.B,C:r.totals.B},memoryUses:r.memoryUses,memoryAccepted:r.memoryAccepted,memoryOpposite:r.memoryOpposite,memoryClears:r.memoryClears};
});
fs.writeFileSync(out,JSON.stringify({windows},null,2));
