"""clock/ombouwen.sh met een nagebootste lck en adb: welke stappen lck krijgt, en wat er daarna op de klok gebeurt."""

import json
import os
import platform
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "clock" / "ombouwen.sh"
SKIPPED = ["kiosk-install", "kiosk-grants", "kiosk-settings", "casting-helper", "clock-touch", "verify"]

LCK = """#!/usr/bin/env bash
echo "lck $*" >> "$LOG"
[ -z "${LCK_FAIL:-}" ] || exit 1
python3 - "progress/$5.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
data.update(done=data["done"] + ["keyboard"], ip="192.0.2.7")
json.dump(data, open(sys.argv[1], "w"))
PY
"""
ADB = """#!/usr/bin/env bash
echo "adb $*" >> "$LOG"
case "$*" in
  *get-state) echo device ;;
  *ro.product.device) echo "${DEVICE:-mt8167s_som}" ;;
  *dumpsys*) echo "${OWNER:-}" ;;
  *set-device-owner*) echo "${DPM:-Success: Device owner set}" ;;
  *install*) echo Success ;;
esac
"""
CURL = """#!/usr/bin/env bash
echo "curl $*" >> "$LOG"
while [ $# -gt 0 ]; do [ "$1" = -o ] && echo apk > "$2"; shift; done
"""


@unittest.skipUnless(shutil.which("bash") and shutil.which("unzip"), "bash en unzip nodig")
@unittest.skipUnless((platform.system(), platform.machine()) == ("Linux", "x86_64"), "alleen op een Linux-pc")
class Ombouwen(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name) / "werk"
        self.log = Path(tmp.name) / "log"
        self.rules = Path(tmp.name) / "51-lck.rules"
        self.rules.write_text("regel")
        self.bin = Path(tmp.name) / "bin"
        assets = self.work / "lck-0.1.12/lck/_internal/assets/linux"
        assets.mkdir(parents=True)
        (assets / "51-lck.rules").write_text("regel")
        for path, text in [
            (self.work / "lck-0.1.12/lck/lck", LCK),
            (self.work / "cache/platform-tools-linux/platform-tools/adb", ADB),
            (self.bin / "curl", CURL),
        ]:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
            path.chmod(0o755)

    def run_script(self, answers="keuken\n", **env):
        self.log.write_text("")
        r = subprocess.run(
            ["bash", str(SCRIPT), "https://signage.voorbeeld.nl"],
            input=answers,
            capture_output=True,
            text=True,
            timeout=60,
            env={**os.environ, "PATH": f"{self.bin}:{os.environ['PATH']}", "LOG": str(self.log), "DIALOOP_KLOK_MAP": str(self.work),
                 "DIALOOP_KLOK_RULES": str(self.rules), "DIALOOP_KLOK_WACHT": "0", **env},
        )
        return r, self.log.read_text()

    def test_zet_dialoop_erop_na_het_ombouwen(self):
        r, log = self.run_script()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        done = json.loads((self.work / "progress/keuken.json").read_text())["done"]
        self.assertEqual(done, [*SKIPPED, "keyboard"])
        steps = [log.index(s) for s in ("lck setup", "https://signage.voorbeeld.nl/apk", "192.0.2.7:5555 install -r", "set-device-owner nl.dialoop.speler/.KioskAdmin", "--es server https://signage.voorbeeld.nl")]
        self.assertEqual(steps, sorted(steps))
        self.assertIn("koppelcode", r.stdout)

        # Dezelfde naam nog een keer: eerst vragen, en de beheerder niet opnieuw instellen.
        r, log = self.run_script("keuken\nnee\n")
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(log, "")
        r, log = self.run_script("keuken\nja\n", OWNER="Device Owner:\n  admin=ComponentInfo{nl.dialoop.speler/nl.dialoop.speler.KioskAdmin}")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertNotIn("set-device-owner", log)

    def test_gaat_verder_waar_lck_was(self):
        (self.work / "progress").mkdir()
        (self.work / "progress/keuken.json").write_text(json.dumps({"done": ["prerequisites", "backup"], "serial": "abc", "wifi_ready": True}))
        r, log = self.run_script(LCK_FAIL="1")
        self.assertNotEqual(r.returncode, 0)
        self.assertNotIn("adb", log)
        self.assertEqual(json.loads((self.work / "progress/keuken.json").read_text()), {"done": ["prerequisites", "backup", *SKIPPED], "serial": "abc", "wifi_ready": True})

    def test_blijft_van_andere_apparaten_af(self):
        r, log = self.run_script(DEVICE="telefoon")
        self.assertNotEqual(r.returncode, 0)
        self.assertNotIn("install", log)

    def test_meldt_als_beheerder_worden_mislukt(self):
        r, log = self.run_script(DPM="Error: Not allowed to set the device owner")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("Not allowed", r.stderr)
        self.assertFalse((self.work / "progress/keuken.dialoop").exists())

    def test_vreemde_naam(self):
        r, log = self.run_script("../weg\n")
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(log, "")


if __name__ == "__main__":
    unittest.main()
