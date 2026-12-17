"""Tv aan- en uitzetten via HDMI-CEC met cec-ctl (pakket v4l-utils)."""

from __future__ import annotations

import logging
import os
import shutil
import subprocess

log = logging.getLogger(__name__)


class Cec:
    def __init__(self, device: str = "/dev/cec0"):
        self.device = device
        # Zonder cec-ctl of CEC-apparaat (bijv. op een mini-pc) doet de speler niets met de tv.
        self.available = shutil.which("cec-ctl") is not None and os.path.exists(device)
        if not self.available:
            log.info("Geen HDMI-CEC (%s); tv aan/uit volgens schema werkt niet", device)
        self._configured = False

    def _run(self, *args: str) -> bool:
        if not self.available:
            return False
        try:
            subprocess.run(["cec-ctl", "-d", self.device, *args], check=True, capture_output=True, timeout=15)
            return True
        except (subprocess.SubprocessError, OSError) as err:
            log.warning("cec-ctl %s mislukt: %s", " ".join(args), err)
            return False

    def _configure(self) -> None:
        if not self._configured:
            # Meld de Pi aan als afspeelapparaat, anders negeren veel tv's de commando's.
            self._configured = self._run("--playback", "--osd-name", "Signage")

    def tv_on(self) -> bool:
        self._configure()
        return self._run("--to", "0", "--image-view-on")

    def tv_standby(self) -> bool:
        self._configure()
        return self._run("--to", "0", "--standby")
