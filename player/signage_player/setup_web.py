"""
Instelpagina van de speler, te openen via de eigen hotspot (http://10.41.0.1:8080) of via het
gewone netwerk (http://<ip-van-de-pi>:8080).

- Beveiligd met het wachtwoord van de speler (staat op de bootpartitie en op de sticker).
- Toont de status en het serveradres, en laat het serveradres wijzigen (na een verbindingstest).
- Laat het wifi-netwerk wijzigen (zie wifi.py); lukt dat niet, dan gaat de speler terug naar het oude.
- 'Opnieuw koppelen' vergeet de koppeling, zodat de tv weer een koppelcode toont.

Alleen de standaardbibliotheek; draait in een eigen thread naast de hoofdlus.
"""

from __future__ import annotations

import hmac
import html
import logging
import secrets
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable, Protocol

from .wifi import Wifi

log = logging.getLogger("signage.setup")

COOKIE = "speler_sessie"
SESSION_SECONDS = 30 * 60
MAX_FAILURES = 5  # per minuut, daarna even wachten


class Controls(Protocol):
    """Wat de instelpagina van de speler nodig heeft (Player implementeert dit)."""

    def status(self) -> dict: ...
    def request_server_url(self, url: str) -> None: ...
    def request_repair(self) -> None: ...


def normalize_url(value: str) -> str | None:
    """Geeft een net serveradres terug (zonder / aan het eind), of None als het geen http(s)-adres is."""
    value = value.strip()
    if value and "://" not in value:
        value = "https://" + value
    parts = urllib.parse.urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.hostname or parts.query or parts.fragment or parts.username:
        return None
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc.lower(), parts.path.rstrip("/"), "", ""))


def check_server(url: str, timeout: float = 8) -> str | None:
    """Probeert /healthz van de server. Geeft None als het lukt, anders een foutmelding in het Nederlands."""
    try:
        with urllib.request.urlopen(url + "/healthz", timeout=timeout) as res:
            if res.status == 200:
                return None
            return f"De server antwoordde met code {res.status}."
    except urllib.error.HTTPError as err:
        return f"De server antwoordde met code {err.code}. Klopt het adres?"
    except (OSError, ValueError) as err:
        reason = getattr(err, "reason", err)
        return f"De server is niet bereikbaar ({reason})."


def local_addresses() -> list[str]:
    """IPv4-adressen van de speler (zonder 127.x), voor op het scherm."""
    found: list[str] = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith("127.") and ip not in found:
                found.append(ip)
    except OSError:
        pass
    # Het adres dat naar buiten gebruikt wordt (er wordt niets verstuurd).
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))
            ip = s.getsockname()[0]
            if not ip.startswith("127.") and ip not in found:
                found.insert(0, ip)
    except OSError:
        pass
    return found


STYLE = """
body{font-family:system-ui,sans-serif;max-width:34rem;margin:0 auto;padding:1rem;color:#1c2033;background:#f5f6fa}
h1{font-size:1.4rem;color:#1b2a6b}.brand{display:flex;align-items:center;gap:.5rem;font-weight:700;font-size:1.2rem;color:#1b2a6b;margin:.5rem 0 1rem}.brand svg{width:2rem;height:2rem}.card{background:#fff;border-radius:10px;padding:1rem;margin:0 0 1rem;box-shadow:0 1px 3px #0001}
label{display:block;font-weight:600;margin:.6rem 0 .2rem}input[type=text],input[type=password],input[type=url]{width:100%;box-sizing:border-box;padding:.6rem;font-size:1rem;border:1px solid #b8c4d0;border-radius:6px}
button{padding:.6rem 1rem;font-size:1rem;border:0;border-radius:6px;background:#1b2a6b;color:#fff;font-weight:600;margin-top:.8rem}
button.secondary{background:#eef0f7;color:#1b2a6b}.msg{padding:.6rem;border-radius:6px;background:#fff1ec;border:1px solid #ff6b4a}.err{background:#fde8e8}
dt{color:#5b6b7b;font-size:.9rem}dd{margin:0 0 .5rem}.help{color:#5b6b7b;font-size:.9rem}
a.button{display:inline-block;padding:.6rem 1rem;border-radius:6px;background:#eef0f7;color:#1b2a6b;font-weight:600;text-decoration:none;margin-top:.8rem}
h2{font-size:1.1rem;color:#1b2a6b;margin:0 0 .5rem}.net{display:flex;align-items:center;gap:.6rem;font-weight:400;margin:0;padding:.55rem 0;border-bottom:1px solid #eef0f7}
.net span{flex:1;overflow-wrap:anywhere}.net small{color:#5b6b7b;text-align:right}.saved{display:flex;align-items:center;justify-content:space-between;gap:.6rem;padding:.4rem 0}.saved span{overflow-wrap:anywhere}.saved button{margin:0}
"""


