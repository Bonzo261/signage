"""
Telt hoe vaak elke dia is getoond, voor het afspeelrapport in de beheeromgeving.

Een vertoning telt als de clip helemaal is afgespeeld; wordt hij afgebroken (spoedmelding, herstart), dan
niet. PlayEvents luistert daarvoor in een eigen thread naar mpv, zodat er niets wordt gemist terwijl de
hoofdlus downloadt of op de server wacht. PlayCounter bewaart per dag en per dia de totalen op schijf, zodat
ze een herstart of een tijd zonder internet overleven. De server krijgt steeds het totaal van die dag tot nu
toe; twee keer hetzelfde melden telt dus niet dubbel.
"""

from __future__ import annotations

import json
import logging
import os
import socket
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)

# Gemelde dagen nog even bewaren: loopt de klok een keer terug, dan telt de speler door in plaats van opnieuw.
KEEP_DAYS = 3
MAX_ROWS = 500


class PlayCounter:
    def __init__(self, path: Path):
        self.path = path
        self.lock = threading.Lock()
        self.timezone = "Europe/Amsterdam"
        # Clip -> dia's (id, duur) in de lijst van nu. Meestal één; twee gelijke dia's delen een clip.
        self.slides: dict[str, list[tuple[str, int]]] = {}
        self.turn: dict[str, int] = {}
        self.dirty = False
        # "dag|dia" -> [aantal, milliseconden, aantal dat de server al heeft]
        self.rows: dict[str, list[int]] = {}
        try:
            rows = json.loads(path.read_text())
            self.rows = {str(k): [int(n) for n in v] for k, v in rows.items() if len(v) == 3}
        except (OSError, ValueError, TypeError, AttributeError):
            pass

    def set_playlist(self, clips: list[dict], timezone: str | None) -> None:
        """Welke dia hoort bij welke clip. Aanroepen voordat mpv de nieuwe lijst krijgt."""
        slides: dict[str, list[tuple[str, int]]] = {}
        for c in clips:
            slides.setdefault(c["sha256"], []).append((c["id"], int(c.get("durationMs") or 0)))
        with self.lock:
            self.timezone = timezone or "Europe/Amsterdam"
            if slides != self.slides:
                self.slides, self.turn = slides, {}

    def slide_for(self, sha: str) -> tuple[str, int] | None:
        """De dia die bij een clip hoort die nu begint; gelijke dia's komen om de beurt."""
        with self.lock:
            found = self.slides.get(sha)
            if not found:
                return None
            turn = self.turn.get(sha, 0)
            self.turn[sha] = turn + 1
            return found[turn % len(found)]

    def count(self, slide: tuple[str, int], now: datetime | None = None) -> None:
        with self.lock:
            day = (now or datetime.now(ZoneInfo(self.timezone))).strftime("%Y-%m-%d")
            row = self.rows.setdefault(f"{day}|{slide[0]}", [0, 0, 0])
            row[0] += 1
            row[1] += slide[1]
            self.dirty = True

    def pending(self) -> list[dict]:
        """Wat de server nog niet weet, oudste dag eerst."""
        with self.lock:
            todo = sorted(k for k, v in self.rows.items() if v[0] != v[2])[:MAX_ROWS]
            return [{"day": k.split("|")[0], "slideId": k.split("|")[1], "plays": self.rows[k][0], "ms": self.rows[k][1]} for k in todo]

    def reported(self, sent: list[dict], now: datetime | None = None) -> None:
        """De server heeft deze aantallen; wat klaar en oud is, kan weg."""
        with self.lock:
            for s in sent:
                row = self.rows.get(f"{s['day']}|{s['slideId']}")
                if row:
                    row[2] = s["plays"]
            oldest = ((now or datetime.now(ZoneInfo(self.timezone))) - timedelta(days=KEEP_DAYS)).strftime("%Y-%m-%d")
            self.rows = {k: v for k, v in self.rows.items() if v[0] != v[2] or k >= oldest}
            self.dirty = True

    def clear(self) -> None:
        with self.lock:
            self.rows = {}
            self.dirty = False
        self.path.unlink(missing_ok=True)

    def save(self) -> None:
        with self.lock:
            if not self.dirty:
                return
            text = json.dumps(self.rows)
            self.dirty = False
        tmp = self.path.with_suffix(".tmp")
        try:
            tmp.write_text(text)
            os.replace(tmp, self.path)
        except OSError as err:
            self.dirty = True
            log.warning("Vertoningen bewaren mislukt: %s", err)


class PlayEvents(threading.Thread):
    """Luistert op een eigen verbinding naar mpv: welke clip begint, en welke is uitgespeeld."""

    def __init__(self, socket_path: Path, counter: PlayCounter):
        super().__init__(daemon=True, name="vertoningen")
        self.socket_path = socket_path
        self.counter = counter
        self.slide: tuple[str, int] | None = None

    def run(self) -> None:
        while True:
            try:
                self.listen()
            except (OSError, ValueError) as err:
                log.debug("Geen verbinding met mpv: %s", err)
            except Exception:  # noqa: BLE001 - tellen mag nooit stoppen
                log.exception("Fout bij het tellen van vertoningen")
            time.sleep(1)

    def listen(self) -> None:
        self.slide = None
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.connect(os.fspath(self.socket_path))
            ask = json.dumps({"command": ["get_property", "path"], "request_id": 1}).encode() + b"\n"
            s.sendall(ask)  # wat er al speelt
            buf = b""
            while chunk := s.recv(65536):
                buf += chunk
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    if self.handle(json.loads(line)):
                        s.sendall(ask)

    def handle(self, msg: dict) -> bool:
        """Verwerkt een bericht van mpv; True = vraag op welke clip er begint."""
        event = msg.get("event")
        if event == "start-file":
            self.slide = None
            return True
        if event == "end-file":
            if msg.get("reason") == "eof" and self.slide:
                self.counter.count(self.slide)
            self.slide = None
        elif msg.get("request_id") == 1 and msg.get("error") == "success" and not self.slide:
            self.slide = self.counter.slide_for(Path(str(msg.get("data"))).stem)
        return False
