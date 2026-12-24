import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { paths } from "./config.js";

/**
 * De spelersoftware zoals de server die aanbiedt: voor installeren (/install) en voor automatische
 * updates (het manifest noemt versie en checksum; de speler haalt het pakket op als zijn eigen
 * versie anders is).
 */

export const PACKAGE_FILES = ["install.sh", "rollback.sh", "mpv", "signage_player", "systemd", "wifi", "clock"];
/** Wat de speler zelf bijwerkt; hij berekent dezelfde versie over zijn eigen bestanden (agent.py). */
export const UPDATABLE = ["mpv", "signage_player"];

function listFiles(root: string, rel: string): string[] {
  const full = path.join(root, rel);
  const stat = fs.statSync(full);
  if (stat.isFile()) return [rel];
  return fs
    .readdirSync(full)
    .filter((name) => name !== "__pycache__" && !name.endsWith(".pyc"))
    .flatMap((name) => listFiles(root, path.posix.join(rel, name)));
}

/** Versie = hash over pad en inhoud van de bij te werken bestanden, gesorteerd. */
export function codeVersion(dir: string): string {
  const files = UPDATABLE.flatMap((d) => listFiles(dir, d)).sort();
  const hash = crypto.createHash("sha256");
  for (const rel of files) {
    const data = fs.readFileSync(path.join(dir, rel));
    hash.update(`${rel}\0${data.length}\0`);
    hash.update(data);
  }
  return hash.digest("hex").slice(0, 16);
}

export type PlayerPackage = { version: string; sha256: string; data: Buffer };

let cached: { pkg: PlayerPackage; checkedAt: number } | null = null;

function buildTarball(dir: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const tar = spawn("tar", ["-cz", "--exclude=__pycache__", "--exclude=*.pyc", "-C", dir, ...PACKAGE_FILES], { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let err = "";
    tar.stdout.on("data", (c: Buffer) => chunks.push(c));
    tar.stderr.on("data", (c: Buffer) => (err += c.toString()));
    tar.on("error", reject);
    tar.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`tar: ${err}`))));
  });
}

/** Het pakket, of null als de spelersoftware niet op deze server staat. Wordt hooguit elke minuut opnieuw gecontroleerd. */
export async function playerPackage(): Promise<PlayerPackage | null> {
  const dir = paths.player();
  if (cached && Date.now() - cached.checkedAt < 60_000) return cached.pkg;
  if (!PACKAGE_FILES.every((f) => fs.existsSync(path.join(dir, f)))) return null;
  const version = codeVersion(dir);
  if (cached?.pkg.version === version) {
    cached.checkedAt = Date.now();
    return cached.pkg;
  }
  const data = await buildTarball(dir);
  const pkg = { version, sha256: crypto.createHash("sha256").update(data).digest("hex"), data };
  cached = { pkg, checkedAt: Date.now() };
  return pkg;
}
