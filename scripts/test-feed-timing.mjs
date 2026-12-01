import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import worker from '../worker/led-feed-worker.mjs';
import { boundedFetchJson, boundedOperation } from '../worker/feed-timing.mjs';

const originalFetch = globalThis.fetch;
const originalError = console.error, originalWarn = console.warn;
const logs = [];
console.error = console.warn = message => logs.push(message);
try {
  let signal;
  globalThis.fetch = async (_url, options) => {
    signal = options.signal;
    return new Promise(() => {});
  };
  await assert.rejects(boundedFetchJson('https://provider.test/?secret=hidden', {}, 20), { code: 'FEED_TIMEOUT' });
  assert.equal(signal.aborted, true);
  globalThis.fetch = async () => ({ ok: true, json: () => new Promise(() => {}) });
  await assert.rejects(boundedFetchJson('https://provider.test/', {}, 20), { code: 'FEED_TIMEOUT' });
  assert.ok(logs.every(line => !line.includes('hidden')));
  assert.equal(await boundedOperation('fast', () => 42, 100), 42);

  const root = new URL('../', import.meta.url);
  let blockedMonitor = false;
  const monitors = [];
  const historyWrites = [];
  const fastWrites = [];
  const externalCalls = [];
  const arrivalQueries = [];
  globalThis.fetch = async (url, options) => {
    externalCalls.push(String(url));
    const path = String(url).split('/main/')[1];
    if (path?.startsWith('config/')) {
      try { return new Response(await fs.readFile(new URL(path, root))); }
      catch { return new Response('', { status: 404 }); }
    }
    if (options?.method === 'POST') {
      const query=JSON.parse(options.body||'{}').query||'';
      if(query.includes('estimatedCalls('))arrivalQueries.push(query);
      // Oslo's strict source validator requires complete mock Quays for EVERY
      // board size (the full 205-quay board and smaller directional boards).
      // Legacy ETA mock responses may also use these same empty Quay objects.
      const aliases = [...query.matchAll(/(q\d+):quay\(/g)];
      if (aliases.length) {
        const quays = Object.fromEntries(aliases.map(([,key])=>[key,{estimatedCalls:[]}]));
        if (query.includes('q204:quay(')) assert.equal(Object.keys(quays).length,205);
        return Response.json({data:quays});
      }
      return Response.json({ data: { vehicles: [] } });
    }
    throw Error(`Unexpected self-fetch: ${url}`);
  };
  const env = { DEVICE_STATUS: {
    idFromName: id => id,
    get: id => ({ fetch: async (url, options) => {
      const body = JSON.parse(options.body);
      if (url.endsWith('/motion')) return Response.json(body.frame);
      if (url.endsWith('/line1-fast-history')){
       fastWrites.push(body);
       return Response.json({recorded:true});
      }
      if (url.endsWith('/trondheim-history')){
       historyWrites.push(body);
       return Response.json({recorded:true});
      }
      assert.ok(url.endsWith('/monitor'));
      if (blockedMonitor) return new Promise(() => {});
      monitors.push({ id, ...body });
      return Response.json({ ok: true });
    } })
  } };
  const wrangler=(await fs.readFile(new URL('worker/wrangler.toml',root),'utf8'));
   assert(wrangler.includes('crons = ["*/5 * * * *", "1-59/5 * * * *", "2-59/5 * * * *"]'),
     'Both original five-minute schedules and the isolated Line 1 extra cron must be deployed');

  await worker.scheduled({ scheduledTime: Date.now(),cron:"*/5 * * * *" },env);
  const historyRequests=externalCalls.slice();
  assert(historyRequests.length<50,
    'Full catalog history invocation must stay under the Free Worker limit');
  assert.equal(monitors.length,1,'The history cron must not run legacy board checks');
  assert.equal(monitors[0].source,'history');
  assert.equal(historyWrites.length,1,'History cron saves exactly one sample');
  assert.equal(historyWrites[0].action,'record');
  assert.equal(historyWrites[0].frame.boardProfile,'trondheim-city-lines-catalog');

  const fastRequestStart=externalCalls.length;
  await worker.scheduled({scheduledTime:Date.now(),cron:"2-59/5 * * * *"},env);
  const fastRequests=externalCalls.slice(fastRequestStart);
  assert(fastRequests.length<=3,'Midpoint only one line: bounded external fetches');
  assert.equal(fastWrites.length,1,'One lightweight Line 1 quality sample stored');
  assert.equal(fastWrites[0].action,'record');
  assert.equal(fastWrites[0].quality?.kind,'scheduled-line1-quay-snapshot');
  assert.equal(fastWrites[0].quality?.diagnosticsAvailable,false,
    'GPS-only sampling must not fabricate SIRI stop data');
  assert.equal(monitors.length,1,'Midpoint must not trigger regular board health checks');
  assert.equal(historyWrites.length,1,'Midpoint must never overwrite full five-minute history');
  const monitorStart=externalCalls.length;
  await worker.scheduled({scheduledTime:Date.now(),cron:"1-59/5 * * * *"},env);
  const monitorRequests=externalCalls.slice(monitorStart);
  const scheduledRouteJson=monitorRequests.filter(url=>url.includes('/config/routes/'));
  assert.equal(scheduledRouteJson.length,new Set(scheduledRouteJson).size,
    'Scheduled legacy boards share overlapping route-profile downloads');
  assert(monitorRequests.length<50,
    'Eight-board monitor invocation must stay below Free Worker limit');
  assert.equal(monitors.length,9,'Exactly eight legacy board monitors plus the history sample');
  assert.equal(monitors.filter(row=>row.source==='scheduled'&&row.state==='OK').length,8);
  assert.equal(historyWrites.length,1,'Monitor cron must not make another history sample');
  await assert.rejects(worker.scheduled({scheduledTime:Date.now(),cron:"* * * * *"},env),/unknown_scheduled_cron/);
  assert.ok(externalCalls.every(url => !url.includes('workers.dev')));

  // Regression: this catalog mixes GPS vehicle routes and ETA route profiles.
  // It must produce one 1282-point frame rather than fail GPS-profile parity.
  const beforeCatalogCalls=externalCalls.length;
  const beforeArrivalQueries=arrivalQueries.length;
  const catalogResponse = await worker.fetch(
    new Request('https://worker.test/v1/boards/trondheim-city-lines-catalog/frame'), env);
  assert.equal(catalogResponse.status,200,'Full mixed GPS/ETA catalog must render');
  const catalogFrame=await catalogResponse.json();
  assert.equal(catalogFrame.boardProfile,'trondheim-city-lines-catalog');
  assert.equal(catalogFrame.ledCount,1282);
  const catalog=JSON.parse(await fs.readFile(new URL('config/boards/trondheim-city-lines-catalog.json',root),'utf8'));
  const fbQuays=new Set(catalog.nodes.filter(n=>n.routes?.includes('flybuss-trondheim-fb73-live'))
    .flatMap(n=>n.stopIds||[]));
  const newArrivalQueries=arrivalQueries.slice(beforeArrivalQueries);
  assert.equal(newArrivalQueries.length,1,'Mixed catalog should query FB73 ETA once');
  const requestedQuays=[...newArrivalQueries[0].matchAll(/q\d+:quay\(id:"([^"]+)"\)/g)].map(m=>m[1]);
  assert(fbQuays.size>0&&fbQuays.size<100,'ETA route must not cover the whole 1282-quay catalog');
  assert.deepEqual(new Set(requestedQuays),fbQuays,'ETA query must target only FB73 Quays');
  const catalogRequests=externalCalls.slice(beforeCatalogCalls);
  assert.equal(catalogRequests.filter(url=>url.includes('/config/routes/')).length,0,
   'Virtual catalog must not fetch each of its 48 routes at runtime');
  assert(catalogRequests.filter(url=>url.includes('raw.githubusercontent.com')).length<=1,
   'Cold catalog frame must fetch at most its board JSON (bundled profiles)');

  blockedMonitor = true;
  const started = Date.now();
  const reply = await worker.fetch(new Request('https://worker.test/v1/boards/grakallbanen-prototype-board/frame'), env);
  assert.equal(reply.status, 200, 'monitor storage failure must preserve the successful frame');
  assert.ok(Date.now() - started < 2000);
  assert.equal((await reply.json()).boardProfile, 'grakallbanen-prototype-board');

  globalThis.fetch = async () => new Promise(() => {});
  blockedMonitor = false;
  const failedAt = Date.now();
  const failure = await worker.fetch(new Request('https://worker.test/v1/boards/uncached-test-board/frame'), env);
  assert.equal(failure.status, 503);
  assert.ok(Date.now() - failedAt < 6500, 'return before ESP read timeout');
  assert.equal((await failure.json()).stage, 'configuration');
  assert.equal(monitors.at(-1).state, 'FEED_ERROR');
} finally {
  globalThis.fetch = originalFetch;
  console.error = originalError;
  console.warn = originalWarn;
}
console.log('Feed deadlines, body timeouts, scheduled checks and monitor failure isolation OK');
