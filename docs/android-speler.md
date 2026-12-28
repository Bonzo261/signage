# Android-speler

De Dialoop-app maakt van een Android-apparaat een speler: een tablet, een smart display, een Android
TV- of Google TV-stick (zoals een Chromecast met Google TV) of een tv waar Android TV al in zit (zoals
Philips en Sony). Hij doet hetzelfde als de Pi-speler en praat met dezelfde [speler-API](speler-api.md).

**Wat de app doet**

- De koppelcode groot op het scherm tonen; de beheerder voert hem in bij **Spelers**.
- Elke 30 seconden het manifest ophalen, nieuwe clips downloaden en de SHA-256 controleren.
- De clips in een lus afspelen. Een nieuwe afspeellijst gaat in na de huidige clip, een spoedmelding meteen.
- Zonder internet doorspelen met de laatste afspeellijst.
- **Live webpagina's** tonen in de ingebouwde browser (WebView). De app meldt zich als `video,web`. Webpagina's
  zijn alleen live bij een liggend scherm, net als op de Pi; staand krijgt de app de momentopname.
- De klok, ook in de blauwe balk onderin, en bij een staand scherm gedraaid.
- Het schema: buiten de tijden wordt het beeld zwart en mag het scherm uit. Het apparaat gaat dan na zijn
  eigen slaaptijd (Android-instellingen) in standby; een Android TV zet daarbij via HDMI-CEC meestal ook de
  tv uit. Binnen de tijden maakt de app het scherm weer wakker.
- De status melden en opdrachten op afstand uitvoeren: schermafbeelding, tv aan of uit, clips opnieuw
  downloaden en de speler herstarten. Het apparaat herstarten kan alleen in kioskmodus.

Er is geen geluid, net als op de Pi. De app werkt op Android 8 of nieuwer en draait altijd liggend: hang je
een tablet of tv staand op, kies dan bij de presentatie *staand* (rechtsom of linksom), net als bij een Pi.

## Installeren

**Vanaf je eigen server** (het makkelijkst): de APK zit in de server-image en staat op

```
https://<jouw-server>/apk
```

bijvoorbeeld `https://dialoop.nl/apk`. Typ dat adres op het apparaat zelf:

- **Tablet of smart display** (zoals een Lenovo ThinkSmart of Smart Display met LineageOS): open de browser,
  typ het adres en open het gedownloade bestand. Sta *onbekende apps installeren* toe voor de browser als
  Android daarom vraagt.
- **Lenovo Smart Clock, eerste versie**: die moet je eerst ombouwen, zie [smart-clock.md](smart-clock.md).
- **Android TV of Google TV**: installeer uit de Play Store de app *Downloader* (van AFTVnews), typ het adres
  daarin en kies **Installeren**. Sta *onbekende apps* toe voor Downloader bij *Instellingen → Apparaatvoorkeuren
  → Beveiliging en beperkingen* (de naam verschilt per tv).

Er hoeft niemand in te loggen; de APK is geen geheim, alleen je server en koppelcode geven toegang. Het adres
`/install/android.apk` werkt ook, en `/apk/versie` laat zien welke versie er op de server staat.

De workflow **Server-image** bouwt eerst de APK en zet die in de image, dus de server biedt altijd de app van
dezelfde commit aan: een image `:0.5.0` bevat APK 0.5.0, `:latest` een ontwikkelversie `dev.<nummer>`. Het
versienummer van de app (*versiecode*) is het aantal commits, zodat elke nieuwere APK als update over de oude
heen installeert. Bouw je de image zelf zonder APK, dan meldt `/apk` dat hij er niet is.

**Van GitHub**: bij elke release staat de APK onder *Assets* als `dialoop-speler-<versie>.apk`. Daarnaast bouwt
GitHub Actions hem bij elke wijziging in `android/` (workflow **Android-speler**); op de pagina van die run
staat hij onder *Artifacts* als `dialoop-speler-dev.<nummer>`. Pak het zip-bestand uit, dan heb je het
`.apk`-bestand. Is de repo privé, dan werkt deze download alleen als je ingelogd bent op GitHub; gebruik op het
apparaat zelf dus het adres van je server.

**Met adb** (USB-foutopsporing of netwerk-adb aan op het apparaat):

```sh
adb connect 192.168.1.50:5555          # alleen bij adb via het netwerk
adb install -r dialoop-speler-0.1.x.apk
```

**Met een USB-stick**: zet het `.apk`-bestand op de stick en open het met een bestandsbeheerder op het
apparaat.

## Eerste keer instellen

1. Open **Dialoop**: op een tablet in de app-lijst, op Android TV als tegel in het menu *Apps*.
2. Vul het serveradres in, bijvoorbeeld `https://signage.voorbeeld.nl`, en kies **Opslaan en koppelen**.
3. Het scherm toont een koppelcode. Ga in de beheeromgeving naar **Spelers → Speler koppelen**.

