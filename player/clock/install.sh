#!/bin/sh
# Maakt van een Lenovo Smart Clock (eerste versie, CD-24501F) met Alpine Linux een Dialoop-speler.
# Alpine moet er al op staan; zie docs/smart-clock-linux.md. Op de klok zelf uitvoeren, als root:
#
#   wget -qO- https://signage.voorbeeld.nl/install/klok | sh
#   sh install.sh https://signage.voorbeeld.nl      # vanuit het uitgepakte pakket
#   sh install.sh --terug                           # weer de gewone klok, de speler gaat uit
#
# Dit past alleen /etc/inittab aan (met een kopie in /etc/inittab.voor-dialoop) en zet de speler in
# /opt/signage-player. Alles draait als root, net als de rest van dat systeem.
set -eu

ROOT="${ROOT:-}" # alleen voor de tests: map in plaats van /
INITTAB="$ROOT/etc/inittab"
BACKUP="$ROOT/etc/inittab.voor-dialoop"
MARK="#dialoop# "

[ "$(id -u)" = 0 ] || { echo "Voer dit uit als root." >&2; exit 1; }
[ -f "$ROOT/etc/alpine-release" ] || { echo "Dit is geen Alpine Linux. Gebruik voor een Raspberry Pi of mini-pc /install." >&2; exit 1; }

if [ "${1:-}" = "--terug" ]; then
  [ -f "$BACKUP" ] || { echo "Er is geen kopie van /etc/inittab; er valt niets terug te zetten." >&2; exit 1; }
  mv "$BACKUP" "$INITTAB"
  echo "De gewone klok komt terug na: reboot"
  exit 0
fi

SERVER_URL="${1:-}"
case "$SERVER_URL" in
  http://?*|https://?*) ;;
  *) echo "Geef het adres van de server, bijvoorbeeld: sh install.sh https://signage.voorbeeld.nl" >&2; exit 1 ;;
esac
SRC="$(cd "$(dirname "$0")/.." && pwd)"
[ -e "$ROOT/dev/fb0" ] || { echo "Geen scherm gevonden (/dev/fb0). Is dit de Smart Clock?" >&2; exit 1; }

# De systeempartitie van de klok is maar 512 MB.
FREE_MB=$(($(df -Pk "$ROOT/" | awk 'NR == 2 {print $4}') / 1024))
if [ ! -d "$ROOT/opt/signage-player" ] && [ "$FREE_MB" -lt 250 ]; then
  echo "Er is nog $FREE_MB MB vrij; de speler heeft minstens 250 MB nodig." >&2
  exit 1
fi

echo "==> Pakketten installeren"
apk add --no-cache python3 py3-pillow ffmpeg font-inter bash tzdata ca-certificates

echo "==> Speler neerzetten"
mkdir -p "$ROOT/opt/signage-player" "$ROOT/etc/signage" "$ROOT/var/lib/signage" "$ROOT/var/log"
rm -rf "$ROOT/opt/signage-player/signage_player" "$ROOT/opt/signage-player/mpv" "$ROOT/opt/signage-player/previous"
cp -r "$SRC/signage_player" "$SRC/mpv" "$SRC/rollback.sh" "$ROOT/opt/signage-player/"
cp "$SRC/clock/start.sh" "$ROOT/opt/signage-player/start.sh"
chmod 755 "$ROOT/opt/signage-player/start.sh"
rm -f "$ROOT/var/lib/signage/update-pending" "$ROOT/var/lib/signage/update-blocked"

cat > "$ROOT/etc/signage/player.json" <<JSON
{
  "server_url": "$SERVER_URL",
  "data_dir": "/var/lib/signage",
  "display": "fb",
  "fb_device": "/dev/fb0",
  "backlight": "/sys/class/leds/lcd-backlight/brightness",
  "password_file": "/etc/signage/speler-wachtwoord.txt",
  "setup_port": 8080
}
JSON
PASSWORD_FILE="$ROOT/etc/signage/speler-wachtwoord.txt"
if [ ! -s "$PASSWORD_FILE" ]; then
  (umask 077; python3 -c 'import secrets; a = "abcdefghijkmnpqrstuvwxyz23456789"; print("".join(secrets.choice(a) for _ in range(10)), end="")' > "$PASSWORD_FILE")
fi

# De klok op het scherm volgt de tijdzone van het systeem.
cp "$ROOT/usr/share/zoneinfo/Europe/Amsterdam" "$ROOT/etc/localtime"

echo "==> Klok, wekker, muziek en Bluetooth uitzetten"
[ -f "$BACKUP" ] || cp "$INITTAB" "$BACKUP"
# Steeds vanaf het origineel, zodat opnieuw installeren niets dubbel doet. Verlichting, SSH en de
# watchdog blijven aan. Bestaande regels worden commentaar.
awk -v mark="$MARK" '
  /^#/ { print; next }
  /clockface|ha-poll|ha-media|clock-alarm|clockkeys|squeezelite|dbus-daemon|bluetoothd|btrelay|bluealsa|bt-agent|clock-bt-trust/ { print mark $0; next }
  { print }
  END { print "::respawn:/opt/signage-player/start.sh" }
' "$BACKUP" > "$INITTAB.nieuw"
mv "$INITTAB.nieuw" "$INITTAB"

echo
echo "Klaar. Start de klok opnieuw met: reboot"
echo "Daarna staat er een koppelcode op het scherm. Kies bij de presentatie het scherm 'Klein scherm'."
echo "Wachtwoord van de instelpagina (http://<ip-adres>:8080): $(cat "$PASSWORD_FILE")"
echo "Weer terug naar de gewone klok: sh $ROOT/opt/signage-player/klok-install.sh --terug"
cp "$0" "$ROOT/opt/signage-player/klok-install.sh"
