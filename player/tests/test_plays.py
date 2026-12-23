import tempfile
import unittest
from datetime import datetime
from pathlib import Path

from signage_player.plays import PlayCounter, PlayEvents

DAY = datetime(2026, 12, 23, 12, 0)
A, B = "a" * 64, "b" * 64


def clip(slide, sha, ms=5000):
    return {"id": slide, "sha256": sha, "durationMs": ms}


class PlaysTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "plays.json"
        self.counter = PlayCounter(self.path)
        self.events = PlayEvents(Path(self.tmp.name) / "mpv.sock", self.counter)

    def tearDown(self):
        self.tmp.cleanup()

    def start(self, sha):
        self.assertTrue(self.events.handle({"event": "start-file", "playlist_entry_id": 1}))
        self.events.handle({"request_id": 1, "error": "success", "data": f"/data/clips/{sha}.mp4"})

    def play(self, sha, reason="eof"):
        self.start(sha)
        self.events.handle({"event": "end-file", "reason": reason})

    def totals(self):
        return {p["slideId"]: (p["plays"], p["ms"]) for p in self.counter.pending()}

    def test_telt_alleen_wat_helemaal_is_afgespeeld(self):
        self.counter.set_playlist([clip("s1", A)], None)
        self.play(A)
        self.play(A)
        self.play(A, "stop")
        self.play(A, "error")
        self.play(B)  # geen dia van deze lijst
        self.assertEqual(self.totals(), {"s1": (2, 10000)})

    def test_laatste_clip_van_de_oude_lijst_telt_nog_mee(self):
        self.counter.set_playlist([clip("s1", A)], None)
        self.start(A)
        self.counter.set_playlist([clip("s2", B)], None)
        self.events.handle({"event": "end-file", "reason": "eof"})
        self.play(B)
        self.assertEqual(self.totals(), {"s1": (1, 5000), "s2": (1, 5000)})

    def test_twee_gelijke_dias_tellen_om_de_beurt(self):
        self.counter.set_playlist([clip("s1", A), clip("s2", A)], None)
        for _ in range(4):
            self.play(A)
        self.assertEqual(self.totals(), {"s1": (2, 10000), "s2": (2, 10000)})

    def test_meldt_het_totaal_van_de_dag_en_ruimt_oude_dagen_op(self):
        self.counter.count(("s1", 5000), DAY)
        sent = self.counter.pending()
        # Terwijl het melden loopt, komt er een bij: die moet later alsnog mee.
        self.counter.count(("s1", 5000), DAY)
        self.counter.reported(sent, DAY)
        self.assertEqual(self.counter.pending(), [{"day": "2026-12-23", "slideId": "s1", "plays": 2, "ms": 10000}])
        self.counter.reported(self.counter.pending(), DAY)
        self.assertEqual(self.counter.pending(), [])
        self.assertEqual(len(self.counter.rows), 1)
        self.counter.reported([], DAY.replace(day=30))
        self.assertEqual(self.counter.rows, {})

    def test_overleeft_een_herstart_en_een_kapot_bestand(self):
        self.counter.count(("s1", 5000), DAY)
        self.counter.save()
        again = PlayCounter(self.path)
        again.count(("s1", 5000), DAY)
        self.assertEqual(again.pending()[0]["plays"], 2)
        self.path.write_text('{"kapot')
        self.assertEqual(PlayCounter(self.path).pending(), [])


if __name__ == "__main__":
    unittest.main()