Het serveradres kan ook via adb, handig bij meerdere apparaten:

```sh
adb shell am start -n nl.dialoop.speler/.PlayerActivity --es server https://signage.voorbeeld.nl
```

**Instellingen openen**: druk op **MENU**, of houd **OK** ingedrukt op de afstandsbediening, of houd het
scherm 3 seconden ingedrukt. Staat er een melding (zoals de koppelcode), dan is OK of één tik genoeg. De
terugknop doet in de speler niets, zodat niemand hem per ongeluk wegdrukt.

## Wifi wijzigen

Open de instellingen en kies **Wifi wijzigen**. Dat kan ook zonder internet. Kies het netwerk en typ het wachtwoord.
Lukt verbinden niet, dan gaat het apparaat terug naar het vorige netwerk.

Gaat het apparaat naar een andere plek? Kies **Ander netwerk…**, typ de naam en het wachtwoord van de wifi daar en
kies **Alleen bewaren**. Het verbindt dan daar vanzelf.

Dit werkt op Android 8 en 9 (zoals de Lenovo Smart Clock) en in kioskmodus ook op nieuwere versies. Op andere
apparaten opent de knop de wifi-instellingen van Android. Netwerken met alleen WPA3 of met een gebruikersnaam kunnen
niet.

## Pincode op de instellingen

Is de speler gekoppeld, dan vraagt de app een pincode van vier cijfers voordat de instellingen opengaan. Je
vindt hem in de beheeromgeving bij **Spelers**, onder *Pincode van de instellingen*. Daar kun je ook een nieuwe
maken, als de speler online is.

- De pincode werkt ook zonder internet; de app onthoudt hem.
- Na vijf verkeerde pogingen moet je een minuut wachten.
- Het pincodescherm sluit na 30 seconden vanzelf, geopende instellingen na 5 minuten zonder aanraking.
- Er is geen pincode zolang de speler niet gekoppeld is, of als de server nog geen pincodes kent.
- Kom je er echt niet meer in (bijvoorbeeld omdat de server weg is), wis dan bij de Android-instellingen de
  *opslag* van Dialoop. De app begint dan opnieuw, met een nieuwe koppelcode.

