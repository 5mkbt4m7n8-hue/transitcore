# InTransit Trondheim V2.40

Pakk ut hele zip-filen. Bruk Python 3.10+ med kommandoen python og Node.js 24. Start-InTransit.cmd starter én lokal innsamler og åpner http://127.0.0.1:8240/ i nettleseren. Stopp med Ctrl+C i konsollvinduet. Å lukke nettleseren stopper ikke innsamlingen. Unngå samtidig kjøring av andre opptakere mot Entur. Ingen installasjon av planlagt oppgave.

Fra repoets rot kan du kjøre python tools/live240/build.py eller starte direkte med node tools/live240/server.mjs. Kjør node tools/live240/test.mjs for frakoblet test.

GPS hentes omtrent hvert 15. sekund og SIRI-VM hvert 45. sekund. Kallene går i serie og venter lenger ved feil. Ferske busser for alle linjer vises i oversikten. Avviksloggen og etterkontrollen gjelder linje 1 og 11. Katalogen er en lokal beregning fra samme GPS-utvalg, uten produksjonens særbehandling ved Tonstadkrysset. Den er ingen kvittering fra server eller tavle. Alle tre variantene sammenlignes på ferske punkter innenfor 30 sekunder. Retningsmotorene bruker inntil 240 sekunder historikk i minnet.

Ulikt valg betyr ulike tildelte LED-er mellom katalog og kandidat eller forskjell mellom V2.39 og V2.39.1. SIRI-kontroll krever samme buss, linje, driftsdato og tur. Første senere entydige plattform med faktisk ankomst og avgang rundt GPS-tiden brukes innen 240 sekunder. Ingen melding gir ingen poeng. SIRI er samme kildesystem og kan avvike fra virkeligheten.

.build/live240 inneholder private dagsfiler (UTC) med rå GPS-svar, utvalgte SIRI-felter og avvik, inkludert kjøretøy-ID. De slettes ikke automatisk. Hold dem lokale, sjekk diskplass og slett etter analyse. Tellere nullstilles ved omstart. Lag en anonym oppsummering fra én sammenhengende kjøring med node tools/live240/report.mjs etterfulgt av stiene til samples-filene i rekkefølge. Bruk ikke events-filene som inndata. Ved omstart midt i et døgn kan gjenavspilling gi annen historikk enn under kjøring.
