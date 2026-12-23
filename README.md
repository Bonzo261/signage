<img src="docs/brand/dialoop-logo.svg" width="72" alt="">

# Dialoop

Dialoop is een eenvoudig signage-systeem voor een tv aan de muur: een **beheerserver** waarin je dia's maakt,
en een **Raspberry Pi Zero 2 W** achter de tv die ze afspeelt. Gemaakt voor een zwemschool, en
geschikt voor meerdere organisaties op één server.

```
Beheerder (browser) ──HTTPS──▶ Server ──▶ Render-worker ──▶ MP4-clip per dia
                                  ▲
                 manifest + clips │ (de Pi haalt alles zelf op, geen open poorten nodig)
                                  │
                         Raspberry Pi + mpv ──HDMI──▶ tv
```

## Hoe het werkt

- **Dia's uit sjablonen.** De beheerder kiest een sjabloon (Informatie, Lijst of data, Foto, Mededeling,
  Kader met foto of video, Scherm in vakken, Nieuws (RSS-feed), Weer, Agenda, Aftellen, QR-code, Pdf, Instagram, Canva, Live webpagina, Video) en vult tekst, datums en foto's in. Kleuren,
  logo en lettertypen komen uit de huisstijl.
- **Lettertypen bij Huisstijl.** Kies een lettertype voor koppen en een voor tekst uit elf meegeleverde
  (Inter, Roboto, Open Sans, Lato, Montserrat, Poppins, Nunito, Oswald, Space Grotesk, Merriweather,
  Playfair Display), of upload een eigen lettertype (TTF, OTF of WOFF) bij Media. Redacteuren kunnen per
  dia geen ander lettertype kiezen.
- **Opmaak bij Huisstijl, afwijken per dia.** Bij *Huisstijl* stel je onder *Opmaak van dia's* de
  standaard voor alle dia's in, met een voorbeeld. In de editor staat elke opmaakkeuze op "Zoals bij
  Huisstijl"; kies je daar iets anders, dan wijkt alleen die dia af. Het voorbeeld naast de editor
  werkt direct bij terwijl je typt of iets kiest, nog vóór je opslaat. Onder *Achtergrond* en *Kaders en
  opmaak* kies je een eigen
  achtergrond (huisstijlkleur, eigen kleur, kleurverloop of foto, eventueel donkerder of lichter gemaakt),
  de tekstkleur, een wit of donker vlak achter de tekst, en de rand, hoeken en schaduw van kaders. De
  streep links en de balk met logo onderin kunnen uit.
- **Vrij indelen.** Een dia waarop je zelf titel, tekst, lijst, afbeeldingen, video, logo en vlakken sleept en
  vergroot. Van een gewone dia maakt *Zelf indelen* een kopie met alles al op zijn plek.
- **PowerPoint importeren.** Van een `.pptx` maak je een presentatie met bewerkbare dia's. Animaties en
  grafieken gaan niet mee.
- **Vooraf gerenderd.** De server maakt van elke dia een korte H.264-clip (1080p, 30 fps, per presentatie met fade via zwart of een directe overgang).
  De Pi Zero 2 W speelt die vloeiend af met hardware-decodering; er draait geen browser op de Pi.
- **Delen voor review.** Bij een presentatie maak je een deellink (`/bekijk/<code>`): wie hem opent, ziet de
  presentatie in de browser zoals op de tv, zonder account, en kan per dia een opmerking achterlaten. Links
  verlopen vanzelf of trek je in; opmerkingen staan bij de presentatie.
- **Aan/uit en datums.** Elke dia heeft een schakelaar en een optionele begin- en einddatum. Aan- of
  uitzetten verandert alleen de afspeellijst; er hoeft niets opnieuw gerenderd te worden.
- **Planning per dia.** Een dia kan ook alleen op bepaalde weekdagen en/of tussen bepaalde tijden
  draaien (ook over middernacht, bijvoorbeeld 22:00-06:00). De server rekent in de tijdzone uit
  `TZ_DISPLAY` (standaard Europe/Amsterdam); de speler haalt elke 30 seconden de afspeellijst op. De speler kent de
  tijden zelf, dus dia's wisselen ook zonder internet op tijd.
