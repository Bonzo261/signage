"""
Hoofdlus van de speler.

- Meldt zich aan bij de server en toont de koppelcode op de tv.
- Haalt elke 30 seconden het manifest op, downloadt nieuwe clips en controleert de checksum.
- Speelt de clips in een lus af met mpv; een nieuwe afspeellijst gaat in na de huidige clip.
- Speelt bij een storing door met wat er in de cache staat, en wisselt dan zelf op tijd van dia's en presentatie.
- Zet de tv aan en uit volgens het schema (HDMI-CEC) en toont optioneel een klok.
- Voert opdrachten van de beheerder uit: herstarten, opnieuw opstarten, clips opnieuw downloaden,
  tv nu aan of uit, schermafbeelding.
- Bewaakt mpv: hangt het of loopt het beeld niet meer, dan start de speler het opnieuw. Met
  WatchdogSec in de systemd-dienst herstart systemd de hele speler als de hoofdlus vastloopt.
- Telt hoe vaak elke dia is getoond en meldt dat aan de server (plays.py).
- Biedt een instelpagina (poort 8080) om het serveradres te wijzigen of opnieuw te koppelen.
- Tekent op een apparaat zonder DRM (Lenovo Smart Clock) zelf op het scherm in plaats van met mpv (fb.py).
- Toont live webpagina's met Chromium als de speler daarvoor is ingericht (install.sh --web).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import shutil
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from . import __version__
from .browser import Browser, find_browser, web_capable
from .cec import Cec
from .mpv import Mpv
from .plays import MAX_ROWS, PlayCounter, PlayEvents
from .schedule import plan_clips, resolve_plan, tv_should_be_on
from .setup_web import SetupServer, local_addresses
from .update import Updater, code_version

log = logging.getLogger("signage")

# Versienummer plus hash van de code, zodat de server ziet welke code er echt draait.
AGENT_VERSION = f"{__version__}+{code_version()}"
POLL_SECONDS = 30
TICK_SECONDS = 2
WEB_TICK_SECONDS = 0.5
HOTSPOT_IP = "10.41.0.1"
# mpv opnieuw starten na zoveel mislukte opdrachten op rij (2 s per keer) ...
MPV_MAX_FAILURES = 5
# ... of als het beeld zo lang stilstaat terwijl er wel iets hoort te spelen.
MPV_STALL_SECONDS = 90
# Vertoningen melden we niet bij elk manifest; kent de server het nog niet, dan proberen we het later weer.
PLAYS_SECONDS = 300
PLAYS_RETRY_SECONDS = 3600
REBOOT_COMMAND = ["sudo", "-n", "/usr/bin/systemctl", "reboot"]
# Op Alpine (clock/install.sh) draait de speler als root en is er geen sudo of systemd.
ROOT_REBOOT_COMMAND = ["/sbin/reboot"]


def sd_notify(message: str) -> None:
    """Meldt iets aan systemd (bijv. WATCHDOG=1). Doet niets buiten systemd."""
    addr = os.environ.get("NOTIFY_SOCKET")
    if not addr:
        return
    if addr.startswith("@"):
        addr = "\0" + addr[1:]
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as s:
            s.connect(addr)
            s.sendall(message.encode())
    except OSError:
        pass


@dataclass
class Config:
    server_url: str | None
    data_dir: Path
    mpv_args: list[str] = field(default_factory=list)
    cec_device: str = "/dev/cec0"
    password_file: Path = Path("/boot/firmware/speler-wachtwoord.txt")
    setup_port: int = 8080  # 0 = geen instelpagina
    # Live webpagina's tonen (install.sh --web): vereist Chromium en dat de speler in cage draait.
    web: bool = False
    browser: str | None = None
    # "mpv", of "fb": rechtstreeks op de framebuffer tekenen (fb.py).
    display: str = "mpv"
    fb_device: str = "/dev/fb0"
    backlight: str | None = None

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
            web=bool(raw.get("web", False)),
            browser=raw.get("browser"),
            display=raw.get("display", "mpv"),
            fb_device=raw.get("fb_device", "/dev/fb0"),
            backlight=raw.get("backlight"),
        )


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(f"{status}: {message}")
        self.status = status


class Server:
    def __init__(self, base_url: str, capabilities: list[str] | None = None):
        self.base_url = base_url
        self.capabilities = ",".join(capabilities or ["video"])

    def _request(self, method: str, path: str, secret: str | None = None, body: dict | None = None, timeout: float = 15):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base_url + path, data=data, method=method)
        req.add_header("x-agent-version", AGENT_VERSION)
        # Wat deze speler kan; de server laat webpagina's anders weg of stuurt een momentopname.
        req.add_header("x-player-capabilities", self.capabilities)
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

    def report_plays(self, secret: str, plays: list[dict]) -> None:
        with self._request("POST", "/api/player/plays", secret, body={"plays": plays}):
            pass

    def upload_screenshot(self, secret: str, jpeg: bytes) -> None:
        req = urllib.request.Request(self.base_url + "/api/player/screenshot", data=jpeg, method="POST")
        req.add_header("x-agent-version", AGENT_VERSION)
        req.add_header("content-type", "image/jpeg")
        req.add_header("authorization", f"Bearer {secret}")
        try:
            with urllib.request.urlopen(req, timeout=30):
                pass
        except urllib.error.HTTPError as err:
            raise ApiError(err.code, err.read().decode(errors="replace")[:200]) from err

    def download(self, url: str, secret: str, target: Path, expected_sha: str) -> None:
        tmp = target.with_suffix(".part")
        digest = hashlib.sha256()
        with self._request("GET", url, secret, timeout=120) as res, tmp.open("wb") as out:
            while chunk := res.read(1 << 16):
                digest.update(chunk)
                out.write(chunk)
                # Een lange download is geen vastgelopen speler.
                sd_notify("WATCHDOG=1")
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
    def __init__(self, config: Config, mpv: Mpv, cec: Cec, browser: Browser | None = None):
        self.config = config
        self.mpv = mpv
        self.cec = cec
        # Alleen op een speler die webpagina's kan tonen.
        self.browser = browser
        self.capabilities = ["video", "web", "planning", "plays"] if browser else ["video", "planning", "plays"]
        self.clips_dir = config.data_dir / "clips"
        self.state_file = config.data_dir / "state.json"
        self.manifest_file = config.data_dir / "manifest.json"
        self.clips_dir.mkdir(parents=True, exist_ok=True)
        self.server = Server(config.server_url, self.capabilities) if config.server_url else None
        self.state = read_json(self.state_file) or {}
        self.manifest: dict | None = read_json(self.manifest_file)
        # Wat er nu in mpv staat: (bestanden, spoed); None = opnieuw klaarzetten.
        self.playing: tuple[list[str], bool] | None = None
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
        # Hoe vaak elke dia is getoond, tot de server het weet.
        self.plays = PlayCounter(config.data_dir / "plays.json")
        self.next_plays = 0.0
        # Opdracht van de beheerder die is uitgevoerd maar nog niet aan de server gemeld.
        self.command_done: dict | None = None
        # Tv met de hand aan of uit gezet: (aan?, wat het schema toen zei). Geldt tot het schema omslaat.
        self.tv_override: tuple[bool, bool] | None = None
        self.mpv_failures = 0
        self.last_time_pos: float | None = None
        self.stalled_since: float | None = None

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
            "clips": len(self.current(m)["clips"]) if m else 0,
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
            self.server = Server(url, self.capabilities)
            log.info("Nieuw serveradres: %s", url)
        if url or repair:
            self.forget_pairing()
            self.stop_browser()
            self.mpv.stop()
            self.playing = None
            self.last_error = None
            return True
        return False

    def forget_pairing(self) -> None:
        self.state = {}
        self.state_file.unlink(missing_ok=True)
        self.manifest = None
        self.manifest_file.unlink(missing_ok=True)
        self.pairing_code = None
        # De tellingen horen bij de organisatie waar de speler aan gekoppeld was.
        self.plays.clear()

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
            self.stop_browser()
            self.mpv.stop()
            self.mpv.configure_clock(False, "top-right")
            self.playing = None
            self.pairing_code = manifest["pairingCode"]
            self.show("Voer deze code in bij Spelers in de beheeromgeving van Dialoop." + self.setup_hint(), code=manifest["pairingCode"])
            return
        self.pairing_code = None

        try:
            # Eerst wat er nu hoort te spelen; dan staat een wijziging of spoedmelding meteen op het scherm.
            self.download_missing(self.current(manifest, only_present=False)["clips"])
        except (OSError, ValueError, ApiError) as err:
            log.warning("Downloaden mislukt, later opnieuw: %s", err)
            self.last_error = f"Downloaden mislukt: {err}"[:200]
            self.send_status(manifest)
            return  # blijf de vorige afspeellijst spelen
        self.manifest = manifest
        write_json(self.manifest_file, manifest)
        try:
            missing = self.missing(self.all_clips(manifest))
            if missing:
                self.apply()
                self.download_missing(missing)
            self.cleanup(manifest)
        except (OSError, ValueError, ApiError) as err:
            # Wat later aan de beurt is, komt bij een volgende poging; de oude clips blijven tot dan staan.
            log.warning("Downloaden voor later mislukt, straks opnieuw: %s", err)
            self.last_error = f"Downloaden mislukt: {err}"[:200]
        self.send_plays()
        self.handle_command(manifest.get("command"))
        self.send_status(manifest)

    def current_clip(self) -> str | None:
        path = self.mpv.get("path", None)
        if not path or self.mpv.get("idle-active", True):
            return None
        name = Path(str(path)).name
        return name[:-4] if name.endswith(".mp4") and len(name) == 68 else None

    def setup_password(self) -> str | None:
        """Het wachtwoord van de hotspot en de instelpagina (staat ook op de sticker)."""
        try:
            return self.config.password_file.read_text().strip()[:63] or None
        except (OSError, ValueError):
            return None

    def send_status(self, manifest: dict) -> None:
        """Vertelt de server wat er op de tv staat; mislukken is niet erg."""
        clips = self.all_clips(manifest)
        try:
            disk = shutil.disk_usage(self.config.data_dir)
            status = {
                "clipSha": self.current_clip(),
                "tvOn": self.tv_on,
                "cached": len(clips) - len(self.missing(clips)),
                "total": len(clips),
                "addresses": local_addresses()[:5],
                "setupPort": self.config.setup_port,
                # Zodat de beheerder ook zonder wifi op de hotspot en de instelpagina kan.
                "setupPassword": self.setup_password(),
                "uptimeS": int(time.monotonic()),
                "diskFreeMb": disk.free // (1024 * 1024),
                "error": self.last_error,
                "commandDone": self.command_done,
            }
            self.server.report(self.state["secret"], status)
            self.command_done = None
        except (OSError, ValueError, ApiError) as err:
            log.debug("Status melden mislukt: %s", err)

    def send_plays(self) -> None:
        """Meldt hoe vaak de dia's zijn getoond; mislukt het, dan blijft het staan voor een volgende keer."""
        if time.monotonic() < self.next_plays:
            return
        plays = self.plays.pending()
        if not plays:
            return
        try:
            self.server.report_plays(self.state["secret"], plays)
        except ApiError as err:
            log.info("Server neemt de vertoningen niet aan: %s", err)
            self.next_plays = time.monotonic() + PLAYS_RETRY_SECONDS
        except (OSError, ValueError) as err:
            log.debug("Vertoningen melden mislukt: %s", err)
        else:
            self.plays.reported(plays)
            self.plays.save()
            # Na een tijd zonder internet kan er meer klaarstaan: dan meteen door bij het volgende manifest.
            self.next_plays = time.monotonic() + (0 if len(plays) == MAX_ROWS else PLAYS_SECONDS)

    # ---------- Opdrachten op afstand ----------

    def handle_command(self, command: dict | None) -> None:
        """Voert een opdracht uit het manifest één keer uit en onthoudt het resultaat voor de status."""
        if not command or not command.get("id") or command["id"] == self.state.get("last_command"):
            return
        # Eerst onthouden, zodat een opdracht die de speler herstart niet steeds opnieuw gebeurt.
        self.state["last_command"] = command["id"]
        write_json(self.state_file, self.state)
        kind = command.get("type")
        log.info("Opdracht van de beheerder: %s", kind)
        ok, message = True, None
        try:
            if kind == "screenshot":
                ok, message = self.take_screenshot()
            elif kind == "clear-cache":
                self.stop_browser()
                self.mpv.stop()
                for f in self.clips_dir.iterdir():
                    f.unlink(missing_ok=True)
                self.playing = None
                self.download_missing(self.all_clips(self.manifest))
            elif kind in ("tv-on", "tv-off"):
                self.set_tv_override(kind == "tv-on")
            elif kind == "reboot" and not self.may_reboot():
                ok, message = False, "Opnieuw opstarten mag niet; installeer de speler opnieuw met install.sh."
            elif kind in ("restart", "reboot"):
                # Eerst melden dat het gelukt is; daarna is de speler even weg.
                self.command_done = {"id": command["id"], "ok": True, "message": None}
                if self.manifest:
                    self.send_status(self.manifest)
                if kind == "reboot":
                    subprocess.run(ROOT_REBOOT_COMMAND if self.is_root() else REBOOT_COMMAND, capture_output=True, timeout=30, check=True)
                    return
                self.stop_browser()
                self.mpv.stop()
                raise SystemExit(0)  # systemd (Restart=always) start de speler opnieuw
            else:
                ok, message = False, f"Onbekende opdracht: {kind}"
        except SystemExit:
            raise
        except Exception as err:  # noqa: BLE001 - een mislukte opdracht mag de speler niet stoppen
            log.warning("Opdracht %s mislukt: %s", kind, err)
            ok, message = False, str(err)[:200]
        self.command_done = {"id": command["id"], "ok": ok, "message": message}

    @staticmethod
    def is_root() -> bool:
        return os.geteuid() == 0

    @classmethod
    def may_reboot(cls) -> bool:
        """Mag de speler het apparaat herstarten? install.sh zet daarvoor een regel in /etc/sudoers.d."""
        if cls.is_root():
            return os.access(ROOT_REBOOT_COMMAND[0], os.X_OK)
        try:
            return subprocess.run(["sudo", "-n", "-l", *REBOOT_COMMAND[2:]], capture_output=True, timeout=10).returncode == 0
        except (OSError, subprocess.SubprocessError):
            return False

    def take_screenshot(self) -> tuple[bool, str | None]:
        """Schermafbeelding van wat mpv toont (met klok en meldingen) als JPEG naar de server."""
        target = self.config.data_dir / "screenshot.jpg"
        target.unlink(missing_ok=True)
        if self.browser and shutil.which("grim"):
            # In cage: het hele scherm, ook een webpagina die boven mpv staat.
            subprocess.run(["grim", "-t", "jpeg", "-q", "85", str(target)], capture_output=True, timeout=20, check=False)
        if not target.exists():
            try:
                self.mpv.command("screenshot-to-file", str(target), "window", timeout=15)
            except (RuntimeError, OSError):
                # Niet elke uitvoer kan het hele venster vastleggen; dan alleen de video.
                self.mpv.command("screenshot-to-file", str(target), "video", timeout=15)
        if not target.exists():
            return False, "Er kon geen schermafbeelding worden gemaakt"
        self.server.upload_screenshot(self.state["secret"], target.read_bytes())
        target.unlink(missing_ok=True)
        return True, None

    def set_tv_override(self, on: bool) -> None:
        m = self.manifest or {}
        tz = ZoneInfo(m.get("timezone") or "Europe/Amsterdam")
        self.tv_override = (on, tv_should_be_on(m.get("schedule"), datetime.now(tz)))
        self.apply_schedule()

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
            hotspot = "" if self.config.display == "fb" else ", of verbind met de hotspot van de speler om wifi in te stellen"
            self.show(f"Geen verbinding met de server.\nControleer de wifi{hotspot}." + self.setup_hint())

    def clip_file(self, clip: dict) -> Path:
        return self.clips_dir / f"{clip['sha256']}.mp4"

    def missing(self, clips: list[dict]) -> list[dict]:
        return [c for c in clips if not self.clip_file(c).exists()]

    @staticmethod
    def all_clips(manifest: dict) -> list[dict]:
        """Alles wat de speler moet bewaren: ook de presentaties en dia's die later aan de beurt zijn."""
        plan = manifest.get("plan")
        return plan_clips(plan) if plan else manifest.get("clips", [])

    def current(self, m: dict, now: datetime | None = None, only_present: bool = True) -> dict:
        """Wat er nu hoort te spelen: clips, urgent, clock en screen. Een oudere server stuurt geen plan maar alleen dat."""
        if not m.get("plan"):
            return m
        now = now or datetime.now(ZoneInfo(m.get("timezone") or "Europe/Amsterdam"))
        return resolve_plan(m["plan"], now, (lambda c: self.clip_file(c).exists()) if only_present else (lambda c: True))

    def download_missing(self, clips: list[dict]) -> None:
        for clip in self.missing(clips):
            target = self.clip_file(clip)
            if not target.exists():
                log.info("Downloaden: %s", clip["sha256"][:12])
                self.server.download(clip["url"], self.state["secret"], target, clip["sha256"])

    def cleanup(self, manifest: dict) -> None:
        keep = {self.clip_file(c).name for c in self.all_clips(manifest)}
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

    def apply(self, now: datetime | None = None) -> None:
        if not self.manifest:
            return
        m = self.current(self.manifest, now)
        self.mpv.configure_clock(
            m["clock"]["enabled"],
            m["clock"]["position"],
            [c["sha256"] for c in m["clips"] if c.get("footer")],
            m.get("screen") or "liggend",
            # Dia's waar de klok uit staat (oudere servers sturen "clock" niet: dan overal).
            [c["sha256"] for c in m["clips"] if c.get("clock") is False],
        )
        present = [c for c in m["clips"] if self.clip_file(c).exists()]
        self.plays.set_playlist(present, self.manifest.get("timezone"))
        files = [str(self.clip_file(c)) for c in present]
        urgent = bool(m.get("urgent"))
        if (files, urgent) != self.playing:
            if not files:
                self.mpv.stop()
                self.show("Er staan geen dia's aan voor dit scherm.")
            else:
                self.clear_message()
                idle = self.mpv.get("idle-active", True)
                # Een spoedmelding (of het einde ervan) gaat meteen in, zonder de huidige clip af te spelen.
                # Staat de tv uit, dan ook: anders begint de ochtend met de rest van een oude clip.
                if idle or urgent or (self.playing and self.playing[1]) or self.tv_on is False:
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
                log.info("Nieuwe afspeellijst: %d clips%s", len(files), " (spoedmelding)" if urgent else "")
            self.playing = (files, urgent)

        if self.remove_first_when_advanced and (self.mpv.get("playlist-pos", 0) or 0) > 0:
            self.mpv.command("playlist-remove", 0)
            self.remove_first_when_advanced = False

    def sync_web(self) -> None:
        """Webpagina tonen zolang de momentopname-clip van een webpagina-dia speelt; anders sluiten."""
        if not self.browser:
            return
        page = None
        if self.manifest and self.tv_on is not False and not self.message:
            sha = self.current_clip()
            page = next((c["web"] for c in self.current(self.manifest)["clips"] if sha and c.get("sha256") == sha and c.get("web")), None)
        if page:
            self.browser.show(page["url"], float(page.get("zoom") or 1))
        else:
            self.browser.stop()

    def stop_browser(self) -> None:
        if self.browser:
            self.browser.stop()

    def apply_schedule(self, now: datetime | None = None) -> None:
        m = self.manifest
        if not m:
            return
        tz = ZoneInfo(m.get("timezone") or "Europe/Amsterdam")
        scheduled = tv_should_be_on(m.get("schedule"), now or datetime.now(tz))
        should = scheduled
        if self.tv_override is not None:
            # Met de hand aan of uit gezet: dat geldt tot het schema zelf omslaat.
            if self.tv_override[1] == scheduled:
                should = self.tv_override[0]
            else:
                self.tv_override = None
        if should != self.tv_on:
            log.info("Tv %s %s", "aan" if should else "uit", "volgens schema" if should == scheduled else "op verzoek van de beheerder")
            if should:
                self.cec.tv_on()
            elif m.get("schedule") or self.tv_override is not None:
                self.cec.tv_standby()
            self.mpv.set_pause(not should)
            self.tv_on = should

    # ---------- Bewaking ----------

    def restart_mpv(self, reason: str) -> None:
        log.warning("mpv opnieuw starten: %s", reason)
        self.mpv.kill()
        self.mpv.start()
        self.playing = None
        self.message = None
        self.mpv_failures = 0
        self.stalled_since = None
        self.last_time_pos = None

    def check_playback(self) -> None:
        """Start mpv opnieuw als het beeld stilstaat terwijl er iets hoort te spelen."""
        playing = self.manifest and self.tv_on is not False and not self.mpv.get("idle-active", True) and not self.mpv.get("pause", False)
        pos = self.mpv.get("time-pos", None) if playing else None
        if not playing or pos is None or pos != self.last_time_pos:
            self.last_time_pos = pos
            self.stalled_since = None
            return
        self.stalled_since = self.stalled_since or time.monotonic()
        if time.monotonic() - self.stalled_since > MPV_STALL_SECONDS:
            self.restart_mpv(f"beeld staat al {MPV_STALL_SECONDS} seconden stil")

    # ---------- Lus ----------

    def run(self) -> None:
        self.mpv.start()
        sd_notify("READY=1")
        last_poll = 0.0
        while True:
            # Teken van leven voor systemd (WatchdogSec): zonder dit herstart systemd de speler.
            sd_notify("WATCHDOG=1")
            try:
                if not self.mpv.alive():
                    log.warning("mpv is gestopt; opnieuw starten")
                    self.mpv.start()
                    self.playing = None
                    self.message = None
                if self.apply_requests():
                    last_poll = 0.0
                if time.monotonic() - last_poll >= POLL_SECONDS:
                    last_poll = time.monotonic()
                    self.plays.save()
                    self.poll()
                self.apply()
                self.apply_schedule()
                self.sync_web()
                self.check_playback()
                self.mpv_failures = 0
            except (OSError, RuntimeError, TimeoutError, ConnectionError, ValueError) as err:
                # Meestal reageert mpv niet. Een paar keer is niet erg; blijft het zo, dan opnieuw starten.
                self.mpv_failures += 1
                log.warning("Fout in de hoofdlus (%d keer op rij): %s", self.mpv_failures, err)
                if self.mpv_failures >= MPV_MAX_FAILURES:
                    self.restart_mpv("reageert niet meer")
            except Exception:  # noqa: BLE001 - de speler mag nooit stoppen
                log.exception("Onverwachte fout in de hoofdlus")
            # Met webpagina's vaker kijken, zodat de pagina snel na het begin van zijn clip verschijnt.
            time.sleep(WEB_TICK_SECONDS if self.browser else TICK_SECONDS)


