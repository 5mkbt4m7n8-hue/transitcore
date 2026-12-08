"""Exercise collection and replay ingestion with synthetic source responses."""
from pathlib import Path
import json
import sys
from tempfile import TemporaryDirectory

package = Path(sys.argv[1]).resolve()
sys.path[:0] = [str(package), str(package / "engine/v223/TransitCore/tools/v217"),
                str(package / "engine/v223/TransitCore/scripts"),
                str(Path(__file__).resolve().parents[1] / "journey-replay")]
from evidence import BOARD, collect
from evidence_timeline import evidence, prioritize

ET = b"""<Siri><EstimatedTimetableDelivery><EstimatedVehicleJourney>
<LineRef>ATB:Line:2_1</LineRef><FramedVehicleJourneyRef>
<DataFrameRef>2026-12-01</DataFrameRef><DatedVehicleJourneyRef>trip</DatedVehicleJourneyRef>
</FramedVehicleJourneyRef><IsCompleteStopSequence>true</IsCompleteStopSequence>
<EstimatedCalls><EstimatedCall><StopPointRef>NSR:Quay:1</StopPointRef><Order>1</Order>
</EstimatedCall></EstimatedCalls></EstimatedVehicleJourney></EstimatedTimetableDelivery></Siri>"""
FRAME = dict(schemaVersion=1, boardProfile=BOARD, sequence=12, profileRevision=3,
             profileFingerprint="0123456789abcdef", generatedAt="2026-12-01T08:00:00Z", leds=[])


class Response:
    code = 200

    def __init__(self, raw):
        self.raw = raw

    def read(self, size):
        return self.raw[:size]

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass


with TemporaryDirectory(dir=Path.cwd()) as tmp:
    session = Path(tmp)
    folder = session / "evidence"
    folder.mkdir()
    collect(folder, "et", 1, lambda *_, **__: Response(ET))
    collect(folder, "published", 1, lambda *_, **__: Response(json.dumps(FRAME).encode()))
    collect(folder, "published", 2, lambda *_, **__: Response(json.dumps(FRAME).encode()))
    data = evidence(session)
    assert data["errors"] == []
    assert not data["et"].get(("2026-12-02", "ATB:Line:2_1", "trip"))
    rows = data["et"][("2026-12-01", "ATB:Line:2_1", "trip")]
    assert rows[0]["calls"][0]["quay"] == "NSR:Quay:1"
    assert len(data["published"]) == 2
    assert data["publishedFrames"] == [FRAME]
    assert data["applied"]["status"] == "unknown"
    (folder / "et-00001.xml").write_bytes(b"corrupt")
    assert evidence(session)["errors"][0]["error"] == "checksum-mismatch"
    assert not evidence(session / "legacy")["published"]

frame = dict(A=dict(locked=True, direction="inbound", diagnostics={"quays": ["NSR:Quay:1"]}),
             C=dict(locked=False), file="gps-1", session="session", sourceAt=10, receivedAt=11, vm=[0, 1])
vm = [dict(quay="NSR:Quay:1", direction="inbound", actualArrival=9, actualDeparture=end, received=30)
      for end in (12, 13)]
groups = prioritize([dict(date="2026-12-01", line="1", trip="trip", bus="bus", vm=vm,
                          frames={180: [frame], 240: [frame]})], {})
assert len(groups) == 1 and groups[0]["vmSupported"]
assert {d["ttl"] for d in groups[0]["decisions"]} == {180, 240}
print("ET, published frames, raw checksum, legacy and cross-TTL passage deduplication PASS")
