import json
import unittest
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from signage_player.schedule import plan_clips, resolve_plan, tv_should_be_on

WEEKDAYS = {"on": "07:00", "off": "21:00", "days": [1, 2, 3, 4, 5]}


class ScheduleTest(unittest.TestCase):
    def test_geen_schema_is_altijd_aan(self):
        self.assertTrue(tv_should_be_on(None, datetime(2026, 12, 16, 3, 0)))

    def test_binnen_en_buiten_de_tijden(self):
        wednesday = datetime(2026, 12, 16, 12, 0)
        self.assertTrue(tv_should_be_on(WEEKDAYS, wednesday))
        self.assertFalse(tv_should_be_on(WEEKDAYS, wednesday.replace(hour=6, minute=59)))
        self.assertTrue(tv_should_be_on(WEEKDAYS, wednesday.replace(hour=7, minute=0)))
        self.assertFalse(tv_should_be_on(WEEKDAYS, wednesday.replace(hour=21, minute=0)))

    def test_niet_op_een_uitdag(self):
        saturday = datetime(2026, 12, 19, 12, 0)
        self.assertFalse(tv_should_be_on(WEEKDAYS, saturday))

    def test_over_middernacht_hoort_bij_de_begindag(self):
        night = {"on": "18:00", "off": "02:00", "days": [5]}  # alleen vrijdagavond
        self.assertTrue(tv_should_be_on(night, datetime(2026, 12, 18, 23, 0)))  # vrijdag 23:00
        self.assertTrue(tv_should_be_on(night, datetime(2026, 12, 19, 1, 0)))  # zaterdag 01:00
        self.assertFalse(tv_should_be_on(night, datetime(2026, 12, 19, 3, 0)))  # zaterdag 03:00
        self.assertFalse(tv_should_be_on(night, datetime(2026, 12, 17, 1, 0)))  # donderdag 01:00


class PlanTest(unittest.TestCase):
    def test_zelfde_keuze_als_server_en_android(self):
        data = json.loads((Path(__file__).parent / "planning-gevallen.json").read_text())
        for case in data["gevallen"]:
            with self.subTest(case["naam"]):
                utc = datetime.strptime(case["nu"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
                present = case.get("binnen")
                got = resolve_plan(data["plan"], utc.astimezone(ZoneInfo(data["timezone"])), lambda c: present is None or c["sha256"] in present)
                self.assertEqual((got["playlist"], [c["sha256"] for c in got["clips"]], got["urgent"]), (case["playlist"], case["clips"], case["urgent"]))

    def test_alle_clips_van_het_plan(self):
        data = json.loads((Path(__file__).parent / "planning-gevallen.json").read_text())
        self.assertEqual(
            {c["sha256"] for c in plan_clips(data["plan"])},
            {"welkom", "ochtend", "kerst", "nacht", "alarm", "lunchkaart", "dinerkaart", "quiz"},
        )


if __name__ == "__main__":
    unittest.main()
