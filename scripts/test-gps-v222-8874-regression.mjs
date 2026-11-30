// V2.22 read-only, data-derived regression guard for the Nov 23 vehicle 8874
// comparison. This checks the recorder's A/B decision contract; it does NOT
// execute the V2.17/V2.21 GPS engines or independently validate physical travel.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
const fixture=JSON.parse(readFileSync(new URL('./fixtures/gps-8874-2026-11-23.json',import.meta.url),'utf8'));
assert.equal(fixture.day,'2026-11-23');
assert.equal(fixture.line,'11');
assert.equal(fixture.vehicle,'8874');
assert.deepEqual(fixture.cases.map(c=>c.ttl),[180,240]);
const get=(ttl,file)=>{
 const d=fixture.cases.find(c=>c.ttl===ttl)?.decisions.find(d=>d.file===file);
 assert(d,`Missing ${ttl}s ${file}`);return d;
};
const noEvidence=e=>!e?.same&&!e?.opposite;
const qualified=(e,at)=>e&&e.identityMatches===true&&Number.isFinite(e.availableAt)
 &&e.availableAt<=at&&new Set(e.quays).size>=2;
for(const ttl of [180,240]){
 const first=get(ttl,'gps-00005.json');
 for(const variant of ['A','B']){
  assert.equal(first[variant].locked,true);
  assert.equal(first[variant].direction,'outbound');
  assert(noEvidence(first[variant].evidence),'Initial lock is not independently SIRI-confirmed');
 }
 const conflict=get(ttl,'gps-00017.json');
 for(const variant of ['A','B']){
  assert.equal(conflict[variant].fullRejection,true);
  assert.equal(conflict[variant].label,'review-conflict');
  assert(qualified(conflict[variant].evidence.opposite,conflict.requestAt));
 }
 const rejected=get(ttl,'gps-00037.json');
 assert(rejected.candidates.some(c=>c.quay==='NSR:Quay:75464'&&c.directions.includes('outbound')));
 assert(qualified(rejected.B.evidence.same,rejected.requestAt));
 assert.equal(rejected.B.evidence.same.direction,'inbound');
 assert.equal(rejected.B.fullRejection,true);
 assert.equal(rejected.B.label,'rejection-supported');
 const end=get(ttl,'gps-00045.json');
 for(const variant of ['A','B']){
  assert.equal(end[variant].locked,true);
  assert.equal(end[variant].direction,'inbound');
 }
}
const early=get(180,'gps-00031.json');
assert.equal(early.A.locked,false);
assert.equal(early.B.locked,true);
assert.equal(early.B.direction,'inbound');
assert(noEvidence(early.B.evidence),'Early B lock cannot be labeled independently confirmed');
const reject180=get(180,'gps-00037.json');
assert.equal(reject180.A.sequenceConflict,true);
assert.equal(reject180.A.fullRejection,false);
assert.equal(reject180.B.sequenceConflict,false);
const lock240=get(240,'gps-00027.json');
assert.equal(lock240.A.locked,true);
assert.equal(lock240.B.locked,true);
const reject240=get(240,'gps-00037.json');
assert.equal(reject240.A.fullRejection,true);
assert.equal(reject240.B.fullRejection,true);
for(const variant of ['A','B'])assert.equal(get(240,'gps-00043.json')[variant].fullRejection,true);
for (const [ttl, variants] of [[180, ['B']], [240, ['A', 'B']]]) {
 const rejected = get(ttl, 'gps-00037.json');
 assert.deepEqual(rejected.candidates, [{quay: 'NSR:Quay:75464', directions: ['outbound']}]);
 for (const variant of variants) {
  const decision = rejected[variant];
  assert.equal(decision.directionAtDecision, 'inbound');
  assert.equal(decision.label, 'rejection-supported');
  assert(qualified(decision.evidence.same, rejected.requestAt));
  assert.deepEqual(new Set(decision.evidence.same.quays), new Set(['NSR:Quay:73336', 'NSR:Quay:72279']));
 }
}

// The optional analysis directory contains the private recorder export.
const analysisDirectory = process.argv[2];
if (analysisDirectory) {
 const readExport = (name) => JSON.parse(readFileSync(join(analysisDirectory, name), 'utf8'));
 const comparison = readExport('comparison.json');
 const {packets} = readExport('input.json');
 const line = 'ATB:Line:2_' + fixture.line;
 const identity = [fixture.day, line, fixture.trip, fixture.vehicle];
 assert.equal(comparison.radiusMeters, 85);

 for (const {ttl, decisions} of fixture.cases) {
  const windows = comparison.windows.filter((window) =>
   window.ttl === ttl && window.identity.every((value, index) => value === identity[index])
   && window.identity.length === identity.length);
  assert.equal(windows.length, 1, 'Expected one matching replay window at ' + ttl + 's');
  assert.equal(windows[0].decisions.length, 23);

  for (const expected of decisions) {
   const matches = windows[0].decisions.filter((decision) => decision.file === expected.file);
   assert.equal(matches.length, 1, expected.file);
   const [actual] = matches;
   assert.equal(actual.requestAt, expected.requestAt);
   assert.deepEqual((actual.candidates ?? []).map(({quay, directions}) => ({quay, directions})), expected.candidates);

   for (const variant of ['A', 'B']) {
    for (const [key, value] of Object.entries(expected[variant])) {
     if (key !== 'evidence') assert.deepEqual(actual[variant][key], value, expected.file + ' ' + variant + ' ' + key);
    }
    for (const relation of ['same', 'opposite']) {
     const evidence = actual[variant].evidence?.[relation] ?? null;
     const expectedEvidence = expected[variant].evidence[relation];
     if (!expectedEvidence) {
      assert.equal(evidence, null);
      continue;
     }
     assert(evidence);
     const {calls, direction, availableAt} = evidence;
     const quays = [...new Set(calls.map((call) => call.quay))];
     for (const call of calls) {
      assert.deepEqual([call.day, call.line, call.trip, call.vehicle], identity);
      assert.equal(call.direction.toLowerCase(), direction);
      assert(call.receivedAt <= actual.requestAt);
      const packet = packets.find((item) => item.service === 'vm' && item.file === call.file);
      assert(packet);
      assert.equal(packet.receivedAt, call.receivedAt);
      assert(packet.rows.some((row) =>
       [row.day, row.line, row.trip, row.vehicle, row.direction, row.quay, row.recordedAt]
        .every((value, index) => value === [...identity, call.direction, call.quay, call.recordedAt][index])));
     }
     assert.equal(availableAt, Math.max(...calls.map((call) => call.receivedAt)));
     assert.deepEqual(new Set(quays), new Set(expectedEvidence.quays));
     assert.equal(direction, expectedEvidence.direction);
     assert.equal(availableAt, expectedEvidence.availableAt);
    }
   }
  }
 }
 console.log('PASS 8874 fixture provenance: comparison decisions and SIRI VM packets');
}
console.log('PASS GPS V2.22 8874: 180/240s A/B recorder regression and time-correct identity-linked SIRI evidence');
