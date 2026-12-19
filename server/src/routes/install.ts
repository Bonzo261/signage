import type { FastifyInstance, FastifyRequest } from "fastify";
import { config } from "../config.js";
import { playerPackage } from "../player-package.js";

/**
 * Spelersoftware installeren vanaf deze server, zodat een Pi geen toegang tot de (privé) repo nodig heeft:
 *
 *   curl -fsSL https://signage.voorbeeld.nl/install | sudo bash
 *
 * /install geeft een klein script dat /install/player.tar.gz ophaalt, uitpakt en install.sh uitvoert
 * met het adres van deze server.
 */

/** Het adres waarop de Pi deze server bereikt, zoals de browser of curl het gebruikte. */
function serverOrigin(req: FastifyRequest): string | null {
  if (config.publicUrl) return /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(config.publicUrl) ? config.publicUrl : null;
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
#   curl -fsSL ${origin}/install | sudo bash -s -- --web    # ook live webpagina's (Pi 4/5, mini-pc)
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
    const pkg = await playerPackage();
    if (!pkg) return reply.code(404).send("Spelersoftware niet gevonden op deze server");
    return reply
      .type("application/gzip")
      .header("content-disposition", 'attachment; filename="signage-player.tar.gz"')
      .header("x-player-version", pkg.version)
      .header("cache-control", "no-store")
      .send(pkg.data);
  });
}
