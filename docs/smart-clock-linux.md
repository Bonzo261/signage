# Lenovo Smart Clock met Alpine Linux als speler

De Linux-variant van [Smart Clock als speler](smart-clock.md), ook alleen voor de eerste versie,
**model CD-24501F**. De klok draait dan geen Android meer maar
[kortregt/lenovo-smart-clock-linux](https://github.com/kortregt/lenovo-smart-clock-linux), een klein Alpine Linux
met een eigen kernel. Dialoop zet daar een speler op die zelf op het scherm tekent (`player/signage_player/fb.py`).

> **Nog niet op een echte klok getest.** De speler is getest op een nagebootst scherm met dezelfde afmetingen, stand
> en kleurvolgorde. Of de processor van de klok het vloeiend bijhoudt, moet de test uitwijzen.

## Android of Linux?

| | Android-app | Alpine Linux |
| --- | --- | --- |
| Voorbereiding | Kant-en-klaar programma (`lck`) | Zelf een kernel en systeem bouwen, met de opdrachtregel |
| Computer | Windows, Mac of Linux | Linux om te bouwen (een virtuele machine kan) |
| Video | Hardwaredecoder | Processor, daarom de kleine clips van een *klein scherm* |
| Live webpagina's | Ja, traag | Nee, een momentopname |
| Scherm uit volgens schema | Zwart beeld | Zwart en de verlichting uit |

Wil je vooral een werkende klok, neem dan de Android-app.

## 1. Alpine op de klok zetten

Volg de [documentatie van dat project](https://github.com/kortregt/lenovo-smart-clock-linux/tree/main/docs), deel 1
tot en met 6: openen, **een volledige backup maken**, de kernel bouwen, Alpine erop zetten en wifi instellen. Je hebt
een USB-kabel met twee A-stekkers nodig, en een Linux-omgeving met een x86-64-processor om te bouwen.

- Bouw je het systeem met `tools/mkrootfs.sh`, geef dan je eigen SSH-sleutel mee. Daarmee log je straks in.
- Home Assistant, muziek en Bluetooth (deel 7, 9 en 10) hoef je niet in te stellen: Dialoop zet ze uit.
- Android blijft op de andere helft van het geheugen staan. Met `fastboot set_active a` ga je terug.

Ga pas verder als de klok de tijd toont en je erop kunt inloggen met `ssh root@<ip-adres>`.

## 2. Dialoop installeren

Op de klok, met eventueel je eigen server in plaats van `dialoop.nl`:

```sh
wget -qO- https://dialoop.nl/install/klok | sh
reboot
```

Dit installeert Python, ffmpeg en een lettertype, zet de speler in `/opt/signage-player` en vervangt in `/etc/inittab`
de klok, wekker, muziek en Bluetooth door de speler. SSH en de automatische helderheid blijven werken. Er moet minstens
250 MB vrij zijn.

Na het opstarten staat er een koppelcode op het scherm. Vul die in bij **Spelers → Speler koppelen**.

## 3. Een presentatie voor een klein scherm

Maak een eigen presentatie voor de klok en kies onderaan bij **Instellingen**, **Scherm**, *Klein scherm van 4 tot 5
inch*. De server maakt dan grotere letters en clips van 800×450, die ook lichter zijn voor de klok. Gewone clips van
1920×1080 spelen ook, maar met minder beelden per seconde. Dit werkt net zo goed met de Android-app.

## Handig om te weten

- **Logboek**: `/var/log/signage-player.log`.
- **Instelpagina**: `http://<ip-adres>:8080`. Het wachtwoord toont de installatie aan het eind; het staat ook in
  `/etc/signage/speler-wachtwoord.txt`. Wifi wijzig je niet hier, maar in `/etc/wpa_supplicant/wpa_supplicant.conf`.
- **Bijwerken** gaat vanzelf, net als op een Raspberry Pi.
- **Terug naar de gewone klok**: `sh /opt/signage-player/klok-install.sh --terug` en daarna `reboot`.
- De klok heeft geen eigen tijd zonder internet. Na een stroomstoring zonder wifi klopt de tijd dus niet, en een
  dagplanning ook niet.
