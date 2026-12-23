/**
 * Volledige backup van het platform: de hele database (pg_dump) plus alle geüploade bestanden
 * (foto's, video's, lettertypen). Clips en voorbeelden zitten er niet in: die maakt de server
 * opnieuw. De worker maakt de backup volgens het schema bij Platformbeheer > Backups en zet hem
 * op de externe opslag; oude backups daar ruimt hij op.
 *
 * Met een wachtwoord wordt het bestand versleuteld (AES-256-CBC met PBKDF2, hetzelfde formaat als
 * `openssl enc`), zodat je het ook zonder deze software kunt ontsleutelen:
 *   openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -in backup.tar.gz.enc -out backup.tar.gz
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { BRAND } from "./brand.js";
import { config, paths } from "./config.js";
import type { Db } from "./db.js";
import { mailConfigured, sendMail } from "./mail.js";
import { makeTarget, type SftpSettings, type TargetKind, type TargetSettings } from "./backup-targets.js";
import { createRequire } from "node:module";

const pkg = createRequire(import.meta.url)("../package.json") as { version: string };

export type Schedule = "uit" | "dagelijks" | "wekelijks";

export type BackupSettings = {
  schedule: Schedule;
  /** Uur (0-23, Nederlandse tijd) waarop de automatische backup start. */
  hour: number;
  /** Hoeveel backups er op de externe opslag blijven staan; oudere worden verwijderd. */
  keep: number;
  target: TargetKind | "";
  s3: { endpoint: string; region: string; bucket: string; prefix: string; accessKey: string; secretKey: string };
  webdav: { url: string; user: string; pass: string };
  sftp: SftpSettings;
  map: { path: string };
  /** Leeg = niet versleutelen. */
  password: string;
  /** Mail naar de platformbeheerders als een automatische backup mislukt. */
  notify: boolean;
};

export const BACKUP_DEFAULTS: BackupSettings = {
  schedule: "uit",
  hour: 3,
  keep: 14,
  target: "",
  s3: { endpoint: "", region: "", bucket: "", prefix: "dialoop", accessKey: "", secretKey: "" },
  webdav: { url: "", user: "", pass: "" },
  sftp: { host: "", port: 22, user: "", pass: "", privateKey: "", path: "", hostKey: "" },
  map: { path: "" },
  password: "",
  notify: true,
};

/** Naam van een backupbestand; alleen bestanden die hierop lijken worden ooit opgeruimd. */
export const BACKUP_NAME = /^dialoop-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.tar\.gz(\.enc)?$/;
export const PBKDF2_ITER = 100_000;

export async function backupSettings(db: Db): Promise<BackupSettings> {
  const { rows } = await db.query("SELECT value FROM platform_settings WHERE key = 'backup'");
  const s = (rows[0]?.value ?? {}) as Partial<BackupSettings>;
  return {
    ...BACKUP_DEFAULTS,
    ...s,
    s3: { ...BACKUP_DEFAULTS.s3, ...(s.s3 ?? {}) },
    webdav: { ...BACKUP_DEFAULTS.webdav, ...(s.webdav ?? {}) },
    sftp: { ...BACKUP_DEFAULTS.sftp, ...(s.sftp ?? {}) },
    map: { ...BACKUP_DEFAULTS.map, ...(s.map ?? {}) },
  };
}

export async function saveBackupSettings(db: Db, s: BackupSettings): Promise<void> {
  await db.query(
    `INSERT INTO platform_settings (key, value) VALUES ('backup', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(s)],
  );
}

/** De ingestelde opslag, of null als die niet (volledig) is ingevuld. */
export function targetOf(s: BackupSettings): TargetSettings | null {
  if (s.target === "s3" && s.s3.endpoint && s.s3.bucket && s.s3.accessKey && s.s3.secretKey) return { kind: "s3", s3: s.s3 };
  if (s.target === "webdav" && s.webdav.url) return { kind: "webdav", webdav: s.webdav };
  if (s.target === "sftp" && s.sftp.host && s.sftp.user && (s.sftp.pass || s.sftp.privateKey)) return { kind: "sftp", sftp: s.sftp };
  if (s.target === "map" && path.isAbsolute(s.map.path)) return { kind: "map", map: s.map };
  return null;
}

/**
 * De opslag openen. Bij SFTP wordt de vingerafdruk van de server bij de eerste verbinding bewaard;
 * daarna weigert de koppeling een server met een andere sleutel.
 */
export function openTarget(db: Db, target: TargetSettings) {
  return makeTarget(target, {
    onHostKey: async (fp) => {
      const s = await backupSettings(db);
      if (s.sftp.host === (target.kind === "sftp" ? target.sftp.host : "") && !s.sftp.hostKey) await saveBackupSettings(db, { ...s, sftp: { ...s.sftp, hostKey: fp } });
    },
  });
}

export const tmpDir = () => path.join(config.dataDir, "backup-tmp");

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
    child.on("error", (err: NodeJS.ErrnoException) => reject(err.code === "ENOENT" ? new Error(`${cmd} is niet geïnstalleerd op de server.`) : err));
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} stopte met code ${code}: ${stderr.trim().split("\n").slice(-3).join(" ")}`))));
  });
}

