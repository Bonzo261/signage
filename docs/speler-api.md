# Speler-API

Elke speler (de Pi-software, en later bijvoorbeeld een Android-app) praat met de server via deze API. Alle
antwoorden zijn JSON. Na het aanmelden stuurt de speler zijn geheim mee als `Authorization: Bearer <geheim>`.

## 1. Aanmelden

```
POST /api/player/register
{"agentVersion": "android-1.0"}
→ {"playerId": "...", "secret": "...", "pairingCode": "ABC234"}
```

Bewaar `secret` op het apparaat. Dit kan maximaal 10 keer per minuut per IP-adres.

## 2. Manifest ophalen (elke 30 seconden)

```
GET /api/player/manifest
X-Player-Capabilities: video,web
```

Met `X-Player-Capabilities` meldt de speler wat hij kan: `video` (elke speler), `web` (live
webpagina's), `pin` (pincode op zijn eigen instellingenscherm) `planning` (zelf op tijd wisselen, zie `plan`) en `plays` (tellen hoe vaak elke dia is getoond, zie
Vertoningen melden). Zonder deze kop gaat de server uit van alleen `video`. Stuur de kop bij elk verzoek.

Nog niet gekoppeld:

```json
{"state": "pending", "pairingCode": "ABC234", "agent": {...}}
```

Toon de koppelcode groot op het scherm. De beheerder voert hem in bij **Spelers**.

Gekoppeld:

```json
{
  "state": "active",
  "name": "Tv ingang",
  "timezone": "Europe/Amsterdam",
  "version": "3f2a…",
  "urgent": false,
  "clips": [
    {"id": "…", "sha256": "…", "durationMs": 10000, "url": "/api/player/clips/<sha256>.mp4", "footer": true, "clock": true},
    {"id": "…", "sha256": "…", "durationMs": 20000, "url": "/api/player/clips/<sha256>.mp4", "footer": false, "clock": false,
     "web": {"url": "https://app.powerbi.com/view?r=…", "zoom": 1.25}}
  ],
  "clock": {"enabled": true, "position": "footer"},
  "schedule": {"on": "07:00", "off": "21:30", "days": [1, 2, 3, 4, 5, 6, 7]},
  "screen": "liggend",
  "rotation": "auto",
  "settingsPin": "4827",
  "command": null,
  "agent": {"version": "…", "sha256": "…", "url": "/install/player.tar.gz"}
}
```

- `version` verandert zodra de afspeellijst, klok of het schema verandert. Is hij gelijk, dan hoef je niets te doen.
- Speel `clips` in deze volgorde in een lus. Een nieuwe lijst gaat in na de huidige clip, behalve als
  `urgent` true is (spoedmelding) of net false werd: schakel dan meteen om.
- `schedule`: tussen `on` en `off` op de genoemde dagen (1 = maandag) hoort de tv aan te staan; daarbuiten
  in standby. `null` = altijd aan. Tijden in `timezone`.
- `clock`: toon een klok als `enabled` (ingesteld bij de presentatie, per speler uit te zetten). `position`
  is een hoek (`top-left`, `top-right`, `bottom-left`, `bottom-right`) of `footer`: midden in de blauwe balk
  onderin de dia (1920x1080: balk van y 960 tot 1080), wit zonder rand. Dat geldt voor clips met
  `"footer": true`; op een clip zonder balk staat de klok rechtsonder. Een hoek onderin staat op een clip
  met `"footer": true` 120 px hoger, net boven de balk.
- `clips[].clock`: `false` als de klok op die dia uit staat; teken hem dan niet zolang die clip speelt.
  Ontbreekt het veld (oudere server), dan staat de klok op elke clip.
- `screen`: `liggend`, `staand-rechtsom` (tv een kwartslag rechtsom gedraaid), `staand-linksom` of `klein`
  (een scherm van 4 tot 5 inch). De clips zijn 1920x1080, bij `klein` 800x450 met grotere letters. Teken de klok
  bij `klein` anderhalf keer zo groot, met anderhalf keer zo veel afstand tot de rand; de balk loopt dan,
  omgerekend naar 1920x1080, van y 900 tot 1080. Een speler die `klein` niet
  kent, behandelt het als `liggend`. Bij een staand scherm staat de staande dia (1080x1920) er al gedraaid in, zodat de
  speler niets hoeft te draaien. Wat de speler zelf over het beeld tekent (zoals de klok) draait hij mee:
  bij `staand-rechtsom` wordt punt (x, y) op de staande dia punt (y, 1080 - x) op het scherm, tekst 90°
  linksom; bij `staand-linksom` punt (1920 - y, x), tekst 90° rechtsom. De klok in de balk staat bij een
  staand scherm rechts in de balk (x 955, y 1860 op de staande dia).
- `rotation`: stand van het apparaat, in te stellen per speler bij Spelers: `auto` (liggend, de goede kant
  boven volgens de standsensor), `normaal` (vast liggend) of `omgekeerd` (liggend, 180° gedraaid). Alleen de
  Android-speler doet hier iets mee; een speler die het veld niet kent, laat het beeld zoals het is.
- `settingsPin` (alleen bij een speler met `pin`): vier cijfers die de speler vraagt voordat hij zijn
  instellingen opent. De server maakt de pincode na het koppelen; de beheerder ziet hem bij Spelers en kan een
  nieuwe maken. Bewaar hem voor als er geen internet is, en vergeet hem bij `pending` of `401`. Ontbreekt het
  veld, vraag dan niets. Een nieuwe pincode verandert `version` niet.
