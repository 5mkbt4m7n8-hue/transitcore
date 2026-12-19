"""Summarize a recorder session and prepare measured packets for offline replay."""
import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import sys
from xml.etree.ElementTree import ParseError

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'TransitCore/scripts'))
from audit_siri_trip import parse, stamp

LINES = {'1', '11'}
DELAY_SECONDS = 5
GAP_SECONDS = 120


def iso(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat() if value is not None else None


def gps_identity(row):
    sj, dj = row.get('serviceJourney') or {}, row.get('datedServiceJourney') or {}
    ids = {v for v in (sj.get('id'), dj.get('id'), (dj.get('serviceJourney') or {}).get('id')) if v}
    days = {v for v in (sj.get('date'), dj.get('operatingDay')) if v}
    line = (row.get('line') or {}).get('publicCode')
    if line in LINES and row.get('vehicleId') and len(ids) == len(days) == 1:
        return ('ATB:Line:2_'+line, row['vehicleId'], next(iter(ids)), next(iter(days)))
    return None


def inspect(session):
    rounds = json.loads((session/'rounds.json').read_bytes())
    streams = {s: Counter() for s in ('gps','vm')}
    line_counts = Counter()
    packets, times = [], []
    receipts, hashes, file_names = defaultdict(list), defaultdict(set), set()
    gps_ids, vm_ids = set(), set()
    for row in rounds:
        capture = row.get('capture', {})
        services = [capture['service']] if capture.get('service') in streams else [
            s for s in streams if s in row or s+'Error' in row]
        for service in services:
            stats = streams[service]
            stats['requests'] += 1
            req = stamp(capture.get('requestStartedAt') or row.get('requestAt'))
            rec = stamp(capture.get('responseReceivedAt'))
            measured = capture.get('receipt') == 'measured' and req is not None and rec is not None and req <= rec
            if req is not None:
                times.append(req)
            else:
                stats['missingRequestStartedAt'] += 1
            if measured:
                times.append(rec)
                stats['measuredReceipts'] += 1
                stats['delayedResponses'] += rec-req > DELAY_SECONDS
            else:
                stats['missingOrInvalidReceipt'] += 1
            status = capture.get('httpStatus')
            usable = measured and status == 200 and capture.get('rawComplete') is True
            name = capture.get('rawFile') or row.get(service)
            if service+'Error' in row or (status is not None and not 200 <= status < 300):
                stats['failed'] += 1
                stats['http429'] += status == 429
                continue
            if not isinstance(name, str) or Path(name).name != name or name in file_names or not (session/name).is_file():
                stats['missingOrRepeatedRawReference'] += 1
                stats['failed'] += 1
                continue
            file_names.add(name)
            raw = (session/name).read_bytes()
            digest = sha256(raw).hexdigest()
            stats['duplicateBodies'] += digest in hashes[service]
            hashes[service].add(digest)
            try:
                if service == 'vm':
                    rows, partial = parse(raw,'vm')
                    if partial:
                        raise ValueError('partial delivery')
                    rows = [{**r, **{k:stamp(r[k]) for k in ('recordedAt','actualArrival','actualDeparture')}}
                            for r in rows if r['line'] in ('ATB:Line:2_1','ATB:Line:2_11')]
                    for r in rows:
                        line_counts['vm_'+r['line'].split('_')[-1]] += 1
                        for k in ('recordedAt','actualArrival','actualDeparture','quay'):
                            stats['missing_'+k] += r[k] is None or r[k] == ''
                        if usable and all(r[k] for k in ('line','vehicle','trip','day')) and r['recordedAt'] is not None and r['recordedAt'] <= rec:
                            vm_ids.add(tuple(r[k] for k in ('line','vehicle','trip','day')))
                else:
                    rows = [r for r in json.loads(raw)['data']['vehicles']
                            if (r.get('line') or {}).get('publicCode') in LINES]
                    for r in rows:
                        line_counts['gps_'+r['line']['publicCode']] += 1
                        stats['missingSourceAt'] += stamp(r.get('lastUpdated')) is None
                        identity = gps_identity(r)
                        if usable and identity and stamp(r.get('lastUpdated')) is not None:
                            gps_ids.add(identity)
            except (ValueError, SyntaxError, KeyError, TypeError, AttributeError, ParseError):
                stats['invalidPayload'] += 1
                stats['failed'] += 1
                continue
            stats['success'] += 1
            stats['observationsLine1And11'] += len(rows)
            if usable:
                stats['usableResponses'] += 1
                receipts[service].append(rec)
                packets.append(dict(service=service,receivedAt=rec,requestAt=req,file=name,rows=rows))
            else:
                stats['successWithoutReplayReceipt'] += 1

    gaps = {}
    for service in streams:
        ordered = sorted(receipts[service])
        gaps[service] = [dict(fromUtc=iso(a),toUtc=iso(b),seconds=b-a)
                         for a,b in zip(ordered,ordered[1:]) if b-a > GAP_SECONDS]
        for k in ('requests','success','failed','usableResponses','missingOrInvalidReceipt','duplicateBodies','delayedResponses'):
            streams[service].setdefault(k,0)
    joint = gps_ids & vm_ids
    both = all(streams[s]['usableResponses'] for s in streams)
    full = both and not gaps['gps'] and not gaps['vm'] and all(
        not streams[s]['failed'] and not streams[s]['successWithoutReplayReceipt']
        for s in streams)
    if full:
        grade, reason = 'FULLT TIDSVERIFISERT', 'Begge strømmer har komplette svar med målt mottak og ingen store interne hull.'
    elif both:
        grade, reason = 'DELVIS TIDSVERIFISERT', 'Begge strømmer har målte delsett, med feil, hull eller svar uten verifisert mottak.'
    else:
        grade, reason = 'UTILSTREKKELIG', 'Minst én strøm mangler komplette svar med målt mottak.'
    start, end = (min(times), max(times)) if times else (None,None)
    manifests = [dict(zip(('line','vehicle','trip','day'), ident),window=f'{session.name}-trip-{i:03}',
                      start=iso(start),end=iso(end)) for i,ident in enumerate(sorted(joint),1)]
    quality = dict(session=session.name,classification=grade,reason=reason,startUtc=iso(start),endUtc=iso(end),
                   observedDurationSeconds=end-start if start is not None else None,
                   thresholds=dict(delayedAfterSeconds=DELAY_SECONDS,gapAfterSeconds=GAP_SECONDS),
                   streams=streams,lineCoverage=line_counts,gaps=gaps,identifiedGpsTrips=len(gps_ids),
                   identifiedSiriTrips=len(vm_ids),matchedTrips=len(joint),separatelySupportedTrips=None)
    return quality, dict(packets=packets,coverage={s+':usable':streams[s]['usableResponses'] for s in streams},manifests=manifests)


def main():
    cli=argparse.ArgumentParser()
    cli.add_argument('session',type=Path)
    cli.add_argument('--quality',required=True,type=Path)
    cli.add_argument('--replay-input',type=Path)
    args=cli.parse_args()
    quality, inputs=inspect(args.session)
    args.quality.write_text(json.dumps(quality,indent=2,ensure_ascii=False),encoding='utf-8')
    if args.replay_input:
        args.replay_input.write_text(json.dumps(inputs),encoding='utf-8')


if __name__ == '__main__':
    main()
