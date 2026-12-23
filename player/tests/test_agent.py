import hashlib
import json
import tempfile
import threading
import unittest
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

from signage_player.agent import Config, Player

CLIP = b"\x00\x00\x00\x18ftypisom" + b"x" * 1000
CLIP_SHA = hashlib.sha256(CLIP).hexdigest()


class FakeServer(BaseHTTPRequestHandler):
    """Gedraagt zich als de signage-server: eerst 'pending', na koppelen 'active'."""

    paired = False
    known_secret = "geheim"
    statuses = []
    plays = []
    plays_status = 204
    command = None
    screenshots = []
    web = None
    capabilities = []
    plan = None
    # Inhoud van extra clips (sha256 -> bytes) naast CLIP.
    extra_clips = {}

    def log_message(self, *args):
        pass

    def _json(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path == "/api/player/screenshot":
            length = int(self.headers.get("content-length") or 0)
            FakeServer.screenshots.append((self.headers.get("content-type"), self.rfile.read(length)))
            self.send_response(204)
            self.end_headers()
            return
        if self.path == "/api/player/status":
            length = int(self.headers.get("content-length") or 0)
            FakeServer.statuses.append(json.loads(self.rfile.read(length)))
            self.send_response(204)
            self.end_headers()
            return
        if self.path == "/api/player/plays":
            length = int(self.headers.get("content-length") or 0)
            FakeServer.plays.append(json.loads(self.rfile.read(length))["plays"])
            self.send_response(FakeServer.plays_status)
            self.end_headers()
            return
        self._json(200, {"playerId": "p1", "secret": self.known_secret, "pairingCode": "ABC234"})

    def do_GET(self):
        FakeServer.capabilities.append(self.headers.get("x-player-capabilities"))
        if self.headers.get("authorization") != f"Bearer {self.known_secret}":
            return self._json(401, {"error": "onbekend"})
        if self.path == "/api/player/manifest":
            if not FakeServer.paired:
                return self._json(200, {"state": "pending", "pairingCode": "ABC234"})
            return self._json(
                200,
                {
                    "state": "active",
                    "name": "Tv",
                    "timezone": "Europe/Amsterdam",
                    "version": "v1",
                    "clips": [{"id": "s1", "sha256": CLIP_SHA, "durationMs": 3000, "url": f"/api/player/clips/{CLIP_SHA}.mp4", "footer": True, **({"web": FakeServer.web} if FakeServer.web else {})}],
                    "clock": {"enabled": True, "position": "footer"},
                    "schedule": {"on": "07:00", "off": "21:00", "days": [1, 2, 3, 4, 5, 6, 7]},
                    "command": FakeServer.command,
                    **({"plan": FakeServer.plan} if FakeServer.plan else {}),
                },
            )
        self.send_response(200)
        self.end_headers()
        sha = self.path.rsplit("/", 1)[-1].removesuffix(".mp4")
        self.wfile.write(FakeServer.extra_clips.get(sha, CLIP))


class FakeMpv:
    def __init__(self):
        self.calls = []
        self.messages = []
        self.props = {"idle-active": True, "playlist-pos": 0}

    def command(self, *args, timeout=3.0):
        self.calls.append(args)
        if args[0] == "screenshot-to-file":
            Path(args[1]).write_bytes(b"\xff\xd8jpeg")

    def kill(self):
        self.calls.append(("kill",))

    def start(self):
        self.calls.append(("start",))

    def get(self, prop, default=None):
        return self.props.get(prop, default)

    def show_message(self, text, code=""):
        self.messages.append(f"{code}\n{text}" if code else text)

    def clear_message(self):
        self.messages.append("")

    def stop(self):
        self.calls.append(("stop",))

    def set_pause(self, paused):
        self.calls.append(("pause", paused))

    def configure_clock(self, enabled, position, footer_clips=None, screen="liggend", hidden_clips=None):
        call = ("clock", enabled, position, tuple(footer_clips or ()))
        if screen != "liggend":
            call = (*call, screen)
        self.calls.append((*call, ("zonder klok", tuple(hidden_clips))) if hidden_clips else call)


class FakeCec:
    def __init__(self):
        self.calls = []

    def tv_on(self):
        self.calls.append("on")

    def tv_standby(self):
        self.calls.append("standby")


class PlayerTestBase(unittest.TestCase):
    """Nep-server, nep-mpv en nep-CEC voor elke test."""

    def setUp(self):
        FakeServer.paired = False
        FakeServer.statuses = []
        FakeServer.plays = []
        FakeServer.plays_status = 204
        FakeServer.command = None
        FakeServer.screenshots = []
        FakeServer.web = None
        FakeServer.capabilities = []
        FakeServer.plan = None
        FakeServer.extra_clips = {}
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), FakeServer)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.tmp = tempfile.TemporaryDirectory()
        url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.config = Config(server_url=url, data_dir=Path(self.tmp.name))
        self.mpv, self.cec = FakeMpv(), FakeCec()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmp.cleanup()