/** Database-URL los in de delen die pg_dump als omgevingsvariabelen wil (dan staat het wachtwoord niet in de proceslijst). */
export function pgEnv(url: string): NodeJS.ProcessEnv {
  const u = new URL(url);
  return {
    PGHOST: decodeURIComponent(u.hostname),
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
    ...(u.searchParams.get("sslmode") ? { PGSSLMODE: u.searchParams.get("sslmode")! } : {}),
  };
}

const stamp = (d = new Date()) => d.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/:/g, "-");

/**
 * Maakt het backupbestand in `dir` en geeft het pad terug: een .tar.gz met database.sql.gz,
 * backup.json en de map media/. Met een wachtwoord versleuteld als .tar.gz.enc.
 */
export async function createBackupFile(dir: string, opts: { password?: string; now?: Date } = {}): Promise<{ file: string; name: string; size: number }> {
  const work = path.join(dir, `werk-${crypto.randomUUID()}`);
  await fs.mkdir(work, { recursive: true });
  try {
    // Gewone SQL, ingepakt: terug te zetten met psql, ook in een nieuwere PostgreSQL-versie.
    await run("pg_dump", ["--no-owner", "--no-privileges", "--clean", "--if-exists", "--quote-all-identifiers", "-Z", "6", "-f", path.join(work, "database.sql.gz")], pgEnv(config.databaseUrl));
    await fs.writeFile(
      path.join(work, "backup.json"),
      JSON.stringify({ format: "dialoop-backup", version: 1, app: BRAND.name, appVersion: pkg.version, createdAt: (opts.now ?? new Date()).toISOString() }, null, 2),
    );
    const name = `dialoop-backup-${stamp(opts.now)}.tar.gz`;
    const tarFile = path.join(dir, name);
    const mediaDir = paths.media();
    await fs.mkdir(mediaDir, { recursive: true });
    await run("tar", ["-czf", tarFile, "--exclude=*.upload", "--exclude=*.tmp", "-C", work, "database.sql.gz", "backup.json", "-C", path.dirname(mediaDir), path.basename(mediaDir)]);
    if (!opts.password) return { file: tarFile, name, size: (await fs.stat(tarFile)).size };
    const encFile = `${tarFile}.enc`;
    await encryptFile(tarFile, encFile, opts.password);
    await fs.rm(tarFile, { force: true });
    return { file: encFile, name: `${name}.enc`, size: (await fs.stat(encFile)).size };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

/** Versleutelt zoals `openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt`. */
export async function encryptFile(input: string, output: string, password: string): Promise<void> {
  const salt = crypto.randomBytes(8);
  const keyIv = crypto.pbkdf2Sync(password, salt, PBKDF2_ITER, 48, "sha256");
  const cipher = crypto.createCipheriv("aes-256-cbc", keyIv.subarray(0, 32), keyIv.subarray(32));
  const out = createWriteStream(output);
  out.write(Buffer.concat([Buffer.from("Salted__"), salt]));
  await pipeline(createReadStream(input), cipher, out);
}

/** Ontsleutelt een bestand van encryptFile (of van openssl met dezelfde opties). */
export async function decryptFile(input: string, output: string, password: string): Promise<void> {
  const fh = await fs.open(input);
  const head = Buffer.alloc(16);
  await fh.read(head, 0, 16, 0);
  await fh.close();
  if (head.subarray(0, 8).toString() !== "Salted__") throw new Error("Dit is geen versleutelde backup.");
  const keyIv = crypto.pbkdf2Sync(password, head.subarray(8, 16), PBKDF2_ITER, 48, "sha256");
  const decipher = crypto.createDecipheriv("aes-256-cbc", keyIv.subarray(0, 32), keyIv.subarray(32));
  await pipeline(createReadStream(input, { start: 16 }), decipher, createWriteStream(output)).catch(() => {
    throw new Error("Ontsleutelen mislukt: verkeerd wachtwoord?");
  });
}

/** Houdt de nieuwste `keep` backups op de opslag en verwijdert de rest. Geeft het aantal verwijderde terug. */
export async function pruneBackups(target: TargetSettings, keep: number): Promise<number> {
  const t = makeTarget(target);
  const old = (await t.list())
    .filter((n) => BACKUP_NAME.test(n))
    .sort()
    .reverse()
    .slice(Math.max(1, keep));
  for (const n of old) await t.remove(n);
  return old.length;
}

/** Zorgt dat er nooit twee backups (of een backup en terugzetten) tegelijk lopen, ook niet met meerdere workers. */
const LOCK_KEY = 74_201_337;

/** Voert `fn` uit met het backupslot; wacht tot een lopende backup klaar is. */
export async function withBackupLock<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
    try {
      return await fn();
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {});
    }
  } finally {
    client.release();
  }
}

