"""HTTP capture and per-observation metadata for the Windows recorder."""
from http.client import HTTPException, IncompleteRead
import json
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from audit_siri_trip import XML, parse, stamp


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch(url, data=None):
    headers = {"ET-Client-Name": "intransit-v217-local-capture",
               "Accept": "application/xml" if data is None else "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    try:
        response = build_opener(NoRedirect()).open(Request(url, data, headers), timeout=10)
    except HTTPError as error:
        response = error
    with response:
        status = response.code
        retry_after = response.headers.get("Retry-After")
        try:
            raw = response.read(30_000_001)
        except IncompleteRead as error:
            return status, retry_after, error.partial, "incomplete-response"
        except (OSError, HTTPException) as error:
            return status, retry_after, None, str(error)
        remaining = getattr(response, "length", None)
        if remaining and len(raw) <= 30_000_000:
            return status, retry_after, raw, "incomplete-response"
        if len(raw) > 30_000_000:
            return status, retry_after, raw[:30_000_000], "oversize-response"
        return status, retry_after, raw, None


def source_time(value):
    return value if isinstance(value, str) and stamp(value) is not None else None


def observations(service, raw):
    try:
        if service == "vm":
            rows, _ = parse(raw, "vm")
            return [dict(sourceAt=source_time(row["recordedAt"]), vehicleId=row["vehicle"],
                         tripId=row["trip"], serviceDate=row["day"], line=row["line"],
                         quay=row["quay"], actualArrival=source_time(row["actualArrival"]),
                         actualDeparture=source_time(row["actualDeparture"])) for row in rows]
        rows = json.loads(raw)["data"]["vehicles"]
        result = []
        for row in rows:
            journey = row.get("serviceJourney") or {}
            dated = row.get("datedServiceJourney") or {}
            result.append(dict(sourceAt=source_time(row.get("lastUpdated")), vehicleId=row.get("vehicleId"),
                               serviceJourneyId=journey.get("id"), datedServiceJourneyId=dated.get("id"),
                               datedServiceJourneyRef=(dated.get("serviceJourney") or {}).get("id"),
                               serviceDate=journey.get("date"), operatingDay=dated.get("operatingDay"),
                               line=(row.get("line") or {}).get("publicCode")))
        return result
    except (ValueError, KeyError, TypeError, AttributeError, XML.ParseError):
        return []


def request_metadata(frame, service):
    if frame.get("captureVersion") == 2:
        metadata = frame["capture"]
        return metadata if metadata["service"] == service else {}
    if service not in frame and service + "Error" not in frame:
        return {}
    return dict(service=service, requestStartedAt=frame.get(service + "RequestAt", frame.get("requestAt")),
                responseReceivedAt=None, receipt="legacy-unknown")
