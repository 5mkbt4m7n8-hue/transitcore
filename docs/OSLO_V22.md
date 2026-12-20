# Oslo V2.2 one-day shadow

Stacked on PR 334. No production routing or selector changes.
Opening the dedicated PR starts six sequential four-hour runner jobs.
Job starts can drift. Check actual summary.started/ended and order by
timestamp, not part number. Each job starts with an empty history.
Do not add per-session distinct counts to obtain daily unique counts.

The V2.1 recorder commands still work. Run node scripts/test-oslo-journeys.mjs
for direction deduplication, missing observations, date changes and loops.
The offline audit also writes quality.json and private journeys.ndjson.
A station transition means a change in the selected simulated LED.
A return is A-B-A. A skip means non-neighbouring stops in the canonical
profile for lines 1 to 4. Variants can cause legitimate skips. Line 5
transitions remain unclassified because the ring order is incomplete.
Absence may be normal service completion or an ETA window. A source error
or a gap over 30 seconds breaks continuity.

Direction counts distinguish repeated evaluations, fresh payload calls,
dated line/journey identities and distinct calls (identity, quay, aimed
arrival or departure). Missing aimed times can merge repeated visits.
Missing dates are counted separately and excluded from tracking.
alsoSelected means the same dated journey was selected somewhere in this
session. It does not validate direction. Station and quay totals overlap.

Only summaries and encrypted CMS archives are retained for 21 days.
Keep the private key outside the repo. On a private machine with OpenSSL 3,
in a fresh directory, use the matching key and check successful decryption
before extraction. Never execute downloaded content as code.

    umask 077
    openssl cms -decrypt -binary -inform DER -in replay.cms -inkey /private/Oslo-V22-Replay.pem -out replay.tar && tar -tf replay.tar

Extract into separate private directories. Re-run the audit with the recorder
commit from the manifest. Raw files and journeys must stay private.
