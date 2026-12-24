"""
Tekent de speler rechtstreeks op een framebuffer (/dev/fb0), voor een apparaat zonder DRM waar mpv niet
werkt: de eerste Lenovo Smart Clock met Alpine Linux. FbPlayer doet voor de hoofdlus (agent.py) hetzelfde
als Mpv in mpv.py: een afspeellijst in een lus, met een klok en een meldingenscherm eroverheen.

- ffmpeg pakt een clip uit in de maat en stand van het scherm; een eigen thread zet de beelden op tijd neer.
- Alles wat de speler zelf tekent (klok, meldingen) maakt Pillow.
- Het scherm van de klok ververst alleen na een FBIOPAN_DISPLAY, ook als er niets te schuiven valt.
- Een framebuffer die hoger is dan breed (de klok: 480x800) hangt een kwartslag gedraaid: linksboven op het
  scherm is rechtsboven in de framebuffer. Het beeld gaat er dus rechtsom gedraaid in.
"""

from __future__ import annotations

import contextlib
import fcntl
import logging
import mmap
import os
import struct
import subprocess
import threading
import time
from datetime import datetime
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

log = logging.getLogger(__name__)

FBIOGET_VSCREENINFO = 0x4600
FBIOGET_FSCREENINFO = 0x4602
FBIOPAN_DISPLAY = 0x4606

FPS = 30
# Lukt dat niet (een clip van 1920x1080 op een trage processor), dan voortaan minder beelden per seconde.
SLOW_FPS = 12
# Zo ver mag een clip achterlopen voordat we dat doen.
MAX_LAG = 1.0

# Zelfde kleuren als mpv/screen.lua.
BACKGROUND, WHITE, CORAL, GREY = (0, 0, 0), (255, 255, 255), (255, 107, 74), (185, 185, 194)


# ---------- Scherm ----------


class Framebuffer:
    """Een Linux-framebuffer van 32 bits per pixel."""

    def __init__(self, device: str = "/dev/fb0"):
        self.fd = os.open(device, os.O_RDWR)
        var = bytearray(160)
        fcntl.ioctl(self.fd, FBIOGET_VSCREENINFO, var, True)
        # xres, yres, xres_virtual, yres_virtual, xoffset, yoffset, bits_per_pixel, grayscale, red.offset
        self.width, self.height, _, _, _, _, bits, _, red = struct.unpack_from("9I", var)
        if bits != 32:
            raise OSError(f"{device} heeft {bits} bits per pixel; alleen 32 werkt")
        struct.pack_into("2I", var, 16, 0, 0)
        self.var = bytes(var)
        # struct fb_fix_screeninfo op een 64-bits kernel: line_length staat op 48.
        fix = bytearray(80)
        fcntl.ioctl(self.fd, FBIOGET_FSCREENINFO, fix, True)
        self.stride = struct.unpack_from("I", fix, 48)[0]
        # Volgorde van de kleuren in het geheugen, zoals ffmpeg en Pillow die noemen.
        self.pix_fmt, self.raw_mode = ("rgb0", "RGBX") if red == 0 else ("bgr0", "BGRX")
        self.mem = mmap.mmap(self.fd, self.stride * self.height)

    def write(self, frame: bytes | bytearray | memoryview) -> None:
        """Zet een heel beeld (width x height, 4 bytes per pixel) op het scherm."""
        row = self.width * 4
        if self.stride == row:
            self.mem[: len(frame)] = frame
        else:
            view = memoryview(frame)
            for y in range(self.height):
                self.mem[y * self.stride : y * self.stride + row] = view[y * row : (y + 1) * row]
        self.pan()

    def pan(self) -> None:
        fcntl.ioctl(self.fd, FBIOPAN_DISPLAY, self.var)

    def close(self) -> None:
        self.mem.close()
        os.close(self.fd)


