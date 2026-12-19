# Trondheim V2.38 – individuell sporing og privat avspilling

Kjør fra repoets rot med Node 24. Bruk en utpakket opptaksmappe med strukturen ÅÅÅÅ-MM-DD/opptak/økt/rounds.json og tilhørende GPS-filer fra Live Shadow. Åpne resultatet lokalt i Chrome eller Edge. HTML-filen inneholder kjøretøy-ID-er og koordinater. Hold den utenfor Git.

```powershell
node scripts/test-trondheim-v238.mjs
node tools/trondheim-v238/replay.mjs C:\InTransit\data\days Trondheim-V238.html
```

Velg stopp, linje eller filter og trykk «Neste treff». Trykk på en buss for nærbilde. Ved SIRI-avvik viser den røde ringen den senere rapporterte plattformen hvis den finnes i katalogen. Tidslinjen følger mottatte GPS-pakker og hopper over hull.

## Avgrensning

Den nye motoren kjøres parallelt med eksisterende logikk i lokal avspilling. Den endrer ingen produksjonsfeed. Bruk én instans per AtB-kilde og kall update også ved tom pakke eller ved utløpskontroll. Tilstanden er i minnet og forsvinner ved omstart. Inntil 20 punkter per buss i 180 eller 240 sekunder. Maksimal visningsalder er 30 sekunder. Bytte av tur eller linje, tidskonflikt eller stort posisjonshopp bryter sporet. Motoren bruker bare observasjoner med ID, linje, tid og gyldige koordinater. Kilden må være avgrenset til AtB. Også ukjente linjenumre kan få en plattform.

Samtlige katalogpunkter er kandidater uavhengig av ruten. Entydig nærhet innen 12 m eller tilnærmet stillstand innen 30 m kan gi et estimat. Ti meters bevegelse eller mindre over 5–90 sekunder er en grov indikator. En fersk VM-ankomst uten rapportert avgang for samme buss, linje og daterte tur kan angi plattform innen 45 m. Ved tette par krever retningsregelen både bevegelsesgeometri og tidligere entydig punkt. Tvil beholdes på kartet. Nærhet kan også fange opp passerende busser. En side av veien er ikke bevist.

Hver buss spores før LED-gruppering. Alle på samme punkt følger med som occupants. Forhåndsvisningen bruker identitetsmapping og korteste gjenværende levetid. Den er ikke en ESP32-feed. Faktisk lys og veksling på tavlen må verifiseres separat.

## Referanse 1.–2. desember 2026

18 økter, 1 067 GPS-pakker, 245 881 ferske observasjoner etter deduplisering per buss og GPS-tid. 585 delte LED-punkter målt per pakke med 619 øvrige bussvisninger. 393 plattformvalg uten registrert rutetilhørighet på kjent linje. 1 502 valg på linjer uten profil telles separat. Dette beviser ingen omkjøring.

Kontroll mot senere mottatt VM med én entydig Quay og GPS-tid i rapportert ankomst–avgangsintervall ga 15 296 like valg, 477 forskjellige og 24 158 uten valgt LED. Samme kildesystem kan ha bidratt ved valget. Ingen uavhengig fysisk fasit. Begge minnevinduer ga samme LED-valg. Posisjonsregelen bruker maksimalt 90 sekunder med bevegelseshistorikk. Flere tester med tettere opptak trengs før aktivering.

## V2.39 – retning på linje 1 og 11

```powershell
node tools/trondheim-v238/replay.mjs C:\InTransit\data\days Trondheim-V239.html --abc
```

Med --abc sammenlignes V2.38, to stopp, tre stopp og kombinert regel på samme pakker. Avspillingen viser kombinasjonen. A, B og C er forskjellige holdeplasser observert i tidsrekkefølge, uavhengig av navnene på de historiske GPS-motorene. Tidligere GPS-punkter innen 85 m gir kandidater, uten krav om opphold. Inntil seks stoppindekser mellom punkter tillater glisne opptak. En datert tur og entydig kombinasjon av retning og plattform i rutemønstrene kreves. Tre stopp prøves først, deretter et entydig par. En enkelt tur kan derfor gå tilbake til foreløpig retning. Retning er et estimat per observasjon.

Motoren bytter kun innen samme StopPlace, maksimalt 85 m fra GPS-punktet. En registrert VM-plattform og punkter utenfor linjens ruteliste beholdes. Filtrene «Byttet plattform» og «Ny plattform» sammenligner med V2.38. «Avvik mot SIRI» bruker etterfølgende VM-data til kontroll. Disse inngår aldri i retningsvalget.

| Regel, TTL 240 s | Samme Quay | Annen Quay | Uavklart |
|---|---:|---:|---:|
| V2.38 | 2740 | 46 | 1811 |
| A → B | 2901 | 11 | 1685 |
| A → B → C | 2860 | 19 | 1718 |
| Kombinert | 2901 | 11 | 1685 |

På de samme 18 opptakene ble 35 tidligere avvik rettet uten tap av tidligere samsvar. Dag 1 gikk fra 20 til 5 avvik, dag 2 fra 26 til 6. Det ble endret 135 eksisterende valg og lagt til 186 nye, hvorav henholdsvis 35 og 126 kunne sammenlignes med VM. Testgrunnlaget ble brukt til utvikling og er ikke en uavhengig validering. Uten --abc brukes V2.38. Ingen endring i Worker eller ESP32.

## V2.39.1 – kontroll av svake treff i historikken

Kjør med `--abc --audit` for å se avvik i V2.39. Kjør deretter med `--recover --audit` for ny profil og direkte sammenligning mot V2.39. Hold rapport og avspilling lokale. Rapporten inkluderer tid, tidligere stoppkandidater med avstand i meter og alder i sekunder, valgte og rapporterte LED-er samt mottaksforsinkelse for senere VM-bevis. Filteret Gjenfunnet retning viser bruk av den nye regelen, også når LED-en allerede var riktig.

Etter ordinær ABC og AB kan motoren forsøke AB på nytt ved et nærhetsvalg. Et tidligere treff over 30 m fra en holdeplass uten linjen og uten VM-støtte kan da hoppes over i retningshistorikken. Selve GPS-punktet beholdes. Et nærmere besøk eller en rapportert plattform blokkerer slik hopping.

På 18 utviklingsøkter ble ni av elleve avvik rettet. Bakkegata manglet tidligere punkt. Ved Martin Linges veg var eneste tidligere treff Vestre Rosten 66 m unna. På 24 separate økter 3., 4., 7. og 8. desember 2026 ble 19 valg endret, ti til samsvar og ni uten entydig kontroll. Ingen tidligere samsvar ble brutt. Tre avvik gjenstod og 2815 VM-sammenlignbare punkter manglet plattform. Dette gjelder kun linje 1 og 11 ved 240 sekunder.
