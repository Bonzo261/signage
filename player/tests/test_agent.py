import hashlib
import json
import tempfile
import threading
import unittest
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from signage_player.agent import Config, Player

CLIP = b"\x00\x00\x00\x18ftypisom" + b"x" * 1000
CLIP_SHA = hashlib.sha256(CLIP).hexdigest()


class FakeServer(BaseHTTPRequestHandler):
    """Gedraagt zich als de signage-server: eerst 'pending', na koppelen 'active'."""

    paired = False
    known_secret = "geheim"
    statuses = []

    def log_message(self, *args):
        pass

    def _json(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path == "/api/player/status":
            length = int(self.headers.get("content-length") or 0)
            FakeServer.statuses.append(json.loads(self.rfile.read(length)))
            self.send_response(204)
            self.end_headers()
            return
        self._json(200, {"playerId": "p1", "secret": self.known_secret, "pairingCode": "ABC234"})

    def do_GET(self):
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
                    "clips": [{"id": "s1", "sha256": CLIP_SHA, "durationMs": 3000, "url": f"/api/player/clips/{CLIP_SHA}.mp4", "footer": True}],
                    "clock": {"enabled": True, "position": "footer"},
                    "schedule": {"on": "07:00", "off": "21:00", "days": [1, 2, 3, 4, 5, 6, 7]},
                },
            )
        self.send_response(200)
        self.end_headers()
        self.wfile.write(CLIP)


class FakeMpv:
    def __init__(self):
        self.calls = []
        self.messages = []
        self.props = {"idle-active": True, "playlist-pos": 0}

    def command(self, *args):
        self.calls.append(args)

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

    def configure_clock(self, enabled, position, footer_clips=None):
        self.calls.append(("clock", enabled, position, tuple(footer_clips or ())))


class FakeCec:
    def __init__(self):
        self.calls = []

    def tv_on(self):
        self.calls.append("on")

    def tv_standby(self):
        self.calls.append("standby")


class AgentTest(unittest.TestCase):
    def setUp(self):
        FakeServer.paired = False
        FakeServer.statuses = []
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


if __name__ == "__main__":
    unittest.main()
