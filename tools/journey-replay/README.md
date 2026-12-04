# InTransit Journey Replay & Stop Audit V1

Pakk ut Windows-ZIP-en og �pne `Journey-Replay.html` i Edge eller Chrome. Den inneholder opptakene innebygd og krever ingen server, installasjon eller nettforbindelse. Filen er stor og kan bruke litt tid p� � �pne. Velg dato, linje, buss, tur og TTL. Bruk �Neste avvik� med onsket filter, eller eksporter avvikene for turen. `Journey-Replay.avvik.json` inneholder alle tilfeller der A l�ste og C manglet l�s, med kildehenvisning og VM-bevis der tilgjengelig.

## Reproduser analysen

Kjor fra denne mappen med Python 3.10+ og Node.js 24. Pek p� roten til den installerte Live Shadow V2.35-pakken. Bygget leser `data/days/<dato>/opptak` og bruker pakkens frosne replay, diagnose og Route Memory B med RM=3. Arbeidsfiler legges ved siden av utdatafilen. Opptaksdata er lokale og skal ikke sjekkes inn med kildekoden.

```powershell
python build.py 'C:\sti\til\InTransit-GPS-V2.35-Windows' 2026-12-01 2026-12-02 --out Journey-Replay.html
node test-replay.cjs Journey-Replay.html
node summarize.cjs Journey-Replay.html Journey-Replay.avvik.json
```

## Datagrunnlag og metode

De to vedlagte ZIP-filene lot seg ikke hente i arbeidsmiljoet p� grunn av DNS. Analysen bruker 18 lokale Live Shadow V2.35-okter fra de samme datoene. Identitet med vedleggene er uverifisert. GPS og VM ble lest fra r�filer og `rounds.json`. Et GPS-punkt ble koblet til en tur med driftsdato, linje, turreferanse og buss-ID. Sammenligningen bruker samme GPS-frame for alle tre motorer innen hver TTL.

VM-stotte krever identitetskoblet quay og retning samt rapportert ankomst og avgang rundt GPS-kildetiden. VM-pakken m� ha kommet etter den vurderte beslutningen. Dette gir en retrospektiv kontroll med informasjon som motorene ikke hadde tilgjengelig p� beslutningstidspunktet. Samme leverandor kan ligge bak flere datakilder. Dette er leverandorrapportert passering, med fysisk posisjon fortsatt uavklart. Stop Audit teller beslutningsframes og unike GPS-tider separat. Flere frames kan tilhore den samme holdeplasspasseringen.

LED-indeksen kommer fra den frosne Trondheim-katalogen og krever et entydig quay-treff p� linjen. Replay viser kandidatindeksen p� katalogens LED-rekke. Tavlens aktive profil, faktiske frame, kollisjonsvalg og firmwarebekreftelse krever egne opptak. Manglende eller fastl�st LED og forsinkelse kan derfor ikke m�les i denne kjoringen. Rutekatalogen viser mulige planlagte varianter. SIRI-ET eller en datert turprofil kreves for � velge eksakt variant.

## Resultater

| TTL | A l�st | B l�st | C l�st | C - A | A uten C | C uten A |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 180 s | 6 238 | 6 314 | 6 561 | +323 | 39 | 362 |
| 240 s | 6 314 | 6 443 | 6 598 | +284 | 29 | 313 |

Alle fire tidligere avvikstall ble gjenskapt. Datagrunnlaget har 319 unike turidentiteter og 14 586 kvalifiserte GPS-tider per TTL. C aksepterte GPS-punktet i samtlige 68 A-uten-C-beslutninger, men ga ingen l�s p� punktet. Ved 180 s var det 23 NoAfter og 16 NoAdvance p� 23 turer, og ved 240 s 18 NoAfter og 11 NoAdvance p� 18 turer. Det betyr at C var mer tilbakeholden i disse beslutningene. Dermed kan en riktig l�s utebli selv om GPS-punktet er akseptert.

`NoAfter` betyr at motoren st�r uten rutehypoteser etter beslutningen. `NoAdvance` betyr at alle hypotesene st�r uten registrert fremdrift. Rapporten viser tilstanden for og etter for hver motor. Grunnlaget kan p�vise bortfall av algoritmisk l�s og leverandorstotte for A i et delsett. Det kan ikke fastsl� hvilken LED som ble vist eller om C introduserte en fysisk visningsfeil.

Tonstadkrysset hadde 73/77/154 l�ser for A/B/C ved 180 s og 66/78/154 ved 240 s. Lerkendal hadde 291/294/298 ved 180 s og 291/296/297 ved 240 s. Dette er frames, s� tallene kan omfatte flere m�linger av samme passering.

| TTL | VM-stottede A / B / C | VM-motstrid A / B / C | Uavklart A / B / C | Sekvenskonflikt A / B / C |
| ---: | ---: | ---: | ---: | ---: |
| 180 s | 3 103 / 3 143 / 3 275 | 0 / 0 / 0 | 11 483 / 11 443 / 11 311 | 482 / 435 / 354 |
| 240 s | 3 141 / 3 207 / 3 297 | 0 / 0 / 0 | 11 445 / 11 379 / 11 289 | 501 / 410 / 369 |

Retrospektiv VM stottet A i 15 av 39 A-uten-C-frames ved 180 s og 14 av 29 ved 240 s. Resten var uavklart. Ved Tonstadkrysset stottet VM 46/49/98 frames for A/B/C ved 180 s og 41/49/98 ved 240 s. Ved Lerkendal var tallene 117/118/120 og 114/118/119.

Ni eksisterende GPS-, audit- og visningsrelaterte testskript passerte p� den lokale repositoriekopien. Replay-regresjonen kjorte med det genererte datasettet i Node p� Windows og sjekket tellem�l, GPS-tid, kandidatens LED-indeks og hopp til avvik.

## Videre m�ling

- Arkiver SIRI-ET/dated journey pattern med datert turreferanse, driftsdato, linje, retning, stoppindeks, StopPlace og quay, planlagt og faktisk ankomst/avgang, mottakstid og kansellering.
- Logg publiserte og faktisk p�forte LED-frames med samme tidsbase som GPS og SIRI. Ta med frame-ID, tavle- og mappingversjon, per-LED-indeks, tur/buss, quay, kilde, overgangstid og firmwarebekreftelse. Ta med kollisjonsvalg, utlop og blanking.
- Synkroniser fysisk observasjon ved Tonstadkrysset og Lerkendal med tavle og r�logg for et utvalg busser i begge retninger. Registrer fysisk quay og ankomst/avgang per tur. Bruk disse hendelsene til � m�le tid til riktig LED og varighet av feil eller manglende visning.

Hold 180 s som referanse og 240 s som kontroll. Route Memory B har flere algoritmiske l�ser og f�rre sekvenskonflikter. Fysisk tavlevisning og riktig produksjons-TTL krever m�lte tavleframes og passeringer.
