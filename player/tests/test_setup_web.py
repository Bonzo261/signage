import json
import os
import tempfile
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from signage_player.agent import Config, Player
from signage_player.setup_web import SetupServer, normalize_url
from tests.test_agent import FakeMpv


class FakeCec:
    def tv_on(self):
        pass

    def tv_standby(self):
        pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


opener = urllib.request.build_opener(NoRedirect)


class SetupWebTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.password_file = root / "speler-wachtwoord.txt"
        self.password_file.write_text("sticker123\n")
        self.config = Config(server_url="https://oud.example", data_dir=root / "data", password_file=self.password_file)
        self.config.data_dir.mkdir()
        self.mpv = FakeMpv()
        self.player = Player(self.config, self.mpv, FakeCec())
        self.checked = []
        self.reachable = True
        self.web = SetupServer(self.player, self.password_file, port=0, host="127.0.0.1", check=self.check)
        self.web.start()
        self.base = f"http://127.0.0.1:{self.web.port}"

    def tearDown(self):
        self.web.stop()
        self.tmp.cleanup()

    def check(self, url):
        self.checked.append(url)
        return None if self.reachable else "De server is niet bereikbaar (test)."

    def request(self, path, data=None, cookie=None):
        body = urllib.parse.urlencode(data).encode() if data is not None else None
        req = urllib.request.Request(self.base + path, data=body)
        if cookie:
            req.add_header("cookie", cookie)
        try:
            res = opener.open(req, timeout=5)
        except urllib.error.HTTPError as err:
            res = err
        return res.status, res.headers, res.read().decode()

    def login(self):
        status, headers, _ = self.request("/login", {"password": "sticker123"})
        self.assertEqual(status, 303)
        return headers["set-cookie"].split(";")[0]

    def test_zonder_inloggen_alleen_het_inlogformulier(self):
        status, _, body = self.request("/")
        self.assertEqual(status, 200)
        self.assertIn("Wachtwoord van de speler", body)
        self.assertNotIn("oud.example", body)
        status, headers, _ = self.request("/server", {"server_url": "https://nieuw.example"})
        self.assertEqual(status, 303)
        self.assertIsNone(self.player.pending_url)

    def test_fout_wachtwoord_en_blokkade(self):
        status, _, body = self.request("/login", {"password": "fout"})
        self.assertEqual(status, 401)
        self.assertIn("klopt niet", body)
        self.web.failures = [time.monotonic()] * 5
        status, _, body = self.request("/login", {"password": "sticker123"})
        self.assertEqual(status, 429)

    def test_serveradres_wijzigen_en_opnieuw_koppelen(self):
        cookie = self.login()
        status, _, body = self.request("/", cookie=cookie)
        self.assertIn("https://oud.example", body)

        self.player.state = {"secret": "s", "player_id": "p"}
        status, headers, _ = self.request("/server", {"server_url": "Nieuw.Example/ "}, cookie)
        self.assertEqual(self.checked, ["https://nieuw.example"])
        self.assertIn("Opgeslagen", urllib.parse.unquote(headers["location"]))
        self.assertTrue(self.player.apply_requests())
        self.assertEqual(self.player.config.server_url, "https://nieuw.example")
        self.assertEqual(self.player.server.base_url, "https://nieuw.example")
        self.assertEqual(self.player.state, {})
        self.assertEqual(json.loads(self.config.settings_file.read_text()), {"server_url": "https://nieuw.example"})

        # Onbereikbaar: niet opslaan, tenzij aangevinkt.
        self.reachable = False
        status, headers, _ = self.request("/server", {"server_url": "https://kapot.example"}, cookie)
        self.assertIn("Niet opgeslagen", urllib.parse.unquote(headers["location"]))
        self.assertFalse(self.player.apply_requests())
        self.request("/server", {"server_url": "https://kapot.example", "force": "1"}, cookie)
        self.assertTrue(self.player.apply_requests())
        self.assertEqual(self.player.config.server_url, "https://kapot.example")

        self.request("/repair", {}, cookie)
        self.assertTrue(self.player.apply_requests())

    def test_post_van_een_andere_site_geweigerd(self):
        cookie = self.login()
        req = urllib.request.Request(self.base + "/repair", data=b"", headers={"cookie": cookie, "origin": "https://kwaadaardig.example"})
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            opener.open(req, timeout=5)
        self.assertEqual(ctx.exception.code, 403)
        self.assertFalse(self.player.pending_repair)

    def test_uitloggen(self):
        cookie = self.login()
        self.request("/logout", {}, cookie)
        _, _, body = self.request("/", cookie=cookie)
        self.assertIn("Wachtwoord van de speler", body)


class ConfigTest(unittest.TestCase):
    def test_nieuwste_instelling_wint(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "data").mkdir()
            cfg = root / "player.json"
            cfg.write_text(json.dumps({"server_url": "https://json.example", "data_dir": str(root / "data")}))
            boot = root / "signage.txt"
            boot.write_text("server_url=https://boot.example\n")
            os.utime(boot, (1000, 1000))
            self.assertEqual(Config.load(cfg, boot).server_url, "https://boot.example")
            (root / "data" / "settings.json").write_text(json.dumps({"server_url": "https://web.example"}))
            self.assertEqual(Config.load(cfg, boot).server_url, "https://web.example")
            # signage.txt later aangepast (SD-kaart in een laptop): die wint weer.
            boot.write_text("server_url=https://later.example\n")
            os.utime(boot, (time.time() + 10, time.time() + 10))
            self.assertEqual(Config.load(cfg, boot).server_url, "https://later.example")


class NormalizeTest(unittest.TestCase):
    def test_adressen(self):
        self.assertEqual(normalize_url(" signage.example/ "), "https://signage.example")
        self.assertEqual(normalize_url("http://10.0.0.5:3000"), "http://10.0.0.5:3000")
        self.assertIsNone(normalize_url("ftp://x"))
        self.assertIsNone(normalize_url("https://a@b.example"))
        self.assertIsNone(normalize_url(""))


if __name__ == "__main__":
    unittest.main()
