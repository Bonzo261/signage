# Een speler (Raspberry Pi) installeren

Er is geen kant-en-klaar SD-kaart-image. Je zet zelf **Raspberry Pi OS Lite** op de kaart en installeert de
spelersoftware daarna met één commando. De Pi haalt die software van je eigen signage-server, dus de Pi
heeft geen toegang tot GitHub nodig.

Reken op ongeveer 30 minuten per speler, waarvan het meeste wachten is.

Dit beschrijft een Raspberry Pi Zero 2 W. Een Pi 3, 4 of 5 gaat precies hetzelfde (kies in stap 1 dat
model). Voor andere computers: zie [hardware.md](hardware.md).

## Wat heb je nodig

- Raspberry Pi Zero 2 W
- microSD-kaart van minstens 16 GB (liefst "A1" of "A2")
- Voeding 5 V / 2,5 A met micro-USB (de officiële voeding van de Zero werkt het best)
- Mini-HDMI-naar-HDMI-kabel of -verloopstukje
- Een laptop met kaartlezer en [Raspberry Pi Imager](https://www.raspberrypi.com/software/)
- Het adres van je signage-server, bijvoorbeeld `https://signage.voorbeeld.nl`, en de naam en het wachtwoord van
  de wifi waarop de speler komt

## 1. De SD-kaart maken (op je laptop)

1. Open **Raspberry Pi Imager**.
2. **Apparaat:** Raspberry Pi Zero 2 W.
3. **Besturingssysteem:** *Raspberry Pi OS (other)* → **Raspberry Pi OS Lite (64-bit)**. Neem de versie
   zonder bureaublad: die is lichter en de speler heeft geen bureaublad nodig.
4. **Opslag:** kies de SD-kaart.
5. Klik op **Volgende** en kies **Instellingen bewerken**:
   - **Hostnaam:** een herkenbare naam per scherm, bijvoorbeeld `tv-ingang`. Gebruik alleen kleine
     letters, cijfers en streepjes.
   - **Gebruikersnaam en wachtwoord:** bijvoorbeeld `beheer` met een sterk wachtwoord. Dit gebruik je alleen
     om in te loggen op de Pi; het is niet het wachtwoord van de speler.
   - **Wifi:** de netwerknaam (SSID) en het wachtwoord van het netwerk van de zwemschool.
     **Wifi-land: NL.** Zonder land zet de Pi de wifi uit.
   - **Locale:** tijdzone *Europe/Amsterdam*, toetsenbord *us*.
   - Tabblad **Services:** zet **SSH aan** met wachtwoordverificatie.
6. Klik op **Opslaan**, dan **Ja**, en laat de kaart schrijven en controleren.

## 2. De Pi voor het eerst opstarten

1. Stop de SD-kaart in de Pi.
2. Sluit de Pi met HDMI aan op de tv. Zet de tv op die HDMI-ingang.
3. Sluit de voeding aan. De Pi start op; de eerste keer duurt dat 2 tot 3 minuten (hij maakt de kaart
   eerst groter en start dan nog een keer opnieuw).

Op de tv zie je een inlogscherm in tekst. Daar hoef je niets te doen: je logt in vanaf je laptop.

## 3. Inloggen vanaf je laptop

Je laptop moet op **hetzelfde wifi-netwerk** zitten als de Pi.

Open een terminal (Windows: **PowerShell**; Mac: **Terminal**) en typ, met jouw hostnaam en gebruikersnaam:

```sh
ssh beheer@tv-ingang.local
```

- De eerste keer vraagt hij of je de sleutel vertrouwt: typ `yes`.
- Typ daarna het wachtwoord uit stap 1 (je ziet geen tekens verschijnen; dat hoort zo).

Lukt `tv-ingang.local` niet? Zoek dan het IP-adres van de Pi op in je router (bij de verbonden apparaten)
en gebruik dat: `ssh beheer@192.168.1.40`.

## 4. De spelersoftware installeren

Typ op de Pi, met het adres van **jouw** server:

```sh
curl -fsSL https://signage.voorbeeld.nl/install | sudo bash
```

Dit haalt de software van je server, installeert mpv, de hotspot (Comitup) en de speler, en stelt het
serveradres meteen in. Op een Pi Zero duurt dit **10 tot 20 minuten**.

Aan het eind staat:

```
Wachtwoord van de speler (hotspot en instelpagina): ab3kx9mpq2
```

**Schrijf dit wachtwoord op een sticker en plak die op de Pi.** Je hebt het nodig voor de hotspot en de
instelpagina. Het staat ook in `speler-wachtwoord.txt` op de SD-kaart. Na het koppelen (stap 5) kun je bij
**Spelers → Sticker maken** een nette sticker maken, met het wachtwoord en een QR-code om een storing te melden.

Geen hotspot nodig? Installeer dan zo: `curl -fsSL https://signage.voorbeeld.nl/install | sudo bash -s -- --no-hotspot`

Live webpagina's tonen (alleen Pi 4/5 met minstens 2 GB, of een mini-pc)? Zet er `--web` achter:
`curl -fsSL https://signage.voorbeeld.nl/install | sudo bash -s -- --web`. Dat installeert ook Chromium
en [cage](https://github.com/cage-kiosk/cage); de speler start dan in cage op tty1, zodat mpv en Chromium
samen het scherm delen. Met `--no-web` gaat het weer uit. Opties kun je combineren.

Start daarna opnieuw op:

```sh
sudo reboot
```

## 5. Koppelen in de beheeromgeving

Na ongeveer een minuut toont de tv een **koppelcode** van zes tekens, met daaronder het adres van de
instelpagina.

1. Log in op de beheeromgeving van je server.
2. Ga naar **Spelers → Speler koppelen**.
3. Typ de koppelcode over, geef de speler een naam (bijvoorbeeld *Tv bij de ingang*) en kies een
   presentatie.
4. Klik op **Koppelen**. Binnen een halve minuut haalt de speler de dia's op en begint hij af te spelen.

De code is 15 minuten geldig. Is hij verlopen, dan toont de tv vanzelf een nieuwe.

## 6. De tv instellen

- Zet in het menu van de tv **HDMI-CEC** aan. Elk merk noemt het anders: *Anynet+* (Samsung),
  *Bravia Sync* (Sony), *SimpLink* (LG), *EasyLink* (Philips). Dan kan de speler de tv volgens het schema
  aan- en uitzetten (in te stellen bij **Spelers**).
- Zet een eventuele **automatische uitschakeling** of energiebesparing van de tv uit.
- Zet de tv op **"Volledig scherm"** / **"Just scan"** / **"Pixel voor pixel"** als er randen van het beeld
  wegvallen.

## Later: wifi of serveradres wijzigen

### Wifi wijzigen

1. Open de instelpagina van de speler (adressen hieronder) en log in met het
   wachtwoord van de sticker.
2. Klik op **Wifi wijzigen**, kies het netwerk en vul het wifi-wachtwoord in.
3. Klik op **Nu wisselen**. De presentatie blijft spelen.

Lukt het niet binnen een paar minuten, dan gaat de speler vanzelf terug naar het oude netwerk. Open de
instelpagina opnieuw om te zien waarom. Lukt het wel, dan vergeet de speler het oude netwerk, tenzij je
**Het huidige netwerk bewaren als reserve** aanvinkt.

**Gaat de speler naar een andere plek?** Typ de naam en het wachtwoord van de wifi daar en klik op **Alleen
bewaren voor later**. De speler verbindt ermee zodra je hem daar aanzet.

Netwerken waar je met een gebruikersnaam op inlogt (zoals eduroam) kan de speler niet gebruiken.

Staat er dat dit pas kan na het installatiecommando? Dan is de speler ingericht met een oudere versie. Voer
het installatiecommando uit stap 4 één keer opnieuw uit; instellingen en koppeling blijven bewaard.

**De oude wifi is al weg?** Vindt de Pi geen bekend wifi-netwerk, dan start hij zijn
eigen hotspot **Signage-Setup-xxxx**. Verbind er met je telefoon mee (wachtwoord van de sticker). Er opent
een pagina waar je een wifi-netwerk kiest. Een presentatie die al op de Pi staat, blijft intussen spelen.

### Serveradres wijzigen of opnieuw koppelen

Open de instelpagina van de speler en log in met het
wachtwoord van de sticker:

- via het gewone netwerk: `http://<adres-van-de-pi>:8080` (het adres staat op de tv bij de koppelcode, en
  in de beheeromgeving bij **Spelers**)
- via de hotspot: `http://10.41.0.1:8080`

## Software bijwerken

Dat gaat **automatisch**. De spelersoftware zit in de server-image. Zodra je server een nieuwe versie
draait, ziet elke speler dat binnen een halve minuut: hij haalt de nieuwe software van de server, controleert
de checksum, zet hem op zijn plaats en start opnieuw. Je ziet dan heel kort een zwart scherm.

Start de nieuwe versie drie keer niet goed op, dan zet de speler zelf de vorige versie terug en slaat hij
deze versie over tot de server een andere heeft.

Automatisch bijgewerkt worden de speler zelf en de klok. Verandert er iets aan de installatie (nieuwe
pakketten, de systemd-dienst of de hotspot), dan voer je het installatiecommando uit stap 4 opnieuw uit.
Instellingen, het wachtwoord en de koppeling blijven daarbij bewaard. Start daarna opnieuw op met
`sudo reboot`.

## Problemen oplossen

| Wat zie je | Wat kun je doen |
|---|---|
| Geen beeld | Controleer de HDMI-kabel en de ingang van de tv. Zie je de groene led op de Pi knipperen? Dan start hij. |
| "Geen server ingesteld" | Stel het serveradres in via de instelpagina, of voer het installatiecommando opnieuw uit. |
| "Geen verbinding met de server" | Controleer de wifi. Werkt de server zelf (open het adres in je browser)? |
| De tv gaat niet aan of uit | Staat HDMI-CEC aan in de tv? Is er een schema ingesteld bij **Spelers**? |
| Iets anders | Bekijk wat de speler doet: `journalctl -u signage-player -f` (stoppen met Ctrl+C). |

De Pi start elke nacht om 04:00 automatisch opnieuw op. Zo herstelt hij zich ook na een storing.

## Meer spelers

Herhaal dit voor elke tv. Geef elke Pi een eigen hostnaam (`tv-ingang`, `tv-kantine`, ...). De software
haal je steeds met hetzelfde commando van je server.
