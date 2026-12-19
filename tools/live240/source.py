"""One serial, rate-limited stream for both offline comparators."""
import json, sys, time
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'live-shadow/runtime/engine/v223/TransitCore/scripts'))
from audit_siri_trip import ENDPOINTS,parse

GPS='https://api.entur.io/realtime/v2/vehicles/graphql'
query='{vehicles(codespaceId:"ATB"){vehicleId lastUpdated destinationName line{publicCode} location{latitude longitude} serviceJourney{id date}}}'
def read(kind):
    headers={'ET-Client-Name':'intransit-trondheim-shadow'}
    data=None
    if kind=='gps':
        headers['Content-Type']='application/json'
        data=json.dumps({'query':query}).encode()
    with urlopen(Request(GPS if data else ENDPOINTS['vm'],data,headers),timeout=12) as r:
        raw=r.read(30000001)
    if len(raw)>30000000: raise ValueError('size')
    if data:
        body=json.loads(raw)
        if body.get('errors'): raise ValueError('graphql')
        rows=body['data']['vehicles']
        if not isinstance(rows,list): raise ValueError('vehicles')
        return rows
    rows,partial=parse(raw,'vm')
    if partial: raise ValueError('partial')
    return [r for r in rows if r['line'] in ('ATB:Line:2_1','ATB:Line:2_11')]

if __name__=='__main__':
    due={'gps':0,'vm':0}
    while True:
        kind=min(due,key=due.get)
        time.sleep(max(0,due[kind]-time.monotonic()))
        start=time.monotonic()
        try:
            event={'rows':read(kind)}
            due[kind]=start+(15 if kind=='gps' else 45)
        except Exception as e:
            event={'error':str(getattr(e,'code',type(e).__name__))}
            wait=30
            if isinstance(e,HTTPError) and e.code==429:
                retry=e.headers.get('Retry-After','')
                wait=max(60,int(retry) if retry.isdigit() else 120)
                due=dict.fromkeys(due,time.monotonic()+wait)
            due[kind]=time.monotonic()+wait
        print(json.dumps(dict(event,kind=kind,at=int(time.time()*1000)),separators=(',',':')),flush=True)