def main() -> None:
    parser = argparse.ArgumentParser(description="Signage-speler")
    parser.add_argument("--config", type=Path, default=Path("/etc/signage/player.json"))
    parser.add_argument("--boot-config", type=Path, default=Path("/boot/firmware/signage.txt"))
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    config = Config.load(args.config, args.boot_config)
    config.data_dir.mkdir(parents=True, exist_ok=True)
    if config.display == "fb":
        from .fb import Backlight, FbPlayer, Framebuffer  # vereist Pillow, dat een gewone speler niet nodig heeft

        mpv = FbPlayer(Framebuffer(config.fb_device), Backlight(Path(config.backlight) if config.backlight else None))
    else:
        mpv = Mpv(config.data_dir / "mpv.sock", config.mpv_args, Path(__file__).resolve().parent.parent / "mpv")
    exe = find_browser(config.browser)
    browser = Browser(exe, config.data_dir / "browser") if web_capable(config.web, exe) else None
    if config.web and not browser:
        log.warning("Webpagina's staan aan, maar %s; de speler toont alleen video", "Chromium ontbreekt" if not exe else "de speler draait niet in cage")
    player = Player(config, mpv, Cec(config.cec_device), browser)
    if config.setup_port:
        try:
            SetupServer(player, config.password_file, config.setup_port).start()
        except OSError as err:
            log.warning("Instelpagina kan niet starten: %s", err)
    if config.display == "fb":
        mpv.counter = player.plays
    else:
        PlayEvents(mpv.socket_path, player.plays).start()
    try:
        player.run()
    finally:
        player.plays.save()


if __name__ == "__main__":
    main()
