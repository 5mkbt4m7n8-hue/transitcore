"""Offline replay of one exact SIRI vehicle journey against V2.17 hypotheses."""
import argparse
import json
from pathlib import Path

from audit_siri_trip import ROOT, SITES, XML, parse, stamp


def compare(replay, catalogue, base, load_vm=None):
    keys = ('line', 'trip', 'day', 'vehicle')
    target = {key: replay[key] for key in keys}
    site = replay['site']
    code = target['line'].removeprefix('ATB:Line:2_')
    focus = SITES.get(code, {}).get(site, [])
    start, end = (stamp(replay[key]) for key in ('start', 'end'))
    report = dict(**target, site=site, start=replay['start'], end=replay['end'],
                  observations=[], status='INSUFFICIENT_EVIDENCE', comparisons={})

    def finish(reason):
        report['reason'] = reason
        return report

    if (target['line'] != 'ATB:Line:2_' + code or not focus or not all(target.values()) or start is None or end is None
            or start >= end or stamp(target['day'] + 'T00:00:00Z') is None):
        return finish('invalid-target-or-window')

    actual_calls = replay.get('stopEvidence') == 'actual-calls'
    observations = {}
    for filename in replay['vmFiles']:
        try:
            path = (base / filename).resolve()
            records, partial = load_vm(path) if load_vm else parse(path.read_bytes(), 'vm')
        except (OSError, ValueError, XML.ParseError) as error:
            return finish(f'unreadable-source: {error}')
        if partial:
            return finish('partial-source')
        for record in records:
            if any(record[key] != target[key] for key in keys):
                continue
            at = stamp(record['recordedAt'])
            if at is None or not start <= at <= end or not record['quay']:
                continue
            event = dict(recordedAt=record['recordedAt'], quay=record['quay'])
            if load_vm:
                event['vmFile'] = path.name
            event_at = at
            if actual_calls:
                arrival = stamp(record.get('actualArrival'))
                departure = stamp(record.get('actualDeparture'))
                valid_arrival = arrival is not None and start <= arrival <= at
                completed = valid_arrival and departure is not None and arrival <= departure <= at
                if not (record['atStop'] or completed):
                    continue
                event['basis'] = 'vehicle-at-stop' if record['atStop'] else 'actual-arrival-and-departure'
                if valid_arrival:
                    event_at = arrival
                    event['actualArrival'] = record['actualArrival']
                if completed:
                    event['actualDeparture'] = record['actualDeparture']
            elif not record['atStop']:
                continue
            if event_at in observations and observations[event_at]['quay'] != event['quay']:
                return finish('conflicting-quays-at-same-source-time')
            observations.setdefault(event_at, event)

    for _, event in sorted(observations.items()):
        if not report['observations'] or report['observations'][-1]['quay'] != event['quay']:
            report['observations'].append(event)
    quays = [event['quay'] for event in report['observations']]
    ordered_triplet = next((
        (before, center, after)
        for center in range(1, len(quays) - 1) if quays[center] in focus
        for before in range(center - 1, -1, -1)
        for after in range(center + 1, len(quays))
        if len({quays[before], quays[center], quays[after]}) == 3
    ), None)
    if ordered_triplet is None:
        return finish('need-three-distinct-observed-stops-around-focus')
    if load_vm:
        report['orderedTriplet'] = [report['observations'][i] for i in ordered_triplet]

    directions = set()
    for pattern in catalogue['lines'][code]['patterns']:
        route = iter(pattern['quays'])
        if all(quay in route for quay in quays):
            directions.add(pattern['directionType'])
    if len(directions) != 1:
        return finish('observed-order-has-no-unique-reference-direction')
    source_direction = directions.pop()
    report['sourceDirection'] = source_direction

    # Compare both TTLs at the same source instant, against the same replay window.
    at = max(stamp(event['recordedAt']) for event in observations.values())
    report['comparisonAt'] = next(event['recordedAt'] for event in observations.values()
                                  if stamp(event['recordedAt']) == at)
    for ttl in (180, 240):
        hypotheses = [h for h in replay['hypotheses']
                      if h.get('ttl') == ttl and h.get('revision') == 217
                      and all(h.get(key) == target[key] for key in keys)
                      and stamp(h.get('start')) == start and stamp(h.get('end')) == end
                      and stamp(h.get('recordedAt')) == at]
        direction = hypotheses[0].get('direction') if len(hypotheses) == 1 else None
        status = 'INSUFFICIENT_EVIDENCE'
        if direction in ('inbound', 'outbound') and hypotheses[0].get('accepted') is True:
            status = 'CONFIRMED' if direction == source_direction else 'CONFLICT'
        report['comparisons'][str(ttl)] = dict(status=status, direction=direction)

    statuses = {row['status'] for row in report['comparisons'].values()}
    if 'INSUFFICIENT_EVIDENCE' in statuses:
        return finish('need-both-accepted-v217-hypotheses-at-same-source-time')
    report['status'] = 'CONFLICT' if 'CONFLICT' in statuses else 'CONFIRMED'
    return finish('compared-ordered-source-observations-with-v217')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    args = parser.parse_args()
    replay = json.loads(args.manifest.read_text(encoding='utf-8'))
    catalogue = json.loads((ROOT / 'config/gps/atb-journey-patterns-1-11.json').read_text(encoding='utf-8'))
    print(json.dumps(compare(replay, catalogue, args.manifest.parent), indent=2))


if __name__ == '__main__':
    main()
