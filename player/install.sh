#!/usr/bin/env bash
# Installeert de signage-speler op Raspberry Pi OS Lite (Bookworm of nieuwer).
#
#   sudo ./install.sh https://signage.voorbeeld.nl
#   sudo ./install.sh https://signage.voorbeeld.nl --no-hotspot
#
# Daarna opnieuw opstarten. De tv toont dan een koppelcode.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Start dit script met sudo." >&2
  exit 1
fi

SERVER_URL="${1:-}"
HOTSPOT=1
[[ "${2:-}" == "--no-hotspot" ]] && HOTSPOT=0
SRC="$(cd "$(dirname "$0")" && pwd)"
BOOT=/boot/firmware
[[ -d $BOOT ]] || BOOT=/boot

echo "==> Pakketten installeren"
apt-get update
apt-get install -y --no-install-recommends mpv v4l-utils python3 fonts-inter || apt-get install -y --no-install-recommends mpv v4l-utils python3

echo "==> Gebruiker en mappen"
id signage >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/signage --shell /usr/sbin/nologin signage
usermod -aG video,render,audio signage
install -d -o signage -g signage /var/lib/signage
install -d /etc/signage /opt/signage-player
rm -rf /opt/signage-player/signage_player /opt/signage-player/mpv /opt/signage-player/previous
cp -r "$SRC/signage_player" "$SRC/mpv" "$SRC/rollback.sh" /opt/signage-player/
chmod 755 /opt/signage-player/rollback.sh
# De speler werkt zijn eigen code bij (signage_player/ en mpv/) met updates van de server.
chown -R signage:signage /opt/signage-player
rm -f /var/lib/signage/update-pending /var/lib/signage/update-blocked

if [[ ! -f /etc/signage/player.json ]]; then
  cat > /etc/signage/player.json <<JSON
{
  "server_url": "${SERVER_URL}",
  "data_dir": "/var/lib/signage",
  "mpv_args": ["--vo=gpu", "--gpu-context=drm", "--hwdec=auto-safe"],
  "cec_device": "/dev/cec0",
  "password_file": "${BOOT}/speler-wachtwoord.txt",
  "setup_port": 8080
}
JSON
fi
# Op de bootpartitie kun je de server later wijzigen zonder in te loggen (SD-kaart in een laptop).
[[ -f $BOOT/signage.txt ]] || printf '# Adres van de signage-server\nserver_url=%s\n' "$SERVER_URL" > "$BOOT/signage.txt"

# Eén wachtwoord voor de hotspot én de instelpagina (poort 8080). Zet het op een sticker op de speler.
if [[ ! -s $BOOT/speler-wachtwoord.txt ]]; then
  tr -dc 'a-km-np-z2-9' </dev/urandom | head -c 10 > "$BOOT/speler-wachtwoord.txt"
fi
PASSWORD="$(tr -d '[:space:]' < "$BOOT/speler-wachtwoord.txt")"

echo "==> Scherm: geen tekstconsole of cursor op de tv"
systemctl disable --now getty@tty1.service || true
grep -q "consoleblank=0" "$BOOT/cmdline.txt" || sed -i 's/$/ consoleblank=0 logo.nologo vt.global_cursor_default=0/' "$BOOT/cmdline.txt"

if [[ $HOTSPOT -eq 1 ]]; then
  echo "==> Hotspot voor wifi-instellingen (Comitup)"
  apt-get install -y comitup
  cat > /etc/comitup.conf <<CONF
# Zonder bekende wifi start de Pi deze hotspot. Op je telefoon opent dan een pagina om wifi te kiezen.
ap_name: Signage-Setup-<nnnn>
ap_password: ${PASSWORD}
CONF
fi

echo "==> Dienst en nachtelijke herstart"
install -m 644 "$SRC/systemd/signage-player.service" /etc/systemd/system/signage-player.service
echo "0 4 * * * root /sbin/shutdown -r now" > /etc/cron.d/signage-reboot
systemctl daemon-reload
systemctl enable signage-player.service

echo "Wachtwoord van de speler (hotspot en instelpagina): $PASSWORD"
echo "    Ook opgeslagen in $BOOT/speler-wachtwoord.txt. Zet het op een sticker op de speler."
echo "Klaar. Start opnieuw op met: sudo reboot"