class AgentTest(PlayerTestBase):
    def test_toont_koppelcode_en_speelt_na_koppelen(self):
        player = Player(self.config, self.mpv, self.cec)
        player.poll()
        self.assertIn("ABC234", self.mpv.messages[-1])

        FakeServer.paired = True
        player.poll()
        player.apply()
        clip_file = Path(self.tmp.name) / "clips" / f"{CLIP_SHA}.mp4"
        self.assertEqual(clip_file.read_bytes(), CLIP)
        self.assertIn(("loadfile", str(clip_file), "replace"), self.mpv.calls)
        # Klok in de balk: de speler weet welke clips die balk hebben.
        self.assertIn(("clock", True, "footer", (CLIP_SHA,)), self.mpv.calls)

        # Status naar de server: welke clip er speelt en hoeveel er binnen zijn.
        self.mpv.props.update({"idle-active": False, "path": str(clip_file)})
        player.poll()
        self.assertEqual(FakeServer.statuses[-1]["clipSha"], CLIP_SHA)
        self.assertEqual((FakeServer.statuses[-1]["cached"], FakeServer.statuses[-1]["total"]), (1, 1))
        self.assertIsNone(FakeServer.statuses[-1]["error"])

        # Manifest blijft bewaard: na een herstart zonder server speelt hij gewoon door.
        self.httpd.shutdown()
        self.httpd.server_close()
        restarted = Player(self.config, FakeMpv(), FakeCec())
        restarted.poll()
        restarted.apply()
        self.assertIn(("loadfile", str(clip_file), "replace"), restarted.mpv.calls)

    def test_spoedmelding_schakelt_meteen_om(self):
        player = Player(self.config, self.mpv, self.cec)
        base = {"state": "active", "clock": {"enabled": False, "position": "top-right"}, "schedule": None}
        (Path(self.tmp.name) / "clips" / f"{CLIP_SHA}.mp4").write_bytes(CLIP)
        clip = {"id": "s1", "sha256": CLIP_SHA, "durationMs": 3000, "url": "x"}
        player.manifest = {**base, "version": "v1", "clips": [clip]}
        player.apply()
        self.mpv.props["idle-active"] = False
        # Gewone wijziging: huidige clip mag uitspelen.
        player.manifest = {**base, "version": "v2", "clips": [clip, clip]}
        player.apply()
        self.assertEqual(self.mpv.calls[-3][0], "playlist-clear")
        # Spoedmelding: meteen vervangen.
        player.manifest = {**base, "version": "v3", "urgent": True, "clips": [clip]}
        player.apply()
        self.assertEqual(self.mpv.calls[-1][2], "replace")
        # Einde spoedmelding: ook meteen terug.
        player.manifest = {**base, "version": "v4", "clips": [clip, clip]}
        player.apply()
        self.assertEqual(self.mpv.calls[-2][2], "replace")

    def test_klok_uit_op_sommige_dias(self):
        player = Player(self.config, self.mpv, self.cec)
        (Path(self.tmp.name) / "clips" / f"{CLIP_SHA}.mp4").write_bytes(CLIP)
        other = "b" * 64
        clips = [
            {"id": "s1", "sha256": CLIP_SHA, "durationMs": 3000, "url": "x", "footer": True, "clock": True},
            {"id": "s2", "sha256": other, "durationMs": 3000, "url": "y", "footer": False, "clock": False},
        ]
        player.manifest = {"state": "active", "version": "v1", "clock": {"enabled": True, "position": "bottom-right"}, "schedule": None, "clips": clips}
        player.apply()
        self.assertIn(("clock", True, "bottom-right", (CLIP_SHA,), ("zonder klok", (other,))), self.mpv.calls)

    def test_schema_zet_tv_uit_en_pauzeert(self):
        FakeServer.paired = True
        player = Player(self.config, self.mpv, self.cec)
        player.poll()
        player.apply_schedule(datetime(2026, 12, 16, 22, 0))
        self.assertEqual(self.cec.calls, ["standby"])
        self.assertIn(("pause", True), self.mpv.calls)
        player.apply_schedule(datetime(2026, 12, 17, 7, 30))
        self.assertEqual(self.cec.calls, ["standby", "on"])

    def test_opnieuw_aanmelden_als_server_speler_niet_kent(self):
        FakeServer.paired = True
        player = Player(self.config, self.mpv, self.cec)
        player.state = {"secret": "verkeerd", "player_id": "oud"}
        player.poll()
        self.assertEqual(player.state, {})
        player.poll()
        self.assertEqual(player.state["secret"], "geheim")

    def test_verkeerde_checksum_wordt_niet_gebruikt(self):
        FakeServer.paired = True
        player = Player(self.config, self.mpv, self.cec)
        orig = player.server.download

        def corrupt(url, secret, target, sha):
            orig(url, secret, target, "0" * 64)

        player.state = {"secret": "geheim"}
        player.server.download = corrupt
        player.poll()
        self.assertIsNone(player.manifest)
        self.assertEqual(list((Path(self.tmp.name) / "clips").iterdir()), [])


