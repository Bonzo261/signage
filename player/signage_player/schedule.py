"""Bepaalt of de tv volgens het schema aan hoort te staan."""

from __future__ import annotations

from datetime import datetime, time, timedelta


def _parse(value: str) -> time:
    hours, minutes = value.split(":")
    return time(int(hours), int(minutes))


def tv_should_be_on(schedule: dict | None, now: datetime) -> bool:
    """
    schedule = {"on": "07:00", "off": "21:00", "days": [1..7]} met 1 = maandag.
    Geen schema betekent altijd aan. Een periode die over middernacht loopt
    (bijv. aan 18:00, uit 02:00) hoort bij de dag waarop hij begint.
    """
    if not schedule:
        return True
    on, off = _parse(schedule["on"]), _parse(schedule["off"])
    days = set(schedule.get("days") or range(1, 8))
    if on == off:
        return now.isoweekday() in days
    if on < off:
        return now.isoweekday() in days and on <= now.time() < off
    # Over middernacht: vanavond na 'on', of vannacht voor 'off' als gisteren een aan-dag was.
    if now.time() >= on:
        return now.isoweekday() in days
    if now.time() < off:
        return (now - timedelta(days=1)).isoweekday() in days
    return False
