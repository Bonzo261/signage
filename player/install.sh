#!/usr/bin/env bash
# Installeert de signage-speler op een Linux-computer met Debian of Ubuntu als basis:
# Raspberry Pi OS Lite (Pi Zero 2 W, 3, 4, 5), Armbian (Orange Pi, Rock Pi, ...) of
# Debian/Ubuntu Server op een mini-pc.
#
#   sudo ./install.sh https://signage.voorbeeld.nl
#   sudo ./install.sh https://signage.voorbeeld.nl --no-hotspot   # geen eigen wifi-hotspot
#   sudo ./install.sh https://signage.voorbeeld.nl --hotspot      # hotspot ook buiten een Raspberry Pi
#   sudo ./install.sh https://signage.voorbeeld.nl --web          # ook live webpagina's (Pi 4/5, mini-pc)
#   sudo ./install.sh https://signage.voorbeeld.nl --no-web       # webpagina's weer uit
#
# Daarna opnieuw opstarten. De tv toont dan een koppelcode.
set -euo pipefail
# Stopt het script door een fout, zeg dan waar: anders eindigt het zonder melding.
trap 'echo "!! Installatie gestopt bij regel $LINENO (exitcode $?). Kopieer de regels hierboven als je hulp vraagt." >&2' ERR

if [[ $EUID -ne 0 ]]; then
  echo "Start dit script met sudo." >&2
  exit 1
fi

SERVER_URL=""
HOTSPOT=auto
WEB=auto
for arg in "$@"; do
  case "$arg" in
    --no-hotspot) HOTSPOT=0 ;;
    --hotspot) HOTSPOT=1 ;;
    --web) WEB=1 ;;
    --no-web) WEB=0 ;;
    -*) echo "Onbekende optie: $arg" >&2; exit 1 ;;
    *) SERVER_URL="$arg" ;;
  esac
done
SRC="$(cd "$(dirname "$0")" && pwd)"

# ---------- Welk apparaat is dit? ----------

MODEL=""
[[ -r /proc/device-tree/model ]] && MODEL="$(tr -d '\0' < /proc/device-tree/model)"
[[ -z $MODEL && -r /sys/class/dmi/id/product_name ]] && MODEL="$(cat /sys/class/dmi/id/product_name)"
IS_PI=0
[[ $MODEL == Raspberry\ Pi* ]] && IS_PI=1
echo "==> Apparaat: ${MODEL:-onbekend} ($(uname -m))"
if [[ $MODEL == "Raspberry Pi Zero W"* || $MODEL == "Raspberry Pi Model B"* || $MODEL == "Raspberry Pi Model A"* ]]; then
  echo "    Let op: dit model is te traag voor de speler. Gebruik een Pi Zero 2 W, 3, 4 of 5." >&2
fi

# Waar instellingen en het wachtwoord staan. Op een Pi op de bootpartitie, zodat je ze met de
# SD-kaart in een laptop kunt lezen en wijzigen; elders in /etc/signage.
CONF_DIR=/etc/signage
if [[ $IS_PI -eq 1 ]]; then
  for dir in /boot/firmware /boot; do
    if [[ -f $dir/cmdline.txt ]]; then CONF_DIR=$dir; break; fi
  done
fi

# Hotspot: standaard aan op een Raspberry Pi; elders alleen met --hotspot (vereist NetworkManager en wifi).
if [[ $HOTSPOT == auto ]]; then
  HOTSPOT=$IS_PI
fi
if [[ $HOTSPOT -eq 1 ]] && ! systemctl is-active --quiet NetworkManager; then
  echo "    NetworkManager draait niet: de hotspot wordt overgeslagen." >&2
  HOTSPOT=0
fi

# Live webpagina's: alleen met --web, of als de speler dat al deed (opnieuw installeren houdt het zo).
WEB_DROPIN=/etc/systemd/system/signage-player.service.d/web.conf
if [[ $WEB == auto ]]; then
  WEB=0
  [[ -f $WEB_DROPIN ]] && WEB=1
fi
MEM_MB=$(( $(awk '/MemTotal/ {print $2}' /proc/meminfo) / 1024 ))
if [[ $WEB -eq 1 && $MEM_MB -lt 1500 ]]; then
  echo "    Dit apparaat heeft ${MEM_MB} MB geheugen; voor webpagina's is minstens 2 GB nodig (Pi 4/5 of mini-pc)." >&2
  echo "    De speler toont alleen video; webpagina-dia's worden een momentopname of overgeslagen." >&2
  WEB=0