class PlanningTest(PlayerTestBase):
    """Op tijd wisselen van presentatie, zonder dat de server iets hoeft te zeggen."""

    # 2026-12-23 is een woensdag.
    MORNING = datetime(2026, 12, 23, 10, 0, tzinfo=ZoneInfo("Europe/Amsterdam"))
    EVENING = datetime(2026, 12, 23, 18, 0, tzinfo=ZoneInfo("Europe/Amsterdam"))

    def setUp(self):
        super().setUp()
        self.dinner = hashlib.sha256(b"diner").hexdigest()
        FakeServer.paired = True
        FakeServer.extra_clips = {self.dinner: b"diner"}
        FakeServer.plan = {
            "default": "dag",
            "windows": [{"playlist": "diner", "schedule": {"on": "17:00", "off": "22:00", "days": [1, 2, 3, 4, 5, 6, 7]}}],
            "playlists": [self.playlist("dag", CLIP_SHA), self.playlist("diner", self.dinner)],
        }

    @staticmethod
    def playlist(name, sha):
        clip = {"id": name, "sha256": sha, "durationMs": 3000, "url": f"/api/player/clips/{sha}.mp4", "footer": False, "clock": True}
        return {"id": name, "screen": "liggend", "clock": {"enabled": False, "position": "footer"}, "clips": [clip], "urgent": None}

    def file(self, sha):
        return Path(self.tmp.name) / "clips" / f"{sha}.mp4"

    def loaded(self, mpv):
        return [Path(c[1]).stem for c in mpv.calls if c[0] == "loadfile"]

    def test_wisselt_zonder_internet_ook_na_een_herstart(self):
        Player(self.config, self.mpv, self.cec).poll()
        # Ook de clip voor vanavond is al binnen.
        self.assertTrue(self.file(CLIP_SHA).exists() and self.file(self.dinner).exists())
        self.assertEqual((FakeServer.statuses[-1]["cached"], FakeServer.statuses[-1]["total"]), (2, 2))
        self.httpd.shutdown()
        self.httpd.server_close()

        mpv = FakeMpv()
        player = Player(self.config, mpv, FakeCec())
        player.poll()
        player.apply(self.MORNING)
        self.assertEqual(self.loaded(mpv), [CLIP_SHA])
        mpv.props["idle-active"] = False
        player.apply(self.MORNING)
        self.assertEqual(self.loaded(mpv), [CLIP_SHA])
        # Om 17:00 komt de dinerkaart erachter; de huidige dia speelt nog uit.
        player.apply(self.EVENING)
        self.assertEqual(self.loaded(mpv), [CLIP_SHA, self.dinner])
        self.assertEqual(mpv.calls[-1], ("loadfile", str(self.file(self.dinner)), "append"))
        player.apply(self.EVENING.replace(hour=22))
        self.assertEqual(self.loaded(mpv), [CLIP_SHA, self.dinner, CLIP_SHA])

    def test_wisselt_meteen_als_de_tv_uit_staat(self):
        player = Player(self.config, self.mpv, self.cec)
        player.poll()
        player.apply(self.MORNING)
        self.mpv.props["idle-active"] = False
        player.tv_on = False
        player.apply(self.EVENING)
        self.assertEqual(self.mpv.calls[-1], ("loadfile", str(self.file(self.dinner)), "replace"))

    def test_mislukte_download_voor_later_houdt_het_beeld_van_nu_niet_tegen(self):
        FakeServer.extra_clips = {self.dinner: b"kapot"}
        FakeServer.plan["windows"][0]["schedule"] = {"on": "00:00", "off": "00:00", "days": [self.other_day()]}
        FakeServer.command = {"id": "c9", "type": "tv-on"}
        player = Player(self.config, self.mpv, self.cec)
        player.poll()
        player.apply()
        self.assertEqual(self.loaded(self.mpv), [CLIP_SHA])
        self.assertIn("Downloaden mislukt", FakeServer.statuses[-1]["error"])
        self.assertEqual((FakeServer.statuses[-1]["cached"], FakeServer.statuses[-1]["total"]), (1, 2))
        # Opdrachten van de beheerder gaan gewoon door.
        self.assertTrue(FakeServer.statuses[-1]["commandDone"]["ok"])

    @staticmethod
    def other_day():
        """Een weekdag die vandaag en morgen niet is, zodat de test op elk moment klopt."""
        return (datetime.now().isoweekday() + 2) % 7 + 1

    def test_ruimt_op_wat_niet_meer_in_het_plan_staat(self):
        player = Player(self.config, self.mpv, self.cec)
        player.poll()
        FakeServer.plan = {"default": "dag", "windows": [], "playlists": [self.playlist("dag", CLIP_SHA)]}
        player.poll()
        self.assertEqual([f.name for f in (Path(self.tmp.name) / "clips").iterdir()], [f"{CLIP_SHA}.mp4"])