- **Video als dia.** Upload een MP4, MOV of WebM (maximaal 200 MB). De server zet hem om naar een
  1080p-clip zonder geluid. Is de verhouding geen 16:9, dan vult de video standaard het scherm (randen
  vallen weg); je kunt ook kiezen voor passend met een vage kopie erachter, met de hoofdkleur of met
  zwarte balken. In het sjabloon *Kader met foto of video* speelt de video binnen een kader op de dia,
  met dezelfde afgeronde hoeken, in de vorm breed, vierkant of staand. De dia duurt zo lang als
  de video (maximaal 10 minuten); stel je een langere duur in, dan wordt de video herhaald. Video's
  gaan niet mee in een export; na importeren staat zo'n dia uit tot je opnieuw een video kiest.
- **Nieuws uit een RSS-feed.** Het sjabloon *Nieuws (RSS-feed)* toont de laatste berichten uit een
  zelf in te vullen RSS- of Atom-feed (bijvoorbeeld `https://www.nu.nl/rss/Algemeen`, de NOS of de
  eigen website): koppen onder elkaar, of het eerste bericht groot met foto. De server haalt de feed op
  (niet de speler) en ververst de dia elk kwartier, half uur, uur of drie uur; alleen als er echt
  nieuws is, krijgt de tv een nieuwe clip. Lukt ophalen niet, dan blijft de vorige versie staan met een
  melding in beheer. Feeds op interne adressen (localhost, 10.x, 192.168.x enz.) worden geweigerd,
  tenzij `FEED_ALLOW_PRIVATE=true` (voor een lokale installatie met een feed op het eigen netwerk).
- **Weer.** Het sjabloon *Weer* toont het weer van nu en de verwachting voor de komende uren of dagen,
  voor een plaats in Nederland (of coördinaten). De server zoekt de plaats op bij de PDOK Locatieserver en
  haalt de verwachting bij [MET Norway](https://api.met.no/) (gratis, ook voor commercieel gebruik, met
  bronvermelding op de dia), en ververst de dia elk uur, half uur of drie uur.
- **Agenda.** Het sjabloon *Agenda* toont de afspraken van vandaag of de komende dagen uit een iCal-link
  (Google Agenda, Outlook/Microsoft 365, Apple), met herhalende afspraken en tijdzones (ical.js). De server
  leest de agenda, dus het werkt op elke speler.
- **Scherm in vakken.** Het sjabloon *Scherm in vakken* zet een video of foto naast de agenda, het weer, nieuws of
  eigen tekst, met een lichtkrant onderin (op een staand scherm onder elkaar). De server maakt er één clip van, dus
  elke speler kan het aan en het werkt zonder internet. Verandert de agenda, dan wordt de hele clip opnieuw gemaakt en
  gedownload. Staat de klok onderin, dan houdt de dia daar ruimte voor vrij.
- **Aftellen.** Het sjabloon *Aftellen* telt de dagen tot een datum. De worker maakt de clips voor vandaag en de
  komende zeven dagen vooraf (`slides.day_clips`), zodat het aantal meteen om middernacht klopt. Ontbreekt de clip
  van een dag, of is de datum voorbij, dan is de dia er niet.
- **QR-code.** Het sjabloon *QR-code* maakt zelf een code van een link of tekst (hoogstens 300 tekens).
- **Pdf.** Upload een pdf (maximaal 20 MB) bij Media en kies hem in het sjabloon *Pdf*. De server maakt met poppler
  (`pdfinfo`, `pdftoppm`) van elke pagina een beeld en zet ze na elkaar in één clip, hoogstens 30 pagina's.
