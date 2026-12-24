"""De speler zonder mpv (fb.py) op een nagebootst scherm: zo groot als dat van de Smart Clock, 480x800 en gedraaid."""

import os
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

try:
    from PIL import Image

    from signage_player import fb
except ImportError as err:  # gewone spelers hebben geen Pillow
    if os.environ.get("DIALOOP_KLOK_TEST"):
        raise
    raise unittest.SkipTest(f"Pillow ontbreekt: {err}") from err

from signage_player.agent import Player
from signage_player.plays import PlayCounter

from .test_agent import FakeCec, FakeServer, PlayerTestBase

CLOCK_DIR = Path(__file__).resolve().parent.parent / "clock"
RED, GREEN, BLUE, WHITE, BLACK = (255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 255), (0, 0, 0)


class FakeFramebuffer:
    """Onthoudt wat er op het scherm staat; `writes` telt hoe vaak het ververst is."""

    def __init__(self, width=480, height=800, raw_mode="RGBX"):
        self.width, self.height, self.raw_mode = width, height, raw_mode
        self.pix_fmt = "rgb0" if raw_mode == "RGBX" else "bgr0"
        self.frame = bytes(width * height * 4)
        self.writes = 0

    def write(self, frame):
        assert len(frame) == self.width * self.height * 4
        self.frame = bytes(frame)
        self.writes += 1


def make_clip(path: Path, colors: str, seconds: float = 0.5, size: str = "800x450") -> str:
    """Een clip met links de ene en rechts de andere kleur, zoals de server hem maakt."""
    left, right = colors.split("/")
    w, h = size.split("x")
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"color={left}:s={size}:r=30:d={seconds}",
         "-vf", f"drawbox=x={int(w) // 2}:y=0:w={int(w) // 2}:h={h}:color={right}:t=fill,format=yuv420p",
         "-c:v", "libx264", "-preset", "ultrafast", str(path)],
        check=True,
    )  # fmt: skip
    return str(path)


@unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg ontbreekt")
class FbPlayerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.TemporaryDirectory()
        root = Path(cls.dir.name)
        cls.a = make_clip(root / ("a" * 64 + ".mp4"), "red/blue")
        cls.b = make_clip(root / ("b" * 64 + ".mp4"), "lime/black")
        cls.big = make_clip(root / ("c" * 64 + ".mp4"), "red/blue", size="1920x1080")

    @classmethod
    def tearDownClass(cls):
        cls.dir.cleanup()

    def setUp(self):
        self.screen = FakeFramebuffer()
        self.player = fb.FbPlayer(self.screen)
        self.player.start()

    def tearDown(self):
        self.player.kill()

    def image(self) -> Image.Image:
        """Wat iemand ziet die voor de klok staat (800x480)."""
        return Image.frombytes("RGB", (480, 800), self.screen.frame, "raw", "RGBX").transpose(Image.Transpose.ROTATE_90)

    def wait(self, check, seconds=8):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if check():
                return
            time.sleep(0.02)
        self.fail("duurde te lang")

    def near(self, at, color, tolerance=12):
        return all(abs(a - b) <= tolerance for a, b in zip(self.image().getpixel(at), color))

    def test_beeld_staat_goed_gedraaid_met_zwarte_randen(self):
        self.player.command("loadfile", self.a, "replace")
        self.wait(lambda: self.near((100, 240), RED))
        self.assertTrue(self.near((700, 240), BLUE))
        self.assertTrue(self.near((400, 3), BLACK) and self.near((400, 477), BLACK))
        # Linksboven op het scherm is rechtsboven in de framebuffer (kolom 479 - 30, rij 5), bytes R, G, B, X.
        at = (5 * 480 + 449) * 4
        self.assertGreater(self.screen.frame[at], 240)
        self.assertLess(self.screen.frame[at + 2], 12)

    def test_gewone_clip_van_1920_past_ook(self):
        self.player.command("loadfile", self.big, "replace")
        self.wait(lambda: self.near((100, 240), RED) and self.near((700, 240), BLUE))
        self.assertTrue(self.near((400, 3), BLACK))

    def test_speelt_de_lijst_in_een_lus_en_telt_vertoningen(self):
        counter = PlayCounter(Path(self.dir.name) / "plays.json")
        counter.set_playlist([{"id": "dia-a", "sha256": "a" * 64, "durationMs": 500}, {"id": "dia-b", "sha256": "b" * 64, "durationMs": 500}], None)
        self.player.counter = counter
        self.player.command("loadfile", self.a, "replace")
        self.player.command("loadfile", self.b, "append")
        self.wait(lambda: self.near((100, 240), GREEN))
        self.assertEqual(self.player.get("path"), self.b)
        self.wait(lambda: self.near((100, 240), RED))
        self.wait(lambda: {p["slideId"] for p in counter.pending()} == {"dia-a", "dia-b"})

    def test_nieuwe_lijst_gaat_in_na_de_clip_van_nu(self):
        # Zoals agent.py het doet: de rest weg, de nieuwe erachter, en de oude eruit zodra hij klaar is.
        self.player.command("loadfile", self.a, "replace")
        self.wait(lambda: self.near((100, 240), RED))
        self.player.command("playlist-clear")
        self.player.command("loadfile", self.b, "append")
        self.assertEqual(self.player.get("path"), self.a)
        self.wait(lambda: self.player.get("playlist-pos") == 1)
        self.player.command("playlist-remove", 0)
        self.assertEqual((self.player.get("path"), self.player.get("playlist-pos")), (self.b, 0))
        self.wait(lambda: self.near((100, 240), GREEN))

    def test_afgebroken_clip_telt_niet(self):
        counter = mock.Mock()
        counter.slide_for.return_value = ("dia", 500)
        self.player.counter = counter
        self.player.command("loadfile", self.a, "replace")
        self.wait(lambda: self.near((100, 240), RED))
        self.player.stop()
        self.wait(lambda: self.near((100, 240), BLACK))
        self.assertTrue(self.player.get("idle-active"))
        counter.count.assert_not_called()

    def test_stilstaand_beeld_wordt_niet_steeds_opnieuw_getekend(self):
        self.player.command("loadfile", self.a, "replace")
        self.wait(lambda: self.near((100, 240), RED))
        writes = self.screen.writes
        first = self.player.get("time-pos")
        time.sleep(0.3)
        self.assertNotEqual(self.player.get("time-pos"), first)  # de bewaking in agent.py ziet dat hij loopt
        self.assertLessEqual(self.screen.writes - writes, 3)

    def test_kapotte_clip_houdt_de_rest_niet_tegen(self):
        broken = Path(self.dir.name) / "kapot.mp4"
        broken.write_bytes(b"geen video")
        self.player.command("loadfile", str(broken), "replace")
        self.player.command("loadfile", self.b, "append")
        self.wait(lambda: self.near((100, 240), GREEN))

    def test_scherm_uit_is_zwart_zonder_verlichting(self):
        light = Path(self.dir.name) / "brightness"
        light.write_text("140")
        self.player.backlight = fb.Backlight(light)
        self.player.command("loadfile", self.a, "replace")
        self.wait(lambda: self.near((100, 240), RED))
        with mock.patch.object(fb.Backlight, "autobright") as autobright:
            self.player.set_pause(True)
            self.wait(lambda: self.near((100, 240), BLACK))
            self.assertEqual(light.read_text(), "0")
            self.player.set_pause(False)
            self.wait(lambda: self.near((100, 240), RED))
            self.assertEqual(light.read_text(), "140")
            self.assertEqual([c.args[0] for c in autobright.call_args_list], ["STOP", "CONT"])

    def test_klok_in_de_balk_en_verborgen_op_een_dia(self):
        self.player.configure_clock(True, "footer", ["a" * 64], "klein", ["b" * 64])
        self.player.command("loadfile", self.a, "replace")
        self.wait(lambda: self.near((100, 240), RED))
        # De balk loopt op het scherm van y 390 tot 465; het midden van de klok staat op 400, 427.
        bar = self.image().crop((340, 395, 460, 460))
        self.assertIn(WHITE, set(bar.get_flattened_data() if hasattr(bar, "get_flattened_data") else bar.getdata()))
        self.player.configure_clock(True, "footer", ["a" * 64], "klein", ["a" * 64])
        self.wait(lambda: self.near((400, 427), BLUE, 40) or self.near((400, 427), RED, 40))

    def test_koppelcode_en_schermafbeelding(self):
        self.player.show_message("Voer deze code in bij Spelers op signage.voorbeeld.nl", "ABC234")
        self.wait(lambda: self.screen.writes and self.screen.frame != bytes(len(self.screen.frame)))
        target = Path(self.dir.name) / "scherm.jpg"
        self.wait(lambda: self.player.shown == self.player.message_frame)
        self.player.command("screenshot-to-file", str(target), "window")
        with Image.open(target) as img:
            self.assertEqual(img.size, (800, 480))
            self.assertGreater(img.convert("L").getextrema()[1], 240)
        self.player.clear_message()
        self.wait(lambda: self.screen.frame == bytes(len(self.screen.frame)))

    def test_start_opnieuw_na_kill(self):
        self.player.command("loadfile", self.a, "replace")
        self.player.kill()
        self.assertFalse(self.player.alive())
        self.assertTrue(self.player.get("idle-active"))
        self.player.start()
        self.player.command("loadfile", self.b, "replace")
        self.wait(lambda: self.near((100, 240), GREEN))


