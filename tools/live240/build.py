"""Pack only the allowlisted sources, never local sessions or secrets."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import json

root=Path(__file__).resolve().parents[2]
board='config/boards/trondheim-city-lines-catalog.json'
files=[board,'config/gps/atb-journey-patterns-1-11.json','core/providers/entur/entur-normalizer.mjs',
       'tools/live-shadow/runtime/engine/v223/TransitCore/scripts/audit_siri_trip.py']
files+=['config/routes/'+route+'.json' for route in json.loads((root/board).read_text(encoding='utf8'))['routes']]
files+=['core/engines/'+name+'.mjs' for name in ('position-interpretation','catalog-index','trondheim-tracker','trondheim-sequence')]
files+=['core/frame/'+name+'.mjs' for name in ('frame-renderer','led-mapper','mapping-support')]
files+=['tools/live240/'+name for name in ('server.mjs','compare.mjs','report.mjs','index.html','test.mjs','source.py')]
output=root/'.build/InTransit-V240-Windows.zip'
output.parent.mkdir(exist_ok=True)
with ZipFile(output,'w',ZIP_DEFLATED) as z:
    for name in files:
        z.write(root/name,name)
    z.write(Path(__file__).with_name('README.md'),'README.md')
    z.writestr('Start-InTransit.cmd',r'''@echo off
cd /d "%~dp0"
where node >nul || goto missing
where python >nul || goto missing
python -c "import sys; assert sys.version_info >= (3,10)" || goto missing
node tools/live240/test.mjs || goto missing
start "" /b cmd /c "timeout /t 3 /nobreak >nul & start http://127.0.0.1:8240/"
node tools/live240/server.mjs
pause
exit /b
:missing
echo Kontroller Python 3.10+ og Node.js 24 og pakk ut hele zip-filen.
pause
'''.replace('\n','\r\n'))
print(output)
