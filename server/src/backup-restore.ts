/**
 * Een volledige backup terugzetten vanuit Platformbeheer > Backups: van de externe opslag of uit een
 * geüpload bestand. De webserver zet alleen een verzoek klaar; de worker voert het uit (en rendert
 * zolang niets). Volgorde: ophalen, ontsleutelen, uitpakken en controleren; dan een veiligheidsbackup
 * van de huidige stand; dan de database in één transactie vervangen; dan de media; dan de migraties
 * en alle dia's opnieuw laten maken.
 *
 * De status staat in een bestand in de datamap en niet in de database, want die wordt vervangen.
 */
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { BACKUP_NAME, backupSettings, createBackupFile, decryptFile, pgEnv, targetOf, tmpDir, withBackupLock } from "./backup.js";
import { makeTarget } from "./backup-targets.js";
import { config, paths } from "./config.js";
import type { Db } from "./db.js";
import { migrate } from "./migrate.js";

export type RestoreSource = { kind: "opslag"; name: string } | { kind: "upload"; name: string; file: string };
export type RestoreJob = {
  status: "wachtrij" | "bezig" | "klaar" | "mislukt";
  source: RestoreSource;
  requestedBy: string;
  requestedAt: string;
  step?: string;
  finishedAt?: string;
  error?: string;
  /** Waar de backup van de stand vóór het terugzetten staat. */
  safety?: string;
};

const jobFile = () => path.join(tmpDir(), "terugzetten.json");
const passwordFile = () => path.join(tmpDir(), "terugzetten.wachtwoord");

export async function readRestoreJob(): Promise<RestoreJob | null> {
  try {
    return JSON.parse(await fs.readFile(jobFile(), "utf8")) as RestoreJob;
  } catch {
    return null;
  }
}

async function writeJob(job: RestoreJob): Promise<void> {
  await fs.mkdir(tmpDir(), { recursive: true });
  const tmp = `${jobFile()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(job, null, 2));
  await fs.rename(tmp, jobFile());
}

/** Zet een verzoek klaar voor de worker. Geeft een foutmelding terug als er al een loopt. */
export async function requestRestore(source: RestoreSource, password: string, requestedBy: string): Promise<string | null> {
  const current = await readRestoreJob();
  if (current && (current.status === "wachtrij" || current.status === "bezig")) return "Er wordt al een backup teruggezet.";
  if (source.kind === "opslag" && !BACKUP_NAME.test(source.name)) return "Onbekende backup.";
  await fs.mkdir(tmpDir(), { recursive: true });
  await fs.rm(passwordFile(), { force: true });
  if (password) await fs.writeFile(passwordFile(), password, { mode: 0o600 });
  await writeJob({ status: "wachtrij", source, requestedBy, requestedAt: new Date().toISOString() });
  return null;
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-1000)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} stopte met code ${code}: ${stderr.trim()}`))));
  });
}

/**
 * Vervangt de hele database door de dump, in één transactie: lukt iets niet, dan blijft alles
 * zoals het was. Eerst het schema leeg, zodat tabellen die in de backup nog niet bestonden ook weg zijn
 * (de migraties maken ze daarna opnieuw).
 */
function restoreDatabase(dumpGz: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("psql", ["-q", "-v", "ON_ERROR_STOP=1", "--single-transaction", "-X"], {
      env: { ...process.env, ...pgEnv(config.databaseUrl) },
      stdio: ["pipe", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
    child.on("error", (err: NodeJS.ErrnoException) => reject(err.code === "ENOENT" ? new Error("psql is niet geïnstalleerd op de server.") : err));
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`De database terugzetten mislukte; er is niets veranderd. ${stderr.trim().split("\n").slice(-3).join(" ")}`)),
    );
    child.stdin.write("DROP SCHEMA public CASCADE;\nCREATE SCHEMA public;\n");
    pipeline(createReadStream(dumpGz), zlib.createGunzip(), child.stdin).catch((err) => {
      child.kill();
      reject(err);
    });
  });
}

