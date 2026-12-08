"""Rebuild the offline Journey Replay from an installed Live Shadow V2.35/V2.36."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import os
from evidence_timeline import evidence, prioritize

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("shadow", type=Path)
parser.add_argument("days", nargs="+")
parser.add_argument("--captures", type=Path, help="Separate root containing the dated capture directories")
parser.add_argument("--board-repo", type=Path, default=Path(__file__).resolve().parents[2])
parser.add_argument("--node", default="node")
parser.add_argument("--out", type=Path, default=Path("Journey-Replay.html"))
args = parser.parse_args()
root = args.shadow.resolve()
capture_root = args.captures or root / "data/days"
args.out.parent.mkdir(parents=True, exist_ok=True)
engine = root / "engine/v223"
tc = engine / "TransitCore"
sys.path[:0] = [str(engine), str(tc / "tools/v217")]
sys.dont_write_bytecode = True
from session_quality import inspect, gps_identity


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def run(script, *paths, **options):
    subprocess.run([args.node, str(script), *map(str, paths)], check=True, **options)


board = read(tc / "config/boards/trondheim-city-lines-catalog.json")
patterns = read(tc / "config/gps/atb-journey-patterns-1-11.json")["lines"]
nodes = defaultdict(list)
for node in board["nodes"]:
    nodes[node.get("quayId")].append(node)
journeys = defaultdict(lambda: {"frames": defaultdict(list), "vm": {}, "gps": {}})
sources = []
totals = defaultdict(Counter)
timelines = {}
et_by_session = {}
simulator = Path(__file__).with_name("simulate-board.mjs")
seen = set()

for day in args.days:
    sessions = sorted((capture_root / day / "opptak").glob("*/rounds.json"))
    if not sessions:
        raise SystemExit(f"Ingen okter for {day}")
    for rounds in sessions:
        session = rounds.parent
        quality, data = inspect(session)
        data["session"] = session.name
        sources.append([day, session.name, data["coverage"]])
        packets = {p["file"]: p for p in data["packets"]}
        source_id = day + "/" + session.name
        timelines[source_id] = evidence(session)
        et_by_session[source_id] = timelines[source_id].pop("et")
        simulation_input = defaultdict(list)
        with tempfile.TemporaryDirectory(dir=args.out.resolve().parent) as tmp:
            inp, base, memory, comparison = (Path(tmp) / (k + ".json") for k in ("input", "base", "memory", "comparison"))
            inp.write_text(json.dumps(data), encoding="utf-8")
            run(engine / "replay.mjs", inp, base)
            run(root / "engine/v231/route-memory.mjs", inp, memory, env={**os.environ, "RM": "3"})
            run(root / "route-compare.mjs", base, memory, comparison)
            windows = read(comparison)["windows"]
            diagnostics = read(memory)["results"]
            states = Path(tmp) / "states.json"
            run(root / "engine/v231/state-diagnostics.mjs", inp, states)
            baseline_diagnostics = read(states)["results"]
        for window, diagnostic, baseline in zip(windows, diagnostics, baseline_diagnostics, strict=True):
            if not window["decisions"]:
                continue
            date, line, trip, bus = window["identity"]
            code = line.rsplit("_", 1)[-1]
            ttl = window["ttl"]
            identity = (date, line, trip, bus)
            journey = journeys[identity]
            for decision, extra, original in zip(window["decisions"], diagnostic["decisions"], baseline["decisions"], strict=True):
                key = (identity, ttl, decision["sourceAt"])
                count = totals[(date, code, ttl)]
                count["frames"] += 1
                if key in seen:
                    count["repeated"] += 1
                seen.add(key)
                decision["A"]["diagnostics"] = extra["A"]["diagnostics"]
                decision["B"]["diagnostics"] = original["B"]["diagnostics"]
                packet = packets[decision["file"]]
                row = next((r for r in packet["rows"] if gps_identity(r) == (line, bus, trip, date)), {})
                decision["gps"] = row.get("location")
                destination = row.get("destinationName") or ""
                if isinstance(destination, dict):
                    destination = destination.get("frontText") or ""
                simulation_input[ttl].append({**decision, "line": code, "bus": bus, "destination": destination})
                decision["timeline"] = source_id
                decision["session"] = session.name
                for arm in "ABC":
                    count[arm] += decision[arm]["locked"]
                    count[arm + "conflict"] += decision[arm]["sequenceConflict"]
                if decision["A"]["locked"] != decision["C"]["locked"]:
                    count["Aonly" if decision["A"]["locked"] else "Conly"] += 1
                journey["frames"][ttl].append(decision)
        with tempfile.TemporaryDirectory(dir=args.out.resolve().parent) as tmp:
            inp, out = (Path(tmp) / name for name in ("simulation.json", "rendered.json"))
            clock = sorted(({"file": p["file"], "receivedAt": p["receivedAt"]} for p in data["packets"]
                            if p["service"] == "gps"), key=lambda p: p["receivedAt"])
            inp.write_text(json.dumps({"decisions": simulation_input, "packets": clock}), encoding="utf-8")
            run(simulator, args.board_repo.resolve(), inp, out)
            timelines[source_id]["simulation"] = read(out)

for day, session, _ in sources:
    _, data = inspect(capture_root / day / "opptak" / session)
    for packet in data["packets"]:
        for row in packet["rows"]:
            if packet["service"] == "vm" and not row["cancelled"]:
                identity = (row["day"], row["line"], row["trip"], row["vehicle"])
                if identity in journeys:
                    key = (row["recordedAt"], row.get("quay"), row["actualArrival"], row["actualDeparture"], row["direction"])
                    vm = journeys[identity]["vm"]
                    previous = vm.get(key)
                    if previous is None or packet["receivedAt"] < previous["received"]:
                        vm[key] = {**row, "received": packet["receivedAt"], "file": session + "/" + packet["file"]}
            if packet["service"] == "gps":
                key = gps_identity(row)
                if key is not None:
                    line, bus, trip, date = key
                    if (date, line, trip, bus) in journeys:
                        journeys[(date, line, trip, bus)]["gps"][row["lastUpdated"]] = row

records = []
for (date, line, trip, bus), journey in sorted(journeys.items()):
    vm = sorted(journey["vm"].values(), key=lambda r: r["recordedAt"])
    for frames in journey["frames"].values():
        frames.sort(key=lambda d: (d["sourceAt"], d["receivedAt"]))
        for d in frames:
            d["vm"] = [i for i, row in enumerate(vm) if row["actualArrival"] is not None
                       and row["actualDeparture"] is not None
                       and row["actualArrival"] <= d["sourceAt"] <= row["actualDeparture"]]
    session_ids = {d["timeline"] for frames in journey["frames"].values() for d in frames}
    et = {session: sorted(et_by_session[session].get((date, line, trip), []), key=lambda item: item["received"])
          for session in sorted(session_ids)}
    records.append({"et": et, "date": date, "line": line.rsplit("_", 1)[-1], "trip": trip, "bus": bus,
                    "vm": vm, "gps": sorted(journey["gps"].values(), key=lambda r: r["lastUpdated"]), "frames": journey["frames"]})
payload = {"journeys": records, "patterns": patterns, "nodes": {k: v for k,v in nodes.items() if k},
           "leds": board["leds"], "sources": sources, "timelines": timelines, "summary": [[*k, v] for k,v in sorted(totals.items())]}
losses = prioritize(records, nodes)
payload["priority"] = losses
template = Path(__file__).with_name("replay.html").read_text(encoding="utf-8")
args.out.write_text(template.replace("/*PAYLOAD*/null", json.dumps(payload, separators=(",", ":")).replace("<", "\\u003c")), encoding="utf-8")
args.out.with_suffix(".avvik.json").write_text(json.dumps(losses, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps(payload["summary"], indent=2))
print("Turer", len(records), "A uten C, grupper", len(losses))
