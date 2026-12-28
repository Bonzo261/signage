import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { config, paths } from "../config.js";
import { playerPackage } from "../player-package.js";

/**
 * Spelersoftware installeren vanaf deze server, zodat een Pi geen toegang tot de (privé) repo nodig heeft:
 *
 *   curl -fsSL https://signage.voorbeeld.nl/install | sudo bash
 *
 * /install geeft een klein script dat /install/player.tar.gz ophaalt, uitpakt en install.sh uitvoert
 * met het adres van deze server.
 *
 * De Android-speler (APK) staat op /apk: kort genoeg om in de browser van een tablet of in de app
 * Downloader op Android TV te typen, bijv. https://dialoop.nl/apk.
 */

/** De APK van de Android-speler die in de image zit (android/dist), of null als die er niet is. */
export async function androidApk(): Promise<{ file: string; name: string; version: string; size: number } | null> {
  const dir = paths.androidApk();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return null;
  }
  let best: { file: string; name: string; version: string; size: number; mtime: number } | null = null;
  for (const name of names) {
    const m = /^dialoop-speler-(.+)\.apk$/.exec(name);
    if (!m) continue;
    const file = path.join(dir, name);
    const st = await stat(file).catch(() => null);
    if (!st?.isFile()) continue;
    if (!best || st.mtimeMs > best.mtime) best = { file, name, version: m[1], size: st.size, mtime: st.mtimeMs };
  }
  return best && { file: best.file, name: best.name, version: best.version, size: best.size };
}

/** Checksum per APK; het bestand verandert niet zolang de server draait, dus één keer uitrekenen is genoeg. */
const apkHashes = new Map<string, string>();

async function apkSha256(file: string): Promise<string> {
  const st = await stat(file);
  const key = `${file}:${st.size}:${st.mtimeMs}`;
  let sha = apkHashes.get(key);
  if (!sha) {
    const hash = createHash("sha256");
    await pipeline(createReadStream(file), hash);
    sha = hash.digest("hex");
    apkHashes.set(key, sha);
  }
  return sha;
}

/** Versiecode uit dialoop-speler-<versie>.json naast de APK (gemaakt door android-apk.yml), of null. */
async function apkVersionCode(file: string): Promise<number | null> {
  try {
    const code = JSON.parse(await readFile(file.replace(/\.apk$/, ".json"), "utf8")).versionCode;
    return Number.isInteger(code) ? code : null;
  } catch {
    return null;
  }
}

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

  // Lenovo Smart Clock met Alpine Linux (docs/smart-clock-linux.md): alleen wat busybox kent, dus geen bash of curl.
  app.get("/install/klok", async (req, reply) => {
    const origin = serverOrigin(req);
    if (!origin) return reply.code(400).send("Onbekend serveradres");
    const script = `#!/bin/sh
# Maakt van een Lenovo Smart Clock met Alpine Linux een speler van ${origin}. Op de klok, als root:
#   wget -qO- ${origin}/install/klok | sh
set -eu
SERVER="${origin}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
echo "==> Spelersoftware downloaden van $SERVER"
wget -qO "$tmp/player.tar.gz" "$SERVER/install/player.tar.gz"
tar -xzf "$tmp/player.tar.gz" -C "$tmp"
sh "$tmp/clock/install.sh" "$SERVER"
`;
    return reply.type("text/x-shellscript; charset=utf-8").header("cache-control", "no-store").send(script);
  });

  // Lenovo Smart Clock ombouwen vanaf een Linux-pc (docs/smart-clock.md). Het script stelt vragen, dus de invoer komt van
  // de terminal en niet uit de pipe.
  app.get("/install/smart-clock", async (req, reply) => {
    const origin = serverOrigin(req);
    if (!origin) return reply.code(400).send("Onbekend serveradres");
    const script = `#!/usr/bin/env bash
# Bouwt een Lenovo Smart Clock (CD-24501F) om tot speler van ${origin}. Op een Linux-pc, zonder sudo:
#   curl -fsSL ${origin}/install/smart-clock | bash
set -euo pipefail
SERVER="${origin}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL "$SERVER/install/player.tar.gz" | tar -xz -C "$tmp"
bash "$tmp/clock/ombouwen.sh" "$SERVER" </dev/tty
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

  const apk = async (_req: FastifyRequest, reply: FastifyReply) => {
    const found = await androidApk();
    if (!found) {
      return reply
        .code(404)
        .type("text/plain; charset=utf-8")
        .send("De Android-speler staat niet op deze server. Vraag de APK aan je leverancier.");
    }
    return reply
      .type("application/vnd.android.package-archive")
      .header("content-disposition", `attachment; filename="${found.name}"`)
      .header("content-length", String(found.size))
      .header("x-apk-version", found.version)
      .header("cache-control", "no-store")
      .send(createReadStream(found.file));
  };
  app.get("/apk", apk);
  app.get("/install/android.apk", apk);
  // De app vergelijkt dit met zichzelf bij Instellingen > App bijwerken.
  app.get("/apk/versie", async (_req, reply) => {
    const found = await androidApk();
    if (!found) return reply.code(404).send({ error: "Geen APK op deze server" });
    return reply.header("cache-control", "no-store").send({
      version: found.version,
      versionCode: await apkVersionCode(found.file),
      size: found.size,
      sha256: await apkSha256(found.file),
      url: "/apk",
    });
  });
}
