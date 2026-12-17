import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { paths } from "../config.js";

/**
 * Spelersoftware installeren vanaf deze server, zodat een Pi geen toegang tot de (privé) repo nodig heeft:
 *
 *   curl -fsSL https://signage.voorbeeld.nl/install | sudo bash
 *
 * /install geeft een klein script dat /install/player.tar.gz ophaalt, uitpakt en install.sh uitvoert
 * met het adres van deze server.
 */

const PLAYER_FILES = ["install.sh", "mpv", "signage_player", "systemd"];

/** Het adres waarop de Pi deze server bereikt, zoals de browser of curl het gebruikte. */
function serverOrigin(req: FastifyRequest): string | null {
  const host = req.headers.host ?? "";
  // Alleen gewone hostnamen en poorten: dit komt in een shellscript terecht.
  if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host)) return null;
  return `${req.protocol}://${host}`;
}

export async function installRoutes(app: FastifyInstance) {
  app.get("/install", async (req, reply) => {
    const origin = serverOrigin(req);
    if (!origin) return reply.code(400).send("Onbekend serveradres");
    const script = `#!/usr/bin/env bash
# Installeert de signage-speler en koppelt hem aan ${origin}
#   curl -fsSL ${origin}/install | sudo bash
#   curl -fsSL ${origin}/install | sudo bash -s -- --no-hotspot
set -euo pipefail
SERVER="${origin}"
if [[ $EUID -ne 0 ]]; then
  echo "Start dit met sudo: curl -fsSL $SERVER/install | sudo bash" >&2
  exit 1
fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
echo "==> Spelersoftware downloaden van $SERVER"
curl -fsSL "$SERVER/install/player.tar.gz" | tar -xz -C "$tmp"
bash "$tmp/install.sh" "$SERVER" "$@"
`;
    return reply.type("text/x-shellscript; charset=utf-8").header("cache-control", "no-store").send(script);
  });

  app.get("/install/player.tar.gz", async (_req, reply) => {
    const dir = paths.player();
    if (!PLAYER_FILES.every((f) => fs.existsSync(path.join(dir, f)))) {
      return reply.code(404).send("Spelersoftware niet gevonden op deze server");
    }
    const tar = spawn("tar", ["-cz", "--exclude=__pycache__", "-C", dir, ...PLAYER_FILES], { stdio: ["ignore", "pipe", "inherit"] });
    return reply
      .type("application/gzip")
      .header("content-disposition", 'attachment; filename="signage-player.tar.gz"')
      .header("cache-control", "no-store")
      .send(tar.stdout);
  });
}