- **Live webpagina.** Het sjabloon *Live webpagina* zet een webpagina over het hele scherm, zoals een
  Power BI-dashboard ("publiceren op internet") of een website. Een speler die met `--web` is
  geïnstalleerd (Pi 4/5, mini-pc) draait in [cage](https://github.com/cage-kiosk/cage) en zet Chromium over
  mpv zolang de clip van die dia speelt. Die clip is een momentopname die de server met Chromium
  (playwright-core) maakt en regelmatig ververst; spelers zonder browser tonen die, of slaan de dia over
  (keuze per dia). Spelers melden met de kop `X-Player-Capabilities` wat ze kunnen; bij de presentatie en
  bij Spelers staat per scherm wat het toont. Live alleen op liggende schermen. Ook de browser van de
  server mag niet naar het eigen netwerk, tenzij `FEED_ALLOW_PRIVATE=true`.
- **Instagram.** Het sjabloon *Instagram* toont de nieuwste berichten van een zakelijk of creator-account, via de
  *Instagram API with Instagram Login* van Meta (alleen `instagram_business_basic`). Per organisatie koppelt een
  beheerder één account bij *Koppelingen*: met een toegangscode uit het dashboard van Meta, of met een knop als bij
  *Platformbeheer > Instellingen* een Meta-app is ingevuld (vereist `PUBLIC_URL` met https). Voor accounts van
  klanten zonder rol in de app vraagt Meta App Review en Business Verification. De worker verlengt de codes.
- **Canva.** Het sjabloon *Canva* is een live webpagina met de insluitlink van een ontwerp. De Connect API van Canva
  gebruikt Dialoop niet: een publieke app moet door hun review en een privé-app vraagt Canva Enterprise.
- **Staande schermen.** Per presentatie kies je *liggend* of *staand* (tv rechtsom of linksom gedraaid).
  Staande dia's worden 1080x1920 opgemaakt en gedraaid in een gewone 1920x1080-clip gezet, zodat elke
  speler en hardwaredecoder ze aankan; de klok draait mee.
- **Koppelen met een code.** Een nieuwe Pi toont een koppelcode op de tv. De beheerder voert die in bij
  *Spelers*, geeft de speler een naam en kiest een presentatie.
- **Klok en tv aan/uit.** Per presentatie een optionele klok op alle dia's (getekend door mpv over de
  video; in een hoek of midden in de blauwe balk onderin), per dia en per speler uit te zetten, en een schema
  waarmee de Pi de tv via HDMI-CEC aan en in standby zet.
- **Afspeelrapport.** De spelers tellen hoe vaak elke dia helemaal is afgespeeld, ook zonder internet, en melden
  dat elke 5 minuten. Bij *Spelers → Afspeelrapport* staat het per periode, scherm of groep, met een pdf per dia
  (voor sponsors) en een CSV.
- **Spoedmelding.** Met één klik toont elk scherm met die presentatie alleen één dia, bijvoorbeeld
  "Bad vandaag gesloten", voor 1 uur, 3 uur, de rest van de dag of tot je hem stopt. De speler schakelt
  meteen om en na afloop meteen terug.
- **Dia dupliceren.** Maak een kopie (uitgezet) om een variant te maken.
- **Eén dia in meerdere presentaties.** Gebruik dezelfde dia in meer presentaties van je organisatie; een
  wijziging werkt overal door, aan/uit en de volgorde kies je per presentatie.
- **Platformbeheer.** Voor wie het systeem aan meerdere organisaties aanbiedt: overzicht van alle
  organisaties (gebruikers, schermen online, laatst ingelogd), nieuwe organisaties aanmaken, per
  organisatie een redacteur of beheerder toevoegen, een organisatie verwijderen (met backup vooraf) en zelf
  aanmelden open of dicht zetten.
- **Status per speler.** Bij *Spelers* zie je welke dia nu op de tv staat (met voorbeeldplaatje), of de
  tv aan staat, het adres van de speler en meldingen zoals een mislukte download.
- **Op afstand.** Per speler: schermafbeelding maken (wat er echt op de tv staat, met klok), speler
  herstarten, apparaat opnieuw opstarten, clips opnieuw downloaden, en de tv nu aan of uit (tot het
  volgende moment in het schema). De speler voert het binnen een halve minuut uit.
- **Schermen groeperen.** Zet spelers in groepen, bijvoorbeeld per locatie, en zet in één keer een
  presentatie op de hele groep of alle tv's aan of uit. De API en de storingsmail noemen de groep.
- **Dagplanning.** Per scherm of groep op vaste dagen en tijden een andere presentatie, bijvoorbeeld 's middags
  de lunchkaart en 's avonds de dinerkaart. De speler downloadt alles vooraf en wisselt ook zonder internet.
- **Mail bij storing.** Gaat een scherm offline (binnen zijn tv-schema), dan krijgt de beheerder een
  mail, en nog een als het weer online is. De mailserver stel je in bij Platformbeheer > Instellingen.
