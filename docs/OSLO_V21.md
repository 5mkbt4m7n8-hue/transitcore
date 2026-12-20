# Oslo V2.1 shadow recorder

Run from the repository root using Node 22 or later in a dedicated process.
Choose a fresh private path outside the repository for each recording.

    node scripts/test-oslo-recorder.mjs
    node scripts/oslo-recorder.mjs /tmp/oslo-pilot-01 180
    node scripts/oslo-audit-recording.mjs /tmp/oslo-pilot-01

180 evaluations at 10 s intervals span about 30 minutes. The Oslo worker
normally refreshes Entur every 20 s. A failed tick is retained as a null
frame and the recorder exits nonzero after collecting the session.
The simulator never publishes frames. The audit compares decisions and
serialized frames at the original evaluation time with the same code version.
Agreement measures reproducibility, not physical train accuracy.

manifest.json pins the board, signal policy, routes, mapping and quay order.
ticks.ndjson.gz contains concatenated gzip members, one JSON line per tick.
Reuse the last source with matching sourceId on cache hits. Decision index i
and offset j address source.payload.data["q"+i].estimatedCalls[j].
The node identifies board direction. Ambiguous calls have no assigned node.
ageMs measures time since local receipt, not provider observation age.
Timestamps are Unix milliseconds. HTTP errors retain status when available.
summary.json and audit.json count evaluations, including cache hits.
selectedJourneys counts distinct line, date and service journey ID tuples.
A missing date reduces identity precision.

The PR pilot keeps detailed files only on the disposable runner. Only the
two aggregate JSON reports may be uploaded. Use private storage for future
multi-day recordings. No cron, Cloudflare credentials or deployment.