class PlaysTest(PlayerTestBase):
    """Vertoningen tellen en melden."""

    def test_meldt_vertoningen_en_onthoudt_ze_zonder_server(self):
        FakeServer.paired = True
        player = Player(self.config, self.mpv, self.cec)
        player.poll()
        player.apply()
        self.assertEqual(FakeServer.plays, [])
        slide = player.plays.slide_for(CLIP_SHA)
        self.assertEqual(slide, ("s1", 3000))
        player.plays.count(slide)
        player.plays.count(slide)
        # Een oudere server kent het nog niet: bewaren en later opnieuw.
        FakeServer.plays_status = 404
        player.poll()
        player.plays.save()
        self.assertEqual(len(FakeServer.plays), 1)
        player.poll()
        self.assertEqual(len(FakeServer.plays), 1)

        FakeServer.plays_status = 204
        restarted = Player(self.config, self.mpv, self.cec)
        restarted.poll()
        self.assertEqual([(p["slideId"], p["plays"], p["ms"]) for p in FakeServer.plays[-1]], [("s1", 2, 6000)])
        restarted.next_plays = 0
        restarted.poll()
        self.assertEqual(len(FakeServer.plays), 2)

    def test_vergeet_de_telling_bij_opnieuw_koppelen(self):
        player = Player(self.config, self.mpv, self.cec)
        player.plays.count(("s1", 3000))
        player.forget_pairing()
        self.assertEqual(player.plays.pending(), [])


if __name__ == "__main__":
    unittest.main()


