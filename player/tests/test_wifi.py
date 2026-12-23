import importlib.machinery
import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from tests.test_setup_web import SetupWebTest

HELPER = Path(__file__).resolve().parent.parent / "wifi" / "dialoop-wifi"


def load_helper():
    loader = importlib.machinery.SourceFileLoader("dialoop_wifi", str(HELPER))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader("dialoop_wifi", loader))
    loader.exec_module(module)
    return module


SCAN = """BSS 11:11:11:11:11:11(on wlan0) -- associated
\tcapability: ESS Privacy (0x0411)
\tsignal: -40.00 dBm
\tSSID: Thuis
\tRSN:\t * Version: 1
\t\t * Authentication suites: PSK SAE
BSS 22:22:22:22:22:22(on wlan0)
\tcapability: ESS (0x0401)
\tsignal: -60.00 dBm
\tSSID: Caf\\xc3\\xa9 gast
BSS 33:33:33:33:33:33(on wlan0)
\tcapability: ESS Privacy (0x0411)
\tsignal: -70.00 dBm
\tSSID: Kantoor
\tRSN:\t * Version: 1
\t\t * Authentication suites: IEEE 802.1X
BSS 44:44:44:44:44:44(on wlan0)
\tcapability: ESS Privacy (0x0411)
\tsignal: -80.00 dBm
\tSSID: Thuis
\tRSN:\t * Version: 1
\t\t * Authentication suites: PSK
BSS 55:55:55:55:55:55(on wlan0)
\tcapability: ESS Privacy (0x0411)
\tsignal: -65.00 dBm
\tSSID: Nieuw
\tRSN:\t * Version: 1
\t\t * Authentication suites: PSK
BSS 66:66:66:66:66:66(on wlan0)
\tsignal: -50.00 dBm
\tSSID: \\x00\\x00\\x00
"""


class FakeSystem:
    """Speelt nmcli, iw, systemctl en curl na, met een Pi die op 'Thuis' zit."""

    def __init__(self, helper):
        self.helper = helper
        self.profiles = {"u-thuis": ("Thuis", "infrastructure"), "u-hotspot": ("Signage-Setup-1", "ap")}
        self.active = "u-thuis"
        self.comitup = True
        self.up_error = {}  # ssid -> foutmelding van nmcli
        self.server_ok = True
        self.log = []

    def run(self, *cmd, timeout=20):
        code, out, err = self.answer(cmd)
        return subprocess.CompletedProcess(cmd, code, out, err)

    def answer(self, cmd):
        line = " ".join(cmd)
        if line == "nmcli -t -f DEVICE,TYPE device":
            return 0, "eth0:ethernet\nwlan0:wifi\np2p-dev-wlan0:wifi-p2p\n", ""
        if line == "nmcli -t -f UUID,TYPE connection show":
            return 0, "u-kabel:802-3-ethernet\n" + "".join(f"{u}:802-11-wireless\n" for u in self.profiles), ""
        if "GENERAL.CON-UUID" in cmd:
            return 0, f"{self.active}\n", ""
        if "802-11-wireless.ssid,802-11-wireless.mode" in cmd:
            ssid, mode = self.profiles[cmd[-1]]
            return 0, f"{ssid}\n{mode}\n", ""
        if cmd[0] == "iw":
            return 0, SCAN, ""
        if cmd[:2] == ("systemctl", "is-active"):
            return (0 if cmd[-1] == "comitup" and self.comitup else 3), "", ""
        if cmd[:3] == ("nmcli", "connection", "load"):
            text = Path(cmd[-1]).read_text()
            uuid = next(x[5:] for x in text.splitlines() if x.startswith("uuid="))
            ssid = bytes(int(b) for b in next(x[5:] for x in text.splitlines() if x.startswith("ssid=")).split(";") if b).decode()
            self.profiles[uuid] = (ssid, "infrastructure")
            return 0, "", ""
        if cmd[:4] == ("nmcli", "connection", "show", "uuid"):
            return (0 if cmd[-1] in self.profiles else 10), "", ""
        if "delete" in cmd:
            self.profiles.pop(cmd[-1])
            if self.active == cmd[-1]:
                self.active = ""
            return 0, "", ""
        if "up" in cmd:
            # Comitup mag tijdens het wisselen niet meedoen.
            assert not self.comitup
            ssid = self.profiles[cmd[-1]][0]
            self.log.append(f"up {ssid}")
            if ssid in self.up_error:
                self.active = ""
                return 4, "", self.up_error[ssid]
            self.active = cmd[-1]
            return 0, "", ""
        if cmd[0] == "curl":
            return (0 if self.server_ok else 7), "", ""
        if line in ("systemctl stop comitup", "systemctl start comitup"):
            self.comitup = cmd[1] == "start"
            return 0, "", ""
        if line == "nmcli radio wifi on" or "down" in cmd:
            return 0, "", ""
        raise AssertionError(f"onverwachte opdracht: {line}")

    def ssids(self):
        return sorted(ssid for ssid, mode in self.profiles.values() if mode != "ap")

    def connected(self):
        return self.profiles[self.active][0] if self.active else None


class HelperTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.h = load_helper()
        self.h.PROFILE_DIR = Path(self.tmp.name) / "profielen"
        self.h.RUN_DIR = Path(self.tmp.name) / "run"
        self.h.RESULT_FILE = self.h.RUN_DIR / "result.json"
        self.h.CHECK_SECONDS = 0
        self.h.time.sleep, sleep = lambda _: None, self.h.time.sleep
        self.addCleanup(setattr, self.h.time, "sleep", sleep)
        self.sys = FakeSystem(self.h)
        self.h.run = self.sys.run

    def switch(self, ssid, password="", **extra):
        return self.h.switch({"ssid": ssid, "password": password, "check_url": "https://server.example", **extra})

    def fails(self, text, ssid, password="", **extra):
        with self.assertRaises(self.h.WifiError) as ctx:
            self.switch(ssid, password, **extra)
        self.assertIn(text, str(ctx.exception))
        # Altijd: de hotspotdienst draait weer.
        self.assertTrue(self.sys.comitup)

    def test_scan(self):
        nets = self.h.scan("wlan0")
        self.assertEqual([(n["ssid"], n["security"]) for n in nets],
                         [("Thuis", "psk"), ("Café gast", "open"), ("Nieuw", "psk"), ("Kantoor", "enterprise")])
        self.assertEqual(nets[0]["strength"], 100)

    def test_wisselen_vervangt_het_oude_netwerk(self):
        self.assertIn("Nieuw", self.switch("Nieuw", "geheim1234"))
        self.assertEqual(self.sys.connected(), "Nieuw")
        self.assertEqual(self.sys.ssids(), ["Nieuw"])
        self.assertTrue(self.sys.comitup)

    def test_oude_netwerk_bewaren(self):
        self.switch("Nieuw", "geheim1234", keep_old=True)
        self.assertEqual(self.sys.ssids(), ["Nieuw", "Thuis"])

    def test_fout_wachtwoord_gaat_terug(self):
        self.sys.up_error["Nieuw"] = "Error: Connection activation failed: (7) Secrets were required, but not provided."
        self.fails("wachtwoord niet", "Nieuw", "verkeerd1")
        self.assertEqual(self.sys.connected(), "Thuis")
        self.assertEqual(self.sys.ssids(), ["Thuis"])

    def test_server_niet_bereikbaar_gaat_terug_tenzij_afgedwongen(self):
        self.sys.server_ok = False
        self.fails("server", "Nieuw", "geheim1234")
        self.assertEqual((self.sys.connected(), self.sys.ssids()), ("Thuis", ["Thuis"]))
        self.switch("Nieuw", "geheim1234", force=True)
        self.assertEqual(self.sys.connected(), "Nieuw")

    def test_vanaf_de_hotspot(self):
        self.sys.active = "u-hotspot"
        self.sys.up_error["Nieuw"] = "secrets were required"
        self.fails("wachtwoord", "Nieuw", "verkeerd1")
        self.assertEqual(self.sys.log, ["up Nieuw"])
        self.sys.up_error.clear()
        self.switch("Nieuw", "geheim1234")
        # De hotspot en andere bewaarde netwerken blijven staan.
        self.assertEqual(self.sys.ssids(), ["Nieuw", "Thuis"])
        self.assertIn("u-hotspot", self.sys.profiles)

    def test_bewaard_netwerk_zonder_wachtwoord_opnieuw_te_kiezen(self):
        self.sys.profiles["u-nieuw"] = ("Nieuw", "infrastructure")
        self.sys.up_error["Nieuw"] = "network could not be found"
        self.fails("niet gevonden", "Nieuw")
        self.assertEqual((self.sys.connected(), self.sys.ssids()), ("Thuis", ["Nieuw", "Thuis"]))
        self.sys.up_error.clear()
        self.switch("Nieuw")
        self.assertEqual(self.sys.active, "u-nieuw")

    def test_nieuw_wachtwoord_voor_hetzelfde_netwerk(self):
        self.switch("Thuis", "nieuwgeheim")
        self.assertEqual(self.sys.ssids(), ["Thuis"])
        self.assertNotEqual(self.sys.active, "u-thuis")

    def test_verkeerde_beveiliging_zonder_de_verbinding_te_verbreken(self):
        self.fails("wachtwoord nodig", "Nieuw")
        self.fails("geen wachtwoord", "Café gast", "geheim1234")
        self.fails("beveiliging", "Kantoor", "geheim1234")
        self.fails("8 tot 63", "Nieuw", "kort")
        self.fails("8 tot 63", "Nieuw", "geheim\npsk=x")
        self.fails("Kies een netwerk", "x" * 33, "geheim1234")
        self.assertEqual(self.sys.log, [])

    def test_bewaren_en_vergeten(self):
        self.h.save({"ssid": "Zwembad", "password": "geheim1234"})
        self.h.save({"ssid": "Zwembad", "password": "geheim5678"})
        self.assertEqual((self.sys.connected(), self.sys.ssids()), ("Thuis", ["Thuis", "Zwembad"]))
        with self.assertRaises(self.h.WifiError):
            self.h.save({"ssid": "Thuis", "password": "geheim1234"})
        for uuid in ("u-thuis", "u-hotspot", "u-kabel"):  # in gebruik, hotspot, geen wifi
            with self.assertRaises(self.h.WifiError):
                self.h.forget({"uuid": uuid})
        self.h.forget({"uuid": next(u for u, p in self.sys.profiles.items() if p[0] == "Zwembad")})
        self.assertEqual(self.sys.ssids(), ["Thuis"])

    def test_profielbestand(self):
        uuid = self.h.add_profile("Café; a", " a\\b c", "psk")
        path = self.h.PROFILE_DIR / f"dialoop-{uuid}.nmconnection"
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertIn("psk=\\sa\\\\b\\sc\n", path.read_text())

    def test_resultaat_op_de_achtergrond(self):
        request = self.h.RUN_DIR / "request.json"
        self.h.write_private(request, json.dumps({"ssid": "Nieuw", "password": "kort"}))
        self.h.background(request)
        self.assertFalse(request.exists())
        last = self.h.status()["last"]
        self.assertEqual((last["state"], last["ssid"]), ("failed", "Nieuw"))
        self.assertNotIn("kort\"", self.h.RESULT_FILE.read_text())