fi

# ---------- Pakketten ----------

echo "==> Pakketten installeren"
apt-get update
apt-get install -y --no-install-recommends mpv v4l-utils python3 curl sudo iw fonts-inter ||
  apt-get install -y --no-install-recommends mpv v4l-utils python3 curl sudo iw

if [[ $WEB -eq 1 ]]; then
  echo "==> Browser voor live webpagina's (Chromium in cage)"
  apt-get install -y --no-install-recommends cage grim
  # Raspberry Pi OS noemt het pakket chromium-browser, Debian en nieuwere Pi OS chromium.
  apt-get install -y --no-install-recommends chromium || apt-get install -y --no-install-recommends chromium-browser
  apt-get install -y --no-install-recommends fonts-noto-color-emoji || true
fi

echo "==> Gebruiker en mappen"
id signage >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/signage --shell /usr/sbin/nologin signage
for group in video render audio input; do
  getent group "$group" >/dev/null && usermod -aG "$group" signage
done
install -d -o signage -g signage /var/lib/signage
install -d /etc/signage /opt/signage-player
rm -rf /opt/signage-player/signage_player /opt/signage-player/mpv /opt/signage-player/previous
cp -r "$SRC/signage_player" "$SRC/mpv" "$SRC/rollback.sh" /opt/signage-player/
chmod 755 /opt/signage-player/rollback.sh
# De speler werkt zijn eigen code bij (signage_player/ en mpv/) met updates van de server.
chown -R signage:signage /opt/signage-player
rm -f /var/lib/signage/update-pending /var/lib/signage/update-blocked

# HDMI-CEC: het eerste CEC-apparaat. Mini-pc's hebben er meestal geen; dan doet de speler niets met de tv.
CEC_DEVICE=/dev/cec0
for dev in /dev/cec*; do
  [[ -e $dev ]] && { CEC_DEVICE=$dev; break; }
done
[[ -e $CEC_DEVICE ]] || echo "    Geen HDMI-CEC gevonden: tv aan/uit volgens schema werkt niet op dit apparaat."

if [[ ! -f /etc/signage/player.json ]]; then
  cat > /etc/signage/player.json <<JSON
{
  "server_url": "${SERVER_URL}",
  "data_dir": "/var/lib/signage",
  "mpv_args": ["--vo=gpu", "--gpu-context=drm", "--hwdec=auto-safe"],
  "cec_device": "${CEC_DEVICE}",
  "password_file": "${CONF_DIR}/speler-wachtwoord.txt",
  "setup_port": 8080
}
JSON
fi
# Webpagina's aan of uit in player.json: mpv tekent in cage via Wayland in plaats van rechtstreeks (DRM).
python3 - "$WEB" <<'PY'
import json, sys
path = "/etc/signage/player.json"
conf = json.load(open(path))
web = sys.argv[1] == "1"
conf["web"] = web
conf["mpv_args"] = ["--vo=gpu", "--gpu-context=wayland" if web else "--gpu-context=drm", "--hwdec=auto-safe"]
json.dump(conf, open(path, "w"), indent=2)
PY
[[ -f $CONF_DIR/signage.txt ]] || printf '# Adres van de signage-server\nserver_url=%s\n' "$SERVER_URL" > "$CONF_DIR/signage.txt"

# Eén wachtwoord voor de hotspot én de instelpagina (poort 8080). Zet het op een sticker op de speler.
if [[ ! -s $CONF_DIR/speler-wachtwoord.txt ]]; then
  # Niet met tr </dev/urandom | head: tr krijgt dan SIGPIPE en door pipefail stopt het script hier zonder melding.
  python3 -c 'import secrets; a = "abcdefghijkmnpqrstuvwxyz23456789"; print("".join(secrets.choice(a) for _ in range(10)), end="")' \
    > "$CONF_DIR/speler-wachtwoord.txt"
fi
if [[ $CONF_DIR == /etc/signage ]]; then
  chown root:signage "$CONF_DIR/speler-wachtwoord.txt"
  chmod 640 "$CONF_DIR/speler-wachtwoord.txt"
fi
PASSWORD="$(tr -d '[:space:]' < "$CONF_DIR/speler-wachtwoord.txt")"

# ---------- Scherm: geen tekstconsole of cursor op de tv ----------