- **Storing melden.** Per speler maak je een sticker met het wachtwoord en een QR-code naar `/storing/<code>`,
  waar iedereen zonder inloggen een storing meldt. Meldingen staan bij *Spelers* en gaan per mail door.
- **Zelfherstel.** De speler start mpv opnieuw als het niet reageert of het beeld stilstaat; systemd
  herstart de hele speler als die vastloopt (watchdog), en op een Pi herstart de hardware-watchdog het
  apparaat als dat helemaal hangt.
- **API voor spoedmeldingen.** Bij *Koppelingen* maakt een beheerder een API-sleutel, waarmee een ander
  systeem (kassa, planning, ontruimingsalarm) een spoedmelding start, met een bestaande dia of een eigen
  tekst, en weer stopt. Zie de uitleg op die pagina.
- **Automatisch bijwerken.** De spelersoftware zit in de server-image. Elke speler vergelijkt zijn versie
  met die van de server, werkt zichzelf bij (met controle van de checksum) en zet de vorige versie terug
  als de nieuwe drie keer niet start.
- **Offline.** De Pi bewaart de laatste afspeellijst en clips en speelt door zonder internet.
- **Voorbeeld afspelen.** In de browser zie je een presentatie zoals hij op de tv draait, eventueel met klok.
- **Gebruikers.** Een *beheerder* beheert alles; een *redacteur* past alleen dia's en media aan. Elke
  gebruiker hoort bij één organisatie en ziet nooit de dia's, media of schermen van een andere.
- **Exporteren en importeren.** Een presentatie gaat als één JSON-bestand (met afbeeldingen en huisstijl)
  naar een andere organisatie of server.
- **Homepage en handleiding.** Op de hoofdpagina staat voor bezoekers een publieke homepage die Dialoop
  uitlegt en verkoopt (uit te zetten met `HOMEPAGE=false`). De [handleiding](docs/handleiding/README.md) voor
  gebruikers staat op `/handleiding`, met schermafbeeldingen, en is ook zonder inloggen te lezen.

- **Menukaart voor horeca.** Eén prijslijst per organisatie (categorieën, producten, tot drie prijzen,
  uitverkocht en verborgen) bij *Menukaart*, en een menudia die de gekozen categorieën in de huisstijl
  toont en binnen een minuut bijwerkt als de kaart verandert. Kassasystemen kunnen de kaart lezen en
  producten op uitverkocht zetten via `GET /api/v1/menu` en `POST /api/v1/menu/items/<id>`.
- **Backups.** De platformbeheerder laat de server elke dag of week een volledige backup (database en
  media, optioneel versleuteld) naar S3-compatibele opslag, WebDAV, SFTP of een map zetten, en kan die in de
  browser terugzetten. Een beheerder downloadt bij *Instellingen > Backup* de eigen organisatie als één
  bestand en zet die terug als nieuwe presentaties.

**Startsjablonen per branche.** Een nieuwe organisatie kiest een branche (algemeen, zwemschool, friettent of
cafetaria, restaurant, school, sportschool of wachtkamer huisarts) en begint met een presentatie met
voorbeelddia's, een passende huisstijl en waar het past een gevulde menukaart. De voorbeelddia's staan uit
tot de tekst is aangepast. Zonder keuze zijn het vier algemene dia's.

## Server