class DrawTest(unittest.TestCase):
    def test_melding_past_altijd(self):
        fonts = fb.Fonts()
        for code in ("", "ABC234"):
            img = fb.message_image((800, 480), "Een heel lange melding die niet op een regel past. " * 6, code, fonts)
            edge = [img.getpixel((x, y)) for y in range(480) for x in (0, 799)] + [img.getpixel((x, 479)) for x in range(800)]
            self.assertEqual(set(edge), {fb.BACKGROUND})

    def test_plek_van_de_klok(self):
        fonts = fb.Fonts()

        def center(position, screen, in_bar, size=(1920, 1080)):
            patch, (x, y) = fb.clock_patch(size, "12:34", position, screen, in_bar, fonts)
            return x + patch.width / 2, y + patch.height / 2

        x, y = center("footer", "liggend", True)
        self.assertAlmostEqual(x, 960, delta=2)
        self.assertAlmostEqual(y, 1020, delta=2)
        self.assertAlmostEqual(center("footer", "klein", True)[1], 990, delta=2)
        x, y = center("top-left", "staand-rechtsom", False)
        self.assertAlmostEqual(x, 64, delta=2)
        self.assertAlmostEqual(y, 1080 - 125, delta=2)
        # Onderin op een dia met balk: boven de balk.
        self.assertLess(center("bottom-right", "liggend", True)[1], 960)
        # Op het scherm van de klok staat de clip in het midden, met 15 pixels zwart erboven.
        self.assertAlmostEqual(center("footer", "klein", True, (800, 480))[1], 15 + 412.5, delta=2)


@unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg ontbreekt")
class FbWithAgentTest(PlayerTestBase):
    def test_van_koppelen_tot_spelen(self):
        """De echte hoofdlus met een nepserver en het nagebootste scherm."""
        import hashlib

        with tempfile.TemporaryDirectory() as tmp:
            clip = Path(make_clip(Path(tmp) / "x.mp4", "red/blue")).read_bytes()
        sha = hashlib.sha256(clip).hexdigest()
        screen = FakeFramebuffer()
        display = fb.FbPlayer(screen)
        player = Player(self.config, display, FakeCec())
        display.counter = player.plays
        display.start()
        self.addCleanup(display.kill)
        player.poll()
        self.assertEqual(display.message[1], "ABC234")

        FakeServer.extra_clips = {sha: clip}
        player.manifest = {
            "state": "active", "timezone": "Europe/Amsterdam", "screen": "klein", "schedule": None, "urgent": False,
            "clock": {"enabled": True, "position": "footer"},
            "clips": [{"id": "dia", "sha256": sha, "durationMs": 500, "url": f"/api/player/clips/{sha}.mp4", "footer": True}],
        }  # fmt: skip
        player.state["secret"] = FakeServer.known_secret
        FakeServer.paired = True
        player.download_missing(player.manifest["clips"])
        player.apply()
        player.apply_schedule()
        self.assertIsNone(display.message)
        end = time.monotonic() + 8
        while not player.plays.pending() and time.monotonic() < end:
            time.sleep(0.05)
        self.assertEqual(player.plays.pending()[0]["slideId"], "dia")
        self.assertEqual(player.current_clip(), sha)
        self.assertEqual(player.take_screenshot(), (True, None))
        self.assertTrue(FakeServer.screenshots[-1][1].startswith(b"\xff\xd8"))


class InstallTest(unittest.TestCase):
    def run_install(self, root: Path, *args):
        env = {**os.environ, "ROOT": str(root), "PATH": f"{root / 'bin'}:{os.environ['PATH']}"}
        return subprocess.run(["sh", str(CLOCK_DIR / "install.sh"), *args], env=env, capture_output=True, text=True, check=False)

    @unittest.skipUnless(os.geteuid() == 0, "alleen als root")
    def test_installeren_en_terugzetten(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for d in ("etc", "dev", "bin", "usr/share/zoneinfo/Europe"):
                (root / d).mkdir(parents=True)
            (root / "etc/alpine-release").write_text("3.24.2\n")
            (root / "dev/fb0").touch()
            (root / "usr/share/zoneinfo/Europe/Amsterdam").write_bytes(b"TZif2")
            (root / "bin/apk").write_text("#!/bin/sh\n")
            (root / "bin/apk").chmod(0o755)
            original = "# clockface\n::sysinit:/etc/clock/rcS\n::respawn:/usr/local/bin/clockface\n::respawn:/usr/local/bin/autobright\n"
            (root / "etc/inittab").write_text(original)

            self.assertNotEqual(self.run_install(root, "geen-adres").returncode, 0)
            for _ in range(2):  # opnieuw installeren mag niets dubbel doen
                done = self.run_install(root, "https://signage.voorbeeld.nl")
                self.assertEqual(done.returncode, 0, done.stderr)
            lines = (root / "etc/inittab").read_text().splitlines()
            self.assertIn("#dialoop# ::respawn:/usr/local/bin/clockface", lines)
            self.assertIn("::respawn:/usr/local/bin/autobright", lines)
            self.assertEqual(lines.count("::respawn:/opt/signage-player/start.sh"), 1)
            self.assertTrue((root / "opt/signage-player/signage_player/fb.py").exists())
            self.assertIn('"display": "fb"', (root / "etc/signage/player.json").read_text())
            self.assertEqual(len((root / "etc/signage/speler-wachtwoord.txt").read_text()), 10)

            self.assertEqual(self.run_install(root, "--terug").returncode, 0)
            self.assertEqual((root / "etc/inittab").read_text(), original)


if __name__ == "__main__":
    unittest.main()
