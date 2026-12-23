#!/usr/bin/env bash
# Rooktest van de Android-speler in een emulator: koppelen, clips downloaden, afspelen, live webpagina,
# status melden, een schermafbeelding op afstand en de app bijwerken vanaf de server. Draait in .github/workflows/android.yml.
# Gebruik: rooktest.sh <apk> <werkmap> <nieuwere apk>
set -euo pipefail
APK="$1"
OUT="$2"
UPDATE="$3"
APP=nl.dialoop.speler
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$OUT/beelden"

# Twee clips zoals de server ze maakt: H.264 1920x1080, 30 fps, zonder geluid.
ffmpeg -loglevel error -y -f lavfi -i "testsrc2=size=1920x1080:rate=30" -t 8 -c:v libx264 -profile:v high -level 4.1 -pix_fmt yuv420p "$OUT/clip1.mp4"
ffmpeg -loglevel error -y -f lavfi -i "smptebars=size=1920x1080:rate=30" -t 8 -c:v libx264 -profile:v high -level 4.1 -pix_fmt yuv420p "$OUT/clip2.mp4"

version_code() { adb shell dumpsys package "$APP" | grep -o 'versionCode=[0-9]*' | head -1 | cut -d= -f2; }

adb install -r "$APK"
OLD_CODE="$(version_code)"
NEW_CODE=$((OLD_CODE + 1))

python3 "$HERE/mockserver.py" --update "$UPDATE" --update-code "$NEW_CODE" --port 8000 --clips "$OUT/clip1.mp4" "$OUT/clip2.mp4" --out "$OUT" > "$OUT/server.log" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true' EXIT

adb logcat -c || true
adb shell am start -n nl.dialoop.speler/.PlayerActivity --es server http://10.0.2.2:8000

shot() {
  adb exec-out screencap -p > "$OUT/beelden/$1.png" || true
}

sleep 20
shot 1-koppelcode

# Wachten op de schermafbeelding die de speler zelf maakt (opdracht van de server), hoogstens 4 minuten.
for i in $(seq 1 48); do
  [ -f "$OUT/screenshot.jpg" ] && break
  if [ $((i % 2)) -eq 0 ]; then shot "2-speelt-$i"; fi
  sleep 5
done
shot 3-einde

# ---------- Bijwerken ----------

# Tikt op de knop met precies deze tekst (hoofdletters maken niet uit); schuift naar beneden
# zolang de knop nog niet in beeld is.
tap() {
  local xy size
  size="$(adb shell wm size | grep -oE '[0-9]+x[0-9]+' | tail -1)"
  # Het scherm ligt: de korte kant is de hoogte.
  local a="${size%x*}" b="${size#*x}"
  local h=$((a < b ? a : b)) w=$((a < b ? b : a))
  for _ in $(seq 1 10); do
    adb shell "rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml" || true
    xy="$(adb exec-out cat /sdcard/ui.xml | python3 "$HERE/zoekknop.py" "$@" || true)"
    if [ -n "$xy" ]; then
      # shellcheck disable=SC2086
      adb shell input tap $xy
      return 0
    fi
    adb shell input swipe $((w / 2)) $((h * 70 / 100)) $((w / 2)) $((h * 45 / 100)) 500
    sleep 1
  done
  echo "Knop niet gevonden: $*"
  adb exec-out cat /sdcard/ui.xml || true
  return 1
}

# Wacht tot de nieuwe versie geinstalleerd is en zich na het bijwerken vanzelf weer bij de server meldt.
wait_updated() {
  for _ in $(seq 1 30); do
    if [ "$(version_code)" = "$NEW_CODE" ] && grep -q "manifest .*agent=android-rooktest" "$OUT/requests.log"; then return 0; fi
    sleep 3
  done
  echo "Versiecode is $(version_code), verwacht $NEW_CODE"
  return 1
}

update_fail=0
# 1. Gewoon apparaat: Android vraagt om een bevestiging.
adb shell appops set "$APP" SYSTEM_ALERT_WINDOW allow
adb shell appops set "$APP" REQUEST_INSTALL_PACKAGES allow
adb shell am start -n "$APP/.PlayerActivity"
# Tijd voor de afspeellijst zonder live webpagina (na de lopende clip van 8 seconden).
sleep 25
adb shell input keyevent KEYCODE_MENU
sleep 5
shot 4-instellingen
tap Bijwerken || update_fail=1
sleep 8
shot 5-bevestigen
tap Install Update || update_fail=1
wait_updated || { echo "FOUT: bijwerken met bevestiging mislukt"; update_fail=1; }
sleep 5
shot 6-na-bijwerken

# 2. Kioskmodus: zonder bevestiging.
adb uninstall "$APP"
mv "$OUT/requests.log" "$OUT/requests-1.log"
adb install "$APK"
adb shell dpm set-device-owner "$APP/.KioskAdmin"
adb shell am start -n "$APP/.PlayerActivity" --es server http://10.0.2.2:8000
sleep 25
adb shell input keyevent KEYCODE_MENU
sleep 5
tap Bijwerken || update_fail=1
wait_updated || { echo "FOUT: bijwerken in kioskmodus mislukt"; update_fail=1; }
sleep 5
shot 7-kiosk-na-bijwerken

echo "::group::Logcat (Dialoop)"
adb logcat -d -s Dialoop:V AndroidRuntime:E ExoPlayerImplInternal:E MediaCodecVideoRenderer:E | tail -200 || true
echo "::endgroup::"
echo "::group::Nepserver"
cat "$OUT/server.log"
echo "::endgroup::"

fail=$update_fail
grep -q "caps=video,web" "$OUT/requests-1.log" || { echo "FOUT: speler meldt geen video,web"; fail=1; }
grep -q '"clipSha": "[0-9a-f]' "$OUT/status.jsonl" 2>/dev/null || { echo "FOUT: speler meldt geen spelende clip"; fail=1; }
grep -q '"commandDone": {"id": "shot1", "ok": true' "$OUT/status.jsonl" 2>/dev/null || { echo "FOUT: schermafbeelding niet gemeld als gelukt"; fail=1; }
[ -s "$OUT/screenshot.jpg" ] || { echo "FOUT: geen schermafbeelding ontvangen"; fail=1; }
exit $fail
