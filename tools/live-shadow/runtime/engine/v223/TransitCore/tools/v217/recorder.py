"""Local Windows collector. The GUI holds an exclusive lock on the data directory."""
from collections import Counter
from datetime import datetime
import json
import os
from pathlib import Path
import sys
import time
from uuid import uuid4
from urllib.error import HTTPError
from http.client import HTTPException

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

from audit_siri_trip import ENDPOINTS
from capture_siri_tonstad import GPS, iso, retry_delay
from capture_v217_multitrip import QUERY
from capture_v2 import fetch, observations
from capture_quality import quality

INTERVAL = 21.2
SERVICES = ("vm", "gps")


def read(path, default):
    return json.loads(path.read_bytes()) if path.exists() else default


def write(path, data):
    temporary = path.with_name(path.name + ".tmp")
    with temporary.open("wb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)


def save(path, value):
    write(path, json.dumps(value, ensure_ascii=False, indent=2).encode("utf-8"))


def next_call(state, service):
    history = state["calls"]
    spaced = history[-1] + INTERVAL if history else 0
    rolling = history[-3] + 60.2 if len(history) >= 3 else 0
    return max(spaced, rolling, state["due"].get(service, 0))


def recover(session):
    index = session / "rounds.json"
    pending = session / "pending.json"
    frames = read(index, [])
    if pending.exists():
        attempt = read(pending, None)
        if attempt["index"] == len(frames):
            service, name = attempt["service"], attempt["name"]
            frame = attempt.get("frame") or {"requestAt": attempt["at"]}
            if "frame" in attempt:
                raw_exists = (session / name).is_file()
                if not attempt.get("complete") or (frame["capture"]["rawFile"] and not raw_exists):
                    frame["capture"].update(responseReceivedAt=None, receipt="interrupted",
                                            rawFile=name if raw_exists else None, rawComplete=None)
                    frame.pop(service, None)
                    frame.pop("gpsReceivedAt", None)
                    frame[service + "Error"] = {"status": frame["capture"]["httpStatus"],
                                                "detail": "Avbrutt forespørsel"}
            elif (session / name).is_file():
                frame[service] = name
            else:
                frame[service + "Error"] = {"status": None, "detail": "Avbrutt forespørsel"}
            frames.append(frame)
            save(index, frames)
        pending.unlink()
    if not index.exists():
        save(index, frames)
    return frames


def capture(session, state_file, seconds, stop, update, request=fetch):
    session.mkdir(parents=True, exist_ok=True)
    frames = recover(session)
    index = session / "rounds.json"
    pending = session / "pending.json"
    state = read(state_file, {"calls": [], "due": {}, "failures": {}, "next": "vm"})
    deadline = time.monotonic() + seconds
    # Give an interrupted request time to finish before issuing a new one.
    monotonic_due = time.monotonic() + (INTERVAL if state["calls"] else 0)
    update(frames)
    round_services = set()
    wall, tick = time.time(), time.monotonic()
    monotonic_retry = {key: tick + max(0, state["due"].get(key, 0) - wall) for key in SERVICES}
    while not stop.is_set() and time.monotonic() < deadline:
        preferred = state["next"]
        order = (preferred, "gps" if preferred == "vm" else "vm")
        now, tick = time.time(), time.monotonic()
        delays = {key: max(next_call(state, key) - now, monotonic_retry[key] - tick)
                  for key in order}
        service = min(order, key=delays.__getitem__)
        delay = max(delays[service], monotonic_due - tick)
        if delay > 0:
            stop.wait(min(delay, max(0, deadline - time.monotonic()), 1))
            continue
        now = time.time()
        at = iso(now)
        name = f"{service}-{len(frames):05}." + ("xml" if service == "vm" else "json")
        state["calls"] = (state["calls"] + [now])[-3:]
        state["next"] = "gps" if service == "vm" else "vm"
        # Persist a conservative cooldown before dispatch in case of a crash.
        state["due"][service] = now + 120
        save(state_file, state)
        if not round_services or service in round_services:
            correlation = str(uuid4())
            round_services.clear()
        round_services.add(service)
        metadata = dict(service=service, correlationId=correlation, requestStartedAt=at,
                        responseReceivedAt=None, receipt="interrupted", durationMs=None,
                        httpStatus=None, throttled=False, retryAfter=None, rawFile=None,
                        rawComplete=None, observations=[])
        frame = dict(requestAt=at, captureVersion=2, capture=metadata)
        attempt = dict(index=len(frames), service=service, name=name, at=at, frame=frame)
        save(pending, attempt)
        started = time.monotonic()
        metadata["requestStartedAt"] = frame["requestAt"] = iso(time.time())
        status = retry_after = raw = detail = None
        try:
            url = ENDPOINTS["vm"] if service == "vm" else GPS
            metadata["sourceUrl"] = url
            response = (request(url) if service == "vm"
                        else request(url, json.dumps({"query": QUERY}).encode("utf-8")))
            if isinstance(response, bytes):
                status, raw = 200, response
            else:
                status, retry_after, raw, detail = response
        except HTTPError as error:
            status, detail = error.code, str(error)
            retry_after = error.headers.get("Retry-After") if error.headers else None
        except (OSError, HTTPException, ValueError) as error:
            detail = str(error)
        received = time.time()
        elapsed = time.monotonic() - started
        complete = raw is not None and detail is None
        metadata.update(responseReceivedAt=iso(received) if complete else None,
                        receipt="measured" if complete else "no-complete-response",
                        durationMs=round(elapsed * 1000, 3), httpStatus=status,
                        throttled=status == 429, retryAfter=retry_after,
                        rawFile=name if raw is not None else None, rawComplete=complete)
        if complete and 200 <= status < 300:
            frame[service] = name
            metadata["observations"] = observations(service, raw)
            metadata["observationCount"] = len(metadata["observations"])
            state["failures"][service] = 0
            state["due"][service] = 0
        else:
            failures = state["failures"].get(service, 0) + 1
            state["failures"][service] = failures
            retry_error = HTTPError(url, status, "", {"Retry-After": retry_after or ""}, None)
            delay = max(retry_delay(retry_error), min(600, (60 if status == 429 else INTERVAL)
                                                     * 2 ** min(failures - 1, 5)))
            state["due"][service] = time.time() + delay
            monotonic_retry[service] = time.monotonic() + delay
            frame[service + "Error"] = {
                "status": status, "detail": detail or f"HTTP {status}",
                "retryAfter": retry_after, "backoffSeconds": delay,
                "retryNotBefore": iso(state["due"][service]),
            }
        if raw is not None:
            write(session / name, raw)
        if service == "gps" and complete:
            frame["gpsReceivedAt"] = metadata["responseReceivedAt"]
        state["calls"][-1] = time.time()
        monotonic_due = time.monotonic() + INTERVAL
        save(state_file, state)
        save(pending, attempt | {"complete": True})
        frames.append(frame)
        save(index, frames)
        pending.unlink()
        update(frames)


def report(output, archives):
    from replay_v217_multitrip import replay, trip_windows
    from summarize_v217 import summarize

    output.mkdir(parents=True, exist_ok=False)
    windows = []
    for archive in archives:
        directories = (trip_windows(archive, output, actual_calls=True)
                       if (archive / "rounds.json").exists() else [archive])
        for path in directories:
            windows.append(replay(path, output) | {"sourceArchive": archive.name})
    comparison = output / "comparison.json"
    save(comparison, windows)
    summary = summarize(read(comparison, []))
    candidates = {tuple(row[key] for key in ("line", "day", "trip")) for row in windows}
    summary["candidateTrips"] = len(candidates)
    summary["operatingDays"] = sorted({row["day"] for row in summary["trips"]})
    summary["archives"] = [archive.name for archive in archives]
    sources = {row["archive"]: row["sourceArchive"] for row in windows}
    credited = Counter(sources[row["archive"]] for row in summary["trips"])
    summary["archiveCounts"] = dict(credited)
    coverage = quality(windows)
    summary["captureQuality"] = coverage
    save(output / "summary.json", summary)
    lines = [
        "# InTransit GPS V2.17",
        "",
        "Rådata fra Entur / AtB. 180 s er referanse, 240 s er testvariant.",
        "",
        f"Uavhengig verifiserte turer med GPS: **{summary['independentTrips']} / 30**.",
        f"Turkandidater ved målstedene: {len(candidates)}.",
        f"Driftsdatoer: {', '.join(summary['operatingDays']) or 'ingen'}.",
        "",
        "| Variant | Riktig lås (turer) | Feil lås (turer) | Manglende vurderbar lås (turer) | Riktige låseobservasjoner | Feil låseobservasjoner | Utløpt lås | NoAdvance |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for ttl, total in summary["totals"].items():
        trips, points = total["trips"], total["observations"]
        lines.append(f"| {ttl} s | {trips.get('correct', 0)} | {trips.get('wrong', 0)} | "
                     f"{trips.get('missing', 0)} | {points['correct']} | {points['wrong']} | "
                     f"{points['expiredLocks']} | {points['noAdvance']} |")
    lines += ["", "## Dekning", "", "| Linje | Retning | Sted | Turer |", "|---|---|---|---:|"]
    for row in summary["coverage"]:
        lines.append(f"| {row['line'].split('_')[-1]} | {row['direction']} | {row['site']} | {row['trips']} |")
    lines += ["", "## Opptak", "", "| Opptak | Unike turer med valgt vindu |", "|---|---:|"]
    for archive in archives:
        lines.append(f"| {archive.name} | {credited[archive.name]} |")
    lines += ["", "## Per tur", "", "| Dato | Tur | Linje | Retning | 180 s | 240 s |", "|---|---|---|---|---|---|"]
    labels = {"correct": "Riktig", "wrong": "Feil", "missing": "Mangler"}
    for row in summary["trips"]:
        outcomes = [labels[row["variants"][ttl]["tripOutcome"]] for ttl in ("180", "240")]
        lines.append(f"| {row['day']} | {row['trip']} | {row['line'].split('_')[-1]} | "
                     f"{row['sourceDirection']} | {outcomes[0]} | {outcomes[1]} |")
    lines += [
        "", "## GPS Capture V2 – ankerkvalitet", "",
        f"- V3-regler for identitet og kildetid: **{coverage['v3Anchored']} / {coverage['stops']}** stopp.",
        f"- Samme regler med målt GPS-mottak og kildealder 0–30 s ved mottak: "
        f"**{coverage['measuredAnchored']} / {coverage['stops']}** stopp.",
        f"- Stopp med V3-anker der mottakstid mangler for minst én kandidat og ingen kandidat "
        f"bestod mottakskontrollen: {coverage['anchoredWithUnknownReceipt']}.",
        "- Historisk V3-referanse: **20 / 93** stopp på 31 turer. Den brukte kildetid og "
        "forespørselstid. Sammenlign V3-kolonnen med referansen når utvalget er det samme.",
    ]
    lines += ["", "Se summary.json for utvalg og opptakskilder, comparison.json for identitetsbevis "
              "per punkt og *-outside-windows.json for punkter utenfor turvinduene."]
    write(output / "rapport.md", ("\n".join(lines) + "\n").encode("utf-8"))
    return summary


def new_name(prefix):
    return datetime.now().strftime(prefix + "-%Y%m%d-%H%M%S-%f")
