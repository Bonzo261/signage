#!/usr/bin/env bash
# Bouwt een Lenovo Smart Clock (eerste versie, CD-24501F) om tot Dialoop-speler. Op een Linux-computer, niet als root:
#
#   curl -fsSL https://signage.voorbeeld.nl/install/smart-clock | bash
#
# Het ombouwen zelf doet lck van TRusselo (MIT, https://github.com/TRusselo/lenovo-clock-ha-kiosk), ongewijzigd.
# lck houdt per klok bij welke stappen klaar zijn. We zetten de stappen voor Kiosk Satellite daar vooraf bij, zodat lck
# na het schermtoetsenbord vanzelf stopt; daarna zetten we de Dialoop-app erop. Zie docs/smart-clock.md.
set -euo pipefail

# Vaste versie met controlegetal: de namen van de stappen hieronder horen daarbij.
LCK_VERSION="0.1.12"
LCK_SHA256="bcb25b4d275f8f4d38ef5ca188a0221d8ba4054f61f9f512560eed97eafd1b4f"
LCK_URL="https://github.com/TRusselo/lenovo-clock-ha-kiosk/releases/download/v$LCK_VERSION/lck-linux-x86_64.zip"
SKIP_STEPS="kiosk-install kiosk-grants kiosk-settings casting-helper clock-touch verify"
APP="nl.dialoop.speler"

WORK="${DIALOOP_KLOK_MAP:-$HOME/dialoop-klok}"
RULES="${DIALOOP_KLOK_RULES:-/etc/udev/rules.d/51-lck.rules}" # alleen voor de tests een ander pad

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nGestopt: %s\n' "$*" >&2; exit 1; }

SERVER="${1:-}"
case "$SERVER" in
  http://?*|https://?*) ;;
  *) die "geef het adres van de server, bijvoorbeeld: bash ombouwen.sh https://dialoop.nl" ;;
esac
[ "$(uname -s)-$(uname -m)" = "Linux-x86_64" ] || die "dit script werkt alleen op een gewone Linux-pc (x86-64). Volg voor Windows of Mac de stappen in docs/smart-clock.md."
[ "$(id -u)" != 0 ] || [ -n "${DIALOOP_KLOK_RULES:-}" ] || die "start dit zonder sudo. Het script vraagt zelf om je wachtwoord als dat nodig is."
missing=""
for tool in curl unzip python3; do command -v "$tool" >/dev/null || missing="$missing $tool"; done
[ -z "$missing" ] || die "er ontbreekt iets. Installeer eerst: sudo apt install$missing"

mkdir -p "$WORK/progress"
cd "$WORK"
cat <<TEKST

Dialoop op een Lenovo Smart Clock (alleen model CD-24501F, zie de onderkant)

- Het duurt ongeveer vijf kwartier, vooral wachten. Je hebt een USB-kabel met twee gewone A-stekkers nodig,
  en 20 GB vrije ruimte in $WORK.
- De oude software met Google Assistent verdwijnt. Het ombouwen kan de klok onbruikbaar maken.
- Het programma praat Engels en zegt wat je op de klok moet doen. Lees elke melding rustig.
- In zijn lijst staan de stappen over Kiosk Satellite al op klaar. Dat hoort zo: die slaan we over.
- Stopt het? Start dan hetzelfde commando opnieuw; je gaat verder waar je was.

TEKST
read -r -p "Naam voor deze klok, voor elke klok een andere [klok]: " NAME || true
NAME="${NAME:-klok}"
[[ "$NAME" =~ ^[A-Za-z0-9][A-Za-z0-9-]{0,30}$ ]] || die "gebruik voor de naam alleen letters, cijfers en streepjes."
if [ -e "progress/$NAME.dialoop" ]; then
  read -r -p "Klok '$NAME' is al omgebouwd. Dialoop daar opnieuw op zetten? Typ ja, of start opnieuw met een andere naam: " again || true
  [ "${again:-}" = "ja" ] || die "er is niets veranderd."
fi

