# InTransit Trondheim – Live Shadow V2.37

Bygg fra rotmappen i TransitCore med Python 3.12 og Node.js 24. Velg en ny mappe. Bygget starter ingen innsamling og endrer ingen planlagte oppgaver.

```powershell
python -B tools/live-shadow/package.py .build/shadow
python -B .build/shadow/verify.py --node node
python -B tools/live-shadow/test_evidence.py .build/shadow
python -B scripts/test_siri_trip.py
node scripts/test-gps-v222-8874-regression.mjs
```

På Windows kan du flytte den bygde mappen til en varig plassering før installasjon. Stopp en eldre opptaker først. Installer-InTransit-LiveShadow.cmd erstatter samme planlagte oppgave som V2.35. Start- og Stopp-snarveiene styrer innsamlingen. Linux støtter frakoblet kontroll og avspilling. Se også [Journey Replay](../journey-replay/README.md) i repoet.

## Historisk kontroll

Bruk et utpakket privat arkiv der hver undermappe heter ÅÅÅÅ-MM-DD og inneholder opptak. Eksemplet bruker referansearkivet fra 1.–2. desember 2026. Bare siste kontroll forutsetter akkurat dette arkivet.

```powershell
python -B tools/journey-replay/build.py .build/shadow 2026-12-01 2026-12-02 --captures C:\InTransit\opptak --out .build/Journey-Replay.html
node tools/journey-replay/test-replay.cjs .build/Journey-Replay.html
node tools/journey-replay/summarize.cjs .build/Journey-Replay.html
node tools/journey-replay/check-december.cjs .build/Journey-Replay.html
```

Hold HTML, avviksfilen og opptakene private. Ved deling av resultater brukes aggregerte tall. Referansen omfatter 18 økter og 319 turidentiteter. Kontrollen krever 14 586 avgjørelser per TTL, netto +323/+284 låser med C mot A, 39/29 avgjørelser der A låser og C ikke låser, samt 39 grupper hvorav 15 har VM-støtte. VM-støtte alene beviser ingen fysisk passering.

## Kildegrunnlag

Motorene A (V2.17), B (V2.21) og C (Route Memory B) følger den frosne Windows-distribusjonen V2.35. Katalog, rutemønstre og motorkode under runtime er historiske kopier. Noen filer deler Git-objekt med hovedgrenen ved 06d433e4. Bygget gjenskaper opprinnelige linjeskift og kontrollerer alle filene i frozen-sha256.json. Bevar kontrollsummene ved endringer i aktiv motor.

Opptakeren bygger videre på PR #328. Den lagrer SIRI-ET omtrent hvert tredje minutt og observerer publiserte katalogframes omtrent hvert 15. sekund. Prøver kan mangle. Eldre opptak kan spilles av uten disse dataene. Fysisk påføring er ukjent uten kvittering fra tavlen. PR #322 bidrar med separat turkontroll og PR #326 med regresjonen for buss 8874. Ingen produksjonskonfigurasjon inngår i denne endringen.
