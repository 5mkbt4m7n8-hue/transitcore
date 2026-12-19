# GPS V2.22: vehicle 8874 evidence and regression guard

Scope: read-only analysis of the 2026-11-23 recorder comparison, line 11,
`ATB:ServiceJourney:11_251215112552325_87`, vehicle 8874, 85 m radius.
The recorder labels A=V2.17 and B=V2.21. No GPS algorithm, Worker, or LED
code is changed by this patch.

## Cause of the 14:56:34 classification difference

At `gps-00037.json` the sole GPS Quay candidate is `NSR:Quay:75464`
(outbound). At TTL 180, A has no locked direction and classifies the sample
as `sequenceConflict` without `fullRejection`. B has an inbound direction
at the decision and reports `fullRejection` / `rejection-supported`.
Its evidence is *same-direction* inbound SIRI, available before the GPS
request, with two distinct Quays (`NSR:Quay:73336` and `NSR:Quay:72279`)
for the same day, vehicle and journey. This is a coherent conflict between
an outbound GPS candidate and a pre-existing inbound lock; it does not
prove that the GPS rejection was wrong. The SIRI data independently supports
reported trip direction, **not a physically observed stop or passage**.

At TTL 240, both A and B have locked inbound earlier, and both full-reject
`gps-00037.json` and `gps-00043.json`. At TTL 180, B locks inbound at
`gps-00031.json` while A does not. This early B lock has **no independent
SIRI evidence at the moment of the lock**. The initial outbound lock at
`gps-00005.json` also lacks contemporaneous SIRI evidence. At
`gps-00017.json`, both variants report `review-conflict` with time-correct
same-identity opposite-direction SIRI evidence. These are distinct events;
never aggregate the four A/B/TTL labels into four separate physical conflicts.

## Diagnostics contract

For future recorder-only diagnostic output, keep these fields separate:

- `gpsLock`: provisional direction from the GPS/ordered-Quay engine;
  `locked` is **not** physical confirmation.
- `siriEvidence`: `none`, `same-direction`, or `opposite-direction`, only
  when vehicle, service journey, date, two distinct Quays and `availableAt
  <= requestAt` have been checked. Retain actual Quay IDs in private
  replay diagnostics only, never in a public Worker response.
- `gpsCandidateDirection`: observed Quay candidate direction(s), independent
  of the previously locked direction.
- `decisionReason`: separate `sequenceConflict` and `fullRejection`;
  a `rejection-supported` label describes source agreement with the
  *existing lock*, not proof of actual physical location.

The TransitCore source ZIP identifies commit
`06d433e4bbe93195646e45f4cb1c3fd9ea07e599`, verified against GitHub `main`.
The checkout contains the browser shadow tests and Worker quality tests.
The recorder's historical A/B runner and matching engine revisions are
absent from the supplied checkout and recording exports. The included test guards a
**curated snapshot of recorder A/B output**, not an executable replay of
both historical engine implementations. A full engine regression requires
matching V2.17/V2.21 source revisions and the recorder's replay runner.

## Run

`node scripts/test-gps-v222-8874-regression.mjs`

Pass the extracted recording session's `analysis` directory as the first
argument to cross-check each fixture decision against `comparison.json`
and its supporting SIRI VM rows against `input.json`. This checked seven
decisions per TTL, with 23 recorded GPS decisions per TTL in the matched
trip window. Identity, direction, distinct Quays and packet receipt times
were verified for the supporting SIRI calls.

Fixture: `scripts/fixtures/gps-8874-2026-11-23.json`, reduced from
`2026-11-23.zip/opptak/shadow-20261123-144250-901321/analysis/comparison.json`.
No full GPS coordinate history or raw SIRI XML is committed.

## Verified results

| TTL | Recorder variant | Accepted | Full rejection | Sequence conflict | Locked |
| --- | --- | ---: | ---: | ---: | ---: |
| 180 s | V2.17 | 9 | 1 | 4 | 5 |
| 180 s | V2.21 | 9 | 2 | 3 | 6 |
| 240 s | V2.17 | 10 | 3 | 0 | 8 |
| 240 s | V2.21 | 10 | 3 | 0 | 8 |

Counts are flags on recorded GPS decisions in this trip window.
The regression passed with and without the private archive on Node
24.22.3. The following repository scripts also passed:

- `test-gps-v2-route-shadow.mjs`
- `test-gps-v21-comparison-log.mjs`
- `test-gps-v21-multiple-quays.mjs`
- `test-trondheim-gps-v22.mjs` through `test-trondheim-gps-v25.mjs`
- `test-trondheim-gps-source-reconciliation.mjs`
- `test-trondheim-strict-gps-shadow.mjs`
- `test-trondheim-rendered-gps-conflicts.mjs`
- `test-trondheim-gps-v22-daily-audit.mjs`