# Dialoop-beeldmerk (de D als lus), zelfde als in de beheeromgeving.
LOGO = (
    "<svg viewBox='0 0 64 64' aria-hidden='true'>"
    "<path d='M14 24V52H31A19 19 0 0 0 31 12H25' fill='none' stroke='#1b2a6b' stroke-width='7' stroke-linecap='round' stroke-linejoin='round'/>"
    "<path d='M13.5 12L23.5 6V18Z' fill='#ff6b4a' stroke='#ff6b4a' stroke-width='2' stroke-linejoin='round'/>"
    "<path d='M27 24.5L40 32L27 39.5Z' fill='#ff6b4a' stroke='#ff6b4a' stroke-width='3' stroke-linejoin='round'/></svg>"
)


def page(title: str, body: str) -> bytes:
    return (
        "<!doctype html><html lang=nl><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
        f"<title>{html.escape(title)} · Dialoop</title><style>{STYLE}</style>"
        f"<body><div class=brand>{LOGO}<span>Dialoop</span></div>{body}</body></html>"
    ).encode()


class SetupServer:
    def __init__(self, controls: Controls, password_file: Path, port: int = 8080, host: str = "0.0.0.0",
                 check: Callable[[str], str | None] = check_server, wifi: Wifi | None = None):
        self.controls = controls
        self.password_file = password_file
        self.check = check
        self.wifi = wifi or Wifi()
        self.sessions: dict[str, float] = {}
        self.failures: list[float] = []
        self.lock = threading.Lock()
        handler = type("Handler", (_Handler,), {"app": self})
        self.httpd = ThreadingHTTPServer((host, port), handler)
        self.httpd.daemon_threads = True

    @property
    def port(self) -> int:
        return self.httpd.server_address[1]

    def password(self) -> str | None:
        try:
            value = self.password_file.read_text().strip()
        except OSError:
            return None
        return value or None

    def start(self) -> None:
        threading.Thread(target=self.httpd.serve_forever, name="instelpagina", daemon=True).start()
        log.info("Instelpagina op poort %d", self.port)

    def stop(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()

    # Sessies en inlogpogingen

    def login(self, given: str) -> str | None:
        with self.lock:
            now = time.monotonic()
            self.failures = [t for t in self.failures if now - t < 60]
            if len(self.failures) >= MAX_FAILURES:
                return None
            expected = self.password()
            if expected and hmac.compare_digest(given.strip().encode(), expected.encode()):
                token = secrets.token_urlsafe(24)
                self.sessions = {t: exp for t, exp in self.sessions.items() if exp > now}
                self.sessions[token] = now + SESSION_SECONDS
                return token
            self.failures.append(now)
            return None

    def locked_out(self) -> bool:
        with self.lock:
            now = time.monotonic()
            return len([t for t in self.failures if now - t < 60]) >= MAX_FAILURES

    def valid(self, token: str | None) -> bool:
        with self.lock:
            exp = self.sessions.get(token or "")
            return bool(exp and exp > time.monotonic())

    def logout(self, token: str | None) -> None:
        with self.lock:
            self.sessions.pop(token or "", None)


class _Handler(BaseHTTPRequestHandler):
    app: SetupServer
    server_version = "signage-speler"

    def log_message(self, fmt, *args):
        log.debug("%s %s", self.address_string(), fmt % args)

    # Hulpjes

    def token(self) -> str | None:
        cookie = SimpleCookie(self.headers.get("cookie", ""))
        return cookie[COOKIE].value if COOKIE in cookie else None

    def send_page(self, title: str, body: str, status: int = 200, cookie: str | None = None) -> None:
        data = page(title, body)
        self.send_response(status)
        self.send_header("content-type", "text/html; charset=utf-8")
        self.send_header("cache-control", "no-store")
        self.send_header("x-frame-options", "DENY")
        if cookie is not None:
            self.send_header("set-cookie", cookie)
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def redirect(self, location: str, cookie: str | None = None) -> None:
        self.send_response(303)
        self.send_header("location", location)
        if cookie is not None:
            self.send_header("set-cookie", cookie)
        self.send_header("content-length", "0")
        self.end_headers()

    def form(self) -> dict[str, str]:
        length = min(int(self.headers.get("content-length") or 0), 10_000)
        raw = self.rfile.read(length).decode(errors="replace")
        return {k: v[0] for k, v in urllib.parse.parse_qs(raw, keep_blank_values=True).items()}

    def same_origin(self) -> bool:
        # Formulieren alleen vanaf deze pagina zelf (geen andere site die namens de gebruiker post).
        origin = self.headers.get("origin") or self.headers.get("referer")
        if not origin:
            return True
        return urllib.parse.urlsplit(origin).netloc == self.headers.get("host")

    # Pagina's

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path)
        msg = urllib.parse.parse_qs(path.query).get("msg", [""])[0]
        if path.path == "/wifi" and self.app.valid(self.token()):
            return self.wifi_page(msg)
        if path.path not in ("/", "/wifi"):
            return self.send_page("Niet gevonden", "<h1>Niet gevonden</h1><p><a href='/'>Naar de instelpagina</a></p>", 404)
        if not self.app.valid(self.token()):
            return self.login_page(msg)
        self.status_page(msg)

    def login_page(self, msg: str = "", status: int = 200) -> None:
        if self.app.password() is None:
            body = ("<h1>Speler instellen</h1><div class='card msg err'>Er is geen wachtwoord ingesteld. Zet een wachtwoord in "
                    f"<code>{html.escape(self.app.password_file.name)}</code> op de SD-kaart en start de speler opnieuw op.</div>")
            return self.send_page("Speler instellen", body, 503)
        note = f"<p class='msg err'>{html.escape(msg)}</p>" if msg else ""
        body = (
            "<h1>Speler instellen</h1>" + note +
            "<form class=card method=post action=/login><label for=pw>Wachtwoord van de speler</label>"
            "<input id=pw type=password name=password autocomplete=current-password required autofocus>"
            "<div class=help>Staat op de sticker van de speler (zelfde als het wachtwoord van de hotspot).</div>"
            "<button type=submit>Inloggen</button></form>"
        )
        self.send_page("Speler instellen", body, status)

    def status_page(self, msg: str) -> None:
        st = self.app.controls.status()
        rows = [
            ("Serveradres", st.get("server_url") or "niet ingesteld"),
            ("Status", st.get("state_label", "")),
            ("Naam in de beheeromgeving", st.get("name") or "nog niet gekoppeld"),
            ("Dia's in de afspeellijst", str(st.get("clips", 0))),
            ("Laatste contact met de server", st.get("last_ok") or "nog niet"),
            ("Adres van deze speler", ", ".join(local_addresses()) or "onbekend"),
            ("Versie", st.get("version", "")),
        ]
        if st.get("last_error"):
            rows.insert(2, ("Laatste fout", st["last_error"]))
        dl = "".join(f"<dt>{html.escape(k)}</dt><dd>{html.escape(v)}</dd>" for k, v in rows)
        note = f"<p class='msg'>{html.escape(msg)}</p>" if msg else ""
        body = (
            "<h1>Speler instellen</h1>" + note +
            f"<div class=card><dl>{dl}</dl></div>"
            + self.wifi_card() +
            "<form class=card method=post action=/server><label for=url>Serveradres</label>"
            f"<input id=url type=url name=server_url value='{html.escape(st.get('server_url') or '', quote=True)}' "
            "placeholder='https://signage.voorbeeld.nl' required>"
            "<div class=help>De speler test eerst of de server bereikbaar is. Na een nieuw adres toont de tv een nieuwe koppelcode.</div>"
            "<label><input type=checkbox name=force value=1> Ook opslaan als de server nu niet bereikbaar is</label>"
            "<button type=submit>Opslaan</button></form>"
            "<form class=card method=post action=/repair><div class=help>Vergeet de koppeling met de server. De tv toont daarna "
            "een nieuwe koppelcode die je bij Spelers invoert.</div><button class=secondary type=submit>Opnieuw koppelen</button></form>"
            "<form method=post action=/logout><button class=secondary type=submit>Uitloggen</button></form>"
        )
        self.send_page("Speler instellen", body)

    # Wifi

    def wifi_card(self) -> str:
        """Kaart op de instelpagina: huidig netwerk en hoe de laatste wissel afliep."""
        if not self.app.wifi.installed():
            return ("<div class=card><h2>Wifi</h2><div class=help>Wifi wijzigen vanaf deze pagina kan pas nadat het "
                    "installatiecommando nog een keer is uitgevoerd op deze speler.</div></div>")
        st = self.app.wifi.call("status")
        if st.get("error"):
            return f"<div class=card><h2>Wifi</h2><div class=help>{html.escape(st['error'])}</div></div>"
        return (f"<div class=card><h2>Wifi</h2>{self.wifi_result(st)}<div>{html.escape(self.wifi_current(st))}</div>"
                "<a class=button href=/wifi>Wifi wijzigen</a></div>")

    @staticmethod
    def wifi_current(st: dict) -> str:
        cur = st.get("current")
        if not cur:
            return "Niet verbonden met wifi."
        return f"Eigen hotspot {cur['ssid']} staat aan." if cur["hotspot"] else f"Verbonden met {cur['ssid']}."

    @staticmethod
    def wifi_result(st: dict) -> str:
        last = st.get("last")
        if not last or last["state"] == "ok":
            return ""
        if last["state"] == "busy":
            return f"<p class=msg>De speler wisselt nu naar {html.escape(last['ssid'])}. Ververs deze pagina over een minuut.</p>"
        return f"<p class='msg err'>Wisselen naar {html.escape(last['ssid'])} is niet gelukt. {html.escape(last['message'])}</p>"

    def wifi_page(self, msg: str) -> None:
        wifi = self.app.wifi
        back = "<p><a href='/'>Terug naar de instelpagina</a></p>"
        if not wifi.installed():
            return self.redirect("/")
        st = wifi.call("status")
        if st.get("error"):
            return self.send_page("Wifi wijzigen", f"<h1>Wifi wijzigen</h1><div class='card msg err'>{html.escape(st['error'])}</div>{back}")
        found = wifi.call("scan")
        saved = st["saved"]
        known = {p["ssid"] for p in saved}
        cur = st.get("current")
        nets = ""
        for n in found.get("networks", []):
            if cur and n["ssid"] == cur["ssid"]:
                continue
            usable = n["security"] in ("psk", "sae", "open")
            notes = [f"{n['strength']}%"]
            if not usable:
                notes.append("niet geschikt")
            elif n["ssid"] in known:
                notes.append("bewaard")
            elif n["security"] == "open":
                notes.append("zonder wachtwoord")
            nets += (f"<label class=net><input type=radio name=ssid value='{html.escape(n['ssid'], quote=True)}'{'' if usable else ' disabled'}>"
                     f"<span>{html.escape(n['ssid'])}</span><small>{', '.join(notes)}</small></label>")
        scan_note = f"<p class='msg err'>{html.escape(found['error'])}</p>" if found.get("error") else ""
        note = f"<p class=msg>{html.escape(msg)}</p>" if msg else ""
        forget = "".join(
            f"<form class=saved method=post action=/wifi/forget><span>{html.escape(p['ssid'])}</span>"
            f"<input type=hidden name=uuid value='{html.escape(p['uuid'], quote=True)}'><button class=secondary type=submit>Vergeten</button></form>"
            for p in saved if not (cur and p["uuid"] == cur["uuid"])
        )
        body = (
            "<h1>Wifi wijzigen</h1>" + note + f"<div class=card>{self.wifi_result(st)}{html.escape(self.wifi_current(st))}</div>"
            "<form class=card method=post action=/wifi><h2>Kies een netwerk</h2>" + scan_note + nets +
            "<label class=net><input type=radio name=ssid value=''><span>Ander netwerk, naam zelf typen</span></label>"
            "<label for=other>Naam van het andere netwerk</label><input id=other type=text name=other autocapitalize=none autocorrect=off autocomplete=off spellcheck=false>"
            # Zichtbaar, want een tikfout in een lang wifi-wachtwoord is op een telefoon snel gemaakt.
            "<label for=wpw>Wifi-wachtwoord</label><input id=wpw type=text name=password autocapitalize=none autocorrect=off autocomplete=off spellcheck=false>"
            "<div class=help>Leeg laten bij een bewaard netwerk of een netwerk zonder wachtwoord.</div>"
            "<label class=net><input type=checkbox name=keep value=1><span>Het huidige netwerk bewaren als reserve</span></label>"
            "<label class=net><input type=checkbox name=force value=1><span>Ook wisselen als de server via het nieuwe netwerk niet bereikbaar is</span></label>"
            "<button type=submit name=action value=connect>Nu wisselen</button> "
            "<button class=secondary type=submit name=action value=save>Alleen bewaren voor later</button>"
            "<div class=help>Lukt het wisselen niet, dan gaat de speler vanzelf terug naar het huidige netwerk. "
            "<b>Alleen bewaren</b> is handig als de speler naar een andere plek gaat.</div></form>"
            + (f"<div class=card><h2>Bewaarde netwerken</h2>{forget}</div>" if forget else "") + back
        )
        self.send_page("Wifi wijzigen", body)

    def wifi_post(self, data: dict[str, str]) -> None:
        wifi = self.app.wifi
        ssid = data.get("ssid") or data.get("other", "").strip()
        password = data.get("password", "")
        if data.get("action") == "save":
            res = wifi.call("save", {"ssid": ssid, "password": password})
            text = res.get("error") or f"{ssid} is bewaard. De speler verbindt ermee zodra hij opstart op een plek met dit netwerk."
            return self.redirect("/wifi?msg=" + urllib.parse.quote(text))
        before = wifi.call("status").get("current")
        res = wifi.call("connect", {
            "ssid": ssid, "password": password, "keep_old": data.get("keep") == "1", "force": data.get("force") == "1",
            "check_url": self.app.controls.status().get("server_url") or None,
        })
        if res.get("error"):
            return self.redirect("/wifi?msg=" + urllib.parse.quote(res["error"]))
        log.info("Wifi wisselen via de instelpagina")
        port = "" if self.app.port == 80 else f":{self.app.port}"
        address = html.escape(f"http://{socket.gethostname()}.local{port}")
        old = f"het netwerk {before['ssid']}" if before and not before["hotspot"] else "zijn eigen hotspot"
        # Geen redirect: de verbinding valt zo weg, dus alles wat je moet weten staat in dit antwoord.
        self.send_page("Wifi wisselen", (
            f"<h1>De speler wisselt naar {html.escape(ssid)}</h1><div class=card><p>Dit duurt hooguit een paar minuten. "
            "Deze pagina valt intussen weg; de presentatie blijft spelen.</p>"
            f"<p><b>Gelukt?</b> Dan vind je de speler op {html.escape(ssid)}. Verbind je telefoon met dat netwerk en open "
            f"<a href='{address}'>{address}</a>. Werkt dat niet, dan staat het nieuwe adres in de beheeromgeving bij Spelers.</p>"
            f"<p><b>Niet gelukt?</b> Dan komt de speler terug op {html.escape(old)}. Open daar deze pagina opnieuw; dan zie je waarom.</p></div>"
            "<p><a href='/'>Naar de instelpagina</a></p>"
        ))

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        if not self.same_origin():
            return self.send_page("Geweigerd", "<h1>Geweigerd</h1>", 403)
        data = self.form()
        if path == "/login":
            if self.app.locked_out():
                return self.login_page("Te veel pogingen. Wacht een minuut en probeer het opnieuw.", 429)
            token = self.app.login(data.get("password", ""))
            if not token:
                time.sleep(1)
                return self.login_page("Dat wachtwoord klopt niet.", 401)
            return self.redirect("/", f"{COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={SESSION_SECONDS}")
        token = self.token()
        if not self.app.valid(token):
            return self.redirect("/")
        if path == "/logout":
            self.app.logout(token)
            return self.redirect("/", f"{COOKIE}=; Path=/; Max-Age=0")
        if path == "/server":
            url = normalize_url(data.get("server_url", ""))
            if not url:
                return self.redirect("/?msg=" + urllib.parse.quote("Vul een adres in zoals https://signage.voorbeeld.nl."))
            problem = self.app.check(url)
            if problem and data.get("force") != "1":
                return self.redirect("/?msg=" + urllib.parse.quote(f"Niet opgeslagen. {problem}"))
            self.app.controls.request_server_url(url)
            log.info("Serveradres gewijzigd via de instelpagina: %s", url)
            done = "Opgeslagen. De tv toont zo een nieuwe koppelcode."
            return self.redirect("/?msg=" + urllib.parse.quote(done if not problem else f"{done} Let op: {problem}"))
        if path in ("/wifi", "/wifi/forget") and not self.app.wifi.installed():
            return self.redirect("/")
        if path == "/wifi":
            return self.wifi_post(data)
        if path == "/wifi/forget":
            res = self.app.wifi.call("forget", {"uuid": data.get("uuid", "")})
            return self.redirect("/wifi?msg=" + urllib.parse.quote(res.get("error") or "Het netwerk is vergeten."))
        if path == "/repair":
            self.app.controls.request_repair()
            return self.redirect("/?msg=" + urllib.parse.quote("De koppeling is vergeten. De tv toont zo een nieuwe koppelcode."))
        self.send_page("Niet gevonden", "<h1>Niet gevonden</h1>", 404)