LCK_DIR="$WORK/lck-$LCK_VERSION"
if [ ! -x "$LCK_DIR/lck/lck" ]; then
  say "Ombouwprogramma lck $LCK_VERSION downloaden"
  rm -rf "$LCK_DIR" "$LCK_DIR.nieuw"
  curl -fL --progress-bar -o lck.zip "$LCK_URL"
  echo "$LCK_SHA256  lck.zip" | sha256sum -c --quiet - || { rm -f lck.zip; die "de download van lck klopt niet. Probeer het opnieuw."; }
  unzip -q lck.zip -d "$LCK_DIR.nieuw"
  mv "$LCK_DIR.nieuw" "$LCK_DIR"
  rm -f lck.zip
fi

if ! cmp -s "$LCK_DIR/lck/_internal/assets/linux/51-lck.rules" "$RULES"; then
  say "USB-toegang tot de klok toestaan (vraagt eenmalig je wachtwoord)"
  sudo cp "$LCK_DIR/lck/_internal/assets/linux/51-lck.rules" "$RULES"
  sudo udevadm control --reload-rules
  sudo udevadm trigger
fi

# Voortgang van lck: de stappen na het schermtoetsenbord als klaar aanmerken, met behoud van wat er al stond.
python3 - "progress/$NAME.json" $SKIP_STEPS <<'PY'
import json, os, sys
path, skip = sys.argv[1], sys.argv[2:]
data = json.load(open(path)) if os.path.exists(path) else {}
data["done"] = data.get("done", []) + [s for s in skip if s not in data.get("done", [])]
with open(path + ".nieuw", "w") as f:
    json.dump(data, f)
os.replace(path + ".nieuw", path)
PY

say "De klok ombouwen"
"$LCK_DIR/lck/lck" setup --workdir "$WORK" --name "$NAME" || die "het ombouwen is nog niet klaar. Start hetzelfde commando opnieuw en geef weer de naam '$NAME'."

say "Dialoop installeren"
IP="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1])).get("ip") or "")' "progress/$NAME.json")"
[ -n "$IP" ] || read -r -p "IP-adres van de klok: " IP
CLOCK="$IP:5555"
ADB="$WORK/cache/platform-tools-linux/platform-tools/adb"
# Zonder </dev/null zou adb de rest van de invoer opeten.
clock() { "$ADB" -s "$CLOCK" "$@" </dev/null 2>&1; }

online=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  "$ADB" connect "$CLOCK" </dev/null >/dev/null 2>&1 || true
  if [ "$(clock get-state || true)" = "device" ]; then online=1; break; fi
  sleep "${DIALOOP_KLOK_WACHT:-5}"
done
[ -n "$online" ] || die "de klok antwoordt niet op $IP. Staat hij aan en zit deze computer op dezelfde wifi? Start daarna hetzelfde commando opnieuw."
[ "$(clock shell getprop ro.product.device | tr -d '\r')" = "mt8167s_som" ] || die "op $IP staat een ander apparaat, geen Lenovo Smart Clock. Er is niets geïnstalleerd."

curl -fL --progress-bar -o dialoop.apk "$SERVER/apk"
out="$(clock install -r dialoop.apk || true)"
[[ "$out" == *Success* ]] || die "de app installeren is niet gelukt: $out"

owner="$(clock shell dumpsys device_policy || true)"
if [[ "$owner" != *"Device Owner"*"$APP"* ]]; then
  out="$(clock shell dpm set-device-owner "$APP/.KioskAdmin" || true)"
  [[ "$out" == *Success* ]] || die "Dialoop kon geen beheerder van de klok worden: $out"
fi
clock shell am start -n "$APP/.PlayerActivity" --es server "$SERVER" >/dev/null || die "de app start niet. Haal de stekker van de klok eruit en weer erin."
touch "progress/$NAME.dialoop"

cat <<TEKST

Klaar! Op de klok staat nu een koppelcode. Vul die in bij Spelers op $SERVER
en kies voor de klok een presentatie met het scherm "Klein scherm van 4 tot 5 inch".

Bewaar $WORK/backup/$NAME.zip op een veilige plek buiten deze computer. Dat is de enige weg terug naar de
oude software, en er staan sleutels en je wifi-gegevens in. De map $WORK/work mag weg als de klok het doet;
ook daarin staat je wifi-wachtwoord.
TEKST
