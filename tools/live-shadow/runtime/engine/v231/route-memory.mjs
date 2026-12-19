import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import shadow from '../v223/TransitCore/web/linear/network/gps-v2-shadow.js';
import {classifyV217Lock,classifyV213Direction} from '../v223/TransitCore/worker/trondheim-gps-v25.mjs';
import {recovery, SiriHistory, stopPairs} from '../v223/recovery.mjs';

const [input, output, mode] = process.argv.slice(2);
const read = p => JSON.parse(readFileSync(p, 'utf8'));
const {manifests, packets, coverage, legacy, legacyClock} = read(input);
const board = read(new URL('../v223/TransitCore/config/boards/trondheim-city-lines-catalog.json', import.meta.url));
const patterns = read(new URL('../v223/TransitCore/config/gps/atb-journey-patterns-1-11.json', import.meta.url));
const radiusMeters = 85;
// GPS wins ties. SIRI in a batch is processed atomically before recovery.
packets.sort((a,b) => a.receivedAt - b.receivedAt || Number(a.service === 'vm') - Number(b.service === 'vm'));
const count = (obj, k) => obj[k] = (obj[k] ?? 0) + 1;
const results = [];
const threshold = Number(process.env.RM || 0);
for (const manifest of manifests) {
  const line = manifest.line.split('_').at(-1);
  const start = Date.parse(manifest.start) / 1000, end = Date.parse(manifest.end) / 1000;
  const id = createHash('sha256').update(manifest.vehicle).digest('hex');
  const ps = patterns.lines[line].patterns.filter(p => ['inbound','outbound'].includes(p.directionType)
    && p.quays.length >= 2 && p.quays.every(q => /^NSR:Quay:\d+$/.test(q)));
  const nodes = new Map();
  for (const n of board.nodes) {
    if (n.quayId && Number.isInteger(n.led) && Number.isFinite(n.lat) && Number.isFinite(n.lon)) {
      nodes.set(n.quayId, nodes.has(n.quayId) ? null : n);
    }
  }
  function near(point, quay) {
    const n = nodes.get(quay);
    if (!n?.routes.includes('atb-bus-' + line + '-live')) return false;
    const rad = Math.PI / 180;
    const lat = point.latitude * rad, lon = point.longitude * rad;
    const h = Math.sin((n.lat * rad - lat) / 2)**2
      + Math.cos(lat) * Math.cos(n.lat * rad) * Math.sin((n.lon * rad - lon) / 2)**2;
    return 12742000 * Math.asin(Math.min(1, Math.sqrt(h))) <= radiusMeters;
  }
  for (const ttl of [180,240]) {
    const siri = new SiriHistory(manifest);
    const used = new Set(), points = [], decisions = [], recoveries = [], siriCounts = {}, gpsCounts = {};
    const auditCalls = new Set();
    const states = {A: [], B: []};
    let lastGps = -Infinity;
    let memory = null, memoryUses = 0, memoryAccepted = 0, memoryOpposite = 0, memoryClears = 0, streak = 0;
    const fresh = track => track && nowMs - track.lastSeen <= ttl * 1000 ? track : null;
    let nowMs = 0;
    let issuedAt = null;
    let endAt = start;
    const candidateEvents = new Map();
    function observeCandidates(at) {
      if (siri.blocked) return;
      for (const g of points.filter(p => p.sequenceConflict && at-p.receivedAt <= ttl)) {
        for (const call of siri.calls.values()) {
          if (g.sourceAt < call.arrival || g.sourceAt > call.departure || !near(g,call.quay)) continue;
          const directions = new Set(ps.filter(p => p.quays.includes(call.quay)).map(p=>p.directionType));
          if (directions.size !== 1 || g.prior?.direction) continue;
          const [direction] = directions;
          if (g.prior?.hypotheses.some(([pi,i,,moves]) => ps[pi].directionType === direction
              ? ps[pi].quays.slice(0,i).includes(call.quay) : moves > 0)) continue;
          const key = JSON.stringify([g.file,call.quay,call.arrival,call.departure]);
          if (!candidateEvents.has(key)) candidateEvents.set(key,{gpsFile:g.file,siriFile:call.file,
            quay:call.quay,direction,openedAt:at,expiresAt:g.receivedAt+ttl,outcome:'pending'});
        }
      }
    }
    function tryRecovery(at) {
      if (mode === '--baseline-only') return;
      observeCandidates(at);
      const r = recovery(siri, points, ps, fresh(states.B[0]), at, ttl, near, used);
      if (!r) return;
      used.add(r.second);
      const ev = candidateEvents.get(JSON.stringify([r.candidate.file,r.first.quay,r.first.arrival,r.first.departure]));
      if (ev) Object.assign(ev,{outcome:'confirmed', outcomeAt:at,followGpsFile:r.follow.file,followSiriFile:r.second.file,followQuay:r.second.quay});
      // Preserve the age of the GPS observation behind the restored lock.
      states.B = [{key:line+'|'+id, lastSeen:legacyClock ? r.follow.sourceAt * 1000 + 1000 : Math.floor(r.follow.receivedAt * 1000),
        direction:r.direction, basis:'gps-sequence', hypotheses:r.hypotheses}];
      recoveries.push({receivedAt:at, ...r});
    }
    for (const packet of packets) {
      const at = packet.receivedAt;
      if (at < start || at > end) continue;
      endAt = at;
      if (!legacyClock || packet.service === 'gps') nowMs = Math.floor(at * 1000);
      else nowMs = Math.max(nowMs, Math.floor(at * 1000));
      if (packet.service === 'vm') {
        const rows = packet.rows.filter(row => row.vehicle === manifest.vehicle && row.line === manifest.line);
        const identityConflict = rows.some(row => row.recordedAt >= siri.latest && row.recordedAt <= at
          && (row.trip !== manifest.trip || row.day !== manifest.day || row.cancelled));
        if (identityConflict) {
          const conflict = rows.filter(r => r.recordedAt >= siri.latest && r.recordedAt <= at
            && (r.trip !== manifest.trip || r.day !== manifest.day || r.cancelled)).at(-1);
          count(siriCounts, siri.ingest(conflict, packet));
          points.length = 0;
          for (const ev of candidateEvents.values()) if (ev.outcome === 'pending' && ev.expiresAt >= at) {
            ev.outcome = 'identity-conflict'; ev.outcomeAt = at;
          }
          // Discard experimental state on a conflicting identity.
          states.B = structuredClone(states.A);
          memory = null; streak = 0;
          continue;
        }
        for (const row of rows) count(siriCounts, siri.ingest(row, packet));
        for (const call of siri.calls.values()) auditCalls.add(call);
        tryRecovery(at);
        continue;
      }
      const archived = legacy?.[manifest.window]?.[packet.file];
      if (legacy && !archived) continue;
      const rows = legacy ? [archived] : packet.rows.filter(r => r.vehicleId === manifest.vehicle && r.line.publicCode === line);
      if (rows.length !== 1) {
        if (rows.length) count(gpsCounts, 'ambiguous-position');
        continue;
      }
      const [row] = rows;
      const ids = [row.serviceJourney?.id, row.datedServiceJourney?.id, row.datedServiceJourney?.serviceJourney?.id].filter(Boolean);
      const days = [row.serviceJourney?.date, row.datedServiceJourney?.operatingDay].filter(Boolean);
      if (!legacy && (!ids.length || !days.length || ids.some(x => x !== manifest.trip) || days.some(x => x !== manifest.day))) {
        count(gpsCounts, 'unproven-gps-identity');
        continue;
      }
      const sourceAt = Date.parse(row.lastUpdated) / 1000;
      const {latitude, longitude} = row.location ?? {};
      if (!Number.isFinite(sourceAt) || sourceAt < start || sourceAt > at || at - sourceAt > 30
          || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        count(gpsCounts, 'invalid-or-stale');
        continue;
      }
      if (sourceAt <= lastGps) {
        count(gpsCounts, 'duplicate-or-out-of-order');
        continue;
      }
      lastGps = sourceAt;
      if (legacyClock) {
        nowMs = sourceAt * 1000 + 1000;
        if (issuedAt === null || sourceAt - issuedAt >= 1800) {
          issuedAt = sourceAt;
          states.A = []; states.B = []; memory = null; streak = 0;
        }
      }
      const sample = {boardProfile:board.id, generatedAt:new Date(sourceAt * 1000).toISOString(),
        ttlSeconds:30, leds:[{vehicle:{id, line, positionType:'gps-nearest-stop', latitude, longitude, ageSeconds:0}}]};
      const freshBefore = {A:states.A.length, B:states.B.length};
      const decision = {sourceAt, receivedAt:at, file:packet.file};
      for (const arm of ['A','B']) {
        const engine = shadow.create({board, patterns, lineCodes:[line], radiusMeters, trackTtlMs:ttl * 1000});
        let injected = false;
        if (threshold && arm === 'B' && memory && !siri.blocked && !fresh(states.B[0])) {
          engine.restoreSnapshot([{...memory,lastSeen:nowMs-ttl*1000}], {now:nowMs});
          injected = true; memoryUses++;
        } else engine.restoreSnapshot(states[arm], {now:nowMs});
        const [prior] = engine.exportSnapshot({now:nowMs});
        const metrics = engine.ingest(sample, {now:nowMs}).lines[line];
        const [current] = states[arm] = engine.exportSnapshot({now:nowMs});
        const accepted = current?.lastSeen === nowMs;
        if (threshold && arm === 'B') {
          if (injected && !accepted) states.B = [];
          if (injected && accepted) memoryAccepted++;
          if (accepted && current.direction && current.hypotheses.length && current.hypotheses.every(h=>h[3]>=threshold-1) && !siri.blocked) {
            memory = structuredClone(current); streak = 0;
          } else if (memory && accepted && current.direction === memory.direction) {
            memory = structuredClone(current); streak = 0;
          }
          if (memory && metrics.sourceDirectionConflict) {
            const calls = [...siri.calls.values()].filter(c=>c.receivedAt<=at && c.departure>=at-ttl);
            const opposite = calls.some(a=>calls.some(b=>stopPairs(a,b,ps).some(h=>ps[h[0]].directionType!==memory.direction)));
            if (opposite) { memoryOpposite++; streak++; if(streak>=2){memory=null; states.B=[]; memoryClears++; streak=0;} }
          }
        }
        const locked = Boolean(accepted && prior && classifyV217Lock(prior, current, line));
        decision[arm] = {accepted, locked, direction:locked ? current.direction : null,
          expired:Boolean(!prior && freshBefore[arm]), sequenceConflict:Boolean(metrics.sequenceConflict)};
        decision[arm].diagnostics={metrics,prior,current,classes:locked?classifyV217Lock(prior,current,line):[],
          reason:accepted?classifyV213Direction(current,line):null,
          quays:[...new Set((current?.hypotheses??[]).map(([i,j])=>ps[i].quays[j]))]};
        if (arm === 'B') points.push({sourceAt, receivedAt:at, latitude, longitude,
          file:packet.file, prior, sequenceConflict:decision.B.sequenceConflict});
      }
      decisions.push(decision);
      tryRecovery(at);
    }
    // Use a distinct later stop sequence as a retrospective check. Its receipt is
    // part of confirmation latency and never affects any decision above.
    const audit = [...auditCalls];
    function evidence(lockAt, ignored) {
      const after = audit.filter(c => c.arrival > lockAt && !ignored.has(c.quay));
      return after.flatMap(a => after.flatMap(b => {
        const pair = stopPairs(a, b, ps)[0];
        return pair ? [{direction:ps[pair[0]].directionType, receivedAt:Math.max(a.receivedAt,b.receivedAt),
          files:[a.file,b.file]}] : [];
      })).sort((a,b) => a.receivedAt-b.receivedAt);
    }
    const totals = {};
    const ignored = new Set(recoveries.flatMap(r => [r.first.quay,r.second.quay]));
    const firstRecoveryAt = recoveries[0]?.receivedAt ?? Infinity;
    for (const arm of ['A','B']) {
      const locks = decisions.filter(d => d[arm].locked).map(d => ({at:d.receivedAt, direction:d[arm].direction, decision:d}));
      if (arm === 'B') locks.push(...recoveries.map(r => ({at:r.receivedAt, direction:r.direction})));
      locks.sort((a,b) => a.at-b.at);
      const summary = totals[arm] = {accepted:decisions.filter(d => d[arm].accepted).length,
        gpsLocks:decisions.filter(d => d[arm].locked).length, conflicts:0, uncertainLocks:0,
        supportedLocks:0, firstSupported:null, firstLock:locks[0]?.at ?? null, supportedGpsAfterRecovery:0,
        subsequentGpsAccepted:decisions.filter(d => d.receivedAt > firstRecoveryAt && d[arm].accepted).length};
      for (const lock of locks) {
        const support = evidence(lock.at, ignored);
        const dirs = new Set(support.map(s => s.direction));
        if (dirs.size !== 1) summary.uncertainLocks++;
        else if (!dirs.has(lock.direction)) summary.conflicts++;
        else {
          summary.supportedLocks++;
          if (lock.decision && lock.at > firstRecoveryAt) summary.supportedGpsAfterRecovery++;
          summary.firstSupported ??= {lockAt:lock.at, secondsFromWindowStart:lock.at-start, confirmationSecondsFromWindowStart:support[0].receivedAt-start, ...support[0]};
        }
      }
    }
    for (const ev of candidateEvents.values()) if (ev.outcome === 'pending' && ev.expiresAt < endAt) {
      ev.outcome = 'expired'; ev.outcomeAt = ev.expiresAt;
    }
    const candidates = [...candidateEvents.values()];
    results.push({...manifest, ttl, memoryUses, memoryAccepted, memoryOpposite, memoryClears, siriCounts, gpsCounts, totals, decisions, recoveries, candidates,
      calls:manifest.vehicle === '8835' || manifest.vehicle === '8867' ? audit : undefined});
  }
}
writeFileSync(output, JSON.stringify({radiusMeters, coverage, results}, null, 2));



