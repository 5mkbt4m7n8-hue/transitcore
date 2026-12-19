# InTransit Journey Replay & Stop Audit V1.1

Åpne den genererte `Journey-Replay.html` i Edge eller Chrome. Velg dato, linje, buss, tur og TTL. Alle tre motorene vises ved samme GPS-beslutning, og TTL-bytte beholder punktet når det finnes i begge spor. Under **Prioriterte A-avvik** ligger VM-støttede V2.17-låser som Route Memory B mistet, med Tonstadkrysset og Lerkendal først. Velg en rad for å åpne en av beslutningene bak den.

## Bygg på Windows

Fra repoet, bruk Python 3.10+ og Node.js 24. Velg roten av en utpakket V2.35-, V2.36- eller V2.37-pakke med de frosne motorene. Uten `--captures` leses øktene fra pakkens `data/days`. Med `--captures` angir du en egen mappe med strukturen `<dato>/opptak/<økt>/rounds.json`.

```powershell
python tools/journey-replay/build.py C:\InTransit-GPS-V2.37-Windows 2026-12-01 2026-12-02 --out Journey-Replay.html
node tools/journey-replay/test-replay.cjs Journey-Replay.html
node tools/journey-replay/summarize.cjs Journey-Replay.html
```

`--board-repo` kan peke på et eget TransitCore-checkout for tavlelogikken. Replay er selvstendig etter bygging. HTML og avviksfil inneholder lokale opptaksdata og skal holdes utenfor Git. `Journey-Replay.avvik.json` inneholder grupperte A-avvik med TTL, kildefiler og GPS-tider.

## Hva de tre visningene viser

- **Simulert.** For hver GPS-pakke projiserer replay aksepterte låser med entydig LED for linje 1 og 11. TransitCores LED-mapping, stasjonsrenderer, farger og lysstyrke brukes separat for hver motor og TTL. Profilen styrer om bevegelseshistorikk brukes. Katalogprofilen i referansebygget har ingen etterglød. Replay viser fingeravtrykket for katalogprofil og standardmapping. Simuleringen omfatter aksepterte låser for pilotlinjene og bruker katalogens tilnærmingsstatus, også i sonen nær et stopp. Projeksjonen tester motorens valg av quay. Den publiserte katalogen bruker sin egen nærhetsregel.
- **Publisert.** Siste observerte katalogframe ved GPS-mottaket, med kildens tid, sekvens, revisjon og fingeravtrykk. Utløpt publisert frame merkes. Forskjellige profilfingeravtrykk må tas med i vurderingen. Prøvetaking, nettverk og caching begrenser tidsoppløsningen.
- **Påført.** Ukjent. Den observerte statuskontrakten inneholder generell framealder og tellere. Den identifiserer ingen bestemt påført frame. Visningsforsinkelse på tavlen kan derfor ikke måles med disse opptakene.

ET knyttes til eksakt driftsdato, linje og datert turreferanse. Replay viser mottatte sekvenser og kildeindikatorer, inkludert ufullstendige leveranser og flere kandidater. Et eldre opptak uten sidecar gir ukjent ET og publisert visning. VM-støtte er retrospektiv. Den krever en entydig rapportert quay og retning rundt GPS-kildetiden, kjent ankomst og avgang og mottak etter GPS-beslutningen. Overlappende VM-intervaller for samme daterte tur, buss, quay og retning slås sammen på tvers av TTL. Uten VM-støtte grupperes identiske GPS-tider. Flere beslutninger bak samme passering forblir synlige i eksporten.

Referansetall fra de 18 lokale øktene 1.–2. desember er +323/+284 netto Route Memory B-låser mot V2.17 og 39/29 A-only beslutninger ved 180/240 s. Disse øktene har ingen V2.36-sidecar. De beskriver motor- og simuleringsregresjon. Validering av fysisk visning krever separat observasjon.
