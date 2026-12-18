"""
Hoofdlus van de speler.

- Meldt zich aan bij de server en toont de koppelcode op de tv.
- Haalt elke 30 seconden het manifest op, downloadt nieuwe clips en controleert de checksum.
- Speelt de clips in een lus af met mpv; een nieuwe afspeellijst gaat in na de huidige clip.
- Speelt bij een storing door met de laatste afspeellijst uit de cache.
- Zet de tv aan en uit volgens het schema (HDMI-CEC) en toont optioneel een klok.
- Biedt een instelpagina (poort 8080) om het serveradres te wijzigen of opnieuw te koppelen.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import shutil
import threading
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
from .setup_web import SetupServer, local_addresses
from .update import Updater, code_version

log = logging.getLogger("signage")

# Versienummer plus hash van de code, zodat de server ziet welke code er echt draait.
AGENT_VERSION = f"{__version__}+{code_version()}"
POLL_SECONDS = 30
TICK_SECONDS = 2
HOTSPOT_IP = "10.41.0.1"


@dataclass
class Config:
    server_url: str | None
    data_dir: Path
    mpv_args: list[str] = field(default_factory=list)
    cec_device: str = "/dev/cec0"
    password_file: Path = Path("/boot/firmware/speler-wachtwoord.txt")
    setup_port: int = 8080  # 0 = geen instelpagina

    @property
    def settings_file(self) -> Path:
        """Instellingen die via de instelpagina zijn gewijzigd."""
        return self.data_dir / "settings.json"

    @staticmethod
    def load(path: Path, boot_override: Path | None) -> "Config":
        raw = json.loads(path.read_text()) if path.exists() else {}
        data_dir = Path(raw.get("data_dir", "/var/lib/signage"))
        server_url = raw.get("server_url")
        # Een regel 'server_url=https://...' in signage.txt op de bootpartitie gaat voor op player.json.
        boot_mtime = 0.0
        if boot_override and boot_override.exists():
            for line in boot_override.read_text().splitlines():
                key, _, value = line.partition("=")
                if key.strip() == "server_url" and value.strip():
                    server_url = value.strip()
                    boot_mtime = boot_override.stat().st_mtime
        # Een adres uit de instelpagina gaat voor, tenzij signage.txt daarna nog is aangepast.
        settings_file = data_dir / "settings.json"
        web = read_json(settings_file) or {}
        if web.get("server_url") and settings_file.stat().st_mtime >= boot_mtime:
            server_url = web["server_url"]
        return Config(
            server_url=server_url.rstrip("/") if server_url else None,
            data_dir=data_dir,
            mpv_args=raw.get("mpv_args", ["--vo=gpu", "--gpu-context=drm", "--hwdec=auto-safe"]),
            cec_device=raw.get("cec_device", "/dev/cec0"),
            password_file=Path(raw.get("password_file", "/boot/firmware/speler-wachtwoord.txt")),
            setup_port=int(raw.get("setup_port", 8080)),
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
        req.add_header("x-agent-version", AGENT_VERSION)
        if data is not None:
            req.add_header("content-type", "application/json")
        if secret:
            req.add_header("authorization", f"Bearer {secret}")
        try:
            return urllib.request.urlopen(req, timeout=timeout)
        except urllib.error.HTTPError as err:
            raise ApiError(err.code, err.read().decode(errors="replace")[:200]) from err

    def register(self) -> dict:
        with self._request("POST", "/api/player/register", body={"agentVersion": AGENT_VERSION}) as res:
            return json.load(res)

    def manifest(self, secret: str) -> dict:
        with self._request("GET", "/api/player/manifest", secret) as res:
            return json.load(res)

    def report(self, secret: str, status: dict) -> None:
        with self._request("POST", "/api/player/status", secret, body=status, timeout=10):
            pass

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
        self.playing_urgent = False
        self.remove_first_when_advanced = False
        self.tv_on: bool | None = None
        self.message: tuple[str, str] | None = None
        # Verzoeken van de instelpagina (andere thread); de hoofdlus voert ze uit.
        self.lock = threading.Lock()
        self.pending_url: str | None = None
        self.pending_repair = False
        self.last_ok: datetime | None = None
        self.last_error: str | None = None
        self.pairing_code: str | None = None
        self.updater = Updater(config.data_dir)

    # ---------- Instelpagina ----------

    def status(self) -> dict:
        m = self.manifest
        if not self.server:
            label = "Geen server ingesteld"
        elif self.pairing_code:
            label = f"Wacht op koppelen (code {self.pairing_code})"
        elif m:
            label = "Gekoppeld, speelt af"
        else:
            label = "Verbinden met de server"
        return {
            "server_url": self.config.server_url,
            "state_label": label,
            "name": (m or {}).get("name"),
            "clips": len((m or {}).get("clips", [])),
            "last_ok": self.last_ok.strftime("%d-%m-%Y %H:%M:%S") if self.last_ok else None,
            "last_error": self.last_error,
            "version": AGENT_VERSION,
        }

    def request_server_url(self, url: str) -> None:
        with self.lock:
            self.pending_url = url

    def request_repair(self) -> None:
        with self.lock:
            self.pending_repair = True

    def apply_requests(self) -> bool:
        """Voert wijzigingen uit de instelpagina uit. Geeft True als er meteen opnieuw gepolld moet worden."""
        with self.lock:
            url, repair = self.pending_url, self.pending_repair
            self.pending_url, self.pending_repair = None, False
        if url:
            write_json(self.config.settings_file, {"server_url": url})
            self.config.server_url = url
            self.server = Server(url)
            log.info("Nieuw serveradres: %s", url)
        if url or repair:
            self.forget_pairing()
            self.mpv.stop()
            self.playing_version = None
            self.last_error = None
            return True
        return False

    def forget_pairing(self) -> None:
        self.state = {}
        self.state_file.unlink(missing_ok=True)
        self.manifest = None
        self.manifest_file.unlink(missing_ok=True)
        self.pairing_code = None

    def setup_hint(self) -> str:
        if not self.config.setup_port:
            return ""
        port = "" if self.config.setup_port == 80 else f":{self.config.setup_port}"
        # 10.41.0.1 is het adres van de speler in de Comitup-hotspot.
        ips = [ip for ip in local_addresses() if ip != HOTSPOT_IP]
        where = f"http://{ips[0]}{port}" if ips else f"via de hotspot: http://{HOTSPOT_IP}{port}"
        return f"\n\nInstellen: {where}"

    # ---------- Server ----------

    def poll(self) -> None:
        if not self.server:
            self.show("Geen server ingesteld.\nVerbind met de hotspot van de speler, of zet 'server_url=https://...'\nin signage.txt op de SD-kaart." + self.setup_hint())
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
                self.forget_pairing()
                return
            self.last_error = f"Serverfout {err.status}"
            log.warning("Serverfout: %s", err)
            self.offline_notice()
            return
        except (OSError, ValueError) as err:
            self.last_error = f"Server niet bereikbaar: {err}"[:200]
            log.warning("Server niet bereikbaar: %s", err)
            self.offline_notice()
            return

        self.last_ok = datetime.now()
        self.last_error = None
        self.maybe_update(manifest.get("agent"))

        if manifest["state"] == "pending":
            self.manifest = None
            self.manifest_file.unlink(missing_ok=True)
            self.mpv.stop()
            self.mpv.configure_clock(False, "top-right")
            self.playing_version = None
            self.pairing_code = manifest["pairingCode"]
            self.show("Voer deze code in bij Spelers in de beheeromgeving van Dialoop." + self.setup_hint(), code=manifest["pairingCode"])
            return
        self.pairing_code = None

        try:
            self.download_missing(manifest)
        except (OSError, ValueError, ApiError) as err:
            log.warning("Downloaden mislukt, later opnieuw: %s", err)
            self.last_error = f"Downloaden mislukt: {err}"[:200]
            self.send_status(manifest)
            return  # blijf de vorige afspeellijst spelen
        self.manifest = manifest
        write_json(self.manifest_file, manifest)
        self.cleanup(manifest)
        self.send_status(manifest)

    def current_clip(self) -> str | None:
        path = self.mpv.get("path", None)
        if not path or self.mpv.get("idle-active", True):
            return None
        name = Path(str(path)).name
        return name[:-4] if name.endswith(".mp4") and len(name) == 68 else None

    def send_status(self, manifest: dict) -> None:
        """Vertelt de server wat er op de tv staat; mislukken is niet erg."""
        clips = manifest.get("clips", [])
        try:
            disk = shutil.disk_usage(self.config.data_dir)
            status = {
                "clipSha": self.current_clip(),
                "tvOn": self.tv_on,
                "cached": sum(1 for c in clips if (self.clips_dir / f"{c['sha256']}.mp4").exists()),
                "total": len(clips),
                "addresses": local_addresses()[:5],
                "setupPort": self.config.setup_port,
                "uptimeS": int(time.monotonic()),
                "diskFreeMb": disk.free // (1024 * 1024),
                "error": self.last_error,
            }
            self.server.report(self.state["secret"], status)
        except (OSError, ValueError, ApiError) as err:
            log.debug("Status melden mislukt: %s", err)

    def maybe_update(self, agent: dict | None) -> None:
        """Werkt de spelersoftware bij als de server een andere versie heeft; herstart daarna via systemd."""
        self.updater.confirm_healthy()
        if not self.updater.wanted(agent):
            return
        secret = self.state.get("secret")
        if self.updater.apply(agent, lambda url, target, sha: self.server.download(url, secret, target, sha)):
            self.mpv.stop()
            raise SystemExit(0)  # systemd (Restart=always) start de nieuwe versie

    def offline_notice(self) -> None:
        if not self.manifest:
            self.show("Geen verbinding met de server.\nControleer de wifi, of verbind met de hotspot van de speler om wifi in te stellen." + self.setup_hint())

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

    def show(self, text: str, code: str = "") -> None:
        if (text, code) != self.message:
            self.mpv.show_message(text, code)
            self.message = (text, code)

    def clear_message(self) -> None:
        if self.message:
            self.mpv.clear_message()
            self.message = None

    def apply(self) -> None:
        m = self.manifest
        if not m:
            return
        self.mpv.configure_clock(m["clock"]["enabled"], m["clock"]["position"], [c["sha256"] for c in m["clips"] if c.get("footer")])
        if m["version"] != self.playing_version:
            files = [str(self.clips_dir / f"{c['sha256']}.mp4") for c in m["clips"]]
            files = [f for f in files if Path(f).exists()]
            if not files:
                self.mpv.stop()
                self.show("Er staan geen dia's aan voor dit scherm.")
            else:
                self.clear_message()
                idle = self.mpv.get("idle-active", True)
                # Een spoedmelding (of het einde ervan) gaat meteen in, zonder de huidige clip af te spelen.
                if idle or m.get("urgent") or self.playing_urgent:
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
            self.playing_urgent = bool(m.get("urgent"))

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
                if self.apply_requests():
                    last_poll = 0.0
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
    player = Player(config, mpv, Cec(config.cec_device))
    if config.setup_port:
        try:
            SetupServer(player, config.password_file, config.setup_port).start()
        except OSError as err:
            log.warning("Instelpagina kan niet starten: %s", err)
    player.run()


if __name__ == "__main__":
    main()
