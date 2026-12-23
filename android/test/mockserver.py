"""
Nepserver voor de rooktest van de Android-speler in een emulator (.github/workflows/android.yml).

Doet wat de echte server doet volgens docs/speler-api.md, met een vast verloop:
1. De eerste twee manifesten: nog niet gekoppeld (koppelcode ABC234).
2. Daarna gekoppeld: twee clips uit --clips (de tweede met een live webpagina), klok in de balk.
3. Zodra de speler meldt dat er een clip speelt: opdracht "screenshot".
4. Is die binnen, dan volgt een lijst (v2) zonder de live webpagina. Die verandert steeds en dan kan uiautomator
   het scherm niet uitlezen, wat de updatetest nodig heeft. In v2 zit ook een plan: nu alleen de eerste clip, en
   vanaf twee tot drie minuten later alleen de tweede. Het manifest verandert daarna niet meer, dus de speler moet
   zelf wisselen. Wat hij voor en na dat moment meldt, staat in planning.log.
5. Met --update biedt hij die APK aan via /apk en /apk/versie, zoals de echte server.
Alles wat de speler stuurt, komt in --out (status.jsonl, plays.jsonl, screenshot.jpg, requests.log).
"""

import argparse
import hashlib
import json
import sys
import time
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

WEB_PAGE = b"""<!doctype html><html><head><meta charset="utf-8"><title>Live</title>
<style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;flex-direction:column;
background:#0057a3;color:#fff;font:bold 96px sans-serif}small{font-size:40px;font-weight:normal}</style></head>
<body>Live webpagina<small id="t"></small>
<script>setInterval(function(){document.getElementById('t').textContent=new Date().toLocaleTimeString()},500)</script>
</body></html>"""


class State:
    def __init__(self, clips: list[Path], out: Path, base: str, update: Path | None = None, update_code: int | None = None):
        self.clips = {hashlib.sha256(p.read_bytes()).hexdigest(): p for p in clips}
        self.order = list(self.clips)
        self.out = out
        self.base = base
        self.update = update
        self.update_code = update_code
        self.manifest_calls = 0
        self.playing_seen = False
        self.capabilities = set()
        self.switch_at: datetime | None = None

    def plan(self) -> dict:
        now = datetime.now(ZoneInfo("Europe/Amsterdam"))
        if not self.switch_at:
            self.switch_at = now.replace(second=0, microsecond=0) + timedelta(minutes=3)
        until = self.switch_at + timedelta(hours=6)
        first, second = self.order

        def playlist(name: str, sha: str) -> dict:
            clip = {"id": name, "sha256": sha, "durationMs": 8000, "url": f"/api/player/clips/{sha}.mp4", "footer": True, "clock": True}
            return {"id": name, "screen": "liggend", "clock": {"enabled": True, "position": "footer"}, "clips": [clip], "urgent": None}

        return {
            "default": "nu",
            "windows": [{"playlist": "straks", "schedule": {"on": f"{self.switch_at:%H:%M}", "off": f"{until:%H:%M}", "days": [1, 2, 3, 4, 5, 6, 7]}}],
            "playlists": [playlist("nu", first), playlist("straks", second)],
        }

    def check_plan(self, sha: str | None) -> None:
        """Speelt de goede clip? Rond het wisselen zelf (de clip van 8 seconden speelt uit) kijken we niet."""
        if not self.switch_at or not sha:
            return
        late = (datetime.now(self.switch_at.tzinfo) - self.switch_at).total_seconds()
        if late > 20:
            line = "na: " + ("goed" if sha == self.order[1] else "fout")
        elif late < -5:
            line = "voor: " + ("goed" if sha == self.order[0] else "nog oude lijst")
        else:
            return
        with (self.out / "planning.log").open("a") as f:
            f.write(line + "\n")