echo "==> Scherm instellen"
systemctl disable --now getty@tty1.service || true
KERNEL_ARGS="consoleblank=0 logo.nologo vt.global_cursor_default=0"
if [[ $IS_PI -eq 1 ]]; then
  grep -q "consoleblank=0" "$CONF_DIR/cmdline.txt" || sed -i "s/\$/ $KERNEL_ARGS/" "$CONF_DIR/cmdline.txt"
elif [[ -f /boot/armbianEnv.txt ]]; then
  if grep -q '^extraargs=' /boot/armbianEnv.txt; then
    grep -q "consoleblank=0" /boot/armbianEnv.txt || sed -i "s/^extraargs=.*/& $KERNEL_ARGS/" /boot/armbianEnv.txt
  else
    echo "extraargs=$KERNEL_ARGS" >> /boot/armbianEnv.txt
  fi
elif [[ -f /etc/default/grub ]] && command -v update-grub >/dev/null; then
  if ! grep -q "consoleblank=0" /etc/default/grub; then
    sed -i "s/^GRUB_CMDLINE_LINUX_DEFAULT=\"\\(.*\\)\"/GRUB_CMDLINE_LINUX_DEFAULT=\"\\1 $KERNEL_ARGS\"/" /etc/default/grub
    update-grub
  fi
else
  echo "    Onbekende bootloader: de tekstconsole blijft mogelijk zichtbaar tot de speler start."
fi

if [[ $HOTSPOT -eq 1 ]]; then
  echo "==> Hotspot voor wifi-instellingen (Comitup)"
  apt-get install -y comitup
  cat > /etc/comitup.conf <<CONF
# Zonder bekende wifi start de speler deze hotspot. Op je telefoon opent dan een pagina om wifi te kiezen.
ap_name: Signage-Setup-<nnnn>
ap_password: ${PASSWORD}
CONF
fi

echo "==> Dienst en nachtelijke herstart"
install -m 644 "$SRC/systemd/signage-player.service" /etc/systemd/system/signage-player.service
if [[ $WEB -eq 1 ]]; then
  # De speler start in cage (Wayland-kiosk) op tty1, zodat mpv en Chromium samen het scherm delen.
  install -d /etc/systemd/system/signage-player.service.d
  install -m 644 "$SRC/systemd/web.conf" "$WEB_DROPIN"
  install -m 644 "$SRC/systemd/pam-dialoop-cage" /etc/pam.d/dialoop-cage
else
  rm -f "$WEB_DROPIN" /etc/pam.d/dialoop-cage
fi
echo "0 4 * * * root /sbin/shutdown -r now" > /etc/cron.d/signage-reboot
# De beheerder kan de speler op afstand opnieuw laten opstarten; alleen dit ene commando mag.
echo "signage ALL=(root) NOPASSWD: /usr/bin/systemctl reboot" > /etc/sudoers.d/signage-reboot
chmod 440 /etc/sudoers.d/signage-reboot
# Wifi wijzigen vanaf de instelpagina: een hulpprogramma van root, met alleen deze opdrachten voor de speler.
install -m 755 -o root -g root "$SRC/wifi/dialoop-wifi" /usr/local/sbin/dialoop-wifi
echo "signage ALL=(root) NOPASSWD: $(printf '/usr/local/sbin/dialoop-wifi %s, ' status scan connect save)/usr/local/sbin/dialoop-wifi forget" \
  > /etc/sudoers.d/signage-wifi
chmod 440 /etc/sudoers.d/signage-wifi
# Hardware-watchdog: loopt het hele apparaat vast, dan start het vanzelf opnieuw op.
if [[ -e /dev/watchdog ]]; then
  mkdir -p /etc/systemd/system.conf.d
  printf '[Manager]\nRuntimeWatchdogSec=15s\n' > /etc/systemd/system.conf.d/dialoop-watchdog.conf
fi
systemctl daemon-reload
systemctl enable signage-player.service

echo
echo "Wachtwoord van de speler (instelpagina$([[ $HOTSPOT -eq 1 ]] && echo " en hotspot")): $PASSWORD"
echo "    Ook opgeslagen in $CONF_DIR/speler-wachtwoord.txt. Zet het op een sticker op de speler."
echo "    Een sticker met dit wachtwoord en een QR-code voor storingen maak je na het koppelen bij Spelers > Sticker maken."
[[ $WEB -eq 1 ]] && echo "Live webpagina's staan aan (Chromium in cage)."
echo "Klaar. Start opnieuw op met: sudo reboot"
