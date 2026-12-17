# Welke hardware kun je gebruiken?

De speler is een Python-programma (alleen de standaardbibliotheek) dat clips afspeelt met **mpv**. De
server maakt alle dia's vooraf tot Full HD-video (H.264, 30 fps). De speler hoeft dus alleen video af te spelen.
Daardoor draait hij op vrijwel elke Linux-computer met Debian of Ubuntu als basis.

| Apparaat | Besturingssysteem | Video | Tv aan/uit (CEC) | Hotspot | Opmerking |
|---|---|---|---|---|---|
| **Raspberry Pi Zero 2 W** | Raspberry Pi OS Lite | hardware | ja | ja | Goedkoopst; ruim genoeg voor Full HD |
| **Raspberry Pi 3 B/B+** | Raspberry Pi OS Lite | hardware | ja | ja | Werkt hetzelfde als de Zero 2 W |
| **Raspberry Pi 4** | Raspberry Pi OS Lite | hardware | ja | ja | Twee HDMI-poorten (de speler gebruikt de eerste) |
| **Raspberry Pi 5** | Raspberry Pi OS Lite | software | ja | ja | Heeft geen H.264-decoder, maar is snel genoeg voor Full HD |
| Orange Pi, Rock Pi, Radxa, ... | Armbian | wisselend | wisselend | met `--hotspot` | Per bord testen; zie hieronder |
| Mini-pc (Intel N100 e.d.) | Debian of Ubuntu Server | hardware | meestal niet | met `--hotspot` | Stabiel, maar duurder; tv aan/uit zelf regelen |
| Oude Pi Zero W, Pi 1 | | te traag | | | Niet geschikt |

**Hardware** betekent: de video-chip doet het decoderen (zuinig en koel). **Software** betekent: de processor
doet het zelf. Voor Full HD op 30 fps is dat op een Pi 5 of mini-pc geen probleem.

## Installeren

Overal hetzelfde commando (zie [pi-installatie.md](pi-installatie.md)):

```sh
curl -fsSL https://<jouw-server>/install | sudo bash
```

Het script herkent het apparaat zelf:

- **Raspberry Pi:** instellingen en wachtwoord op de bootpartitie (`/boot/firmware`), hotspot standaard aan.
- **Andere computers:** instellingen in `/etc/signage`. De hotspot staat uit, tenzij je `--hotspot` meegeeft
  (`curl ... | sudo bash -s -- --hotspot`). Dat vereist NetworkManager en wifi. Een mini-pc hangt meestal
  aan een netwerkkabel en heeft de hotspot niet nodig.
- **Tekstconsole verbergen:** via `cmdline.txt` (Pi), `armbianEnv.txt` (Armbian) of GRUB (mini-pc).
- **HDMI-CEC:** het script zoekt zelf een CEC-apparaat. Is er geen, dan laat de speler de tv met rust;
  zet de tv dan zelf aan en uit, bijvoorbeeld met de timer van de tv.

## Andere borden (Armbian)

Of video vloeiend loopt en CEC werkt, hangt af van de kernel en de drivers van het bord. Test dit eerst met
één exemplaar:

1. Installeer zoals hierboven en koppel de speler.
2. Bekijk wat de speler doet: `journalctl -u signage-player -f`.
3. Haperen de clips? Controleer of mpv hardware-decodering gebruikt; anders kost Full HD veel processor.

Werkt het, dan werkt elk volgend exemplaar van hetzelfde bord ook.

## En Android of Android TV?

Dat kan in de toekomst met een eigen app. De server is daar al op voorbereid: een speler is alleen een
programma dat de [speler-API](speler-api.md) gebruikt (aanmelden, koppelcode tonen, afspeellijst ophalen,
clips downloaden en afspelen). De clips zijn gewone MP4-bestanden die elke Android-tv kan afspelen.
