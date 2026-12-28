# Lenovo Smart Clock (eerste versie) als speler

Zo maak je van een Lenovo Smart Clock, **model CD-24501F**, een Dialoop-speler met de
[Android-app](android-speler.md). Het ombouwen doet het hulpprogramma `lck` uit
[TRusselo/lenovo-clock-ha-kiosk](https://github.com/TRusselo/lenovo-clock-ha-kiosk). Dat is gemaakt voor Home
Assistant; je stopt het vlak voor het einde en zet dan Dialoop op de klok.

> **Getest op een echte klok** in december 2026, vanaf een Linux-laptop: koppelen, afspelen, vanzelf opstarten na
> stroomuitval en wifi wijzigen. Windows en Mac zijn niet getest. Het ombouwen opent de bootloader en overschrijft de software: het kan de klok
> onbruikbaar maken, en Google Assistent en Cast werken daarna niet meer.

Andere modellen (Smart Clock 2, CD-24502F, en Essential, CD-24503F) kunnen niet met deze stappen.

## Wat je nodig hebt

- De klok met zijn eigen ronde voedingsstekker. Op de onderkant moet **CD-24501F** staan.
- Een **USB-kabel met aan beide kanten een gewone A-stekker**, zonder elektronica ertussen (dus geen
  "data transfer"-kabel).
- Een computer met Windows 10/11, een Mac met M1 of nieuwer, of Linux, met 20 GB vrije ruimte.
- Je wifi. Zorg dat de klok daar nu al op zit (met de Google Home-app). Lukt dat niet, dan vraagt het programma om
  de naam en het wachtwoord.
- Ongeveer anderhalf uur, vooral wachttijd. De backup duurt zo'n 35 minuten.

## Op Linux: alles met één commando

Sluit de USB-kabel aan op de klok en de computer, laat de klok aanstaan en voer dit uit, zonder `sudo`:

```sh
curl -fsSL https://dialoop.nl/install/smart-clock | bash
```

Het script vraagt een naam voor de klok, haalt `lck` op en start het ombouwen. Doe wat het programma vraagt: welke
knoppen je op de klok indrukt, wanneer de stekker eruit moet en wat het IP-adres is. Daarna zet het script Dialoop
erop, maakt Dialoop beheerder van de klok en start de app. Kiosk Satellite komt er niet op, dus je hoeft niets af te
breken. Stopt het onderweg, start dan hetzelfde commando opnieuw met dezelfde naam.

Alles komt in de map `dialoop-klok` in je persoonlijke map. Bewaar `backup/<naam>.zip` daaruit op een veilige plek.
Op de klok staat aan het eind een koppelcode; vul die in bij **Spelers → Speler koppelen**.

> Dit script is getest met een nagebootste klok, nog niet op een echte. De losse stappen hieronder wel. Lees ook
> het kopje *Let op* bij stap 1.

De stappen 1 tot en met 3 zijn voor Windows en Mac, of als je het liever zelf doet.

## 1. De klok ombouwen met lck

Volg de handleiding voor [Windows](https://github.com/TRusselo/lenovo-clock-ha-kiosk/blob/main/docs/WINDOWS.md),
[Mac](https://github.com/TRusselo/lenovo-clock-ha-kiosk/blob/main/docs/MACOS.md) of
[Linux](https://github.com/TRusselo/lenovo-clock-ha-kiosk/blob/main/docs/LINUX.md), tot en met `lck setup`. Op
Windows komt dat hierop neer:

1. Download [lck-windows-x86_64.zip](https://github.com/TRusselo/lenovo-clock-ha-kiosk/releases/latest/download/lck-windows-x86_64.zip)
   en pak het uit in `C:\lck`.
2. Installeer de USB-drivers uit [drivers.md](https://github.com/TRusselo/lenovo-clock-ha-kiosk/blob/main/docs/drivers.md).
3. Open `cmd` in die map en start `lck\lck setup`.
4. Doe wat het programma vraagt: welke knoppen je op de klok indrukt en wanneer de stekker eruit of erin moet. Het
   scherm van de klok blijft daarbij donker; dat hoort zo.

Let op:

- **Haal de USB-kabel los zodra het programma om het IP-adres van de klok vraagt.** Daarna heb je hem nog
  één keer nodig, voor de stap met Magisk; sluit hem pas weer aan als het programma erom vraagt.
  Een draaiende klok zet zelf spanning op zijn USB-poort, en die hoort niet je computer in te gaan.
- Bewaar `backup\clock.zip` op een veilige plek. Dat is de enige weg terug naar de oude software.
- Zet de klok nooit met zijn eigen fabrieksreset terug; gebruik `lck restore`.

## 2. Stoppen voordat Kiosk Satellite erop staat

Na de stap **Add an on-screen keyboard** volgt **Install Kiosk Satellite**. Zie je *Copying Kiosk Satellite to the
clock over Wi-Fi*, druk dan op **Ctrl+C**. Het kopiëren is ongeveer 100 MB, dus blijf er vanaf de toetsenbordstap bij.

Dit moet voor de stap *Give Kiosk Satellite its permissions and make it device owner*. Android staat maar één app als
kioskbeheerder toe, en dat moet Dialoop worden. Start `lck setup` daarna niet opnieuw, want dan gaat hij hiermee verder.

## 3. Dialoop op de klok zetten

Voer dit uit in dezelfde map, met het IP-adres van de klok in plaats van `192.168.1.50` en eventueel je eigen server
in plaats van `dialoop.nl`. Windows (`cmd`):

```bat
set ADB=cache\platform-tools-windows\platform-tools\adb.exe
set KLOK=192.168.1.50:5555
curl -fLo dialoop.apk https://dialoop.nl/apk
%ADB% connect %KLOK%
%ADB% -s %KLOK% shell rm -f /data/local/tmp/kiosk-satellite.apk
%ADB% -s %KLOK% install -r dialoop.apk
%ADB% -s %KLOK% shell dpm set-device-owner nl.dialoop.speler/.KioskAdmin
%ADB% -s %KLOK% shell am start -n nl.dialoop.speler/.PlayerActivity --es server https://dialoop.nl
```

Mac en Linux:

```sh
ADB=cache/platform-tools-darwin/platform-tools/adb    # Linux: platform-tools-linux
KLOK=192.168.1.50:5555
curl -fLo dialoop.apk https://dialoop.nl/apk
$ADB connect $KLOK
$ADB -s $KLOK shell rm -f /data/local/tmp/kiosk-satellite.apk
$ADB -s $KLOK install -r dialoop.apk
$ADB -s $KLOK shell dpm set-device-owner nl.dialoop.speler/.KioskAdmin
$ADB -s $KLOK shell am start -n nl.dialoop.speler/.PlayerActivity --es server https://dialoop.nl
```

Op een Mac draait `lck` met `sudo`; zet dan ook `sudo` voor elke regel met `$ADB`, anders weigert de klok de verbinding.

De klok toont nu een koppelcode. Vul die in bij **Spelers → Speler koppelen**. Haal daarna de stekker eruit en weer
erin: de speler hoort vanzelf terug te komen.

## Als het anders loopt

| Wat je ziet | Wat je doet |
| --- | --- |
| Beeld op zijn kop | Zet bij **Spelers** *Beeld draaien* op normaal of omgekeerd |
| `unauthorized` bij `adb` | Gebruik dezelfde computer en gebruiker als bij `lck setup` (op een Mac met `sudo`) |
| Kiosk Satellite staat er al op, maar is nog geen *device owner* | `%ADB% -s %KLOK% uninstall me.jxl.kiosk_satellite` (Mac en Linux: `$ADB -s $KLOK ...`), en dan verder met stap 3 |
| `Not allowed to set the device owner` | Kiosk Satellite is al kioskbeheerder: je was te laat met Ctrl+C. Zoek dit eerst uit voordat je verdergaat |
| Andere wifi | Houd het scherm 3 seconden aangeraakt en kies **Wifi wijzigen**, of `lck\lck wifi` in dezelfde map |

## Wat je kunt verwachten

- Het scherm is 4 inch, 800×480. Maak voor de klok een eigen presentatie (of een kopie, met **Dupliceren**) en kies bij **Instellingen**, **Scherm**,
  *Klein scherm van 4 tot 5 inch*: de server maakt dan grotere letters en kleine clips. Boven en onder blijft een smal
  zwart randje.
- De klok heeft een hardwaredecoder voor H.264 tot 1920×1088, dus de clips van de server passen. De
  dia's en overgangen speelden goed af.
- Live webpagina's draaien op een oude WebView (Chromium 87) met 1 GB geheugen; zware pagina's zijn waarschijnlijk traag.

## Liever met Alpine Linux?

Dat kan ook, met [een eigen speler voor Alpine](smart-clock-linux.md). Je moet daarvoor zelf een kernel en systeem
bouwen, dus de Android-app is de makkelijkste weg. Beide routes openen de klok op dezelfde manier.
