"""Aansturing van mpv via de JSON-IPC-socket."""

from __future__ import annotations

import json
import logging
import os
import socket
import subprocess
import time
from pathlib import Path

log = logging.getLogger(__name__)


class Mpv:
    def __init__(self, socket_path: Path, extra_args: list[str], script_dir: Path):
        self.socket_path = socket_path
        self.extra_args = extra_args
        self.script_dir = script_dir
        self.proc: subprocess.Popen | None = None
        self._request_id = 0

    def start(self) -> None:
        if self.proc and self.proc.poll() is None:
            return
        if self.socket_path.exists():
            self.socket_path.unlink()
        args = [
            "mpv",
            "--idle=yes",
            "--force-window=yes",
            "--fullscreen",
            "--loop-playlist=inf",
            "--keep-open=no",
            "--no-osc",
            "--no-input-default-bindings",
            "--no-terminal",
            "--cursor-autohide=always",
            f"--input-ipc-server={self.socket_path}",
            f"--script={self.script_dir / 'clock.lua'}",
            f"--script={self.script_dir / 'screen.lua'}",
            *self.extra_args,
        ]
        log.info("mpv starten: %s", " ".join(args))
        self.proc = subprocess.Popen(args, stdin=subprocess.DEVNULL)
        for _ in range(50):
            if self.socket_path.exists():
                return
            time.sleep(0.1)
        log.warning("mpv-socket niet gevonden na 5 seconden")

    def alive(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def kill(self) -> None:
        """Stopt mpv hard, bijvoorbeeld als het niet meer reageert."""
        if self.proc and self.proc.poll() is None:
            self.proc.kill()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
        self.proc = None

    def command(self, *args, timeout: float = 3.0):
        """Stuurt een commando en geeft het 'data'-veld van het antwoord terug."""
        self._request_id += 1
        rid = self._request_id
        payload = json.dumps({"command": list(args), "request_id": rid}) + "\n"
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(timeout)
            s.connect(os.fspath(self.socket_path))
            s.sendall(payload.encode())
            buf = b""
            while True:
                chunk = s.recv(65536)
                if not chunk:
                    raise ConnectionError("mpv sloot de verbinding")
                buf += chunk
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    msg = json.loads(line)
                    if msg.get("request_id") == rid:
                        if msg.get("error") not in (None, "success"):
                            raise RuntimeError(f"mpv: {msg['error']} bij {args}")
                        return msg.get("data")

    def get(self, prop: str, default=None):
        try:
            return self.command("get_property", prop)
        except RuntimeError:
            return default

    def show_message(self, text: str, code: str = "") -> None:
        """Meldingenscherm met logo (mpv/screen.lua); blijft staan tot er iets anders komt."""
        self.command("script-message", "signage-screen", text, code)

    def clear_message(self) -> None:
        self.command("script-message", "signage-screen", "", "")

    def set_pause(self, paused: bool) -> None:
        self.command("set_property", "pause", paused)

    def configure_clock(
        self,
        enabled: bool,
        position: str,
        footer_clips: list[str] | None = None,
        screen: str = "liggend",
        hidden_clips: list[str] | None = None,
    ) -> None:
        """Klok aan/uit. footer_clips (sha's) hebben de balk onderin: bij position "footer" staat de klok
        daarin, bij een hoek onderin net erboven. Op de clips in hidden_clips staat de klok uit.
        Bij een staand scherm (screen staand-rechtsom of staand-linksom) draait de klok mee met de dia."""
        self.command(
            "script-message",
            "signage-clock",
            "on" if enabled else "off",
            position,
            ",".join(footer_clips or []),
            screen,
            ",".join(hidden_clips or []),
        )

    def stop(self) -> None:
        self.command("stop")
