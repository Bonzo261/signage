#!/bin/sh
# Start de speler op een Lenovo Smart Clock met Alpine. /etc/inittab start dit script opnieuw als het stopt.
CODE=/opt/signage-player
LOG=/var/log/signage-player.log
[ "$(stat -c %s "$LOG" 2>/dev/null || echo 0)" -gt 1000000 ] && mv "$LOG" "$LOG.oud"
exec >> "$LOG" 2>&1
# Na een mislukte update de vorige versie terugzetten (zie signage_player/update.py).
bash "$CODE/rollback.sh"
cd "$CODE" || exit 1
python3 -m signage_player.agent --config /etc/signage/player.json --boot-config /etc/signage/signage.txt
# Stopt de speler meteen weer, wacht dan even: init probeert het anders vele keren per seconde.
sleep 2