def handler(state: State):
    class H(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            line = f"{time.strftime('%H:%M:%S')} {self.command} {self.path} caps={self.headers.get('x-player-capabilities')} agent={self.headers.get('x-agent-version')}"
            with (state.out / "requests.log").open("a") as f:
                f.write(line + "\n")
            print(line, flush=True)

        def send_json(self, data, status=200):
            body = json.dumps(data).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def authorized(self):
            if self.headers.get("authorization") != "Bearer geheim":
                self.send_json({"error": "unauthorized"}, 401)
                return False
            return True

        def read_body(self) -> bytes:
            return self.rfile.read(int(self.headers.get("content-length") or 0))

        def do_GET(self):
            caps = self.headers.get("x-player-capabilities")
            if caps:
                state.capabilities.add(caps)
            if self.path == "/web.html":
                self.send_response(200)
                self.send_header("content-type", "text/html; charset=utf-8")
                self.send_header("content-length", str(len(WEB_PAGE)))
                self.end_headers()
                self.wfile.write(WEB_PAGE)
                return
            if state.update and self.path == "/apk/versie":
                data = state.update.read_bytes()
                self.send_json({"version": "rooktest", "versionCode": state.update_code, "size": len(data),
                                "sha256": hashlib.sha256(data).hexdigest(), "url": "/apk"})
                return
            if state.update and self.path == "/apk":
                data = state.update.read_bytes()
                self.send_response(200)
                self.send_header("content-type", "application/vnd.android.package-archive")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            if not self.authorized():
                return
            if self.path == "/api/player/manifest":
                state.manifest_calls += 1
                if state.manifest_calls <= 2:
                    self.send_json({"state": "pending", "pairingCode": "ABC234", "agent": {}})
                    return
                first, second = state.order[0], state.order[1]
                manifest = {
                    "state": "active",
                    "name": "Emulator",
                    "timezone": "Europe/Amsterdam",
                    "version": "v1",
                    "urgent": False,
                    "clips": [
                        {"id": "1", "sha256": first, "durationMs": 8000, "url": f"/api/player/clips/{first}.mp4", "footer": True},
                        {"id": "2", "sha256": second, "durationMs": 8000, "url": f"/api/player/clips/{second}.mp4", "footer": False,
                         "web": {"url": f"{state.base}/web.html", "zoom": 1}},
                    ],
                    "clock": {"enabled": True, "position": "footer"},
                    "schedule": None,
                    "screen": "liggend",
                    "settingsPin": "4827",
                    "command": {"id": "shot1", "type": "screenshot"} if state.playing_seen else None,
                    "agent": {"version": "x", "sha256": "x", "url": "/install/player.tar.gz"},
                }
                if (state.out / "screenshot.jpg").exists():
                    manifest["version"] = "v2"
                    for clip in manifest["clips"]:
                        clip.pop("web", None)
                    manifest["plan"] = state.plan()
                self.send_json(manifest)
                return
            if self.path.startswith("/api/player/clips/"):
                sha = self.path.rsplit("/", 1)[-1].removesuffix(".mp4")
                path = state.clips.get(sha)
                if not path:
                    self.send_json({"error": "not found"}, 404)
                    return
                data = path.read_bytes()
                self.send_response(200)
                self.send_header("content-type", "video/mp4")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            self.send_json({"error": "not found"}, 404)

        def do_POST(self):
            body = self.read_body()
            if self.path == "/api/player/register":
                self.send_json({"playerId": "emulator", "secret": "geheim", "pairingCode": "ABC234"})
                return
            if not self.authorized():
                return
            if self.path == "/api/player/status":
                status = json.loads(body or b"{}")
                if status.get("clipSha"):
                    state.playing_seen = True
                state.check_plan(status.get("clipSha"))
                with (state.out / "status.jsonl").open("a") as f:
                    f.write(json.dumps(status) + "\n")
                print("status:", json.dumps(status), flush=True)
                self.send_response(204)
                self.end_headers()
                return
            if self.path == "/api/player/plays":
                plays = json.loads(body)["plays"]
                with (state.out / "plays.jsonl").open("a") as f:
                    f.write(json.dumps(plays) + "\n")
                print("vertoningen:", json.dumps(plays), flush=True)
                self.send_response(204)
                self.end_headers()
                return
            if self.path == "/api/player/screenshot":
                (state.out / "screenshot.jpg").write_bytes(body)
                print(f"schermafbeelding ontvangen: {len(body)} bytes", flush=True)
                self.send_response(204)
                self.end_headers()
                return
            self.send_json({"error": "not found"}, 404)

    return H


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--clips", nargs=2, type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--base", default="http://10.0.2.2:8000", help="adres van deze server gezien vanuit de emulator")
    p.add_argument("--update", type=Path, help="nieuwere APK om via /apk aan te bieden")
    p.add_argument("--update-code", type=int, help="versiecode van die APK")
    args = p.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    state = State(args.clips, args.out, args.base, args.update, args.update_code)
    print(f"Nepserver op poort {args.port}, clips {state.order}", flush=True)
    sys.stdout.flush()
    ThreadingHTTPServer(("0.0.0.0", args.port), handler(state)).serve_forever()


if __name__ == "__main__":
    main()