/**
 * Voert één backup uit (de regel in `backups` met dit id): maken, uploaden, oude opruimen.
 * Fouten komen in de regel te staan; er wordt niets gegooid.
 */
export async function runBackup(db: Db, id: string): Promise<void> {
  const client = await db.connect();
  try {
    const { rows } = await client.query("SELECT pg_try_advisory_lock($1) AS ok", [LOCK_KEY]);
    if (!rows[0].ok) return;
    try {
      const claimed = await client.query("UPDATE backups SET status = 'bezig', started_at = now() WHERE id = $1 AND status = 'wachtrij' RETURNING trigger", [id]);
      if (!claimed.rowCount) return;
      const trigger: string = claimed.rows[0].trigger;
      const s = await backupSettings(db);
      const target = targetOf(s);
      let made: Awaited<ReturnType<typeof createBackupFile>> | null = null;
      try {
        if (!target) throw new Error("Er is geen externe opslag ingesteld.");
        const t = openTarget(db, target);
        await client.query("UPDATE backups SET target = $2, encrypted = $3 WHERE id = $1", [id, t.describe(), Boolean(s.password)]);
        made = await createBackupFile(tmpDir(), { password: s.password || undefined });
        await t.upload(made.name, made.file);
        let note: string | null = null;
        try {
          await pruneBackups(target, s.keep);
        } catch (err) {
          note = `Backup gelukt, maar oude backups opruimen mislukte: ${(err as Error).message}`;
        }
        await client.query("UPDATE backups SET status = 'klaar', finished_at = now(), file_name = $2, size_bytes = $3, error = $4 WHERE id = $1", [id, made.name, made.size, note]);
      } catch (err) {
        const message = String((err as Error).message ?? err).slice(0, 1000);
        console.error("Backup mislukt:", err);
        await client.query("UPDATE backups SET status = 'mislukt', finished_at = now(), error = $2 WHERE id = $1", [id, message]);
        if (trigger === "auto" && s.notify) await notifyFailure(db, message).catch((e) => console.error("Mail over mislukte backup niet verstuurd:", e));
      } finally {
        if (made) await fs.rm(made.file, { force: true });
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}

async function notifyFailure(db: Db, message: string): Promise<void> {
  if (!config.platformAdmins.length || !(await mailConfigured(db))) return;
  await sendMail(
    db,
    config.platformAdmins,
    `${BRAND.name}: automatische backup mislukt`,
    `De automatische backup van ${BRAND.name} is mislukt.\n\n${message}\n\nBekijk Platformbeheer > Backups${config.publicUrl ? ` (${config.publicUrl}/platform/backups)` : ""} en probeer het opnieuw met "Nu een backup maken".`,
  );
}

/** Datum en uur in Nederlandse tijd. */
function localParts(now: Date): { day: string; hour: number; weekday: number } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: config.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  const weekday = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday) + 1;
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), weekday };
}

/**
 * Zet een automatische backup in de wachtrij als die nu aan de beurt is: na het ingestelde uur, en
 * vandaag (of deze week, bij wekelijks op zondag) nog geen automatische backup. Geeft het id terug.
 */
export async function queueScheduledBackup(db: Db, now = new Date()): Promise<string | null> {
  const s = await backupSettings(db);
  if (s.schedule === "uit" || !targetOf(s)) return null;
  const local = localParts(now);
  if (local.hour < s.hour) return null;
  if (s.schedule === "wekelijks" && local.weekday !== 7) return null;
  // Nog geen automatische backup sinds het begin van vandaag (Nederlandse tijd); mislukt telt ook, dan
  // gaat het morgen opnieuw (en heeft de beheerder een mail).
  const { rows } = await db.query(
    `INSERT INTO backups (trigger)
     SELECT 'auto' WHERE NOT EXISTS (
       SELECT 1 FROM backups WHERE trigger = 'auto' AND (created_at AT TIME ZONE $1)::date = $2::date)
     RETURNING id`,
    [config.timezone, local.day],
  );
  return rows[0]?.id ?? null;
}

/** Voor de worker: plant zo nodig een backup en voert wat in de wachtrij staat uit. */
export async function autoBackup(db: Db): Promise<void> {
  await queueScheduledBackup(db);
  // Een backup die bij een herstart bleef hangen, als mislukt markeren.
  await db.query("UPDATE backups SET status = 'mislukt', finished_at = now(), error = 'Onderbroken (de server is herstart).' WHERE status = 'bezig' AND started_at < now() - interval '6 hours'");
  const { rows } = await db.query("SELECT id FROM backups WHERE status = 'wachtrij' ORDER BY created_at LIMIT 1");
  if (rows[0]) await runBackup(db, rows[0].id);
}
