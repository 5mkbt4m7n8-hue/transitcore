"""Capture one ET-selected line 1 journey at Tonstadkrysset, locally only."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from audit_siri_trip import ENDPOINTS, ROOT, SITES, XML, one, parse, stamp
from replay_siri_trip import compare

GPS = 'https://api.entur.io/realtime/v2/vehicles/graphql'
QUERY = '{vehicles(codespaceId:"ATB"){vehicleId lastUpdated line{publicCode} location{latitude longitude}}}'
LINE = 'ATB:Line:2_1'
FOCUS = SITES['1']['Tonstadkrysset'][0]
INTERVAL = 21


def iso(at):
    return datetime.fromtimestamp(at, timezone.utc).isoformat()


def save(path, data):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(data, indent=2), encoding='utf-8')
    temporary.replace(path)


def fetch(url, data=None):
    headers = {'ET-Client-Name': 'intransit-v217-local-capture',
               'Accept': 'application/xml' if data is None else 'application/json'}
    if data is not None:
        headers['Content-Type'] = 'application/json'
    with urlopen(Request(url, data=data, headers=headers), timeout=10) as response:
        raw = response.read(30_000_001)
        if len(raw) > 30_000_000:
            raise ValueError('oversize-response')
        return raw


def choose(raw, now):
    _, partial = parse(raw, 'et')
    if partial:
        raise ValueError('partial-ET')
    root = XML.fromstring(raw)
    for element in root.iter():
        element.tag = element.tag.split('}')[-1]
    candidates = []
    for journey in root.iter('EstimatedVehicleJourney'):
        if one(journey, 'LineRef') != LINE or one(journey, 'Cancellation') in ('true', '1'):
            continue
        frame = journey.find('./FramedVehicleJourneyRef')
        trip = one(frame, 'DatedVehicleJourneyRef') if frame is not None else one(journey, 'DatedVehicleJourneyRef')
        day = one(frame, 'DataFrameRef') if frame is not None else one(journey, 'OperatingDayRef')
        if not trip or not day:
            continue
        calls = []
        for call in journey.findall('./EstimatedCalls/EstimatedCall'):
            order = one(call, 'Order')
            value = next((one(call, tag) for tag in ('ExpectedArrivalTime', 'ExpectedDepartureTime',
                                                    'AimedArrivalTime', 'AimedDepartureTime')
                          if one(call, tag)), None)
            if order and order.isdecimal() and stamp(value) is not None:
                calls.append((int(order), one(call, 'StopPointRef'), value))
        calls.sort(key=lambda call: call[0])
        for before, focus, after in zip(calls, calls[1:], calls[2:]):
            if (focus[1] == FOCUS and len({before[1], focus[1], after[1]}) == 3
                    and all(call[1] and call[1].startswith('NSR:Quay:') for call in (before, focus, after))
                    and now + 25 <= stamp(before[2]) < stamp(focus[2]) < stamp(after[2]) < now + 3600):
                candidates.append((stamp(before[2]), trip, day, [before, focus, after]))
    if not candidates:
        raise ValueError('no-upcoming-ET-trip-with-three-calls')
    _, trip, day, calls = min(candidates)
    return dict(line=LINE, trip=trip, day=day, site='Tonstadkrysset', etCalls=calls)


def retry_delay(error):
    if isinstance(error, HTTPError) and error.code == 429:
        value = error.headers.get('Retry-After', '')
        if value.isdecimal():
            return max(60, int(value))
        from email.utils import parsedate_to_datetime
        try:
            return max(60, parsedate_to_datetime(value).timestamp() - time.time())
        except (TypeError, ValueError, OverflowError):
            return 60
    return INTERVAL


def capture(base):
    base.mkdir(parents=True, exist_ok=False)
    started = time.time()
    deadline = time.monotonic() + 3600
    raw = fetch(ENDPOINTS['et'])
    (base / 'et.xml').write_bytes(raw)
    selected = choose(raw, time.time())
    save(base / 'selected.json', selected)
    print(json.dumps(selected), flush=True)
    catalogue = json.loads((ROOT / 'config/gps/atb-journey-patterns-1-11.json').read_text(encoding='utf-8'))
    manifest = dict(**selected, vehicle=None, start=iso(started), end=None, vmFiles=[], hypotheses=[])
    frames = []
    errors = []
    gps_due = 0
    interval = INTERVAL
    reason = '60-minute-limit'

    # Leave a full VM interval after the ET request, including under a shared REST limit.
    due = time.monotonic() + INTERVAL
    with ThreadPoolExecutor(max_workers=2) as pool:
        while time.monotonic() < deadline:
            time.sleep(max(0, min(due, deadline) - time.monotonic()))
            if time.monotonic() >= deadline:
                break
            tick = time.monotonic()
            at = time.time()
            due = tick + interval
            vm = pool.submit(fetch, ENDPOINTS['vm'])
            gps = pool.submit(fetch, GPS, json.dumps({'query': QUERY}).encode()) if tick >= gps_due else None
            rows = []
            try:
                vm_raw = vm.result()
                parsed, partial = parse(vm_raw, 'vm')
                if partial:
                    raise ValueError('partial-VM')
                rows = [row for row in parsed if all(row[key] == selected[key] for key in ('line', 'trip', 'day'))
                        and row['vehicle'] and stamp(row['recordedAt']) is not None
                        and -15 <= at - stamp(row['recordedAt']) <= 60]
                name = f'vm-{len(manifest["vmFiles"]):03}.xml'
                (base / name).write_bytes(vm_raw)
                manifest['vmFiles'].append(name)
            except (OSError, ValueError, XML.ParseError) as error:
                errors.append([iso(at), 'vm', str(error)])
                if isinstance(error, HTTPError) and error.code == 429:
                    interval = min(60, interval + 8)
                due = max(due, time.monotonic() + retry_delay(error))
            identities = {row['vehicle'] for row in rows}
            if not manifest['vehicle'] and len(identities) == 1:
                manifest['vehicle'] = next(iter(identities))
                print('VehicleRef=' + manifest['vehicle'], flush=True)
            if gps:
                try:
                    payload = json.loads(gps.result())
                    if payload.get('errors') or not isinstance(payload.get('data', {}).get('vehicles'), list):
                        raise ValueError('invalid-GPS-response')
                    matching = [row for row in rows if row['vehicle'] == manifest['vehicle']]
                    positions = [pos for pos in payload['data']['vehicles']
                                 if pos.get('vehicleId') == manifest['vehicle']
                                 and pos.get('line', {}).get('publicCode') == '1']
                    frames.append(dict(requestAt=iso(at), vmTimes=sorted({row['recordedAt'] for row in matching}),
                                       positions=positions))
                except (OSError, ValueError) as error:
                    errors.append([iso(at), 'gps', str(error)])
                    gps_due = time.monotonic() + retry_delay(error)
            manifest['end'] = iso(min(time.time(), started + 3600))
            save(base / 'manifest.json', manifest)
            save(base / 'gps.json', frames)
            save(base / 'errors.json', errors)
            report = compare(manifest, catalogue, base)
            save(base / 'report.json', report)
            if report.get('sourceDirection'):
                reason = 'ordered-source-stops-observed'
                break
    save(base / 'completion.json', {'reason': reason, 'finishedAt': iso(time.time())})
    print(reason, flush=True)


def replay(base, include_unpaired=False):
    catalogue = json.loads((ROOT / 'config/gps/atb-journey-patterns-1-11.json').read_text(encoding='utf-8'))
    command = ['node', str(ROOT / 'scripts/replay_siri_tonstad_gps.mjs'), str(base)]
    suffix = 'unpaired' if include_unpaired else 'paired'
    if include_unpaired:
        command.append('--include-unpaired')
    process = subprocess.run(command,
                             check=True, capture_output=True, encoding='utf-8')
    paired = json.loads(process.stdout)
    save(base / ('gps-replay-unpaired.json' if include_unpaired else 'gps-replay.json'), paired)
    save(base / f'manifest-{suffix}.json', paired['manifest'])
    report = compare(paired['manifest'], catalogue, base)
    save(base / f'report-{suffix}.json', report)
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--replay-only', action='store_true', help='use an existing completed capture')
    parser.add_argument('--include-unpaired', action='store_true',
                        help='offline sensitivity run allowing GPS frames without same-batch VM')
    args = parser.parse_args()
    if args.include_unpaired and not args.replay_only:
        parser.error('--include-unpaired requires --replay-only')
    if not args.replay_only:
        capture(args.directory)
    replay(args.directory, args.include_unpaired)
