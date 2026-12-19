"""Summarize V3 stop evidence and measured GPS receipt for local captures."""
from audit_siri_trip import stamp

TRUSTED = {"vm-event", "native-trip-day"}


def timely_receipt(candidate):
    received = stamp(candidate.get("receivedAt"))
    started = stamp(candidate["requestAt"])
    source = stamp(candidate.get("sourceAt"))
    if received is None or started is None or source is None:
        return False
    return received >= started and 0 <= received - source <= 30


def quality(windows):
    stops = {}
    for window in windows:
        for stop in window.get("stopChecks", []):
            audit = stop["anchorAudit"]
            key = (window["line"], window["day"], window["trip"], stop["quay"])
            candidates = [row for row in audit["candidates"] if TRUSTED.intersection(row["policies"])]
            statuses = stops.setdefault(key, set())
            if candidates:
                statuses.add("v3")
            if any(timely_receipt(row) for row in candidates):
                statuses.add("measured")
            if any(row.get("receivedAt") is None for row in candidates):
                statuses.add("unknown")
    return dict(stops=len(stops), v3Anchored=sum("v3" in status for status in stops.values()),
                measuredAnchored=sum("measured" in status for status in stops.values()),
                anchoredWithUnknownReceipt=sum("v3" in status and "measured" not in status
                                               and "unknown" in status for status in stops.values()))