class CommandTest(PlayerTestBase):
    """Opdrachten van de beheerder via het manifest."""

    def poll_with(self, command):
        FakeServer.paired = True
        FakeServer.command = command
        player = getattr(self, "player", None) or Player(self.config, self.mpv, self.cec)
        self.player = player
        player.poll()
        return player

    def test_schermafbeelding_wordt_geupload_en_gemeld(self):
        self.poll_with({"id": "c1", "type": "screenshot"})
        self.assertEqual(FakeServer.screenshots, [("image/jpeg", b"\xff\xd8jpeg")])
        self.assertEqual(FakeServer.statuses[-1]["commandDone"], {"id": "c1", "ok": True, "message": None})
        # Dezelfde opdracht in het volgende manifest wordt niet nog eens uitgevoerd.
        self.player.poll()
        self.assertEqual(len(FakeServer.screenshots), 1)
        self.assertIsNone(FakeServer.statuses[-1]["commandDone"])

    def test_meldt_het_wachtwoord_van_de_hotspot(self):
        self.config.password_file = self.config.data_dir / "speler-wachtwoord.txt"
        self.poll_with(None)
        self.assertIsNone(FakeServer.statuses[-1]["setupPassword"])
        self.config.password_file.write_text("ab3kx9mpq2\n")
        self.player.send_status(self.player.manifest)
        self.assertEqual(FakeServer.statuses[-1]["setupPassword"], "ab3kx9mpq2")

    def test_clips_opnieuw_downloaden(self):
        player = self.poll_with(None)
        clip = Path(self.tmp.name) / "clips" / f"{CLIP_SHA}.mp4"
        clip.write_bytes(b"kapot")
        FakeServer.command = {"id": "c2", "type": "clear-cache"}
        player.poll()
        self.assertEqual(clip.read_bytes(), CLIP)
        self.assertTrue(FakeServer.statuses[-1]["commandDone"]["ok"])

    def test_tv_met_de_hand_uit_tot_het_schema_omslaat(self):
        player = self.poll_with(None)
        player.apply_schedule(datetime(2026, 12, 17, 10, 0))
        self.assertEqual(self.cec.calls, ["on"])
        player.tv_override = (False, True)
        player.apply_schedule(datetime(2026, 12, 17, 11, 0))
        self.assertEqual(self.cec.calls, ["on", "standby"])
        # 's Avonds gaat hij volgens schema uit; de volgende ochtend weer gewoon aan.
        player.apply_schedule(datetime(2026, 12, 17, 22, 0))
        self.assertIsNone(player.tv_override)
        player.apply_schedule(datetime(2026, 12, 18, 8, 0))
        self.assertEqual(self.cec.calls, ["on", "standby", "on"])

    def test_herstarten_meldt_eerst_en_stopt_dan(self):
        FakeServer.paired = True
        FakeServer.command = {"id": "c3", "type": "restart"}
        player = Player(self.config, self.mpv, self.cec)
        with self.assertRaises(SystemExit):
            player.poll()
        self.assertEqual(FakeServer.statuses[-1]["commandDone"]["id"], "c3")
        # Na de herstart wordt dezelfde opdracht niet opnieuw uitgevoerd.
        again = Player(self.config, FakeMpv(), FakeCec())
        again.poll()
        self.assertEqual(again.state["last_command"], "c3")

    def test_opnieuw_opstarten_zonder_rechten_mislukt_netjes(self):
        from unittest import mock

        with mock.patch.object(Player, "may_reboot", return_value=False):
            self.poll_with({"id": "c4", "type": "reboot"})
        done = FakeServer.statuses[-1]["commandDone"]
        self.assertEqual((done["id"], done["ok"]), ("c4", False))
        self.assertIn("install.sh", done["message"])

    def test_vastgelopen_beeld_start_mpv_opnieuw(self):
        from unittest import mock

        player = self.poll_with(None)
        player.tv_on = True
        self.mpv.props.update({"idle-active": False, "pause": False, "time-pos": 3.2})
        with mock.patch("signage_player.agent.time.monotonic", side_effect=[1000.0, 1000.0, 1100.0]):
            player.check_playback()  # eerste meting
            player.check_playback()  # staat stil, timer start
            player.check_playback()  # 100 s later nog steeds stil
        self.assertIn(("kill",), self.mpv.calls)
        self.assertIn(("start",), self.mpv.calls)


