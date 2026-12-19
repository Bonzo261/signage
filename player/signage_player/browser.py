"""
Live webpagina's tonen met Chromium, op spelers die daar krachtig genoeg voor zijn (Pi 4/5, mini-pc).

De speler draait dan in cage, een Wayland-kiosk die steeds het nieuwste venster over het hele
scherm toont. mpv speelt intussen gewoon de momentopname van de pagina af; zolang die clip
loopt, staat Chromium erboven. Gaat Chromium dicht, dan is mpv weer te zien. Zo bepaalt de clip
hoe lang de pagina blijft staan, en is er tijdens het opstarten van de browser geen zwart beeld.
"""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
from pathlib import Path

log = logging.getLogger(__name__)

BROWSER_NAMES = ("chromium", "chromium-browser")


def find_browser(configured: str | None = None) -> str | None:
    """Pad naar Chromium: uit de instellingen, of de gebruikelijke naam op het systeem."""
    if configured:
        return configured if os.path.exists(configured) or shutil.which(configured) else None
    for name in BROWSER_NAMES:
        path = shutil.which(name)
        if path:
            return path
    return None


def web_capable(enabled: bool, browser: str | None, env: dict | None = None) -> bool:
    """Kan deze speler webpagina's tonen? Aangezet bij de installatie, met browser en Wayland (cage)."""
    env = os.environ if env is None else env
    return bool(enabled and browser and env.get("WAYLAND_DISPLAY"))


class Browser:
    def __init__(self, executable: str, profile_dir: Path):
        self.executable = executable
        self.profile_dir = profile_dir
        self.proc: subprocess.Popen | None = None
        self.url: str | None = None
        self.zoom: float = 1.0

    def args(self, url: str, zoom: float) -> list[str]:
        return [
            self.executable,
            "--kiosk",
            "--ozone-platform=wayland",
            "--noerrdialogs",
            "--disable-infobars",
            "--no-first-run",
            "--disable-session-crashed-bubble",
            "--disable-features=Translate,TranslateUI",
            "--check-for-update-interval=31536000",
            # Geen verkeer naar Google op de achtergrond (updates, onderdelen, enz.).
            "--disable-background-networking",
            "--disable-component-update",
            "--autoplay-policy=no-user-gesture-required",
            "--password-store=basic",
            f"--force-device-scale-factor={zoom:g}",
            f"--user-data-dir={self.profile_dir}",
            url,
        ]

    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def show(self, url: str, zoom: float = 1.0) -> None:
        """Toont de pagina; doet niets als hij al openstaat (en niet is gecrasht)."""
        if self.alive() and self.url == url and self.zoom == zoom:
            return
        self.stop()
        # Elke keer een schoon profiel: geen "herstellen?"-balk na een harde stop.
        shutil.rmtree(self.profile_dir, ignore_errors=True)
        self.profile_dir.mkdir(parents=True, exist_ok=True)
        log.info("Webpagina tonen: %s", url)
        self.proc = subprocess.Popen(self.args(url, zoom), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.url, self.zoom = url, zoom

    def stop(self) -> None:
        if self.proc and self.proc.poll() is None:
            log.info("Webpagina sluiten")
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5)
        self.proc = None
        self.url = None