class Backlight:
    """Schermverlichting. Op de klok regelt het programma autobright die; dat zetten we stil zolang het scherm uit is."""

    def __init__(self, path: Path | None):
        self.path = path
        self.level = "255"

    def set(self, on: bool) -> None:
        if not self.path or not self.path.exists():
            return
        try:
            if on:
                self.path.write_text(self.level)
                self.autobright("CONT")
            else:
                self.autobright("STOP")
                current = self.path.read_text().strip()
                if current != "0":
                    self.level = current
                self.path.write_text("0")
        except OSError as err:
            log.warning("Verlichting instellen mislukt: %s", err)

    @staticmethod
    def autobright(signal: str) -> None:
        with contextlib.suppress(OSError, subprocess.SubprocessError):
            subprocess.run(["killall", f"-{signal}", "autobright"], capture_output=True, timeout=5, check=False)


# ---------- Tekenen ----------


def find_font(bold: bool, roots: tuple[str, ...] = ("/usr/share/fonts", "/usr/local/share/fonts")) -> str | None:
    """Het bestand van Inter (pakket font-inter op Alpine, fonts-inter op Debian)."""
    wanted = ["Inter-Bold", "InterDisplay-Bold"] if bold else ["Inter-Regular", "InterDisplay-Regular"]
    found = {p.stem: str(p) for root in roots for p in Path(root).rglob("Inter*") if p.suffix in (".ttf", ".otf")}
    return next((found[name] for name in wanted if name in found), None)


class Fonts:
    def __init__(self):
        self.files = {bold: find_font(bold) for bold in (False, True)}
        self.cache: dict[tuple[bool, int], ImageFont.FreeTypeFont] = {}

    def get(self, size: float, bold: bool = False):
        key = (bold, max(1, round(size)))
        if key not in self.cache:
            file = self.files[bold]
            self.cache[key] = ImageFont.truetype(file, key[1]) if file else ImageFont.load_default(key[1])
        return self.cache[key]


# Beeldmerk op een vlak van 64x64 (zie mpv/screen.lua): beginpunt, dan lijnen (2 getallen) en bochten (6 getallen).
LOGO_D = [
    (10.5, 24), (10.5, 52), (10.5, 54, 12, 55.5, 14, 55.5), (31, 55.5), (44, 55.5, 54.5, 45, 54.5, 32),
    (54.5, 19, 44, 8.5, 31, 8.5), (25, 8.5), (23, 8.5, 21.5, 10, 21.5, 12), (21.5, 14, 23, 15.5, 25, 15.5),
    (31, 15.5), (40, 15.5, 47.5, 23, 47.5, 32), (47.5, 41, 40, 48.5, 31, 48.5), (17.5, 48.5), (17.5, 24),
    (17.5, 22, 16, 20.5, 14, 20.5), (12, 20.5, 10.5, 22, 10.5, 24),
]  # fmt: skip
LOGO_ARROW = [(12.5, 12), (24.5, 5), (24.5, 19)]
LOGO_PLAY = [(26, 23.5), (41.5, 32), (26, 40.5)]