class FakeBrowser:
    def __init__(self):
        self.calls = []
        self.url = None

    def show(self, url, zoom=1.0):
        self.calls.append(("show", url, zoom))
        self.url = url

    def stop(self):
        if self.url:
            self.calls.append(("stop",))
        self.url = None


class WebTest(PlayerTestBase):
    def active_player(self, browser):
        FakeServer.paired = True
        player = Player(self.config, self.mpv, self.cec, browser)
        player.poll()
        player.poll()
        player.apply()
        player.apply_schedule(datetime(2026, 12, 19, 12, 0))
        return player

    def test_speler_zonder_browser_meldt_alleen_video(self):
        self.active_player(None)
        self.assertEqual(set(FakeServer.capabilities), {"video,planning,plays"})

    def test_toont_webpagina_zolang_de_momentopname_speelt(self):
        FakeServer.web = {"url": "https://voorbeeld.nl/dashboard", "zoom": 1.5}
        browser = FakeBrowser()
        player = self.active_player(browser)
        self.assertEqual(set(FakeServer.capabilities), {"video,web,planning,plays"})
        # De momentopname-clip speelt: de pagina komt erboven.
        self.mpv.props.update({"idle-active": False, "path": str(player.clips_dir / f"{CLIP_SHA}.mp4")})
        player.sync_web()
        self.assertEqual(browser.calls, [("show", "https://voorbeeld.nl/dashboard", 1.5)])
        # Tv uit volgens schema: pagina dicht.
        player.tv_on = False
        player.sync_web()
        self.assertEqual(browser.calls[-1], ("stop",))
        # Een andere clip: geen pagina.
        player.tv_on = True
        player.sync_web()
        self.mpv.props["path"] = str(player.clips_dir / ("0" * 64 + ".mp4"))
        player.sync_web()
        self.assertEqual(browser.calls[-1], ("stop",))

    def test_clip_zonder_web_toont_geen_pagina(self):
        browser = FakeBrowser()
        player = self.active_player(browser)
        self.mpv.props.update({"idle-active": False, "path": str(player.clips_dir / f"{CLIP_SHA}.mp4")})
        player.sync_web()
        self.assertEqual(browser.calls, [])


class BrowserTest(unittest.TestCase):
    def test_start_en_stopt_de_browser(self):
        import os
        import stat

        from signage_player.browser import Browser, find_browser, web_capable

        with tempfile.TemporaryDirectory() as tmp:
            fake = Path(tmp) / "chromium"
            log = Path(tmp) / "args.txt"
            fake.write_text(f"#!/bin/sh\necho \"$@\" >> {log}\nexec sleep 30\n")
            fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
            self.assertEqual(find_browser(str(fake)), str(fake))
            self.assertIsNone(find_browser(str(Path(tmp) / "bestaat-niet")))
            self.assertFalse(web_capable(True, str(fake), {}))
            self.assertTrue(web_capable(True, str(fake), {"WAYLAND_DISPLAY": "wayland-0"}))
            self.assertFalse(web_capable(False, str(fake), {"WAYLAND_DISPLAY": "wayland-0"}))

            import time

            def started(n):
                for _ in range(50):
                    if log.exists() and log.read_text().count("--kiosk") >= n:
                        return
                    time.sleep(0.1)

            b = Browser(str(fake), Path(tmp) / "profiel")
            b.show("https://a.nl", 1.25)
            started(1)
            first = b.proc
            b.show("https://a.nl", 1.25)  # staat al open: niets doen
            self.assertIs(b.proc, first)
            b.show("https://b.nl", 1.0)
            started(2)
            self.assertIsNot(b.proc, first)
            self.assertIsNotNone(first.poll())
            b.stop()
            self.assertFalse(b.alive())
            lines = log.read_text().splitlines()
            self.assertIn("--force-device-scale-factor=1.25", lines[0])
            self.assertTrue(lines[0].endswith("https://a.nl"))
            self.assertTrue(lines[1].endswith("https://b.nl"))