- `plan` (alleen bij een speler met `planning`): alles wat er volgens de dagplanning op dit scherm kan komen. De
  speler negeert dan `clips`, `urgent`, `clock` en `screen` hierboven en kiest zelf, ook zonder internet:

  ```json
  {"default": "<id>",
   "windows": [{"playlist": "<id>", "schedule": {"on": "17:00", "off": "22:00", "days": [1, 2, 3, 4, 5]}}],
   "playlists": [{"id": "<id>", "screen": "liggend", "clock": {"enabled": true, "position": "footer"},
     "clips": [{"id": "…", "sha256": "…", "when": {"from": "2026-12-24", "until": "2026-12-26", "days": [4, 5],
                "timeFrom": "08:00", "timeUntil": "11:00"}}],
     "urgent": {"untilMs": 1798016400000, "clips": []}}]}
  ```

  1. Is er een playlist met een `urgent` die nog loopt (`untilMs` in ms sinds 1970, `null` = tot de server hem
     weghaalt), speel dan alleen die clips en schakel meteen om. Een playlist die nu aan de beurt is, gaat voor.
  2. Anders de playlist van het eerste vak in `windows` dat nu geldt (zelfde regels als `schedule` hierboven), en
     buiten de vakken `default` (kan `null` zijn).
  3. Speel daarvan de clips waarvan `when` nu klopt. Elk veld is optioneel, datums zijn inclusief en een tijdvak
     mag over middernacht lopen. Blijft er niets over, neem dan de volgende playlist die aan de beurt is.

  Download eerst wat nu speelt en daarna de rest, en bewaar alle clips uit het plan. Voorbeelden met de juiste
  uitkomst staan in `player/tests/planning-gevallen.json`.
- `web` (alleen bij een speler die webpagina's kan tonen): toon deze pagina live over het hele scherm
  zolang deze clip speelt, met `zoom` als schaal (1 = 100%). De clip zelf is een momentopname van de
  pagina; speel hem gewoon af, dan bepaalt hij hoe lang de pagina blijft staan en is er iets te zien
  terwijl de browser opstart. Een speler die geen webpagina's kan tonen, krijgt de momentopname zonder
  `web`, of de dia helemaal niet (keuze van de beheerder).
- `command`: een opdracht van de beheerder, of `null`. Zie hieronder.
- `agent` is de spelersoftware voor Linux. Andere spelers negeren dit veld.
- `401`: de server kent het geheim niet meer (bijvoorbeeld ontkoppeld). Meld opnieuw aan.

## 3. Clips downloaden

```
GET /api/player/clips/<sha256>.mp4
```

Gewone MP4: H.264 (High, level 4.1), 1920x1080, 30 fps, zonder geluid. Controleer na het downloaden de
SHA-256 en bewaar clips lokaal, zodat de speler zonder internet doorspeelt met de laatste afspeellijst.
Verwijder clips die niet meer in het manifest staan.

## 4. Status melden (na elk manifest)

```
POST /api/player/status
{"clipSha": "<sha256 van wat nu speelt>", "tvOn": true, "cached": 4, "total": 4,
 "addresses": ["192.168.1.40"], "setupPort": 8080, "uptimeS": 3600, "diskFreeMb": 9000, "error": null,
 "commandDone": null}
→ 204
```

Alle velden zijn optioneel. De beheeromgeving toont dit bij **Spelers**. Heeft de speler een hotspot of
instelpagina, dan kan hij ook `"setupPassword"` meesturen (hoogstens 63 tekens); de beheerder ziet dat
wachtwoord bij de speler en op de sticker.

## 5. Vertoningen melden (elke 5 minuten)

```
POST /api/player/plays
{"plays": [{"day": "2026-12-23", "slideId": "<id van de clip in het manifest>", "plays": 412, "ms": 4120000}]}
→ 204
```

Voor het afspeelrapport. Een vertoning telt als de clip helemaal is afgespeeld en het beeld aan staat. `plays` en
`ms` (de som van `durationMs`) zijn de totalen van die dag tot nu toe, in `timezone` uit het manifest; de server
bewaart het hoogste, dus twee keer melden kan geen kwaad. Bewaar de tellingen op het apparaat, ook over een
herstart heen, en meld na een tijd zonder internet alle dagen alsnog (hoogstens 1000 regels per keer). Een oudere
server antwoordt met `404`: bewaar ze dan en probeer het later weer. Vergeet ze bij `401`.

## 6. Opdrachten op afstand

Staat er in het manifest een `command`, bijvoorbeeld `{"id": "…", "type": "screenshot"}`, voer die dan één
keer uit (onthoud het `id`, ook na een herstart) en meld het resultaat in de volgende status:
`"commandDone": {"id": "…", "ok": true, "message": null}`. Daarna is `command` weer `null`.

| `type` | Wat de speler doet |
| --- | --- |
| `screenshot` | Schermafbeelding van wat er nu op de tv staat (JPEG, hoogstens 3 MB) naar `POST /api/player/screenshot`, met `Content-Type: image/jpeg` |
| `tv-on`, `tv-off` | Tv nu aan of in standby, tot het schema de volgende keer omslaat |
| `clear-cache` | Alle clips wissen en opnieuw downloaden |
| `restart` | Eerst `commandDone` melden, dan de spelersoftware opnieuw starten |
| `reboot` | Eerst `commandDone` melden, dan het apparaat opnieuw opstarten; kan dat niet, `ok: false` met een `message` |

Een onbekend type meld je met `ok: false`.
