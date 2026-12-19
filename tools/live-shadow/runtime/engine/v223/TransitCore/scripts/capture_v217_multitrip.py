"""Read-only alternating capture of AtB GPS and SIRI-VM."""
from capture_siri_tonstad import fetch, GPS, iso, retry_delay, save
from audit_siri_trip import ENDPOINTS, stamp
from pathlib import Path
from urllib.error import HTTPError
import json
import sys
import time


QUERY = ('{vehicles(codespaceId:"ATB"){vehicleId lastUpdated line{publicCode} '
         'location{latitude longitude} serviceJourney{id date} '
         'datedServiceJourney{id operatingDay serviceJourney{id}}}}')


def capture(base, seconds, resume=False):
    if not resume:
        base.mkdir(parents=True, exist_ok=False)
    deadline = time.monotonic() + seconds
    due = dict(vm=0, gps=0)
    intervals = dict(vm=21, gps=21)
    rounds = json.loads((base / 'rounds.json').read_bytes()) if resume else []
    if resume:
        for key in due:
            attempts = [frame for frame in rounds if key in frame or key + 'Error' in frame]
            if not attempts:
                continue
            throttles = sum(frame.get(key + 'Error', {}).get('status') == 429 for frame in attempts)
            intervals[key] = min(60, 21 + 8 * throttles)
            last = attempts[-1]
            error = last.get(key + 'Error', {})
            delay = intervals[key]
            if error.get('status') == 429:
                if 'backoffSeconds' not in error:
                    raise ValueError('Last recorded throttle has no known Retry-After backoff.')
                delay = max(delay, error['backoffSeconds'])
            retry_at = stamp(error.get('retryNotBefore')) if error.get('retryNotBefore') else None
            wait = max(0, (retry_at or stamp(last['requestAt']) + delay + 11) - time.time())
            due[key] = time.monotonic() + wait
    global_due = time.monotonic() + 21.1
    while (tick := time.monotonic()) < deadline and not (base / 'stop').exists():
        key = min(due, key=due.get)
        next_call = max(global_due, due[key])
        if next_call > tick:
            time.sleep(min(next_call, deadline, tick + 5) - tick)
            continue

        index = len(rounds)
        round_ = dict(requestAt=iso(time.time()))
        global_due = time.monotonic() + 21.1
        due[key] = global_due + intervals[key] - 21
        try:
            raw = (fetch(ENDPOINTS['vm']) if key == 'vm'
                   else fetch(GPS, json.dumps({'query': QUERY}).encode()))
            name = f'{key}-{index:03}.' + ('xml' if key == 'vm' else 'json')
            (base / name).write_bytes(raw)
            round_[key] = name
        except (OSError, ValueError) as error:
            status = getattr(error, 'code', None)
            round_[key + 'Error'] = dict(status=status, detail=str(error))
            delay = retry_delay(error)
            if isinstance(error, HTTPError) and status == 429:
                intervals[key] = min(60, intervals[key] + 8)
                round_[key + 'Error'].update(
                    retryAfter=error.headers.get('Retry-After'),
                    backoffSeconds=delay, retryNotBefore=iso(time.time() + delay),
                )
            due[key] = max(due[key], time.monotonic() + delay)
        rounds.append(round_)
        save(base / 'rounds.json', rounds)
        print(json.dumps(round_), flush=True)

if __name__ == '__main__':
    seconds = int(sys.argv[2])
    if not 1 <= seconds <= 3600:
        raise SystemExit('Capture duration must be between 1 and 3600 seconds.')
    options = sys.argv[3:]
    if options not in ([], ['--resume']):
        raise SystemExit('Optional flag: --resume after the previous run has stopped.')
    capture(Path(sys.argv[1]), seconds, resume=bool(options))
