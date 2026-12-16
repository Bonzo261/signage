import unittest
from datetime import datetime

from signage_player.schedule import tv_should_be_on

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


if __name__ == "__main__":
    unittest.main()
