# Wijzigingen

Alle noemenswaardige wijzigingen in Dialoop staan hier, de nieuwste bovenaan. Versienummers volgen
[semantic versioning](https://semver.org/lang/nl/). Een versie uitbrengen: zet het nummer in
`server/package.json` en `player/signage_player/__init__.py`, vul dit bestand aan en push een git-tag
(`git tag v0.5.0 && git push --tags`, zonder punt na de v), of maak een release op GitHub. GitHub Actions
maakt dan de server-image `:0.5.0` en `:0.5`, en zet bij een release de Android-APK erbij.

## [Nog niet uitgebracht]

### Nieuw

- **Smart Clock ombouwen met één commando**: op een Linux-pc doet `/install/smart-clock` het hele ombouwen en zet het
  daarna Dialoop op de klok, zonder zelf op het juiste moment te hoeven stoppen.
- **Presentatie dupliceren**: maakt een losse kopie met alle dia's, video's en instellingen, bijvoorbeeld voor een klein
  scherm naast de tv.
- **Wifi wijzigen in de Android-app**: bij de instellingen op het apparaat zelf, ook zonder internet. Lukt het niet,
  dan gaat het apparaat terug naar het vorige netwerk. Een netwerk voor een andere plek kun je alvast bewaren.
- **Klein scherm**: kies bij een presentatie *Klein scherm van 4 tot 5 inch*, bijvoorbeeld voor een Lenovo Smart
  Clock. De server maakt dan grotere letters en kleine clips (800×450). De klok op het scherm wordt ook groter; de
  Android-app moet daarvoor bijgewerkt zijn, een Raspberry Pi werkt zichzelf bij.
- **Speler voor een Lenovo Smart Clock met Alpine Linux** (eerste versie, CD-24501F): tekent zonder mpv rechtstreeks
  op het scherm. Installeren met `wget -qO- https://<server>/install/klok | sh`, zie `docs/smart-clock-linux.md`.
  Nog niet op een echte klok getest.
- **Scherm in vakken**: een dia met een video of foto in het grote vak, de agenda, het weer, nieuws of eigen tekst
  ernaast, en een lichtkrant onderin. Werkt op elke speler, ook op een Pi Zero en zonder internet; spelers hoeven
  niet bijgewerkt te worden.
- **Afspeelrapport**: bij Spelers zie je hoe vaak elke dia is getoond en hoe lang hij in beeld was, per periode,
  scherm of groep. Van elke dia maak je een pdf, bijvoorbeeld voor een sponsor, en alles is te downloaden voor
  Excel. De spelers tellen zelf, ook zonder internet, vanaf het moment dat ze zijn bijgewerkt. De Android-app moet
  je hiervoor bijwerken; een Raspberry Pi werkt zichzelf bij.
- **Instagram op het scherm**: een dia met de nieuwste berichten van je eigen zakelijke of creator-account, één voor
  één met tekst of als foto's naast elkaar, eventueel alleen met een bepaalde hashtag. Koppelen doet een beheerder bij
  Instellingen > Koppelingen. Voor de knop *Instagram koppelen* vult de platformbeheerder een Meta-app in.
- **Canva op het scherm**: plak de insluitlink van een ontwerp in een Canva-dia. Wijzigingen in Canva komen vanzelf
  op het scherm. Een speler zonder browser toont een momentopname.
- **Dagplanning per scherm of groep**: bij Spelers plan je op vaste dagen en tijden een andere presentatie in,
  bijvoorbeeld van 11:00 tot 16:00 de lunchkaart en vanaf 17:00 de dinerkaart. Een weekoverzicht laat zien wat
  er wanneer draait. De speler downloadt alles vooraf en wisselt ook zonder internet. Dat geldt nu ook voor de
  datums, dagen en tijden van losse dia's en voor het einde van een spoedmelding. De Android-app moet hiervoor
  bijgewerkt zijn; een Raspberry Pi werkt zichzelf bij.
- **Aftellen**: een dia die de dagen (of nachtjes) telt tot een datum, bijvoorbeeld *Nog 5 dagen tot
  diplomazwemmen*. Het aantal klopt elke dag vanzelf en na de datum verdwijnt de dia.
- **QR-code**: een dia met een grote QR-code die Dialoop zelf maakt van je link, met tekst ernaast.
- **Pdf als dia**: upload een pdf bij Media en zet hem op het scherm. Meerdere pagina's komen na elkaar, en je kiest
  zelf welke. Draai je de server zonder Docker, installeer dan `poppler-utils`.
- **Eén dia in meerdere presentaties**: gebruik een dia als *Gesloten met kerst* in alle presentaties van je
  organisatie. Je past hem één keer aan en hij verandert overal mee; aan of uit en de volgorde kies je per
  presentatie. Met **Loskoppelen** maak je er weer een eigen kopie van. Bestaande dia's veranderen niet.
- **Rem op wachtwoorden raden**: na 10 mislukte pogingen op een account moet die bezoeker 15 minuten wachten.
  Er is ook een grens per IP-adres (50 per 15 minuten) en per account vanaf alle adressen samen (50 per uur).
  Een nieuw wachtwoord kiezen via *Wachtwoord vergeten?* heft het wachten op dat account op.
- **Schermen groeperen**: maak bij Spelers groepen, bijvoorbeeld per locatie. De schermen staan dan per groep
  bij elkaar, met hoeveel er online zijn, en je zet in één keer een presentatie op de hele groep of alle tv's
  aan of uit. De mail bij storing en `GET /api/v1/players` noemen de groep.
- **Wachtwoord vergeten**: onder het inlogscherm vraag je een mail aan met een link om zelf een nieuw
  wachtwoord te kiezen. De link werkt één keer en is 60 minuten geldig; daarna ben je op alle apparaten
  uitgelogd. Hiervoor zijn een mailserver (Platformbeheer > Instellingen) en `PUBLIC_URL` nodig;
  `docker-compose.yml` vult `PUBLIC_URL` nu zelf in vanuit `DOMAIN`.
- **Android-app bijwerken met een knop**: bij de instellingen van de app zie je of er een nieuwe versie op de
  server staat. Met **Bijwerken** downloadt en installeert de app hem zelf. De versie met deze knop installeer je
  nog één keer met de hand via `/apk`.
- **Pincode op de Android-speler**: het instellingenscherm van de app vraagt een pincode van vier cijfers. Je
  vindt hem bij Spelers onder *Pincode van de instellingen* en kunt daar een nieuwe maken. Hiervoor moet zowel
  de server als de app bijgewerkt zijn.

### Opgelost

- **Presentatie verwijderen** eindigde soms op een lege pagina met "Niet gevonden", als de dia's nog werden gemaakt.
  Je komt nu altijd terug bij Presentaties. Ook Dupliceren vraagt nu eerst om een bevestiging en gaat daarna terug
  naar Presentaties.
- Zolang de dia's werden gemaakt, ververste de pagina van een presentatie elke 5 seconden en was een nieuwe naam die je
  typte weer weg. Nu wacht het verversen op je. Bovenaan staat een knop **Naam en instellingen**.
- Aan de responstijd van het inlogscherm was te merken of er een account bij een e-mailadres hoorde.
- Een bezoeker kon een verzonnen IP-adres meesturen (`X-Forwarded-For`). De server gelooft dat nu alleen nog van
  de eigen proxy.
- Het tijdelijke wachtwoord van een nieuwe gebruiker stond in hoofdletters op het scherm, terwijl er ook kleine
  letters in zitten. Wie het overtypte, kon niet inloggen. Je ziet het nu precies zoals het is.

## [0.5.0] - 2026-12-23

**Getest op echte hardware:** de speler draait op een Raspberry Pi 3B, ook met wisselen van wifi, en de
Android-speler op een Lenovo ThinkSmart met LineageOS. Andere apparaten zijn nog niet bevestigd.

### Nieuw

- **Vrij indelen**: een nieuwe soort dia waarop je zelf titel, tekst, lijst, afbeeldingen, video, logo en
  gekleurde vlakken sleept en vergroot, met hulplijnen, ongedaan maken en het echte beeld van de tv zodra je
  loslaat. Bij bestaande dia's (Informatie, Lijst, Foto, Mededeling en Kader) maakt de knop *Zelf indelen* een
  kopie met alles al op zijn plek. Aan de spelers verandert niets. (#51)
- **PowerPoint importeren** (Presentaties > PowerPoint importeren): van een `.pptx` maak je een nieuwe
  presentatie waarin teksten, foto's, vlakken, tabellen en één video per dia losse onderdelen zijn die je
  gewoon aanpast. Kleuren en plekken blijven zoals in de PowerPoint, lettertypen komen uit de huisstijl.
  Verborgen dia's staan uit. Animaties en grafieken gaan niet mee; na het importeren staat erbij op welke
  dia's iets ontbreekt. (#53)
- **Delen voor review**: bij een presentatie maak je een deellink (`/bekijk/<code>`) waarmee iemand de
  presentatie in de browser bekijkt zoals op de tv, zonder in te loggen en zonder speler. Kies hoe lang de
  link geldig is (1, 7 of 30 dagen of tot je hem intrekt) en of de kijker ook dia's ziet die uit staan.
  De kijker kan per dia een opmerking achterlaten; die staan bij de presentatie onder *Opmerkingen van
  kijkers*, met een teller bij de dia en een knop *Afgehandeld*. Links zijn in te trekken. (#41)
- **Overgang tussen dia's** per presentatie, bij *Instellingen*: *Via zwart* (zoals tot nu toe: elke dia
  komt op uit zwart en zakt weer weg) of *Direct* (geen zwart tussen de dia's). Bestaande presentaties blijven via zwart.
  Gaat mee in export, import en backup. (#48)
- **Sticker met QR-code en storing melden**: bij een speler maak je met **Sticker maken** een label voor een
  labelprinter (zoals de DYMO MobileLabeler, vanaf 12 mm tape) met het wachtwoord van de speler en een
  QR-code. Die opent `/storing/<code>`, waar iedereen zonder inloggen een storing meldt of iets vraagt over
  dat scherm. Meldingen staan bij **Spelers** en bij **Platformbeheer > Storingen**, en gaan per mail naar
  de organisatie en naar het contactadres van het platform. (#49)
- **Wachtwoord van de speler in de beheeromgeving**: de speler geeft het wachtwoord van zijn hotspot en
  instelpagina door aan het platform. Een beheerder ziet het bij **Spelers**, ook als de speler offline is,
  en het staat vanzelf op de sticker. De speler doet dit zodra hij zichzelf heeft bijgewerkt. Het wachtwoord
  staat leesbaar in de database en dus ook in backups; stel daar een backupwachtwoord in. (#50)
- **Wifi wijzigen op de instelpagina van de Pi**: kies een netwerk uit de lijst of typ de naam van een verborgen
  netwerk. Lukt verbinden niet, of is de server via het nieuwe netwerk niet bereikbaar, dan gaat de speler
  terug naar het oude netwerk en staat op de instelpagina waarom. Een netwerk is ook alvast te bewaren voor
  later, en bewaarde netwerken zijn te vergeten. **Let op:** voer op bestaande spelers het installatiecommando
  één keer opnieuw uit; dit onderdeel komt niet mee met de automatische update. (#47)
- **Backup via SFTP**: bij Platformbeheer > Backups kun je nu ook een server of NAS met SFTP kiezen
  (wachtwoord of privésleutel). De vingerafdruk van de server wordt bij de eerste verbinding onthouden. (#52)
- **WebDAV en Stack**: het adres uit de browser (zoals `https://naam.stackstorage.com/files/Backups`) wordt
  vanzelf het WebDAV-adres, ontbrekende mappen worden aangemaakt, omleidingen worden gevolgd en *HTTP 405*
  krijgt een uitleg. (#52)
- De platformbeheerder kan een **organisatie verwijderen** (Platformbeheer > Organisaties > Verwijderen), na
  het intypen van de naam. Vooraf komt er automatisch een backup van de organisatie, die onderaan
  Platformbeheer te downloaden is. Presentaties, dia's, media (ook de bestanden), spelers, menukaart en
  deellinks gaan mee; gebruikers die nergens anders bij hoorden ook. Facturen blijven bewaard. (#45)
- De Android-speler is te downloaden vanaf je eigen Dialoop-server: open `https://<jouw-server>/apk` in de
  browser van het apparaat of in de app *Downloader*. De server-image bevat steeds de APK van dezelfde versie. (#38)
- **Beeld draaien op Android**: bij **Spelers** kies je per Android-speler *Automatisch (standsensor)*,
  *Liggend* of *Liggend op z'n kop*. Standaard volgt het beeld de standsensor en is het altijd liggend. (#40)
- Elke dia heeft in de lijst van de presentatie een knop **Verwijderen**, met een bevestiging ervoor.
  Voorheen kon dat alleen onder in de dia-editor. Bij het verwijderen gaan ook het filmpje voor de tv (als
  geen andere dia het gebruikt) en het voorbeeld weg; open opmerkingen van kijkers over die dia worden
  afgehandeld. (#43)
- **Voorbeeld afspelen** heeft nu knoppen voor vorige dia, pauze en volgende dia (ook met de pijltjestoetsen
  en de spatiebalk), en video's spelen nu ook in Safari op iPhone en iPad. (#41)
- **Uitleg voor de Lenovo Smart Clock** (eerste versie) als speler, in `docs/smart-clock.md`. Nog niet op een
  echte klok getest. (#46)

### Opgelost

- De Pi-installatie (`install.sh`) stopte bij een eerste installatie zonder melding na *Gebruiker en mappen*,
  waardoor er geen wachtwoord verscheen en de speler niet werd ingesteld. Het script maakt het wachtwoord nu
  zonder die fout, en meldt voortaan op welke regel het stopt als er toch iets misgaat. (#44)
- Een lang bijschrift op een fotodia liep rechts buiten beeld; het breekt nu af binnen de marges. (#42)
- Het instellingenscherm van de Android-speler was op sommige apparaten (Lenovo ThinkSmart met LineageOS)
  onleesbaar door verschoven tekst en zwarte vlakken. (#39)

### Bijwerken vanaf 0.4.0

- Maak eerst een backup bij Platformbeheer > Backups.
- Haal de nieuwe image op met `docker compose pull` en start opnieuw met `docker compose up -d`. De
  databasemigraties `016_player_rotation.sql` tot en met `020_player_setup_password.sql` draaien vanzelf bij
  het starten. Aan `docker-compose.yml` en `.env` hoeft niets te veranderen.
- De Raspberry Pi-spelers werken zichzelf bij. **Voor wifi wijzigen op de instelpagina** voer je op elke
  bestaande Pi het installatiecommando één keer opnieuw uit; instellingen en koppeling blijven bewaard.
- Installeer op Android-spelers de nieuwe APK over de oude heen, via `https://<jouw-server>/apk` of vanaf de
  release op GitHub. Dat is nodig voor *Beeld draaien* en het herstelde instellingenscherm.
- De wachtwoorden van de spelers komen leesbaar in de database en dus ook in de volledige backups te staan.
  Stel bij Platformbeheer > Backups een backupwachtwoord in als je dat nog niet had.

## [0.4.0] - 2026-12-20

**Let op:** de Raspberry Pi-speler en de Android-speler zijn nog steeds niet op echte hardware getest.

### Nieuw

- **Menukaart voor horeca**: één prijslijst per organisatie (categorieën, producten, omschrijving, label,
  één tot drie prijzen per product zoals klein/groot) bij **Menukaart** in het menu bovenin, voor
  beheerders en redacteuren. Per product een knop *Uitverkocht* en *Verborgen*, en *Alles weer leverbaar*.
  Nieuwe dia **Menukaart** die de gekozen categorieën in de huisstijl toont, liggend en staand, en zelf het
  aantal kolommen en de lettergrootte kiest. Wijzigt de menukaart, dan worden alle menudia's binnen een
  minuut bijgewerkt. Menu's per tijdstip met de bestaande planning per dia. API: `GET /api/v1/menu` en
  `POST /api/v1/menu/items/<id>` (uitverkocht, verborgen, prijs) voor kassasystemen. (#30)
- **Startsjablonen per branche**: bij aanmelden en in Platformbeheer kies je een branche (algemeen,
  zwemschool, friettent of cafetaria, restaurant, school, sportschool of wachtkamer huisarts). De nieuwe
  organisatie krijgt een complete presentatie met voorbeelddia's, een passende huisstijl (kleuren,
  lettertypen, opmaak) en bij horeca, school en sportschool een gevulde menukaart. De naam van de
  organisatie staat al in de teksten; de restaurantkaarten zijn op tijd gepland. Een bestaande organisatie
  kan een branche als extra presentatie toevoegen bij **Presentaties**. (#31)
- **Automatische backups** bij Platformbeheer > Backups: elke dag of week een volledige backup (hele
  database plus alle foto's, video's en lettertypen) naar S3-compatibele opslag (Backblaze B2, Wasabi,
  Hetzner, Amazon S3, ...), WebDAV (Nextcloud, Stack, NAS) of een gekoppelde map. Optioneel versleuteld met
  een wachtwoord (te ontsleutelen met `openssl`), oude backups worden opgeruimd, verbinding testen, mail
  als een automatische backup mislukt, *Nu een backup maken* en *Backup downloaden*. (#32)
- **Volledige backup terugzetten** vanuit dezelfde pagina: kies een backup op de opslag of upload een
  bestand, bevestig met TERUGZETTEN en het wachtwoord. De server maakt eerst een backup van de huidige
  stand, zet de database in één transactie terug, daarna de media, en maakt alle dia's opnieuw.
  Terugzetten op een nieuwe server staat in de handleiding. (#32)
- **Backup van een organisatie** bij Instellingen > Backup: de beheerder downloadt alle presentaties,
  dia's, huisstijl, menukaart en media (ook video's) als één bestand, en zet dat terug als nieuwe
  presentaties, eventueel met huisstijl en menukaart. (#32)
- **Klok instelbaar per presentatie**: onderaan de presentatie bij *Klok* zet je de klok aan op alle dia's
  en kies je de plek: een vaste hoek, of midden in de balk onderin. In een hoek onderin staat de klok op een
  dia met balk net boven de balk. Per dia kun je de klok uitzetten (*Klok tonen op deze dia*), en per
  speler kan hij helemaal uit. Bestaande instellingen van de spelers worden overgenomen. Werkt op de Pi
  (bijgewerkt via de automatische update), in *Voorbeeld afspelen* en in de nieuwe Android-app; een oudere
  Android-app toont de klok gewoon op elke dia. (#35)
- **Promofilmpje op de homepage**: de tv bovenaan speelt nu een filmpje van 27 seconden (dia typen, tv
  koppelen, spoedmelding op alle schermen) in plaats van de wisselende plaatjes. Zonder geluid; met
  *minder beweging* aan in het systeem start het niet vanzelf. (#34)

### Gewijzigd

- **Nieuwe organisatie zonder branchekeuze** krijgt de vier algemene voorbeelddia's in plaats van de vier
  zwemschooldia's van eerst. (#31)
- **Menu onder je naam op een telefoon**: de knop met je naam staat rechts in de bovenste rij en het menu
  valt niet meer buiten het scherm; op een smal scherm toont de knop alleen je initialen. (#36)
- **Handleiding bijgewerkt** met hoofdstukken over de menukaart, startsjablonen per branche, backups
  (ook terugzetten op een nieuwe server) en de klok. (#30, #31, #32, #35)

### Bijwerken vanaf 0.3.0

- Nieuwe databasemigraties `013_menu.sql`, `014_backups.sql` en `015_clock_settings.sql`; die draaien vanzelf
  bij het starten van de server. Migratie 015 zet de klok van elke presentatie zoals die bij de spelers
  stond.
- De server-image bevat nu `pg_dump` (PostgreSQL 16) voor de backups. Haal de nieuwe image op met
  `docker compose pull`. Draai je de database niet met `postgres:16` uit het voorbeeld-compose-bestand,
  controleer dan dat het ook PostgreSQL 16 is.
- Wil je backups naar een map op de server (of een NAS), koppel die map dan in `docker-compose.yml` bij
  `server` en `worker` (bijvoorbeeld `- /mnt/nas/dialoop:/backups`). Voor S3 of WebDAV hoeft er niets te veranderen.
- De Raspberry Pi-spelers werken zichzelf bij. Voor de klok per dia op Android installeer je de nieuwe APK
  van deze release; een oudere app blijft werken en toont de klok op elke dia.

## [0.3.0] - 2026-12-19

**Let op:** de Raspberry Pi-speler en de Android-speler zijn nog steeds niet op echte hardware getest.

### Nieuw

- **Facturatie** in platformbeheer: per organisatie per maand hoeveel schermen er in gebruik waren, een
  standaardprijs per scherm en per organisatie een eigen prijsafspraak (prijs per scherm en/of vast bedrag
  per maand). Facturen met doorlopend nummer en btw, als PDF, per mail met bijlage, betaald markeren,
  openstaande facturen en CSV-export. Facturen kunnen op de 1e van de maand vanzelf worden gemaakt en
  verstuurd. De beheerder van een organisatie ziet de eigen facturen bij Account > Facturen. (#25)

### Gewijzigd

- **Kleiner menu bovenin, per rol**: een redacteur ziet Presentaties en Media, een beheerder ook Spelers en
  Instellingen. Huisstijl, Gebruikers en Koppelingen zijn tabbladen onder Instellingen. Account,
  Handleiding, Uitloggen en (voor de platformbeheerder) Platformbeheer staan in een menu onder je naam
  rechtsboven. Platformbeheer heeft de tabbladen Organisaties, Facturatie en Instellingen. (#27)
- **Organisatie aanmaken met een bestaand e-mailadres**: in platformbeheer krijgt een bestaand account de
  nieuwe organisatie erbij als beheerder, in plaats van een foutmelding. (#27)
- **Voorbeeldbestanden**: `.env.example` en het Plesk-compose-bestand vragen niet meer om `CONTACT_EMAIL`,
  `SMTP_URL` en `MAIL_FROM`; die vul je in bij Platformbeheer > Instellingen. De variabelen blijven
  werken als terugval. (#26)
- **Handleiding bijgewerkt**: nieuw hoofdstuk over de Android-speler (installeren, koppelen, automatisch
  starten) en schermafbeeldingen met het nieuwe menu. (#28)

### Bijwerken vanaf 0.2.5

- Migratie `012_billing.sql` draait vanzelf. Schermgebruik wordt bijgehouden vanaf deze versie; van
  eerdere maanden is alleen de laatste dag dat elk scherm online was bekend.
- Spelers en de Android-app hoeven niets te doen; de server werkt bij zoals altijd.

## [0.2.5] - 2026-12-19

**Let op:** de Raspberry Pi-speler (live webpagina's, watchdogs, opnieuw opstarten) en de Android-speler
zijn nog niet op echte hardware getest, alleen in een testomgeving en een emulator. Probeer ze eerst op
één scherm.

### Nieuw

- **Android-speler**: een app voor Android-tablets, smart displays en Android TV / Google TV (tegel in het
  tv-menu), met dezelfde speler-API als de Pi. Speelt de clips af, toont live webpagina's met de ingebouwde
  browser, de klok en de koppelcode, volgt het schema en voert opdrachten op afstand uit. Start vanzelf als
  startscherm, met "weergeven over andere apps" of in kioskmodus. De APK wordt gebouwd door GitHub Actions.
  Zie [docs/android-speler.md](docs/android-speler.md). (#21)
- **Lettertypen bij Huisstijl**: een lettertype voor koppen en een voor tekst, uit elf meegeleverde of
  een eigen lettertype (TTF, OTF of WOFF) dat je bij Media uploadt. Redacteuren kunnen per dia geen ander
  lettertype kiezen. (#19)
- **Staande schermen**: per presentatie liggend, of staand met de tv rechtsom of linksom gedraaid. Staande
  dia's worden 1080x1920 opgemaakt en gedraaid in een gewone 1920x1080-clip gezet; de klok draait mee. (#19)
- **Weerdia**: het weer van nu en de verwachting voor de komende uren of dagen, voor een plaats in
  Nederland (PDOK Locatieserver) met de verwachting van MET Norway. Ververst vanzelf. (#19)
- **Op afstand** bij Spelers: schermafbeelding maken, tv nu aan of uit, clips opnieuw downloaden, speler
  herstarten en apparaat opnieuw opstarten. (#19)
- **Mail bij storing**: een mail als een scherm (binnen zijn tv-schema) offline gaat, en als het weer
  online is. (#19)
- **Instellingen in platformbeheer** (Platform > Instellingen): contactgegevens (e-mail, telefoon, adres)
  en prijs voor de homepage, en de mailserver (met testmail) in de browser invullen in plaats van met
  `CONTACT_EMAIL` en `SMTP_URL` op de server. Die variabelen blijven werken als er niets is ingevuld. (#22)
- **Zelfherstel op de speler**: mpv wordt opnieuw gestart als het niet reageert of het beeld stilstaat;
  systemd-watchdog voor de speler en, op een Pi, de hardware-watchdog voor het hele apparaat. (#19)
- **Koppelingen**: API-sleutels waarmee een ander systeem een spoedmelding start (met een bestaande dia
  of een eigen tekst) en stopt, en de presentaties en schermen opvraagt. (#19)
- **Live webpagina**: een dia met een webpagina over het hele scherm, zoals een Power BI-dashboard
  ("publiceren op internet"), een rooster of een website. Spelers met een browser (Pi 4/5 of mini-pc,
  geïnstalleerd met `--web`) tonen hem live; andere spelers een momentopname die de server regelmatig
  maakt, of ze slaan de dia over. Bij de presentatie en bij Spelers zie je per scherm wat het toont. (#20)
- **Agendadia**: afspraken van vandaag of de komende dagen uit een iCal-link van Google Agenda,
  Outlook/Microsoft 365 of Apple, met herhalende afspraken. Werkt op elke speler. (#20)
- **Spelers melden wat ze kunnen** (alleen video, of ook webpagina's). (#20)

### Gewijzigd

- **Platformbeheerder in elke organisatie**: de bedrijfskiezer toont een platformbeheerder alle
  organisaties, en bij *Platform* staat per organisatie een knop *Openen*. Je werkt daar als beheerder
  zonder lid te zijn. Een platformbeheerder kan ook inloggen zonder eigen organisatie. (#23)

### Bijwerken vanaf 0.2.0

- De database wordt bij het starten automatisch bijgewerkt (migraties 009, 010 en 011). Alle dia's worden
  één keer opnieuw gemaakt.
- Nieuwe instellingen, optioneel: `SMTP_URL` en `MAIL_FROM` voor de mail bij storing, en
  `WEATHER_USER_AGENT`.
- Spelers werken zichzelf bij. *Apparaat opnieuw opstarten* en de watchdogs werken pas na het opnieuw
  uitvoeren van `install.sh` op de speler; de rest werkt meteen. Live webpagina's alleen op een speler
  die met `--web` is geïnstalleerd.
- De Android-speler is nieuw: installeer de APK uit de release op het apparaat en koppel hem met de code
  op het scherm, zoals een Pi. De APK is nog ondertekend met de testsleutel; stap je later over op een
  eigen sleutel, dan moet de app één keer opnieuw worden geïnstalleerd.
- Het server-image bevat nu Chromium voor de momentopnamen (ongeveer 300 MB groter). Zonder Chromium
  (`CHROMIUM_PATH`) krijgen webpagina-dia's een plaatshouder en slaan spelers zonder browser ze over.

## [0.2.0] - 2026-12-18

### Nieuw

- **Homepage** op de hoofdpagina voor bezoekers die niet zijn ingelogd: wat Dialoop is, hoe het werkt,
  de functies, wat je nodig hebt, prijs en veelgestelde vragen. Ingelogd ga je meteen naar je
  presentaties. (#16)
- **Handleiding** op `/handleiding`, ook zonder inloggen te lezen, met schermafbeeldingen. In het menu
  van de beheeromgeving staat een link. De bron is [docs/handleiding](docs/handleiding/README.md). (#16)
- **Nieuwsdia**: het sjabloon *Nieuws (RSS-feed)* toont de laatste berichten uit een zelf in te vullen
  RSS- of Atom-feed, als koppen onder elkaar of het eerste bericht groot met foto. De dia ververst
  vanzelf; alleen bij echt nieuws komt er een nieuwe versie op de tv. Lukt ophalen niet, dan blijft de
  vorige versie staan. (#17)
- **Redacteur bij meerdere organisaties**: één account kan bij meer dan één organisatie horen, met een
  bedrijfskiezer bovenin. Bij *Platform* voeg je iemand als redacteur of beheerder toe aan een
  organisatie. (#15)
- **Live voorbeeld**: de dia-editor en *Huisstijl* tonen het voorbeeld meteen terwijl je typt of iets
  kiest, nog vóór je opslaat. (#14)

### Gewijzigd

- **Klok in de balk**: de klok op de tv staat standaard midden in de blauwe balk onderin de dia's
  (ook voor bestaande spelers). Bij dia's zonder balk komt hij rechtsonder. Een hoek kiezen kan nog
  steeds. (#18)

### Bijwerken vanaf 0.1.x

- De database wordt bij het starten automatisch bijgewerkt (migraties 006 tot en met 008).
- **Let op:** op `/` staat nu de publieke homepage. Gebruik je de server alleen zelf, zet dan
  `HOMEPAGE=false`; dan gaat `/` zoals voorheen naar het inlogscherm.
- Nieuwe instellingen, allemaal optioneel:
  - `HOMEPAGE` (standaard `true`): de homepage aan of uit.
  - `CONTACT_EMAIL`: e-mailadres voor de knoppen *Vraag een demo aan* en *Contact* op de homepage.
  - `FEED_ALLOW_PRIVATE` (standaard `false`): nieuwsfeeds op interne adressen toestaan, voor een server
    in een lokaal netwerk.
- De spelers werken zichzelf bij; je hoeft op de Pi niets te doen.

## [0.1.5] - 2026-12-18

### Nieuw

- **Dialoop-huisstijl**: naam, logo (de D als lus), favicon en kleuren in de beheeromgeving en op de
  instelpagina van de speler. (#12)
- **Meldingen op de tv met het Dialoop-logo**, met de koppelcode groot in beeld. (#13)
- **Opmaak van dia's bij Huisstijl**: stel de achtergrond, kaders en balken één keer in voor alle dia's;
  per dia kun je afwijken. (#11)

## [0.1.1] - 2026-12-18

### Nieuw

- **Dia's meer aanpasbaar**: eigen achtergrond (kleur, kleurverloop of foto), tekstkleur, een vlak achter
  de tekst, rand, hoeken en schaduw van kaders. Nieuw sjabloon *Kader met foto of video*. Video vult
  standaard het scherm in plaats van zwarte balken. (#10)
- **Plesk**: compose-bestand, uitleg en de instelling `PUBLIC_URL`. (#8)

### Opgelost

- De server kan weer schrijven in de datamap van een nieuw Docker-volume. (#9)

## [0.1.0] - 2026-12-17

Eerste versie.

- Beheerserver met dia's uit sjablonen, vooraf gerenderd naar video, en een speler voor de Raspberry Pi
  met mpv. Koppelen met een code op de tv. (#1)
- Voorbeeld afspelen in de browser, gebruikers met rollen (beheerder en redacteur), exporteren en
  importeren. (#2)
- Planning per dia (datums, weekdagen, tijden) en video als dia. (#3)
- Instelpagina op de speler, hotspot zonder wifi en spelerstatus in de beheeromgeving. (#4)
- Spoedmelding, dia dupliceren en platformbeheer voor meerdere organisaties. (#5)
- Server-image in GitHub Container Registry; spelers installeren en bijwerken vanaf de eigen server. (#6)
- Speler op meer hardware: Raspberry Pi 3, 4 en 5, Armbian en mini-pc's. (#7)

[0.5.0]: https://github.com/Bonzo261/signage/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/Bonzo261/signage/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/Bonzo261/signage/compare/v0.2.5...v0.3.0
[0.2.5]: https://github.com/Bonzo261/signage/compare/v0.2.0...v0.2.5
[0.2.0]: https://github.com/Bonzo261/signage/compare/v0.1.5...v0.2.0
[0.1.5]: https://github.com/Bonzo261/signage/compare/v0.1.1...v0.1.5
[0.1.1]: https://github.com/Bonzo261/signage/compare/V0.1.0...v0.1.1
[0.1.0]: https://github.com/Bonzo261/signage/releases/tag/V0.1.0
