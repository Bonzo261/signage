import hashlib
import io
import os
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path

from signage_player.update import Updater, code_version

PLAYER = Path(__file__).resolve().parent.parent
ROLLBACK = PLAYER / "rollback.sh"


def make_tarball(src: Path) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name in ("mpv", "signage_player"):
            tar.add(src / name, arcname=name, filter=lambda t: None if "__pycache__" in t.name else t)
    return buf.getvalue()


class UpdateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.code = root / "code"
        self.data = root / "data"
        self.data.mkdir()
        for name in ("mpv", "signage_player"):
            shutil.copytree(PLAYER / name, self.code / name, ignore=shutil.ignore_patterns("__pycache__"))
        # Nieuwe versie: één bestand gewijzigd.
        self.new = root / "nieuw"
        shutil.copytree(self.code, self.new)
        with (self.new / "signage_player" / "schedule.py").open("a") as f:
            f.write("\n# nieuwe versie\n")
        self.tarball = make_tarball(self.new)
        self.agent = {"version": code_version(self.new), "sha256": hashlib.sha256(self.tarball).hexdigest(), "url": "/install/player.tar.gz"}

    def tearDown(self):
        self.tmp.cleanup()

    def download(self, url, target, sha):
        if hashlib.sha256(self.tarball).hexdigest() != sha:
            raise ValueError("checksum")
        Path(target).write_bytes(self.tarball)

    def test_versie_negeert_pycache(self):
        before = code_version(self.code)
        (self.code / "signage_player" / "__pycache__").mkdir()
        (self.code / "signage_player" / "__pycache__" / "x.pyc").write_bytes(b"x")
        self.assertEqual(code_version(self.code), before)

    def test_bijwerken_en_bevestigen(self):
        up = Updater(self.data, self.code)
        old = up.version
        self.assertTrue(up.wanted(self.agent))
        self.assertFalse(up.wanted({**self.agent, "version": old}))
        self.assertTrue(up.apply(self.agent, self.download))
        self.assertEqual(code_version(self.code), self.agent["version"])
        self.assertEqual(code_version(self.code / "previous"), old)
        self.assertEqual((self.data / "update-pending").read_text().split(), ["0", self.agent["version"]])

        # De nieuwe versie start en heeft contact met de server.
        Updater(self.data, self.code).confirm_healthy()
        self.assertFalse((self.data / "update-pending").exists())
        self.assertFalse((self.code / "previous").exists())

    def test_verkeerd_pakket_verandert_niets(self):
        up = Updater(self.data, self.code)
        old = up.version
        bad = {**self.agent, "version": "0" * 16}
        self.assertFalse(up.apply(bad, self.download))
        self.assertEqual(code_version(self.code), old)
        self.assertFalse(up.wanted(bad))  # niet steeds opnieuw proberen
        self.assertFalse((self.data / "update-pending").exists())

    def test_terugdraaien_als_nieuwe_versie_niet_start(self):
        up = Updater(self.data, self.code)
        old = up.version
        up.apply(self.agent, self.download)
        env = {**os.environ, "SIGNAGE_DATA": str(self.data), "SIGNAGE_CODE": str(self.code)}
        for _ in range(3):
            subprocess.run(["bash", str(ROLLBACK)], env=env, check=True, capture_output=True)
            self.assertEqual(code_version(self.code), self.agent["version"])
        out = subprocess.run(["bash", str(ROLLBACK)], env=env, check=True, capture_output=True, text=True).stdout
        self.assertIn("vorige versie terugzetten", out)
        self.assertEqual(code_version(self.code), old)
        self.assertEqual((self.data / "update-blocked").read_text().strip(), self.agent["version"])
        # Deze versie wordt daarna overgeslagen.
        self.assertFalse(Updater(self.data, self.code).wanted(self.agent))


if __name__ == "__main__":
    unittest.main()
