"""Bepaalt of de tv volgens het schema aan hoort te staan en welke presentatie er dan speelt."""

from __future__ import annotations

from collections.abc import Callable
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


def _in_window(clock: str, start: str | None, end: str | None) -> bool:
    if not start and not end:
        return True
    if not end:
        return clock >= start
    if not start:
        return clock < end
    return start <= clock < end if start <= end else clock >= start or clock < end


def shown_now(when: dict | None, now: datetime) -> bool:
    """
    Hoort een dia nu op het scherm? when = {"from", "until", "days", "timeFrom", "timeUntil"}, alles
    optioneel; datums zijn inclusief. Zelfde regels als shownNow in server/src/playlist.ts.
    """
    if not when:
        return True
    date = now.date().isoformat()
    if when.get("from") and date < when["from"]:
        return False
    if when.get("until") and date > when["until"]:
        return False
    if when.get("days") and now.isoweekday() not in when["days"]:
        return False
    return _in_window(now.strftime("%H:%M"), when.get("timeFrom"), when.get("timeUntil"))


def resolve_plan(plan: dict, now: datetime, available: Callable[[dict], bool] = lambda clip: True) -> dict:
    """
    Kiest uit het plan van de server wat er nu op het scherm hoort (now met tijdzone), ook zonder internet.
    Eerst een spoedmelding van een van de presentaties, dan het eerste tijdvak dat nu geldt, dan de gewone
    presentatie. Wat nu niets te tonen heeft of nog niet binnen is (available), slaan we over.
    Zelfde regels als resolvePlan in server/src/planning.ts.
    """
    playlists = plan.get("playlists") or []
    by_id = {p["id"]: p for p in playlists}
    ids = [w["playlist"] for w in plan.get("windows") or [] if tv_should_be_on(w["schedule"], now)] + [plan.get("default")]
    due = [by_id[i] for i in ids if i in by_id]

    def result(playlist: dict | None, clips: list[dict], urgent: bool) -> dict:
        p = playlist or {}
        return {
            "playlist": p.get("id"),
            "clips": clips,
            "urgent": urgent,
            "clock": p.get("clock") or {"enabled": False, "position": "footer"},
            "screen": p.get("screen") or "liggend",
        }

    for p in due + playlists:
        urgent = p.get("urgent")
        if urgent and (urgent.get("untilMs") is None or urgent["untilMs"] > now.timestamp() * 1000):
            clips = [c for c in urgent["clips"] if available(c)]
            if clips:
                return result(p, clips, True)
    for p in due:
        clips = [c for c in p["clips"] if shown_now(c.get("when"), now) and available(c)]
        if clips:
            return result(p, clips, False)
    return result(due[0] if due else None, [], False)


def plan_clips(plan: dict) -> list[dict]:
    """Alle clips die volgens het plan ooit aan de beurt komen, elke clip één keer."""
    clips: dict[str, dict] = {}
    for p in plan.get("playlists") or []:
        for c in [*((p.get("urgent") or {}).get("clips") or []), *p["clips"]]:
            clips.setdefault(c["sha256"], c)
    return list(clips.values())