class FakeWifi:
    def __init__(self):
        self.calls = []
        self.has_helper = True
        self.error = None
        self.last = None

    def installed(self):
        return self.has_helper

    def call(self, command, data=None):
        if command == "status":
            thuis = {"uuid": "u1", "ssid": "Thuis", "hotspot": False}
            return {"current": thuis, "saved": [thuis, {"uuid": "u2", "ssid": "Zwembad", "hotspot": False}], "last": self.last}
        if command == "scan":
            return {"networks": [{"ssid": "Thuis", "strength": 90, "security": "psk"},
                                 {"ssid": "<b>'Buren'</b>", "strength": 60, "security": "psk"},
                                 {"ssid": "Kantoor", "strength": 50, "security": "enterprise"}]}
        self.calls.append((command, data))
        return {"error": self.error} if self.error else {}


class WifiPageTest(SetupWebTest):
    def setUp(self):
        super().setUp()
        self.wifi = self.web.wifi = FakeWifi()

    def test_wifipagina(self):
        status, _, body = self.request("/wifi")
        self.assertIn("Wachtwoord van de speler", body)  # eerst inloggen
        self.request("/wifi", {"ssid": "X"})
        self.assertEqual(self.wifi.calls, [])

        cookie = self.login()
        _, _, body = self.request("/wifi", cookie=cookie)
        self.assertIn("Verbonden met Thuis", body)
        self.assertNotIn("<b>'Buren'", body)
        self.assertIn("value='&lt;b&gt;&#x27;Buren&#x27;&lt;/b&gt;'>", body)
        self.assertIn("value='Kantoor' disabled>", body)
        self.assertIn("value='u2'", body)
        self.assertNotIn("value='u1'", body)  # het netwerk in gebruik kun je niet vergeten

    def test_wisselen(self):
        cookie = self.login()
        status, _, body = self.request("/wifi", {"ssid": "Buren", "other": "", "password": " geheim 1 ", "action": "connect"}, cookie)
        self.assertEqual(status, 200)
        self.assertIn("wisselt naar Buren", body)
        self.assertEqual(self.wifi.calls, [("connect", {
            "ssid": "Buren", "password": " geheim 1 ", "keep_old": False, "force": False, "check_url": "https://oud.example"})])
        self.wifi.error = "De speler is al bezig met wisselen."
        status, headers, _ = self.request("/wifi", {"ssid": "", "other": "Verborgen", "password": "geheim1234", "action": "connect"}, cookie)
        self.assertIn("al bezig", headers["location"].replace("%20", " "))
        self.assertEqual(self.wifi.calls[-1][1]["ssid"], "Verborgen")

    def test_bewaren_vergeten_en_melding(self):
        cookie = self.login()
        self.request("/wifi", {"other": "Klant", "password": "geheim1234", "action": "save"}, cookie)
        self.request("/wifi/forget", {"uuid": "u2"}, cookie)
        self.assertEqual(self.wifi.calls, [("save", {"ssid": "Klant", "password": "geheim1234"}), ("forget", {"uuid": "u2"})])
        self.wifi.last = {"state": "failed", "ssid": "Buren", "message": "Waarschijnlijk klopt het wachtwoord niet.", "at": 0}
        _, _, body = self.request("/", cookie=cookie)
        self.assertIn("Wisselen naar Buren is niet gelukt", body)

    def test_zonder_hulpprogramma(self):
        self.wifi.has_helper = False
        cookie = self.login()
        _, _, body = self.request("/", cookie=cookie)
        self.assertIn("installatiecommando nog een keer", body)
        self.assertEqual(self.request("/wifi", cookie=cookie)[0], 303)


# De tests van SetupWebTest draaien al in test_setup_web.
for name in [n for n in dir(SetupWebTest) if n.startswith("test_")]:
    setattr(WifiPageTest, name, None)
del SetupWebTest

if __name__ == "__main__":
    unittest.main()
