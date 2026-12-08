"""Read V2.36 sidecars without changing the frozen replay input."""
from collections import defaultdict
from datetime import datetime
from hashlib import sha256
import json


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def epoch(value):
    try:
        at = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return at.timestamp() if at.utcoffset() is not None else None
    except (AttributeError, ValueError):
        return None


def evidence(session):
    folder = session / "evidence"
    result = {"et": defaultdict(list), "published": [], "publishedFrames": [], "errors": [],
              "applied": {"status": "unknown", "reason": "no-frame-acknowledgment"}}
    published = {}
    for path in sorted(folder.glob("*.sample.json")):
        try:
            sample = read(path)
            if sample.get("schemaVersion") != 1 or sample.get("error"):
                raise ValueError(sample.get("error") or "unknown-schema")
            received = epoch(sample.get("receivedAt"))
            name = sample["rawFile"]
            if received is None or not isinstance(name, str) or "/" in name or "\\" in name or ":" in name or name in {".", ".."}:
                raise ValueError("invalid-sample")
            raw = (folder / name).read_bytes()
            if sha256(raw).hexdigest() != sample.get("sha256"):
                raise ValueError("checksum-mismatch")
            if sample["kind"] == "et":
                for row in sample["journeys"]:
                    result["et"][(row["day"], row["line"], row["trip"])].append(
                        {**row, "received": received, "partial": sample["partial"], "file": path.name})
            elif sample["kind"] == "published":
                frame = json.loads(raw)
                generated = epoch(frame["generatedAt"])
                if generated is None or generated > received:
                    raise ValueError("unusable-source-clock")
                digest = sample["sha256"]
                if digest not in published:
                    published[digest] = len(result["publishedFrames"])
                    result["publishedFrames"].append(frame)
                result["published"].append({"received": received, "generated": generated,
                                            "frame": published[digest], "file": path.name})
        except (OSError, KeyError, ValueError, TypeError, AttributeError) as error:
            result["errors"].append({"file": path.name, "error": str(error)})
    result["published"].sort(key=lambda row: row["received"])
    return result


def prioritize(records, nodes):
    """Coalesce overlapping reports of one dated vehicle/quay/direction passage."""
    groups = []
    for journey in records:
        matched = defaultdict(list)
        for ttl, frames in journey["frames"].items():
            for index, decision in enumerate(frames):
                a = decision["A"]
                if not a["locked"] or decision["C"]["locked"]:
                    continue
                rows = [journey["vm"][i] for i in decision["vm"]]
                rows = [r for r in rows if r["received"] > decision["receivedAt"]
                        and r["quay"] and r["direction"]]
                keys = {(r["quay"], r["direction"].lower()) for r in rows}
                q = a["diagnostics"].get("quays", [])
                supported = len(q) == 1 and keys == {(q[0], a["direction"])}
                ref = {"ttl": ttl, "index": index, "sourceAt": decision["sourceAt"],
                       "receivedAt": decision["receivedAt"], "session": decision["session"],
                       "file": decision["file"]}
                if supported:
                    for row in rows:
                        matched[(q[0], a["direction"])].append(
                            (row["actualArrival"], row["actualDeparture"], ref))
                else:
                    matched[(None, None)].append((decision["sourceAt"], decision["sourceAt"], ref))
        identity = {key: journey[key] for key in ("date", "line", "trip", "bus")}
        for (quay, direction), intervals in matched.items():
            group = None
            for start, end, ref in sorted(intervals, key=lambda item: item[:2]):
                if group is None or start > group["end"]:
                    group = {**identity, "quay": quay, "direction": direction, "vmSupported": quay is not None,
                             "start": start, "end": end, "decisions": []}
                    groups.append(group)
                group["end"] = max(group["end"], end)
                if ref not in group["decisions"]:
                    group["decisions"].append(ref)
    def ranking(group):
        names = {row["name"] for row in nodes.get(group["quay"], [])}
        return (not group["vmSupported"], "Tonstadkrysset" not in names, "Lerkendal" not in names, group["start"])
    return sorted(groups, key=ranking)
