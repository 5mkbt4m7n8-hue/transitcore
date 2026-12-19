// Offline aggregate and reference checks. Never print a vehicle or trip ID.
const assert = require('node:assert/strict');
const html = require('node:fs').readFileSync(process.argv[2], 'utf8');
const start = html.indexOf('const data=') + 'const data='.length;
const end = html.indexOf('const $=', start);
const data = JSON.parse(html.slice(start, end).trimEnd().slice(0, -1));
assert.equal(data.sources.length, 18);
assert.equal(data.journeys.length, 319);
assert.equal(data.priority.length, 39);
assert.equal(data.priority.filter(g => g.vmSupported).length, 15);
const key = j => JSON.stringify([j.date,j.line,j.trip,j.bus]);
const journeys = new Map(data.journeys.map(j => [key(j),j]));
assert.equal(journeys.size, 319);
for (const [ttl, expectedNet, expectedLost] of [[180,323,39],[240,284,29]]) {
  const pending = new Set(), reasons = {};
  let frames=0, net=0;
  for (const [id,j] of journeys) {
    for (const [i,d] of (j.frames[ttl]??[]).entries()) {
      frames++;
      net += Number(d.C.locked)-Number(d.A.locked);
      if (d.A.locked && !d.C.locked) {
        assert.ok(d.C.accepted);
        const reason=d.C.diagnostics.reason;
        reasons[reason]=(reasons[reason]??0)+1;
        pending.add(id+'#'+i);
      }
    }
  }
  assert.deepEqual(reasons,ttl===180 ? {NoAfter:23,NoAdvance:16} : {NoAfter:18,NoAdvance:11});
  assert.deepEqual([frames,net,pending.size],[14586,expectedNet,expectedLost]);
  for (const group of data.priority) {
    const id=key(group);
    for (const ref of group.decisions.filter(r=>r.ttl===ttl)) {
      const d=journeys.get(id).frames[ttl][ref.index];
      assert.equal(d.sourceAt,ref.sourceAt);
      assert.equal(d.file,ref.file);
      assert.equal(d.session,ref.session);
      assert.ok(pending.delete(id+'#'+ref.index),'duplicate or unexpected reference');
    }
  }
  assert.equal(pending.size,0,'missing A-only decisions');
  console.log({ttl,frames,net,checked:expectedLost});
}
