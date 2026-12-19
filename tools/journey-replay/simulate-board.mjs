import {readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const [repository, input, output] = process.argv.slice(2);
const fromRepo = path => pathToFileURL(resolve(repository, path));
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const {mapLedStates} = await import(fromRepo('core/frame/led-mapper.mjs'));
const {renderStationFrame} = await import(fromRepo('core/frame/frame-renderer.mjs'));
const {distance} = await import(fromRepo('core/frame/mapping-support.mjs'));
const {attachProfileIdentity, applyMotionLifecycle, holdTransientEmptyFrame, SIGNAL_POLICY} =
  await import(fromRepo('worker/led-feed-worker.mjs'));
const board = read(fromRepo('config/boards/trondheim-city-lines-catalog.json'));
const hardware = {
  schemaVersion: 1, boardProfile: board.id,
  leds: {count: board.leds.count, brightnessLimit: board.leds.brightnessLimit ?? 32},
  assignments: board.nodes.map(node => ({logicalLed: node.led, physicalLed: node.led}))
};
await attachProfileIdentity(board, hardware);
const mapping = {boardProfile: board.id, revision: board.profileRevision, fingerprint: board.profileFingerprint};
const afterglowMs = 1000 * Math.max(0, Math.min(SIGNAL_POLICY.departureAfterglowSeconds,
  Number(board.render.departureAfterglowSeconds) || 0));
const emptyHoldMs = 1000 * Math.max(0, Math.min(60, Number(board.render.emptyFrameHoldSeconds) || 0));
const nodes = new Map();
for (const node of board.nodes) if (node.quayId) {
  nodes.set(node.quayId, nodes.has(node.quayId) ? null : node);
}
const profiles = Object.fromEntries(['1', '11'].map(line => [
  line, read(fromRepo('config/routes/atb-bus-' + line + '-live.json'))
]));

function projection(row, arm) {
  const {locked, accepted, diagnostics} = row[arm];
  const quays = diagnostics?.quays;
  const node = quays?.length === 1 ? nodes.get(quays[0]) : null;
  const profile = profiles[row.line];
  const {latitude: lat, longitude: lon} = row.gps ?? {};
  if (!accepted || !locked || !node?.routes.includes(profile.id) ||
      ![lat, lon, node.lat, node.lon].every(Number.isFinite)) return null;
  const meters = distance({lat, lon}, node);
  if (meters > board.render.approachRadiusMeters ||
      row.receivedAt - row.sourceAt > board.render.freshnessSeconds) return null;
  return {id: node.led, profile, vehicleId: row.bus, updated: row.sourceAt * 1000,
    destination: row.destination, state: 'APPROACHING', meters, lat, lon,
    routeListedHere: true, platformEvidence: 'replay-lock',
    nearestQuayLed: node.led, nearestQuayDistanceMeters: meters,
    withinStopRadius: meters <= board.render.arrivalRadiusMeters};
}

function simulate(rows, arm, now, previous) {
  const strongest = new Map(), occupantsByLed = new Map(), vehicles = new Map();
  for (const row of rows) {
    const candidate = projection(row, arm);
    if (!candidate) continue;
    const options = vehicles.get(candidate.vehicleId) ?? [];
    options.push(candidate);
    vehicles.set(candidate.vehicleId, options);
  }
  for (const options of vehicles.values()) {
    if (options.length !== 1) continue;
    const [item] = options;
    const occupants = occupantsByLed.get(item.id) ?? [];
    occupants.push(item);
    occupantsByLed.set(item.id, occupants);
    if (!strongest.has(item.id) || strongest.get(item.id).meters > item.meters) strongest.set(item.id, item);
  }
  const context = {board, hardware, now, signalPolicy: SIGNAL_POLICY};
  const logical = {strongest, occupantsByLed};
  const frame = renderStationFrame(context, mapLedStates(context, logical));
  if (!afterglowMs) return {state: previous, frame};
  const held = holdTransientEmptyFrame(frame, previous?.lastFrame, now, emptyHoldMs);
  if (held.frame.dataQuality?.state === 'held') return {state: previous, frame: held.frame};
  const result = applyMotionLifecycle(frame, previous?.motion, now, afterglowMs);
  return {state: {motion: result.state, lastFrame: held.previous}, frame: result.frame};
}

const {packets, decisions} = read(input);
const result = {};
for (const ttl of [180, 240]) {
  const timeline = {};
  const states = {};
  const byFile = Map.groupBy(decisions[ttl] ?? [], row => row.file);
  for (const packet of packets) {
    const now = Math.floor(packet.receivedAt * 1000);
    const frames = {};
    for (const arm of ['A', 'B', 'C']) {
      const {state, frame} = simulate(byFile.get(packet.file) ?? [], arm, now, states[arm]);
      states[arm] = state;
      frames[arm] = frame.leds.map(({id, rgb, brightness, state, lifecycle}) => ({id, rgb, brightness, state, lifecycle}));
    }
    timeline[packet.file] = frames;
  }
  result[ttl] = timeline;
}
writeFileSync(output, JSON.stringify({mapping, frames: result}));
