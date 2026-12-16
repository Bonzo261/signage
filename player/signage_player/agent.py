"""
Hoofdlus van de speler.

- Meldt zich aan bij de server en toont de koppelcode op de tv.
- Haalt elke 30 seconden het manifest op, downloadt nieuwe clips en controleert de checksum.
- Speelt de clips in een lus af met mpv; een nieuwe afspeellijst gaat in na de huidige clip.
- Speelt bij een storing door met de laatste afspeellijst uit de cache.
- Zet de tv aan en uit volgens het schema (HDMI-CEC) en toont optioneel een klok.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from . import __version__
from .cec import Cec
from .mpv import Mpv
from .schedule import tv_should_be_on

log = logging.getLogger("signage")

POLL_SECONDS = 30
TICK_SECONDS = 2


@dataclass
class Config:
    server_url: str | None
    data_dir: Path
    mpv_args: list[str] = field(default_factory=list)
    cec_device: str = "/dev/cec0"

    @staticmethod
    def load(path: Path, boot_override: Path | None) -> "Config":
        raw = json.loads(path.read_text()) if path.exists() else {}
        server_url = raw.get("server_url")
        # Een regel 'server_url=https://...' in signage.txt op de bootpartitie gaat voor.
        if boot_override and boot_override.exists():
            for line in boot_override.read_text().splitlines():
                key, _, value = line.partition("=")
                if key.strip() == "server_url" and value.strip():
                    server_url = value.strip()
        return Config(
            server_url=server_url.rstrip("/") if server_url else None,
            data_dir=Path(raw.get("data_dir", "/var/lib/signage")),
            mpv_args=raw.get("mpv_args", ["--vo=gpu", "--gpu-context=drm", "--hwdec=auto-safe"]),
            cec_device=raw.get("cec_device", "/dev/cec0"),
        )


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(f"{status}: {message}")
        self.status = status


class Server:
    def __init__(self, base_url: str):
        self.base_url = base_url

    def _request(self, method: str, path: str, secret: str | None = None, body: dict | None = None, timeout: float = 15):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base_url + path, data=data, method=method)
        req.add_header("x-agent-version", __version__)
        if data is not None:
            req.add_header("content-type", "application/json")
        if secret:
            req.add_header("authorization", f"Bearer {secret}")
        try:
            return urllib.request.urlopen(req, timeout=timeout)
        except urllib.error.HTTPError as err:
            raise ApiError(err.code, err.read().decode(errors="replace")[:200]) from err

    def register(self) -> dict:
        with self._request("POST", "/api/player/register", body={"agentVersion": __version__}) as res:
            return json.load(res)

    def manifest(self, secret: str) -> dict:
        with self._request("GET", "/api/player/manifest", secret) as res:
            return json.load(res)

    def download(self, url: str, secret: str, target: Path, expected_sha: str) -> None:
        tmp = target.with_suffix(".part")
        digest = hashlib.sha256()
        with self._request("GET", url, secret, timeout=120) as res, tmp.open("wb") as out:
            while chunk := res.read(1 << 16):
                digest.update(chunk)
                out.write(chunk)
        if digest.hexdigest() != expected_sha:
            tmp.unlink(missing_ok=True)
            raise ValueError(f"checksum klopt niet voor {url}")
        os.replace(tmp, target)


def write_json(path: Path, data: dict) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data))
    os.replace(tmp, path)


def read_json(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None


class Player:
    def __init__(self, config: Config, mpv: Mpv, cec: Cec):
        self.config = config
        self.mpv = mpv
        self.cec = cec
        self.clips_dir = config.data_dir / "clips"
        self.state_file = config.data_dir / "state.json"
        self.manifest_file = config.data_dir / "manifest.json"
        self.clips_dir.mkdir(parents=True, exist_ok=True)
        self.server = Server(config.server_url) if config.server_url else None
        self.state = read_json(self.state_file) or {}
        self.manifest: dict | None = read_json(self.manifest_file)
        self.playing_version: str | None = None
        self.remove_first_when_advanced = False
        self.tv_on: bool | None = None
        self.message: str | None = None

    # ---------- Server ----------

    def poll(self) -> None:
        if not self.server:
            self.show("Geen server ingesteld.\nZet 'server_url=https://...' in signage.txt op de SD-kaart.")
            return
        try:
            if not self.state.get("secret"):
                reg = self.server.register()
                self.state = {"secret": reg["secret"], "player_id": reg["playerId"]}
                write_json(self.state_file, self.state)
                log.info("Aangemeld als speler %s", reg["playerId"])
            manifest = self.server.manifest(self.state["secret"])
        except ApiError as err:
            if err.status == 401:
                log.warning("Server kent deze speler niet meer; opnieuw aanmelden")
                self.state = {}
                self.state_file.unlink(missing_ok=True)
                self.manifest = None
                self.manifest_file.unlink(missing_ok=True)
                return
            log.warning("Serverfout: %s", err)
            self.offline_notice()
            return
        except (OSError, ValueError) as err:
            log.warning("Server niet bereikbaar: %s", err)
            self.offline_notice()
            return

        if manifest["state"] == "pending":
            self.manifest = None
            self.manifest_file.unlink(missing_ok=True)
            self.mpv.stop()
            self.mpv.configure_clock(False, "top-right")
            self.playing_version = None
            self.show(f"Koppelcode\n\n{manifest['pairingCode']}\n\nVoer deze code in bij Spelers in de beheeromgeving.")
            return

        try:
            self.download_missing(manifest)
        except (OSError, ValueError, ApiError) as err:
            log.warning("Downloaden mislukt, later opnieuw: %s", err)
            return  # blijf de vorige afspeellijst spelen
        self.manifest = manifest
        write_json(self.manifest_file, manifest)
        self.cleanup(manifest)

    def offline_notice(self) -> None:
        if not self.manifest:
            self.show("Geen verbinding met de server.\nControleer de wifi, of verbind met de hotspot van de speler om wifi in te stellen.")

    def download_missing(self, manifest: dict) -> None:
        for clip in manifest["clips"]:
            target = self.clips_dir / f"{clip['sha256']}.mp4"
            if not target.exists():
                log.info("Downloaden: %s", clip["sha256"][:12])
                self.server.download(clip["url"], self.state["secret"], target, clip["sha256"])

    def cleanup(self, manifest: dict) -> None:
        keep = {f"{c['sha256']}.mp4" for c in manifest["clips"]}
        for f in self.clips_dir.iterdir():
            # Een clip die mpv nog open heeft mag weg: Linux houdt hem leesbaar tot mpv hem sluit.
            if f.name not in keep and f.suffix in (".mp4", ".part"):
                f.unlink(missing_ok=True)

    # ---------- Weergave ----------

    def show(self, text: str) -> None:
        if text != self.message:
            self.mpv.show_message(text)
            self.message = text

    def clear_message(self) -> None:
        if self.message:
            self.mpv.clear_message()
            self.message = None

    def apply(self) -> None:
        m = self.manifest
        if not m:
            return
        self.mpv.configure_clock(m["clock"]["enabled"], m["clock"]["position"])
        if m["version"] != self.playing_version:
            files = [str(self.clips_dir / f"{c['sha256']}.mp4") for c in m["clips"]]
            files = [f for f in files if Path(f).exists()]
            if not files:
                self.mpv.stop()
                self.show("Er staan geen dia's aan voor dit scherm.")
            else:
                self.clear_message()
                idle = self.mpv.get("idle-active", True)
                if idle:
                    self.mpv.command("loadfile", files[0], "replace")
                    for f in files[1:]:
                        self.mpv.command("loadfile", f, "append")
                    self.remove_first_when_advanced = False
                else:
                    # Huidige clip laten uitspelen: alles behalve de huidige weg, nieuwe lijst erachter.
                    self.mpv.command("playlist-clear")
                    for f in files:
                        self.mpv.command("loadfile", f, "append")
                    self.remove_first_when_advanced = True
                log.info("Nieuwe afspeellijst (%s): %d clips", m["version"], len(files))
            self.playing_version = m["version"]

        if self.remove_first_when_advanced and (self.mpv.get("playlist-pos", 0) or 0) > 0:
            self.mpv.command("playlist-remove", 0)
            self.remove_first_when_advanced = False

    def apply_schedule(self, now: datetime | None = None) -> None:
        m = self.manifest
        if not m:
            return
        tz = ZoneInfo(m.get("timezone") or "Europe/Amsterdam")
        should = tv_should_be_on(m.get("schedule"), now or datetime.now(tz))
        if should != self.tv_on:
            log.info("Tv %s volgens schema", "aan" if should else "uit")
            if should:
                self.cec.tv_on()
            elif m.get("schedule"):
                self.cec.tv_standby()
            self.mpv.set_pause(not should)
            self.tv_on = should

    # ---------- Lus ----------

    def run(self) -> None:
        self.mpv.start()
        last_poll = 0.0
        while True:
            try:
                if not self.mpv.alive():
                    log.warning("mpv is gestopt; opnieuw starten")
                    self.mpv.start()
                    self.playing_version = None
                    self.message = None
                if time.monotonic() - last_poll >= POLL_SECONDS:
                    last_poll = time.monotonic()
                    self.poll()
                self.apply()
                self.apply_schedule()
            except Exception:  # noqa: BLE001 - de speler mag nooit stoppen
                log.exception("Onverwachte fout in de hoofdlus")
            time.sleep(TICK_SECONDS)


def main() -> None:
    parser = argparse.ArgumentParser(description="Signage-speler")
    parser.add_argument("--config", type=Path, default=Path("/etc/signage/player.json"))
    parser.add_argument("--boot-config", type=Path, default=Path("/boot/firmware/signage.txt"))
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    config = Config.load(args.config, args.boot_config)
    config.data_dir.mkdir(parents=True, exist_ok=True)
    mpv = Mpv(config.data_dir / "mpv.sock", config.mpv_args, Path(__file__).resolve().parent.parent / "mpv")
    Player(config, mpv, Cec(config.cec_device)).run()


if __name__ == "__main__":
    main()
