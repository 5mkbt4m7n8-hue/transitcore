"""No-network Windows check. An optional original recording is opened read-only."""
import argparse
from collections import Counter
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

import shadow
import recorder


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def check_runtime(node, workspace):
    class Clock:
        zero = time.time()
        elapsed = 0
        def time(self):
            return self.zero + self.elapsed
        def monotonic(self):
            return self.elapsed
        def sleep(self, seconds):
            self.elapsed += seconds

    class FakeStop:
        def is_set(self):
            return False
        def wait(self, seconds):
            clock.sleep(seconds)

    clock = Clock()
    attempts = Counter()
    def request(url, data=None):
        service = 'vm' if data is None else 'gps'
        attempts[service] += 1
        if attempts[service] == 1:
            raise OSError('fixture: network unavailable')
        if service == 'vm':
            return b'<Siri xmlns="http://www.siri.org.uk/siri"><ServiceDelivery><VehicleMonitoringDelivery/></ServiceDelivery></Siri>'
        return b'{"data":{"vehicles":[]}}'

    folder = workspace/'clocked'
    with patch.object(recorder,'time',clock):
        recorder.capture(folder,workspace/'request-state.json',160,FakeStop(),lambda _:None,request=request)
    frames = shadow.read(folder/'rounds.json', [])
    assert all(attempts[k] >= 2 for k in ('vm','gps'))
    assert all(any(k+'Error' in f for f in frames) and any(k in f for f in frames) for k in ('vm','gps'))
    shadow.analyze(folder,node)
    assert shadow.read(folder/'analysis/quality.json', {})['classification']=='DELVIS TIDSVERIFISERT'

    # Termination during a request leaves a recoverable pending record. Preserve the raw body.
    interrupted = workspace/'interrupted'
    interrupted.mkdir()
    shadow.save(interrupted/'pending.json',{'index':0,'service':'gps','name':'gps-00000.json','at':'2026-11-19T09:00:00+01:00',
       'frame':{'requestAt':'2026-11-19T09:00:00+01:00','capture':{'service':'gps','rawFile':'gps-00000.json','httpStatus':200}}})
    raw = interrupted/'gps-00000.json'
    raw.write_bytes(b'{"data":{"vehicles":[]}}')
    original = digest(raw)
    recover = shadow.recover(interrupted)
    assert recover[0]['capture']['receipt']=='interrupted' and 'gpsError' in recover[0]
    assert digest(raw)==original and not (interrupted/'pending.json').exists()

    runtime=workspace/'runtime'
    runtime.mkdir()
    with shadow.lock(runtime/'supervisor.lock') as acquired:
        assert acquired and shadow.supervise(runtime,node,workspace/'legacy.lock')=='already-running'
        child=subprocess.run([sys.executable,'-B',str(shadow.ROOT/'shadow.py'),'run','--root',str(runtime),'--node',node],
                             timeout=30,check=True)
        assert child.returncode==0 and not (runtime/'status.json').exists()

    # Use the supervisor's regular stop file while the first local request is in flight.
    def fake_capture_request(url,data=None):
        stopper = [sys.executable,'-B',str(shadow.ROOT/'shadow.py'),'pause','--root',str(runtime)]
        subprocess.run(stopper,timeout=30,check=True)
        return b'<Siri xmlns="http://www.siri.org.uk/siri"><ServiceDelivery><VehicleMonitoringDelivery/></ServiceDelivery></Siri>'
    assert shadow.supervise(runtime,node,workspace/'legacy.lock',request=fake_capture_request,
                            allowed=lambda _:True,max_segments=1)=='finished'
    assert shadow.read(runtime/'status.json',{})['Tilstand']=='Stoppet'
    day=next((runtime/'days').iterdir())
    assert shadow.read(day/'rapport.json',{})['responses']['vm']==1
    assert shadow.supervise(runtime,node,workspace/'legacy.lock',request=lambda *_: (_ for _ in ()).throw(AssertionError('paused')),
                            allowed=lambda _:True,max_segments=1)=='finished'
    assert len(shadow.sessions(day))==1
    assert not shadow.running_hours(datetime(2026,11,21,12))
    assert not shadow.running_hours(datetime(2026,11,20,7,59))
    assert shadow.running_hours(datetime(2026,11,20,8))
    assert not shadow.running_hours(datetime(2026,11,20,15))
    print('OK: serialisering paa tvers av prosesser, stoppfil, arbeidstid, nettutfall/gjenoppretting og krasjreparasjon.')


def check_archive(node, workspace, original):
    raw_paths=[p for p in original.iterdir() if p.is_file() and
               (p.name=='rounds.json' or p.name.startswith(('gps-','vm-','et-')))]
    hashes={p:digest(p) for p in raw_paths}
    day=workspace/'archive-day'
    session=day/'opptak'/('shadow-'+original.name)
    session.mkdir(parents=True)
    for path in raw_paths:
        shutil.copy2(path,session/path.name)
    quality=shadow.analyze(session,node)
    report=shadow.day_report(day,False)
    comparison=shadow.read(session/'analysis/comparison.json',{})
    assert report['replayTrips'] and report['pointCounts']['180']['A']['points']
    assert report['pointCounts']['180']['A']['points']==report['pointCounts']['180']['B']['points']
    if (original/'replay-result.json').exists():
        original_replay=shadow.read(original/'replay-result.json',{})
        actual=shadow.read(session/'analysis/replay.json',{})
        def normalized(replay):
            return [{k:v for k,v in row.items() if k!='window'} for row in replay['results']]
        assert normalized(original_replay)==normalized(actual)
    for path,expected in hashes.items():
        assert digest(path)==expected
    view={k: {a: {m: v.get(m,0) for m in ('points','accepted','fullRejections')}
              for a,v in arms.items()} for k,arms in report['pointCounts'].items()}
    print(json.dumps(dict(archive=original.name,quality=quality['classification'],totals=view,
                          conflicts=len(report['conflicts']),supported180=len(report['supportedTrips180']),
                          comparisonWindows=len(comparison['windows'])),ensure_ascii=True))


def main():
    cli=argparse.ArgumentParser()
    cli.add_argument('--node',required=True)
    cli.add_argument('--archive',type=Path)
    cli.add_argument('--scratch',type=Path,default=shadow.ROOT/'data'/'test')
    args=cli.parse_args()
    args.scratch.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='verification-',dir=args.scratch) as path:
        root=Path(path)
        check_runtime(args.node,root)
        if args.archive:
            check_archive(args.node,root,args.archive)


if __name__=='__main__':
    main()

