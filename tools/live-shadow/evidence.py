"""Read-only ET and published-frame samples beside the frozen GPS/VM recording."""
import json
from datetime import date
from hashlib import sha256
from http.client import HTTPException
from threading import Event, Thread
from contextlib import contextmanager
import time
from urllib.error import HTTPError
from urllib.request import Request, build_opener
from xml.etree import ElementTree

from audit_siri_trip import ENDPOINTS, parse, stamp
from capture_siri_tonstad import iso, retry_delay
from capture_v2 import NoRedirect
from recorder import save, write

BOARD = "trondheim-city-lines-catalog"
LED_URL = "https://transitcore-led-feed.lgb84.workers.dev/v1/boards/" + BOARD + "/frame"
SOURCES = {"et": (ENDPOINTS["et"], "application/xml", 180),
           "published": (LED_URL, "application/json", 15)}
LINES = {"ATB:Line:2_1", "ATB:Line:2_11"}
LIMIT = 30_000_000


def normalize_et(raw):
    records, partial = parse(raw, "et")
    dated = []
    for row in records:
        if row["line"] not in LINES or not row["trip"]:
            continue
        try:
            day = date.fromisoformat(row["day"] or "")
        except ValueError:
            continue
        if day.isoformat() == row["day"]:
            dated.append(row)
    return {"partial": partial, "journeys": dated}


def normalize_published(raw):
    frame = json.loads(raw)
    if (not isinstance(frame, dict) or frame.get("schemaVersion") != 1
            or frame.get("boardProfile") != BOARD or not isinstance(frame.get("leds"), list)
            or type(frame.get("sequence")) is not int
            or stamp(frame.get("generatedAt")) is None):
        raise ValueError("Ugyldig tavleframe")
    return {"generatedAt": frame["generatedAt"], "sequence": frame["sequence"],
            "boardProfile": BOARD, "mappingVersion": {
                "revision": frame.get("profileRevision"), "fingerprint": frame.get("profileFingerprint") or None},
            "ttlSeconds": frame.get("ttlSeconds")}


def collect(folder, kind, attempt, opener=None):
    url, accept, cadence = SOURCES[kind]
    meta = {"schemaVersion": 1, "kind": kind, "requestAt": iso(time.time()),
            "receivedAt": None, "url": url, "status": None}
    retry = cadence
    try:
        request = Request(url, headers={"Accept": accept, "ET-Client-Name": "intransit-v236-local-capture"})
        with (opener or build_opener(NoRedirect()).open)(request, timeout=8) as response:
            meta["status"] = response.code
            raw = response.read(LIMIT + 1)
            if getattr(response, "length", None) and len(raw) <= LIMIT:
                raise ValueError("Ufullstendig HTTP-respons")
        meta["receivedAt"] = iso(time.time())
        if len(raw) > LIMIT:
            raise ValueError("Svar overskrider opptaksgrensen")
        basename = f"{kind}-{attempt:05}"
        raw_name = basename + (".xml" if kind == "et" else ".frame.json")
        write(folder / raw_name, raw)
        meta.update(rawFile=raw_name, sha256=sha256(raw).hexdigest())
        meta.update((normalize_et if kind == "et" else normalize_published)(raw))
    except HTTPError as error:
        meta.update(status=error.code, receivedAt=iso(time.time()), error=f"HTTP {error.code}")
        retry = max(cadence, retry_delay(error), 60 if error.code == 429 else 0)
        error.close()
    except (OSError, HTTPException, ValueError, TypeError, AttributeError, ElementTree.ParseError) as error:
        meta["error"] = str(error)
    save(folder / f"{kind}-{attempt:05}.sample.json", meta)
    return retry


@contextmanager
def recording(session, enabled):
    if not enabled:
        yield
        return
    folder = session / "evidence"
    folder.mkdir(parents=True, exist_ok=True)
    save(folder / "manifest.json", {"schemaVersion": 1, "captureVersion": "2.36",
                                   "applied": {"status": "unknown", "reason": "no-frame-acknowledgment"}})
    stop = Event()

    def sample(kind):
        attempt = 0
        while not stop.is_set():
            attempt += 1
            if stop.wait(collect(folder, kind, attempt)):
                return

    workers = [Thread(target=sample, args=(kind,)) for kind in SOURCES]
    for worker in workers:
        worker.start()
    try:
        yield
    finally:
        stop.set()
        for worker in workers:
            worker.join()