De pincode beschermt alleen de instellingen van Dialoop zelf. Wie het apparaat in handen heeft, kan zonder
kioskmodus nog steeds naar de Android-instellingen of andere apps. Gebruik daarvoor [kioskmodus](#3-kioskmodus-apparaten-bij-klanten).

## Automatisch starten

Er zijn drie manieren. Bij **Instellingen → Automatisch starten** zie je wat er nu aan staat.

### 1. Als startscherm (tablets, smart displays, LineageOS)

Kies **Als startscherm gebruiken** en daarna *Dialoop* als standaard startscherm. Na elke herstart staat de
speler meteen op het scherm, en de Home-knop brengt je ook terug naar de speler. Wil je terug naar het gewone
startscherm, kies dat dan weer bij de Android-instellingen onder *Apps → Standaard-apps → Startscherm*.

Op Google TV kun je het startscherm meestal niet vervangen. Kies daar manier 2 of 3.

### 2. Weergeven over andere apps (Android TV en Google TV)

Met deze toestemming mag de app zichzelf na het aanzetten starten. Kies **Weergeven over andere apps
toestaan**. Op Google TV en veel tv's bestaat dat instelscherm niet. Geef de toestemming dan één keer met
adb vanaf een computer:

```sh
adb shell appops set nl.dialoop.speler SYSTEM_ALERT_WINDOW allow
```

Na een herstart start Dialoop dan vanzelf, en ook na een update van de app.

### 3. Kioskmodus (apparaten bij klanten)

In kioskmodus is de app *device owner*. Hij is dan vast het startscherm, niemand kan hem verlaten, het
vergrendelscherm staat uit en de beheerder kan het apparaat op afstand opnieuw opstarten. Dit kan alleen op
een apparaat zonder accounts, dus meestal direct na een fabrieksreset en vóór het inloggen met een
Google-account:

```sh
curl -fLo dialoop-speler.apk https://<jouw-server>/apk
adb install -r dialoop-speler.apk
adb shell dpm set-device-owner nl.dialoop.speler/.KioskAdmin
adb shell am start -n nl.dialoop.speler/.PlayerActivity --es server https://signage.voorbeeld.nl
```

Krijg je de melding *Not allowed to set the device owner because there are already some accounts on the
device*, verwijder dan eerst de accounts bij *Instellingen → Accounts*, of zet het apparaat terug naar de
fabrieksinstellingen.

**Kioskmodus uitzetten**: open de instellingen (MENU of OK lang indrukken), typ de pincode en kies **Kioskmodus uitzetten**.
Het apparaat is dan weer gewoon te gebruiken en de app kan worden verwijderd.

## Bijwerken

Na een update van de server staat daar vanzelf de nieuwe app. Open op het apparaat de instellingen (MENU of OK
lang indrukken, of het scherm 3 seconden aanraken) en typ de pincode. Bij **App bijwerken** zie je of er een nieuwe versie klaar
staat. Kies **Bijwerken**: de app downloadt de nieuwe versie van de server, controleert hem en installeert hem.
Koppeling, serveradres en clips blijven staan.

- **Bevestigen.** In kioskmodus vraagt Android niets, en vanaf Android 12 meestal ook niet. Anders toont Android
  zelf een bevestiging. De eerste keer kan Android vragen of Dialoop *onbekende apps* mag installeren; sta dat toe.
  Android sluit de app daarbij soms af: open hem dan weer en kies nog een keer **Bijwerken**.
- **Daarna starten.** De speler komt vanzelf terug als automatisch starten aan staat (zie hierboven). Zo niet, open
  Dialoop dan zelf.
- **Andere sleutel.** Android weigert een versie die met een andere sleutel is ondertekend. Verwijder de app dan
  en installeer hem opnieuw via `/apk`.

Versies van vóór deze knop werk je nog één keer met de hand bij: open `https://<jouw-server>/apk` op het apparaat, of
gebruik `adb install -r ...`.

### Eigen sleutel

Android installeert een update alleen als hij met dezelfde sleutel is ondertekend als de geïnstalleerde app.
Tot je een eigen sleutel instelt, gebruikt de workflow de testsleutel `android/app/dialoop-test.keystore`.
Die staat open in de repo. Iedereen met toegang tot de repo kan daarmee een "update" maken die over Dialoop
heen installeert, en in kioskmodus heeft de app veel rechten op het apparaat. Stel daarom een eigen sleutel in
voordat je apparaten bij klanten neerzet. Na het wisselen van sleutel moet de app op elk apparaat één keer
verwijderd en opnieuw geïnstalleerd worden. Doe het dus nu, terwijl er nog maar een paar testapparaten zijn.

Dit kan helemaal op GitHub, ook op een telefoon:

1. Bedenk een lang wachtwoord (minstens 12 tekens) en **bewaar het in je wachtwoordmanager**. Ben je het
   kwijt, dan kun je de app niet meer bijwerken op apparaten die hem al hebben.
2. Ga in de repo naar **Settings → Secrets and variables → Actions → New repository secret**. Naam:
   `ANDROID_SLEUTEL_WACHTWOORD`, waarde: het wachtwoord.
3. Ga naar **Actions → Android-sleutel maken → Run workflow**. De workflow maakt de sleutel, versleutelt hem met
   je wachtwoord en zet hem als `android/app/release.keystore.enc` in de repo. Zonder het wachtwoord is dat
   bestand onbruikbaar. Een bestaande sleutel wordt nooit vervangen.
4. Daarna bouwt de workflow **Android-speler** vanzelf een APK met de eigen sleutel. Verwijder de testversie
   van je apparaten en installeer die nieuwe APK.

## Verschillen met de Pi-speler

| | Pi | Android |
| --- | --- | --- |
| Tv aan en uit | HDMI-CEC | Beeld zwart; na de slaaptijd van het apparaat gaat het scherm uit (Android TV: tv uit via CEC) |
| Webpagina's | Alleen met `install.sh --web` (Pi 4/5, mini-pc) | Altijd, met de ingebouwde WebView |
| Wifi instellen | Hotspot met instelpagina | Knop **Wifi wijzigen** in de instellingen van de app |
| Instellingen | Instelpagina op poort 8080 | Op het apparaat zelf (MENU of OK lang indrukken), met pincode |
| Updates | Vanzelf via de server | Knop **Bijwerken** in de instellingen van de app |
| Apparaat herstarten op afstand | Ja | Alleen in kioskmodus |

Een goedkope stick kan traag worden van zware webpagina's, zoals dashboards. Video in Full HD gaat goed.

## Ontwikkelen

```sh
cd android
./gradlew testDebugUnitTest assembleRelease
```

Wil je die APK in een zelfgebouwde server-image hebben, zet hem dan als `android/dist/dialoop-speler-<versie>.apk`
neer voordat je `docker build -f server/Dockerfile .` draait.

Je hebt JDK 17 en de Android SDK nodig (Android Studio, of `ANDROID_HOME`). De code staat in
`android/app/src/main/java/nl/dialoop/speler/`. `Controller.kt` is de hoofdlus (zoals `agent.py` op de Pi),
`PlayerActivity.kt` het scherm. De workflow test de app ook in een emulator tegen een nepserver
(`android/test/`): koppelen, downloaden, afspelen, webpagina, een schermafbeelding op afstand en bijwerken.
