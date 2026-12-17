#!/usr/bin/env bash
# Draait vóór elke start van de speler (ExecStartPre). Na een automatische update telt dit de
# starts; is de nieuwe versie na drie pogingen nog niet goed gestart, dan komt de vorige terug.
set -u
DATA=${SIGNAGE_DATA:-/var/lib/signage}
CODE=${SIGNAGE_CODE:-/opt/signage-player}
MARKER="$DATA/update-pending"
[[ -f $MARKER ]] || exit 0
read -r count version < "$MARKER" || exit 0
count=$((count + 1))
echo "$count $version" > "$MARKER"
if (( count > 3 )) && [[ -d $CODE/previous ]]; then
  echo "Spelersoftware $version start niet; vorige versie terugzetten"
  for d in signage_player mpv; do
    if [[ -e $CODE/previous/$d ]]; then
      rm -rf "${CODE:?}/$d"
      mv "$CODE/previous/$d" "$CODE/$d"
    fi
  done
  rm -rf "$CODE/previous"
  echo "$version" > "$DATA/update-blocked"
  rm -f "$MARKER"
fi
exit 0
