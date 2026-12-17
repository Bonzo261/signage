"""
Automatisch bijwerken van de spelersoftware via de signage-server.

Het manifest noemt de versie van de spelersoftware op de server (een hash over de bestanden in
signage_player/ en mpv/) plus de checksum van het pakket. Wijkt die af van de eigen versie, dan:

1. pakket downloaden en checksum controleren;
2. uitpakken en controleren dat de uitgepakte versie klopt;
3. huidige code naar previous/ verplaatsen en de nieuwe code op zijn plaats zetten;
4. een markering 'update-pending' schrijven en stoppen; systemd start de nieuwe versie.

De nieuwe versie haalt de markering weg na het eerste geslaagde contact met de server. Start hij
drie keer niet goed op, dan zet rollback.sh (ExecStartPre in de systemd-dienst) de vorige versie
terug en wordt deze versie overgeslagen tot de server een andere heeft.
"""

from __future__ import annotations

import hashlib
import logging
import os
import shutil
import tarfile
import tempfile
from pathlib import Path

log = logging.getLogger("signage.update")

UPDATABLE = ("mpv", "signage_player")
CODE_DIR = Path(__file__).resolve().parent.parent


def _files(root: Path, rel: str) -> list[str]:
    full = root / rel
    if full.is_file():
        return [rel]
    out: list[str] = []
    for child in sorted(full.iterdir()):
        if child.name == "__pycache__" or child.name.endswith(".pyc"):
            continue
        out.extend(_files(root, f"{rel}/{child.name}"))
    return out


def safe_extract(archive: Path, target: Path) -> None:
    """Pakt een tar.gz uit zonder bestanden buiten `target` (ook op Python zonder tarfile-filters)."""
    with tarfile.open(archive) as tar:
        if hasattr(tarfile, "data_filter"):
            tar.extractall(target, filter="data")
            return
        root = target.resolve()
        for member in tar.getmembers():
            dest = (target / member.name).resolve()
            if not (member.isfile() or member.isdir()) or (dest != root and root not in dest.parents):
                raise ValueError(f"onveilig bestand in pakket: {member.name}")
        tar.extractall(target)


def code_version(root: Path = CODE_DIR) -> str:
    """Zelfde berekening als codeVersion() op de server."""
    files = sorted(f for d in UPDATABLE if (root / d).exists() for f in _files(root, d))
    h = hashlib.sha256()
    for rel in files:
        data = (root / rel).read_bytes()
        h.update(f"{rel}\0{len(data)}\0".encode())
        h.update(data)
    return h.hexdigest()[:16]


class Updater:
    def __init__(self, data_dir: Path, code_dir: Path = CODE_DIR):
        self.data_dir = data_dir
        self.code_dir = code_dir
        self.marker = data_dir / "update-pending"
        self.blocked_file = data_dir / "update-blocked"
        self.version = code_version(code_dir)
        self.failed: set[str] = set()

    def confirm_healthy(self) -> None:
        """Na een geslaagd contact met de server: de huidige versie is goed."""
        if self.marker.exists():
            log.info("Bijgewerkte versie %s werkt", self.version)
            self.marker.unlink(missing_ok=True)
            shutil.rmtree(self.code_dir / "previous", ignore_errors=True)

    def wanted(self, agent: dict | None) -> bool:
        if not agent or not agent.get("version") or agent["version"] == self.version:
            return False
        if agent["version"] in self.failed:
            return False
        try:
            if self.blocked_file.read_text().strip() == agent["version"]:
                return False
        except OSError:
            pass
        if not os.access(self.code_dir, os.W_OK):
            log.warning("Nieuwe spelersoftware beschikbaar, maar %s is niet schrijfbaar; voer de installatie opnieuw uit", self.code_dir)
            self.failed.add(agent["version"])
            return False
        return True

    def apply(self, agent: dict, download) -> bool:
        """Installeert de nieuwe versie. `download(url, target, sha256)` haalt het pakket op.
        Geeft True als de speler moet herstarten."""
        target_version = agent["version"]
        log.info("Spelersoftware bijwerken: %s -> %s", self.version, target_version)
        try:
            with tempfile.TemporaryDirectory(dir=self.data_dir) as tmp:
                tmp_path = Path(tmp)
                archive = tmp_path / "player.tar.gz"
                download(agent["url"], archive, agent["sha256"])
                extracted = tmp_path / "nieuw"
                extracted.mkdir()
                safe_extract(archive, extracted)
                if code_version(extracted) != target_version:
                    raise ValueError("uitgepakte versie klopt niet")

                previous = self.code_dir / "previous"
                shutil.rmtree(previous, ignore_errors=True)
                previous.mkdir()
                for name in UPDATABLE:
                    current = self.code_dir / name
                    if current.exists():
                        os.replace(current, previous / name)
                    shutil.move(str(extracted / name), str(current))
            self.marker.write_text(f"0 {target_version}\n")
            log.info("Nieuwe versie geïnstalleerd; speler herstart")
            return True
        except Exception as err:  # noqa: BLE001 - een mislukte update mag de speler niet stoppen
            log.warning("Bijwerken mislukt: %s", err)
            self.failed.add(target_version)
            self._restore()
            return False

    def _restore(self) -> None:
        previous = self.code_dir / "previous"
        if not previous.exists():
            return
        for name in UPDATABLE:
            if (previous / name).exists():
                shutil.rmtree(self.code_dir / name, ignore_errors=True)
                os.replace(previous / name, self.code_dir / name)
        shutil.rmtree(previous, ignore_errors=True)