/** Voert een klaargezet verzoek uit. Geeft true als er iets te doen was. */
export async function runRestore(db: Db): Promise<boolean> {
  const job = await readRestoreJob();
  if (!job || job.status !== "wachtrij") return false;
  const password = await fs.readFile(passwordFile(), "utf8").catch(() => "");
  await fs.rm(passwordFile(), { force: true });
  const step = async (text: string) => {
    job.step = text;
    await writeJob(job);
  };
  job.status = "bezig";
  const work = path.join(tmpDir(), `terugzetten-${Date.now()}`);
  try {
    await withBackupLock(db, async () => {
      await fs.mkdir(work, { recursive: true });
      // 1. Ophalen.
      let file: string;
      if (job.source.kind === "opslag") {
        await step("Backup ophalen van de externe opslag");
        const target = targetOf(await backupSettings(db));
        if (!target) throw new Error("Er is geen externe opslag ingesteld.");
        file = path.join(work, job.source.name);
        await makeTarget(target).download(job.source.name, file);
      } else file = job.source.file;

      // 2. Ontsleutelen.
      let tarFile = file;
      const head = Buffer.alloc(8);
      const fh = await fs.open(file);
      await fh.read(head, 0, 8, 0);
      await fh.close();
      if (head.toString() === "Salted__") {
        if (!password) throw new Error("Deze backup is versleuteld: vul het wachtwoord in.");
        await step("Ontsleutelen");
        tarFile = path.join(work, "backup.tar.gz");
        await decryptFile(file, tarFile, password);
      }

      // 3. Uitpakken en controleren.
      await step("Uitpakken en controleren");
      const out = path.join(work, "uit");
      await fs.mkdir(out);
      await run("tar", ["-xzf", tarFile, "-C", out, "--no-same-owner", "--no-same-permissions"]).catch(() => {
        throw new Error("Het bestand is geen backup van Dialoop of is beschadigd (verkeerd wachtwoord?).");
      });
      const meta = JSON.parse(await fs.readFile(path.join(out, "backup.json"), "utf8").catch(() => "{}"));
      if (meta.format !== "dialoop-backup") throw new Error("Dit is geen volledige backup van Dialoop (backup.json ontbreekt).");
      if (!(await fs.stat(path.join(out, "database.sql.gz")).catch(() => null))?.isFile()) throw new Error("De backup bevat geen database.");
      const media = path.join(out, "media");
      const mediaStat = await fs.lstat(media).catch(() => null);
      if (mediaStat && !mediaStat.isDirectory()) throw new Error("De map media in de backup is ongeldig.");
      if (!mediaStat) await fs.mkdir(media);
      if (job.source.kind === "opslag") await fs.rm(file, { force: true });
      if (tarFile !== file) await fs.rm(tarFile, { force: true });

      // 4. Eerst de huidige stand bewaren.
      await step("Backup maken van de huidige stand");
      const s = await backupSettings(db);
      const safety = await createBackupFile(tmpDir(), { password: s.password || undefined });
      const target = targetOf(s);
      if (target) {
        const t = makeTarget(target);
        await t.upload(safety.name, safety.file);
        await fs.rm(safety.file, { force: true });
        job.safety = `${t.describe()}/${safety.name}`;
      } else {
        const keep = path.join(config.dataDir, "backups");
        await fs.mkdir(keep, { recursive: true });
        await fs.rename(safety.file, path.join(keep, safety.name));
        job.safety = path.join(keep, safety.name);
      }

      // 5. De database.
      await step("Database terugzetten");
      await restoreDatabase(path.join(out, "database.sql.gz"));

      // 6. De media: de nieuwe map op de plek van de oude zetten.
      await step("Foto's, video's en lettertypen terugzetten");
      const old = `${paths.media()}-oud-${Date.now()}`;
      await fs.rename(paths.media(), old).catch(() => {});
      await fs.rename(media, paths.media());
      await fs.rm(old, { recursive: true, force: true });

      // 7. Bijwerken naar deze versie en alle dia's opnieuw laten maken.
      await step("Bijwerken en dia's opnieuw maken");
      await migrate(db);
      await db.query("UPDATE slides SET render_status = 'pending', updated_at = now()");
    });
    job.status = "klaar";
    job.step = undefined;
  } catch (err) {
    console.error("Terugzetten mislukt:", err);
    job.status = "mislukt";
    job.error = String((err as Error).message ?? err).slice(0, 1000);
  } finally {
    job.finishedAt = new Date().toISOString();
    await writeJob(job);
    await fs.rm(work, { recursive: true, force: true });
    if (job.source.kind === "upload") await fs.rm(job.source.file, { force: true });
  }
  return true;
}
