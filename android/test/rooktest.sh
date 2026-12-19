#!/usr/bin/env bash
# Rooktest van de Android-speler in een emulator: koppelen, clips downloaden, afspelen, live webpagina,
# status melden en een schermafbeelding op afstand. Draait in .github/workflows/android.yml.
# Gebruik: rooktest.sh <apk> <werkmap>
set -euo pipefail
APK="$1"
OUT="$2"
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$OUT/beelden"

# Twee clips zoals de server ze maakt: H.264 1920x1080, 30 fps, zonder geluid.
ffmpeg -loglevel error -y -f lavfi -i "testsrc2=size=1920x1080:rate=30" -t 8 -c:v libx264 -profile:v high -level 4.1 -pix_fmt yuv420p "$OUT/clip1.mp4"
ffmpeg -loglevel error -y -f lavfi -i "smptebars=size=1920x1080:rate=30" -t 8 -c:v libx264 -profile:v high -level 4.1 -pix_fmt yuv420p "$OUT/clip2.mp4"

python3 "$HERE/mockserver.py" --port 8000 --clips "$OUT/clip1.mp4" "$OUT/clip2.mp4" --out "$OUT" > "$OUT/server.log" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true' EXIT

adb install -r "$APK"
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

echo "::group::Logcat (Dialoop)"
adb logcat -d -s Dialoop:V AndroidRuntime:E ExoPlayerImplInternal:E MediaCodecVideoRenderer:E | tail -200 || true
echo "::endgroup::"
echo "::group::Nepserver"
cat "$OUT/server.log"
echo "::endgroup::"

fail=0
grep -q "caps=video,web" "$OUT/requests.log" || { echo "FOUT: speler meldt geen video,web"; fail=1; }
grep -q '"clipSha": "[0-9a-f]' "$OUT/status.jsonl" 2>/dev/null || { echo "FOUT: speler meldt geen spelende clip"; fail=1; }
grep -q '"commandDone": {"id": "shot1", "ok": true' "$OUT/status.jsonl" 2>/dev/null || { echo "FOUT: schermafbeelding niet gemeld als gelukt"; fail=1; }
[ -s "$OUT/screenshot.jpg" ] || { echo "FOUT: geen schermafbeelding ontvangen"; fail=1; }
exit $fail
