"""Local capture and report supervisor for the frozen InTransit replay."""
import argparse
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, time, timedelta
from hashlib import sha256
from html import escape
import sys
if sys.platform == "win32":
    import msvcrt
else:
    import fcntl
import os
from pathlib import Path
import subprocess
from threading import Event
import traceback

ROOT = Path(__file__).resolve().parent
ENGINE = ROOT / 'engine/v223'
sys.path[:0] = [str(ENGINE), str(ENGINE / 'TransitCore/tools/v217')]
from session_quality import inspect
from recorder import capture, recover, new_name, save, write, read
from capture_v2 import fetch
from evidence import recording

CREATE_HIDDEN = 0x08000000 if sys.platform == "win32" else 0
GOOD = 'FULLT TIDSVERIFISERT'


@contextmanager
def lock(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('a+b') as handle:
        handle.seek(0)
        try:
            if sys.platform == "win32":
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
        else:
            yield True


def local_now():
    return datetime.now().astimezone()


def running_hours(now):
    return now.weekday() < 5 and time(8) <= now.time() < time(15)


def invoke(node, script, *args):
    subprocess.run([node, str(script), *map(str, args)], cwd=ROOT, check=True,
                   creationflags=CREATE_HIDDEN, timeout=300)


def analyze(session, node):
    (session/'analysis/complete.json').unlink(missing_ok=True)
    recover(session)
    quality, inputs = inspect(session)
    raw = [session/'rounds.json', *(p for p in sorted(session.glob('*')) if p.is_file() and p.name.startswith(('gps-','vm-')) and not p.name.endswith('.tmp'))]
    quality['rawSha256'] = {p.name: sha256(p.read_bytes()).hexdigest() for p in raw}
    inputs['session'] = session.name
    dest = session / 'analysis'
    dest.mkdir(exist_ok=True)
    save(dest / 'quality.json', quality)
    inp, replay, states, compare = [dest / name for name in ('input.json','replay.json','states.json','comparison.json')]
    save(inp, inputs)
    invoke(node, ENGINE / 'replay.mjs', inp, replay)
    invoke(node, ROOT / 'engine/v231/state-diagnostics.mjs', inp, states)
    temp = compare.with_suffix('.pending')
    invoke(node, ROOT / 'compare.mjs', inp, replay, states, temp)
    os.replace(temp, compare)
    route = dest / 'route-memory.json'
    subprocess.run([node, str(ROOT/'engine/v231/route-memory.mjs'), str(inp), str(route)], cwd=ROOT, check=True,
                   env={**os.environ, 'RM':'3'}, creationflags=CREATE_HIDDEN, timeout=300)
    invoke(node, ROOT/'route-compare.mjs', replay, route, dest/'route-comparison.json')
    states.unlink()
    save(dest / 'complete.json', {'roundsSha256': sha256((session / 'rounds.json').read_bytes()).hexdigest()})
    return quality


def status(root, **details):
    now = local_now()
    details = {'title': 'InTransit GPS V2.37 – Route Memory', 'Oppdatert': now.isoformat(),
               'Tilstand': 'Stoppet', 'Start': '—', 'GPS_observasjoner': 0, 'SIRI_observasjoner': 0,
               'Registrerte_turer': 0, 'Datakvalitet': 'Venter', 'Sist_vellykkede_mottak': '—',
               'Forespørselsfeil': 0, 'Avvik': '', 'Analyse': 'Venter', **details}
    save(root / 'status.json', details)
    pairs = ''.join(f'<dt>{escape(str(k).replace('_', ' '))}</dt><dd>{escape(str(v))}</dd>'
                    for k,v in details.items() if k != 'title')
    report = f'days/{now.date().isoformat()}/rapport.md'
    link = f'<p><a href="{report}">Åpne dagens rapport</a></p>' if (root/report).is_file() else ''
    html = ('<!doctype html><html lang="nb"><meta charset="utf-8"><meta http-equiv="refresh" content="5">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            '<title>InTransit GPS V2.37 – Route Memory</title><style>body{font:16px system-ui;max-width:55rem;'
            'margin:3rem auto;padding:0 1rem;background:#f3f6f4;color:#142820}dl{background:white;padding:1.4rem;'
            'display:grid;grid-template-columns:1fr 2fr;gap:.65rem 1rem}dt{font-weight:600}dd{margin:0;overflow-wrap:anywhere}</style>'
            '<h1>InTransit GPS V2.37 – Route Memory</h1><dl>' + pairs + '</dl>' + link + '</html>')
    write(root / 'status.html', html.encode('utf-8'))


def raw_counts(frames, stats):
    for frame in frames:
        cap = frame.get('capture', {})
        service = cap.get('service')
        if service not in ('gps','vm'):
            continue
        requested = cap.get('requestStartedAt')
        if requested:
            stats['first'] = min(stats['first'] or requested, requested)
        if service+'Error' in frame:
            stats['errors'] += 1
            continue
        if service not in frame or cap.get('receipt') != 'measured':
            continue
        stats['last'] = max(stats['last'], cap['responseReceivedAt'])
        stats['responses'][service] += 1
        stats['receipts'][service].append(cap['responseReceivedAt'])
        for row in cap.get('observations', []):
            line = str(row.get('line')).split('_')[-1]
            if line not in ('1','11'):
                continue
            stats[service] += 1
            ids = {row.get(k) for k in ('tripId','serviceJourneyId','datedServiceJourneyId','datedServiceJourneyRef')} - {None,''}
            days = {row.get(k) for k in ('serviceDate','operatingDay')} - {None,''}
            if len(ids) == len(days) == 1 and row.get('vehicleId') and row.get('sourceAt'):
                stats[service+'Trips'].add((next(iter(days)),line,next(iter(ids)),row['vehicleId']))


def fresh_stats():
    return dict(gps=0,vm=0,last='',first='',errors=0,responses=Counter(),receipts={'gps':[],'vm':[]},gpsTrips=set(),vmTrips=set())


def sessions(folder):
    return sorted(p for p in (folder/'opptak').glob('shadow-*') if p.is_dir())


def day_report(folder, provisional):
    stats = fresh_stats()
    prior_folders = sorted(p for p in folder.parent.iterdir() if p.is_dir() and p.name < folder.name)
    earlier_points = { (tuple(identity), ttl, source) for p in prior_folders[-2:]
                      for identity, ttl, source in read(p/'gps-index.json', []) }
    seen, trips = set(), set()
    findings, conflicts, grades = {}, [], []
    counts = {str(t): {arm: Counter() for arm in ('A','B')} for t in (180,240)}
    route_counts = {str(t): {a: Counter() for a in ('A','B','C')} for t in (180,240)}
    route_seen = set()
    memory_counts = {str(t): Counter() for t in (180,240)}
    differences = Counter()
    errors = []
    for session in sessions(folder):
        raw_counts(read(session/'rounds.json', []), stats)
        dest = session/'analysis'
        if not (dest/'complete.json').exists():
            errors.append(session.name)
            continue
        q = read(dest/'quality.json', {})
        grades.append(q['classification'])
        for w in read(dest/'route-comparison.json', {}).get('windows', []):
            t = str(w['ttl'])
            for k in ('memoryUses','memoryAccepted','memoryOpposite','memoryClears'):
                memory_counts[t][k] += w[k]
            for d in w['decisions']:
                key = (tuple(w['identity']),t,d['sourceAt'])
                if key in route_seen or key in earlier_points:
                    continue
                route_seen.add(key)
                for a in ('A','B','C'):
                    c = route_counts[t][a]
                    c['points'] += 1
                    for k in ('accepted','locked','sequenceConflict'):
                        c[k] += bool(d[a][k])
        for window in read(dest/'comparison.json', {})['windows']:
            identity = tuple(window['identity'])
            ttl = str(window['ttl'])
            for g in window['decisions']:
                key = (identity,ttl,g['sourceAt'])
                if key in seen or key in earlier_points:
                    continue
                seen.add(key)
                trips.add(identity)
                if g['A']['accepted'] != g['B']['accepted']:
                    differences[ttl] += 1
                for arm in ('A','B'):
                    arm_data = g[arm]
                    c = counts[ttl][arm]
                    c['points'] += 1
                    c['accepted'] += arm_data['accepted']
                    c.update(arm_data['classes'])
                    c['fullRejections'] += arm_data['fullRejection']
                    if arm_data['fullRejection'] and not (arm_data.get('evidence') or {}).get('same'):
                        c['fullWithoutSupport'] += 1
                    if (arm_data.get('evidence') or {}).get('opposite'):
                        conflicts.append(dict(session=session.name,identity=identity,ttl=ttl,arm=arm,file=g['file'],
                                              sourceAt=g['sourceAt'],receivedAt=g['receivedAt'],evidence=arm_data['evidence']))
            for r in window['recoveries']:
                key = (identity,ttl,r['direction'],r['trigger']['candidate']['sourceAt'],r['trigger']['follow']['sourceAt'])
                entry = dict(session=session.name,identity=identity,ttl=ttl,**r)
                previous = findings.get(key)
                if previous is None or (not previous['evidence']['same'] and r['evidence']['same']):
                    findings[key] = entry
    # Tour-level reporting counts each operating date, line, journey and vehicle once.
    supported = {ttl: {tuple(f['identity']) for f in findings.values() if f['ttl']==ttl
                       and f['gainSeconds'] is not None and f['gainSeconds']>0
                       and f['evidence']['same'] and f['evidence']['same']['availableAt'] < f['at']
                       and not f['evidence']['opposite']} for ttl in ('180','240')}
    conflicts.extend(f for f in findings.values() if f['evidence']['opposite'])
    gaps = []
    for service, receipts in stats['receipts'].items():
        ordered = sorted(set(receipts))
        for a,b in zip(ordered,ordered[1:]):
            elapsed = (datetime.fromisoformat(b)-datetime.fromisoformat(a)).total_seconds()
            if elapsed > 120:
                gaps.append(dict(service=service,fromUtc=a,toUtc=b,seconds=elapsed))
    quality = 'VENTER' if not grades else (GOOD if all(g==GOOD for g in grades) and not errors and not gaps else 'VARIERENDE – se øktkvalitet')
    if errors and not grades:
        quality = 'UFULLSTENDIG ANALYSE'
    earlier = set()
    prior_summary = {}
    for previous in prior_folders:
        summary = read(previous/'rapport.json', {})
        earlier.update(tuple(x) for x in summary.get('supportedTrips180', []))
        if summary and not summary['provisional']:
            prior_summary = summary
    new = supported['180'] - earlier
    kinds = []
    if new:
        kinds.append('Nye dokumenterte forbedringer ved 180 s')
    if differences['240'] and not differences['180']:
        kinds.append('Akseptforskjeller kun i 240 s-testen')
    if conflicts or differences['180']:
        kinds.append('Mulige sikkerhetsavvik')
    if errors or quality!=GOOD or counts['180']['B']['fullWithoutSupport'] or any(not x['evidence']['same'] for x in findings.values()):
        kinds.append('Manglende eller utilstrekkelig kildebevis')
    if not new and not conflicts and not differences['180']:
        kinds.append('Ingen meningsfulle nye funn ved 180 s')
    previous_day = ({'date': prior_summary['date'], 'replayTrips': prior_summary['replayTrips'],
                     'supportedTrips180': len(prior_summary['supportedTrips180']),
                     'acceptanceDifferences180': prior_summary['acceptanceDifferences'].get('180',0)} if prior_summary else None)
    summary=dict(previousDay=previous_day,date=folder.name,provisional=provisional,mode='Tidskorrekt offline replay',quality=quality,grades=grades,
                 gpsObservations=stats['gps'],siriObservations=stats['vm'],responses=stats['responses'],networkErrors=stats['errors'],
                 firstRequest=stats['first'] or None,lastReception=stats['last'] or None,captureGaps=gaps,matchedTrips=len(stats['gpsTrips'] & stats['vmTrips']),
                 replayTrips=len(trips),pointCounts=counts,acceptanceDifferences=differences,
                 supportedTrips180=sorted(supported['180']),supportedTrips240=sorted(supported['240']),
                 newSupportedTrips180=sorted(new),recoveries=list(findings.values()),conflicts=conflicts,
                 incompleteSessions=errors,findings=kinds)
    summary['routeMemory'] = dict(pointCounts=route_counts, windowEvents=memory_counts)
    save(folder/'gps-index.json', sorted(seen))
    save(folder/'rapport.json', summary)
    lines=[f'# InTransit Live Shadow – {folder.name}', '', 'Foreløpig rapport.' if provisional else 'Dagsrapport.',
           '', f"{stats['gps']} GPS-observasjoner og {stats['vm']} SIRI-observasjoner. "
           f'{len(trips)} turer med kvalifisert GPS-replay. {len(new)} nye turer med tidligere, separat støttet lås ved 180 s.',
           f'Kvalifiserte SIRI-konflikter i overvåkede beslutninger: {len(conflicts)}.',
           f'Datakvalitet: {quality}. Kildeforespørsler med feil: {stats["errors"]}.','',
           '| TTL | Kvalifiserte GPS | Akseptert V2.17 / V2.21 | Fullavvist V2.17 / V2.21 | Punktvise akseptforskjeller |',
           '|---:|---:|---:|---:|---:|']
    for ttl,c in counts.items():
        a,b = c['A'],c['B']
        lines.append(f'| {ttl} | {a["points"]} | {a["accepted"]} / {b["accepted"]} | {a["fullRejections"]} / {b["fullRejections"]} | {differences[ttl]} |')
    lines += ['', '## Route Memory B – parallell replay', '', '| TTL | Motor | GPS | Akseptert | Låst | Sekvenskonflikt |', '|---|---|---:|---:|---:|---:|']
    for t, arms in route_counts.items():
        for a,c in arms.items():
            lines.append(f'| {t} | {a} | {c["points"]} | {c["accepted"]} | {c["locked"]} | {c["sequenceConflict"]} |')
        lines.append(f'\nTTL {t}: minnebruk {memory_counts[t]["memoryUses"]}, akseptert {memory_counts[t]["memoryAccepted"]}, nullstillinger ved konflikt {memory_counts[t]["memoryClears"]} (vindustelling, ikke deduplisert).\n')
    lines += ['A = V2.17, B = V2.21, C = Route Memory B. Se route-memory.json og route-comparison.json for diagnostikk.']
    if previous_day:
        lines += ['', f"Forrige rapport ({previous_day['date']}): {previous_day['replayTrips']} turer med replay, "
                      f"{previous_day['supportedTrips180']} samtidig støttede tidligere låser ved 180 s."]
    lines += ['', *('- '+k for k in kinds),'','Låser er algoritmiske. Fysisk korrekthet for GPS-punktet er uavklart.',
              'Se rapport.json og øktenes analysis/comparison.json for råspor.']
    write(folder/'rapport.md', ('\n'.join(lines)+'\n').encode('utf-8'))
    return summary


class CaptureStop:
    def __init__(self, root, day, deadline, allowed):
        self.root, self.day, self.deadline, self.allowed = root, day, deadline, allowed
        self.waiter = Event()
        self.last = local_now()

    def is_set(self):
        now = local_now()
        interrupted = abs((now-self.last).total_seconds()) > 30
        self.last = now
        return (interrupted or now>=self.deadline or not self.allowed(now) or
                read(self.root/'pause.json', {}).get('date') == self.day)

    def wait(self, seconds):
        self.waiter.wait(seconds)
        return self.is_set()


def finalize(folder, node, provisional):
    failures = []
    for session in sessions(folder):
        marker = session/'analysis/complete.json'
        index = session/'rounds.json'
        current = sha256(index.read_bytes()).hexdigest() if index.exists() else None
        if not (session/'pending.json').exists() and read(marker, {}).get('roundsSha256') == current and current and (session/'analysis/route-comparison.json').exists():
            continue
        try:
            analyze(session,node)
        except Exception:
            failures.append(session.name)
            with (folder/'feil.log').open('a',encoding='utf-8') as log:
                traceback.print_exc(file=log)
    summary = day_report(folder,provisional)
    return summary,failures


def supervise(root, node, legacy_lock, now=local_now, request=fetch, allowed=running_hours, max_segments=None):
    root.mkdir(parents=True, exist_ok=True)
    with lock(root/'supervisor.lock') as owned:
        if not owned:
            return 'already-running'
        day = now().date().isoformat()
        initial = now().isoformat()
        for previous in sorted((root/'days').glob('*')):
            prior = read(previous/'rapport.json', {})
            if previous.is_dir() and previous.name<day and (not prior or prior.get('provisional') or prior.get('incompleteSessions')):
                finalize(previous,node,False)
        folder = root/'days'/day
        paused = lambda: read(root/'pause.json', {}).get('date')==day
        def show(state, stats, grade, mode, note=''):
            status(root, Tilstand=state, Start=stats['first'] or initial, GPS_observasjoner=stats['gps'], SIRI_observasjoner=stats['vm'],
                   Registrerte_turer=len(stats['gpsTrips'] & stats['vmTrips']), Datakvalitet=grade,
                   Sist_vellykkede_mottak=stats['last'] or 'Ingen målt mottak', Forespørselsfeil=stats['errors'],
                   Avvik=note, Analyse=mode)
        stats = fresh_stats()
        for session in sessions(folder):
            raw_counts(read(session/'rounds.json', []),stats)
        remaining = max_segments
        legacy_busy = False
        while allowed(now()) and now().date().isoformat()==day and not paused() and remaining!=0:
            with lock(legacy_lock) as capture_owned:
                if not capture_owned:
                    legacy_busy = True
                    break
                session = folder/'opptak'/new_name('shadow')
                current = now()
                cap_end = min(current+timedelta(minutes=60), current.replace(hour=15,minute=0,second=0,microsecond=0))
                if max_segments is not None:
                    cap_end = current+timedelta(seconds=3)
                stop = CaptureStop(root,day,cap_end,allowed)
                seen = 0
                def update(frames):
                    nonlocal seen
                    raw_counts(frames[seen:],stats)
                    seen=len(frames)
                    show('Feil' if frames and any(k.endswith('Error') for k in frames[-1]) else 'Kjører',
                         stats,'Venter på øktkontroll','Samler rådata – offline replay venter',
                         'Kildekall feilet. Automatisk nytt forsøk.' if frames and any(k.endswith('Error') for k in frames[-1]) else '')
                if not stop.is_set() and (cap_end-current).total_seconds()>0:
                    with recording(session, enabled=request is fetch):
                        capture(session,root/'kallstatus.json',(cap_end-current).total_seconds(),stop,update,request=request)
            if remaining is not None:
                remaining -= 1
        if sessions(folder):
            show('Stoppet',stats,'Kontrollerer','Offline replay kjører')
            summary,failures = finalize(folder,node,allowed(now()))
            show('Feil' if failures or legacy_busy else 'Stoppet',stats,summary['quality'],'Offline replay fullført' if not failures else 'Offline replay må gjentas',
                 ('V2.23-opptakeren er aktiv. Neste planlagte start prøver igjen.' if legacy_busy else '') +
                 ((' Analysefeil: '+', '.join(failures)) if failures else ''))
        else:
            show('Feil' if legacy_busy else 'Stoppet',stats,'Ingen opptak','Venter på opptak',
                 'V2.23-opptakeren er aktiv. Neste planlagte start prøver igjen.' if legacy_busy else '')
        return 'finished'


def main():
    cli=argparse.ArgumentParser()
    cli.add_argument('action',choices=['run','pause','resume','init'])
    cli.add_argument('--root',type=Path,default=ROOT/'data')
    cli.add_argument('--node',default='node')
    args=cli.parse_args()
    root=args.root.resolve()
    root.mkdir(parents=True,exist_ok=True)
    if args.action=='init':
        if not (root/'status.html').exists():
            status(root,Tilstand='Stoppet',Analyse='Venter på opptak')
    elif args.action=='pause':
        save(root/'pause.json',{'date':local_now().date().isoformat()})
    elif args.action=='resume':
        (root/'pause.json').unlink(missing_ok=True)
    else:
        try:
            supervise(root,args.node,Path(os.environ.get("LOCALAPPDATA", Path.home()/".local"/"share"))/'InTransit/GPS-V217/opptaker.lock')
        except Exception:
            with (root/'feil.log').open('a',encoding='utf-8') as log:
                traceback.print_exc(file=log)
            status(root,Tilstand='Feil',Analyse='Avbrutt – se feil.log. Neste planlagte start prøver igjen.')
            raise


if __name__ == '__main__':
    main()