Node.js 22 + TypeScript (Fastify), PostgreSQL, ffmpeg, poppler-utils (voor pdf-dia's). Dia's worden opgemaakt met
[satori](https://github.com/vercel/satori) en [resvg](https://github.com/yisibl/resvg-js), dus zonder headless browser.

### De server-image (GitHub Container Registry)

Bij elke push naar `main` bouwt GitHub Actions ([image.yml](.github/workflows/image.yml)) de server-image en
zet hem in GitHub Container Registry als `ghcr.io/bonzo261/signage-server`. Je vindt hem in de repo onder
**Packages**. Tags:

- `latest`: de laatste versie van `main`
- `sha-<commit>`: precies één commit, handig om terug te gaan
- `1.2.0` en `1.2`: na het pushen van een git-tag `v1.2.0` (`git tag v1.2.0 && git push --tags`)

De image is openbaar (net als de repo), dus `docker compose pull` werkt zonder in te loggen. Maak je de
repo of het package ooit privé, log dan op de server in met een token met **read:packages**:
`echo <token> | docker login ghcr.io -u <github-gebruikersnaam> --password-stdin`.

### In Plesk draaien

Gebruik je Plesk met de Docker-extensie: zie [docs/plesk.md](docs/plesk.md) en
[deploy/plesk/docker-compose.yml](deploy/plesk/docker-compose.yml).

### In de cloud draaien

Op een VPS met Docker, en een domeinnaam die naar die VPS wijst:

```sh
cp .env.example .env     # vul DOMAIN, POSTGRES_PASSWORD en PLATFORM_ADMINS in
docker compose pull      # haalt de server-image op uit ghcr.io
docker compose up -d
```

Caddy vraagt automatisch een HTTPS-certificaat aan. Ga naar `https://<domein>/signup` om de eerste
organisatie aan te maken, met het e-mailadres uit `PLATFORM_ADMINS`. Bij **Platformbeheer** (in het menu onder je naam)
zet je daarna zelf aanmelden dicht en maak je nieuwe organisaties (klanten) aan.

Op de VPS heb je alleen `docker-compose.yml`, `Caddyfile` en `.env` nodig; de rest zit in de image.
Bijwerken naar de nieuwste versie: `docker compose pull && docker compose up -d`. De database wordt bij het
starten automatisch bijgewerkt. Een vaste versie kiezen kan met `SIGNAGE_VERSION=1.2.0` in `.env`.

### Lokaal ontwikkelen

```sh
cd server
npm install
createdb signage                     # PostgreSQL 16
DATABASE_URL=postgres://localhost/signage npm run dev      # http://localhost:3000
DATABASE_URL=postgres://localhost/signage npm run worker   # in een tweede terminal
```

De server voert databasemigraties zelf uit bij het opstarten. Tests (gebruiken database `signage_test`):

```sh
TEST_DATABASE_URL=postgres://localhost/signage_test npm test
npm run typecheck
```

| Variabele | Standaard | Betekenis |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://signage:signage@localhost:5432/signage` | PostgreSQL-verbinding |
| `DATA_DIR` | `./data` | Uploads, previews en clips |
| `ALLOW_SIGNUP` | `true` | Mogen nieuwe organisaties zich aanmelden via `/signup` (beginwaarde; daarna in te stellen bij Platformbeheer) |
| `PUBLIC_URL` | leeg | Openbaar adres (`https://...`) voor links, zoals in het installatiecommando van spelers. Verplicht voor de mail bij "wachtwoord vergeten". `docker-compose.yml` vult het in vanuit `DOMAIN` |
| `PLATFORM_ADMINS` | leeg | E-mailadressen die het platform beheren: alle organisaties zien, aanmaken, in elke organisatie werken als beheerder (zonder lid te zijn), aanmelden open/dicht |
| `HOMEPAGE` | `true` | Publieke homepage op `/` voor wie niet is ingelogd; `false` = meteen het inlogscherm |
| `CONTACT_EMAIL` | leeg | Alleen terugval: vul dit liever in bij Platformbeheer > Instellingen, dat gaat voor. E-mailadres voor "Vraag een demo aan" en "Contact" op de homepage; leeg = geen contactknop. |
| `SMTP_URL` | leeg | Alleen terugval: vul dit liever in bij Platformbeheer > Instellingen, dat gaat voor. Mailserver voor de melding "scherm offline", bijv. `smtps://gebruiker:wachtwoord@smtp.voorbeeld.nl:465`; leeg = geen mail. |
| `MAIL_FROM` | leeg | Alleen terugval: vul dit liever in bij Platformbeheer > Instellingen, dat gaat voor. Afzender bij `SMTP_URL`, bijv. `Dialoop <meldingen@voorbeeld.nl>` |
| `WEATHER_USER_AGENT` | `Dialoop-signage/1.0 <PUBLIC_URL>` | Hoe de server zich bij MET Norway voorstelt (zij vragen een herkenbare naam met website of e-mailadres) |
| `SECURE_COOKIES` | `false` | `true` achter HTTPS |
| `TZ_DISPLAY` | `Europe/Amsterdam` | Tijdzone voor datums, weekdagen en tijden van dia's |
| `PAIRING_CODE_TTL_MINUTES` | `15` | Geldigheid van een koppelcode |

## Speler (Raspberry Pi)

Python 3 (alleen de standaardbibliotheek), mpv, `cec-ctl` en [Comitup](https://davesteele.github.io/comitup/) voor de wifi-hotspot.

**Stap voor stap: zie [docs/pi-installatie.md](docs/pi-installatie.md).** Ook een Pi 3, 4 of 5, een
Armbian-bord of een mini-pc kan: zie [docs/hardware.md](docs/hardware.md). Een Android-tablet of Android TV
kan ook, met de app in `android/`: zie [docs/android-speler.md](docs/android-speler.md). Wil je zelf een
andere speler bouwen: zie [docs/speler-api.md](docs/speler-api.md). In het kort:

1. Zet **Raspberry Pi OS Lite (64-bit)** op een SD-kaart met Raspberry Pi Imager (hostnaam, gebruiker,
   wifi en SSH alvast instellen).
2. Log met SSH in op de Pi en haal de spelersoftware van je eigen server:
   ```sh
   curl -fsSL https://signage.voorbeeld.nl/install | sudo bash
   sudo reboot
   ```
   De server levert via `/install` een klein script en via `/install/player.tar.gz` de map `player`, dus
   de Pi heeft geen toegang tot de repo nodig. Zonder server kan het ook: kopieer de map `player` naar de
   Pi en voer `sudo ./install.sh https://signage.voorbeeld.nl` uit.
   Het script toont het wachtwoord van de speler en zet het ook in `/boot/firmware/speler-wachtwoord.txt`.
   Zet het op een sticker op de Pi: het is het wachtwoord van de hotspot én van de instelpagina.
   Na het koppelen maak je bij **Spelers → Sticker maken** een label voor de labelprinter met dit wachtwoord en een
   QR-code naar `/storing/<code>`, waar iedereen zonder inloggen een storing kan melden.
3. De tv toont een koppelcode. Ga in de beheeromgeving naar **Spelers → Speler koppelen**.

Zonder bekende wifi start de Pi de hotspot `Signage-Setup-xxxx`. Verbind met je telefoon; er opent
een pagina waar je het wifi-netwerk kiest. Een presentatie die al in de cache staat, blijft intussen spelen.

**Instelpagina.** Op poort 8080 heeft de speler een eigen instelpagina, beveiligd met het wachtwoord van
de speler: via de hotspot op `http://10.41.0.1:8080`, of op het gewone netwerk op `http://<ip-van-de-pi>:8080`
(het adres staat op de tv bij de koppelcode). Daar zie je de status, wijzig je het serveradres (de speler
test eerst of de server bereikbaar is), wijzig je de wifi (met terugval naar het oude netwerk) en kun je de speler opnieuw laten koppelen.

Het serveradres kan ook in `/etc/signage/player.json` of met `server_url=...` in `signage.txt` op de
bootpartitie (handig: SD-kaart in een laptop). Het laatst gewijzigde adres uit de instelpagina of
`signage.txt` geldt. Zet in het menu van de tv
**HDMI-CEC** aan (Anynet+, Bravia Sync, SimpLink, ...) voor het aan/uit-schema.

Tests: `cd player && python3 -m unittest discover -s tests -t .`

## Nog niet gebouwd

- Een kant-en-klaar SD-kaart-image (pi-gen/sdm) in plaats van Pi OS Lite plus het installatiecommando.
- Overvloeien van de ene dia in de andere, geluid bij video's.

## Naam en logo

Het product heet **Dialoop**: dia's die in een lus draaien. Het beeldmerk is een D getekend als pijl-lus met een
afspeelknop erin, in donkerblauw `#1b2a6b` en koraal `#ff6b4a`. Het bronbestand staat in
[docs/brand/dialoop-logo.svg](docs/brand/dialoop-logo.svg); de server maakt daaruit `/favicon.svg`, `/favicon.ico`
en `/apple-touch-icon.png` (zie `server/src/brand.ts`). Dit is de huisstijl van de software zelf. De huisstijl van een
organisatie (kleuren en logo op de dia's) stel je per organisatie in bij **Huisstijl**.