def outline(path: list[tuple[float, ...]], scale: float) -> list[tuple[float, float]]:
    """Zet een pad met bochten om in punten."""
    points: list[tuple[float, float]] = []
    for step in path:
        if len(step) == 2:
            points.append((step[0], step[1]))
            continue
        x0, y0 = points[-1]
        x1, y1, x2, y2, x3, y3 = step
        for i in range(1, 13):
            t = i / 12
            a, b, c, d = (1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t**3
            points.append((a * x0 + b * x1 + c * x2 + d * x3, a * y0 + b * y1 + c * y2 + d * y3))
    return [(x * scale, y * scale) for x, y in points]


def logo(size: int) -> Image.Image:
    big = Image.new("RGB", (size * 4, size * 4), BACKGROUND)
    draw = ImageDraw.Draw(big)
    for path, color in ((LOGO_D, WHITE), (LOGO_ARROW, CORAL), (LOGO_PLAY, CORAL)):
        draw.polygon(outline(path, size * 4 / 64), fill=color)
    return big.resize((size, size), Image.Resampling.LANCZOS)


def wrap(text: str, font, width: float) -> list[str]:
    """Breekt regels af op spaties; een regel die past blijft zoals hij is."""
    lines: list[str] = []
    for part in text.split("\n"):
        line = ""
        for word in part.split(" "):
            longer = f"{line} {word}" if line else word
            if line and font.getlength(longer) > width:
                lines.append(line)
                line = word
            else:
                line = longer
        lines.append(line)
    return lines


def message_image(size: tuple[int, int], text: str, code: str, fonts: Fonts) -> Image.Image:
    """Meldingenscherm met logo; met een code staat die groot in beeld (koppelen)."""
    w, h = size
    img = Image.new("RGB", size, BACKGROUND)
    draw = ImageDraw.Draw(img)
    mark = round(h * 0.17)
    name = fonts.get(h * 0.11, True)
    name_w = name.getlength("Dialoop")
    left = round((w - mark - h * 0.03 - name_w) / 2)
    top = round(h * (0.06 if code else 0.12))
    img.paste(logo(mark), (left, top))
    draw.text((left + mark + h * 0.03, top + mark / 2), "Dialoop", font=name, fill=WHITE, anchor="lm")

    # De melding zo groot als past onder de kop (en onder de code).
    room_top = h * (0.70 if code else 0.38)
    if code:
        draw.text((w / 2, h * 0.31), "Koppelcode", font=fonts.get(h * 0.055), fill=GREY, anchor="mm")
        draw.text((w / 2, h * 0.50), " ".join(code), font=fonts.get(h * 0.24, True), fill=WHITE, anchor="mm")
    size_px = h * (0.05 if code else 0.065)
    while True:
        font = fonts.get(size_px)
        lines = wrap(text, font, w * 0.92)
        height = len(lines) * size_px * 1.35
        if (height <= h * 0.97 - room_top and all(font.getlength(s) <= w * 0.96 for s in lines)) or size_px < 12:
            break
        size_px -= 1
    for i, line in enumerate(lines):
        draw.text((w / 2, room_top + (i + 0.5) * size_px * 1.35), line, font=font, fill=WHITE, anchor="mm")
    return img


# Middelpunt van de klok op een staande dia van 1080x1920 (zie mpv/clock.lua).
PORTRAIT_CENTER = {"top-left": (125, 64), "top-right": (955, 64), "bottom-left": (125, 1856), "bottom-right": (955, 1856)}


def clock_patch(
    size: tuple[int, int], now: str, position: str, screen: str, in_bar: bool, fonts: Fonts
) -> tuple[Image.Image, tuple[int, int]]:
    """De klok als plaatje met doorzichtige rand, en de plek linksboven in het beeld. Zelfde plek als mpv/clock.lua."""
    w, h = size
    # De clip is 16:9 en staat in het midden; reken in 1920x1080.
    s = min(w / 1920, h / 1080)
    ox, oy = (w - 1920 * s) / 2, (h - 1080 * s) / 2
    k = 1.5 if screen == "klein" else 1
    footer = position == "footer" and in_bar
    font = fonts.get((56 if footer else 64) * k * s * 0.83, True)  # libass rekent met de regelhoogte
    stroke = 0 if footer else max(1, round(4 * k * s))
    x0, y0, x1, y1 = font.getbbox(now, stroke_width=stroke)
    patch = Image.new("RGBA", (round(x1 - x0) + 2, round(y1 - y0) + 2), (0, 0, 0, 0))
    ImageDraw.Draw(patch).text((1 - x0, 1 - y0), now, font=font, fill=(*WHITE, 255), stroke_width=stroke, stroke_fill=(0, 0, 0, 255))

    if screen.startswith("staand"):
        px, py = (955, 1860) if footer else PORTRAIT_CENTER.get(position, PORTRAIT_CENTER["bottom-right"])
        if not footer and in_bar and py > 960:
            py -= 120
        if screen == "staand-rechtsom":
            x, y, patch = py, 1080 - px, patch.transpose(Image.Transpose.ROTATE_90)
        else:
            x, y, patch = 1920 - py, px, patch.transpose(Image.Transpose.ROTATE_270)
        left, top = ox + x * s - patch.width / 2, oy + y * s - patch.height / 2
    elif footer:
        left, top = w / 2 - patch.width / 2, oy + (1080 - 60 * k) * s - patch.height / 2
    else:
        left = ox + 40 * k * s if position.endswith("left") else w - ox - 40 * k * s - patch.width
        if position.startswith("top"):
            top = oy + 32 * k * s
        else:
            top = h - oy - (32 + (120 if in_bar else 0)) * k * s - patch.height
    return patch, (max(0, min(w - patch.width, round(left))), max(0, min(h - patch.height, round(top))))


# ---------- Speler ----------


class FbPlayer:
    """Zelfde bediening als Mpv; `counter` telt de vertoningen (bij mpv doet PlayEvents dat)."""

    def __init__(self, fb, backlight: Backlight | None = None, ffmpeg: str = "ffmpeg"):
        self.fb = fb
        self.backlight = backlight or Backlight(None)
        self.ffmpeg = ffmpeg
        self.counter = None
        self.fonts = Fonts()
        self.rotated = fb.height > fb.width
        self.size = (fb.height, fb.width) if self.rotated else (fb.width, fb.height)
        self.frame_size = fb.width * fb.height * 4
        self.black = bytes(self.frame_size)

        # Alles hieronder valt onder `cond`; de speelthread wacht erop als er niets te doen is.
        self.cond = threading.Condition()
        self.thread: threading.Thread | None = None
        self.stopping = False
        self.playlist: list[str] = []
        self.pos = 0
        self.generation = 0  # hoger = de clip van nu afbreken
        self.paused = False
        self.time_pos: float | None = None
        self.message: tuple[str, str] | None = None
        self.message_frame: bytes | None = None
        self.clock = (False, "top-right", frozenset(), "liggend", frozenset())

        self.video: bytes | None = None  # laatste beeld uit de clip
        self.shown: bytes | None = None  # wat er op het scherm staat
        self.patch_key: tuple | None = None
        self.patch: tuple[Image.Image, tuple[int, int]] | None = None
        self.composed: tuple[bytes, Image.Image, bytes] | None = None  # beeld, klok, en die twee samen
        self.slow = False

    # ---------- Bediening (vanuit de hoofdlus) ----------

    def start(self) -> None:
        if self.alive():
            return
        with self.cond:
            self.stopping = False
            self.shown = None
        self.thread = threading.Thread(target=self._run, daemon=True, name="beeld")
        self.thread.start()

    def alive(self) -> bool:
        return self.thread is not None and self.thread.is_alive()

    def kill(self) -> None:
        with self.cond:
            self.stopping = True
            self.generation += 1
            self.playlist, self.pos, self.message, self.message_frame = [], 0, None, None
            self.cond.notify_all()
        if self.thread:
            self.thread.join(timeout=5)

    def command(self, *args, timeout: float = 3.0):
        name = args[0]
        if name == "screenshot-to-file":
            return self._screenshot(Path(args[1]))
        with self.cond:
            if name == "loadfile":
                if args[2] == "replace":
                    self.playlist, self.pos = [args[1]], 0
                    self.generation += 1
                else:
                    self.playlist.append(args[1])
            elif name == "playlist-clear":
                self.playlist, self.pos = self.playlist[self.pos : self.pos + 1], 0
            elif name == "playlist-remove":
                index = args[1]
                if index == self.pos:
                    self.generation += 1
                del self.playlist[index]
                if index < self.pos:
                    self.pos -= 1
            elif name == "stop":
                self.playlist, self.pos = [], 0
                self.generation += 1
            else:
                raise RuntimeError(f"onbekende opdracht: {name}")
            self.cond.notify_all()
        return None

    def get(self, prop: str, default=None):
        with self.cond:
            idle = not self.playlist
            if prop == "idle-active":
                return idle
            if prop == "pause":
                return self.paused
            if idle:
                return default
            if prop == "path":
                return self.playlist[self.pos % len(self.playlist)]
            if prop == "playlist-pos":
                return self.pos
            if prop == "time-pos":
                return self.time_pos if self.time_pos is not None else default
        return default

    def show_message(self, text: str, code: str = "") -> None:
        frame = self._to_fb(message_image(self.size, text, code, self.fonts)) if text or code else None
        with self.cond:
            self.message, self.message_frame = ((text, code) if frame else None), frame
            self.cond.notify_all()

    def clear_message(self) -> None:
        self.show_message("", "")

    def set_pause(self, paused: bool) -> None:
        """Pauze = het scherm hoort uit te staan (apply_schedule): zwart en zonder verlichting."""
        with self.cond:
            changed, self.paused = paused != self.paused, paused
            self.cond.notify_all()
        if changed:
            self.backlight.set(not paused)

    def configure_clock(
        self,
        enabled: bool,
        position: str,
        footer_clips: list[str] | None = None,
        screen: str = "liggend",
        hidden_clips: list[str] | None = None,
    ) -> None:
        with self.cond:
            self.clock = (enabled, position, frozenset(footer_clips or []), screen, frozenset(hidden_clips or []))

    def stop(self) -> None:
        self.command("stop")

    # ---------- Beeld ----------

    def _to_fb(self, img: Image.Image) -> bytes:
        """Een plaatje zoals je het ziet, omgezet naar de bytes van de framebuffer."""
        if self.rotated:
            img = img.transpose(Image.Transpose.ROTATE_270)
        return img.convert("RGB").tobytes("raw", self.fb.raw_mode)

    def _from_fb(self, frame: bytes) -> Image.Image:
        img = Image.frombytes("RGB", (self.fb.width, self.fb.height), bytes(frame), "raw", self.fb.raw_mode)
        return img.transpose(Image.Transpose.ROTATE_90) if self.rotated else img

    def _screenshot(self, target: Path) -> None:
        with self.cond:
            frame = self.shown or self.black
        self._from_fb(frame).save(target, quality=88)

    def _clock(self, path: str | None) -> tuple[Image.Image, tuple[int, int]] | None:
        """De klok voor deze clip, gedraaid zoals de framebuffer; alleen opnieuw tekenen als er iets verandert."""
        enabled, position, footer, screen, hidden = self.clock
        sha = Path(path).stem if path else None
        if not enabled or sha is None or sha in hidden:
            return None
        key = (datetime.now().strftime("%H:%M"), position, screen, sha in footer)
        if key != self.patch_key:
            patch, (x, y) = clock_patch(self.size, *key, self.fonts)
            if self.rotated:
                x, y = self.fb.width - y - patch.height, x
                patch = patch.transpose(Image.Transpose.ROTATE_270)
            self.patch_key, self.patch = key, (patch, (x, y))
        return self.patch

    def _with_clock(self, frame: bytes, patch: Image.Image, at: tuple[int, int]) -> bytes:
        """De meeste dia's staan stil: dan hoeft de klok niet bij elk beeld opnieuw getekend te worden."""
        if not self.composed or self.composed[0] is not frame or self.composed[1] is not patch:
            self.composed = (frame, patch, self._draw_patch(frame, patch, at))
        return self.composed[2]

    def _draw_patch(self, frame: bytes, patch: Image.Image, at: tuple[int, int]) -> bytes:
        """Zet de klok in het beeld; alleen de regels waar hij staat worden aangeraakt."""
        out = bytearray(frame)
        (x, y), (w, h), row = at, patch.size, self.fb.width * 4
        part = b"".join(out[(y + i) * row + x * 4 : (y + i) * row + (x + w) * 4] for i in range(h))
        img = Image.frombytes("RGB", (w, h), part, "raw", self.fb.raw_mode)
        img.paste(patch, (0, 0), patch)
        data = img.tobytes("raw", self.fb.raw_mode)
        for i in range(h):
            start = (y + i) * row + x * 4
            out[start : start + w * 4] = data[i * w * 4 : (i + 1) * w * 4]
        return bytes(out)

    def _refresh(self) -> None:
        """Zet op het scherm wat er nu hoort te staan: melding, beeld met klok, of zwart."""
        with self.cond:
            path = self.playlist[self.pos % len(self.playlist)] if self.playlist else None
            if self.paused:
                frame = self.black
            elif self.message_frame:
                frame = self.message_frame
            elif not path or not self.video:
                frame = self.black
            else:
                clock = self._clock(path)
                frame = self._with_clock(self.video, *clock) if clock else self.video
            if frame == self.shown:
                return
            self.shown = frame
        self.fb.write(frame)

    # ---------- Speelthread ----------

    def _run(self) -> None:
        try:
            while True:
                with self.cond:
                    if self.stopping:
                        return
                    path = self.playlist[self.pos] if self.playlist and not self.paused else None
                    generation = self.generation
                    if path is None:
                        self.time_pos = None
                        if not self.playlist:
                            self.video = None
                if path is None:
                    self._refresh()
                    with self.cond:
                        if not self.stopping and (self.paused or not self.playlist):
                            self.cond.wait(1)
                    continue
                slide = self.counter.slide_for(Path(path).stem) if self.counter else None
                finished = self._play(path, generation)
                if finished and slide and self.counter:
                    self.counter.count(slide)
                with self.cond:
                    # Afgebroken: de hoofdlus heeft de lijst al goed gezet.
                    if generation == self.generation and self.playlist:
                        self.pos = (self.pos + 1) % len(self.playlist)
                if finished is None:
                    time.sleep(1)  # kapotte clip: niet razendsnel blijven proberen
        except Exception:  # noqa: BLE001 - de hoofdlus ziet dat de thread weg is en start hem opnieuw
            log.exception("Het tekenen is gestopt")

    def _arguments(self, path: str) -> list[str]:
        w, h = self.size
        filters = [
            f"fps={SLOW_FPS if self.slow else FPS}",
            f"scale={w}:{h}:force_original_aspect_ratio=decrease:flags=bilinear",
            f"pad={w}:{h}:-1:-1:black",
            *(["transpose=clock"] if self.rotated else []),
            f"format={self.fb.pix_fmt}",
        ]
        return [self.ffmpeg, "-nostdin", "-v", "error", "-i", path, "-an", "-sn", "-vf", ",".join(filters), "-f", "rawvideo", "-"]

    def _play(self, path: str, generation: int) -> bool | None:
        """Speelt een clip af. True = helemaal gespeeld, False = afgebroken, None = niet af te spelen."""
        fps = SLOW_FPS if self.slow else FPS
        proc = subprocess.Popen(self._arguments(path), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, bufsize=0)
        assert proc.stdout is not None
        with contextlib.suppress(OSError):
            fcntl.fcntl(proc.stdout, fcntl.F_SETPIPE_SZ, 1 << 20)
        buffer = bytearray(self.frame_size)
        view = memoryview(buffer)
        count = 0
        start = time.monotonic()
        try:
            while self._read(proc.stdout, view):
                if count == 0:
                    start = time.monotonic()
                due = start + count / fps
                count += 1
                paused_at = time.monotonic()
                with self.cond:
                    while True:
                        if generation != self.generation or self.stopping:
                            return False
                        wait = due - time.monotonic()
                        if self.paused:
                            # Het scherm gaat uit: blijf bij dit beeld tot het weer aangaat.
                            self.cond.release()
                            try:
                                self._refresh()
                            finally:
                                self.cond.acquire()
                            if self.paused and generation == self.generation:
                                self.cond.wait(1)
                            shift = time.monotonic() - paused_at
                            start, due, paused_at = start + shift, due + shift, time.monotonic()
                        elif wait <= 0:
                            break
                        else:
                            self.cond.wait(wait)
                            paused_at = time.monotonic()
                    self.time_pos = count / fps
                    late = time.monotonic() - due
                    # Te laat: dit beeld overslaan, behalve af en toe een, zodat het niet stilstaat.
                    skip = late > 1 / fps and count % 5
                    if not skip and buffer != self.video:
                        self.video = bytes(buffer)
                if late > MAX_LAG and not self.slow:
                    log.warning("Deze speler haalt %d beelden per seconde niet; verder met %d", FPS, SLOW_FPS)
                    self.slow = True
                if not skip:
                    self._refresh()
            if count == 0:
                log.warning("Kan %s niet afspelen", Path(path).name)
                return None
            # Het laatste beeld nog zijn eigen tijd geven.
            time.sleep(max(0.0, start + count / fps - time.monotonic()))
            return True
        finally:
            proc.kill()
            proc.wait()
            proc.stdout.close()

    @staticmethod
    def _read(stream, view: memoryview) -> bool:
        """Leest precies één beeld; False aan het eind."""
        done = 0
        while done < len(view):
            n = stream.readinto(view[done:])
            if not n:
                return False
            done += n
        return True
