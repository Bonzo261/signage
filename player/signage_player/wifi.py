"""
Wifi bekijken en wijzigen vanaf de instelpagina.

De speler heeft zelf geen rechten om het netwerk te wijzigen. Dat doet dialoop-wifi (player/wifi/),
een hulpprogramma van root dat install.sh neerzet en dat de speler met sudo mag starten.
"""

from __future__ import annotations

import json
import logging
import subprocess
from pathlib import Path

log = logging.getLogger("signage.wifi")

HELPER = Path("/usr/local/sbin/dialoop-wifi")


class Wifi:
    def __init__(self, helper: Path = HELPER, prefix: tuple[str, ...] = ("sudo", "-n")):
        self.helper = helper
        self.prefix = prefix

    def installed(self) -> bool:
        """Spelers van vóór deze functie krijgen het hulpprogramma pas als install.sh opnieuw draait."""
        return self.helper.exists()

    def call(self, command: str, data: dict | None = None) -> dict:
        """Voert een opdracht uit. Een fout staat als melding voor de gebruiker in 'error'."""
        try:
            res = subprocess.run([*self.prefix, str(self.helper), command], input=json.dumps(data or {}),
                                 capture_output=True, text=True, timeout=90)
            answer = json.loads(res.stdout)
            if isinstance(answer, dict):
                return answer
        except (OSError, ValueError, subprocess.SubprocessError) as err:
            log.warning("dialoop-wifi %s mislukt: %s", command, err)
        return {"error": "De wifi-instellingen zijn nu niet te lezen of te wijzigen."}
