export class SiriHistory {
  constructor(identity) {
    this.identity = identity;
    this.latest = -Infinity;
    this.calls = new Map();
    this.blocked = false;
  }

  ingest(row, packet) {
    const {receivedAt} = packet;
    if (!Number.isFinite(receivedAt) || !Number.isFinite(row.recordedAt) || row.recordedAt > receivedAt) return 'invalid-time';
    const {vehicle, line, trip, day} = this.identity;
    if (row.vehicle !== vehicle || row.line !== line) return 'other-vehicle';
    if (row.recordedAt < this.latest) return 'out-of-order';
    if (row.trip !== trip || row.day !== day || row.cancelled) {
      this.latest = row.recordedAt;
      this.calls.clear();
      this.blocked = true;
      return 'identity-conflict';
    }
    if (this.blocked && row.recordedAt === this.latest) return 'identity-conflict';
    this.latest = row.recordedAt;
    this.blocked = false;
    const {quay, actualArrival: arrival, actualDeparture: departure} = row;
    if (!quay || !Number.isFinite(arrival) || !Number.isFinite(departure)
        || arrival > departure || departure > row.recordedAt) return 'incomplete-call';
    const key = JSON.stringify([quay, arrival, departure]);
    if (this.calls.has(key)) return 'duplicate';
    this.calls.set(key, {...row, arrival, departure, receivedAt, file:packet.file});
    return 'stored';
  }
}

export function stopPairs(first, second, patterns) {
  if (first.quay === second.quay || first.departure >= second.arrival) return [];
  const directions = quay => new Set(patterns.filter(p => p.quays.includes(quay)).map(p => p.directionType));
  const a = directions(first.quay), b = directions(second.quay);
  if (a.size !== 1 || b.size !== 1 || [...a][0] !== [...b][0]) return [];
  return patterns.flatMap((p, pattern) => p.quays.flatMap((quay, index) => {
    if (quay !== second.quay || p.directionType !== [...a][0]) return [];
    const origin = p.quays.indexOf(first.quay);
    return origin >= 0 && index > origin && index - origin <= 7 ? [[pattern, index, origin, 1]] : [];
  }));
}

export function recovery(history, points, patterns, prior, now, ttl, near, used) {
  if (history.blocked || prior?.direction) return null;
  const calls = [...history.calls.values()].filter(call => call.receivedAt <= now);
  const matches = call => points.filter(g => g.receivedAt <= now && now - g.receivedAt <= ttl
    && g.sourceAt >= call.arrival && g.sourceAt <= call.departure && near(g, call.quay));
  for (const second of calls.toReversed()) {
    if (used.has(second)) continue;
    const follow = matches(second).at(-1);
    if (!follow) continue;
    for (const first of calls) {
      const hypotheses = stopPairs(first, second, patterns);
      if (!hypotheses.length) continue;
      const direction = patterns[hypotheses[0][0]].directionType;
      const conflicts = ([pi, i, , moves]) => {
        const pattern = patterns[pi];
        return pattern.directionType === direction ? pattern.quays.slice(0, i).includes(first.quay) : moves > 0;
      };
      if (prior?.hypotheses.some(conflicts) || hypotheses.length > 512) continue;
      const candidate = matches(first).find(g => g.sequenceConflict && g.sourceAt < follow.sourceAt
        && !g.prior?.direction && !g.prior?.hypotheses.some(conflicts));
      if (candidate) return {direction, hypotheses, first, second, candidate, follow};
    }
  }
  return null;
}
