import { execFileSync } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { autoBackup, backupSettings, createBackupFile, decryptFile, queueScheduledBackup, saveBackupSettings, BACKUP_DEFAULTS, type BackupSettings } from "../src/backup.js";
import { makeTarget, testTarget, webdavBase } from "../src/backup-targets.js";
import { fakeSftp } from "./fake-sftp.js";
import { readRestoreJob, runRestore } from "../src/backup-restore.js";
import type { Db } from "../src/db.js";
import { migrate } from "../src/migrate.js";
import { multipart, post, setupTestApp, signup } from "./helpers.js";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");

let db: Db;
let app: FastifyInstance;
let beheer: string;
let zwem: string;
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), "backup-test-"));

const settings = (s: Partial<BackupSettings>): BackupSettings => ({ ...BACKUP_DEFAULTS, ...s });

/** Neemt een S3- of WebDAV-server na in het geheugen. */
function fakeStorage(kind: "s3" | "webdav") {
  const files = new Map<string, Buffer>();
  const requests: Array<{ method: string; url: string; auth: string }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url!, "http://x");
      requests.push({ method: req.method!, url: req.url!, auth: String(req.headers.authorization ?? "") });
      const key = decodeURIComponent(url.pathname);
      if (kind === "s3" && !String(req.headers.authorization).startsWith("AWS4-HMAC-SHA256 Credential=AK/")) return res.writeHead(403).end("<Error><Code>AccessDenied</Code></Error>");
      if (kind === "webdav" && req.headers.authorization !== `Basic ${Buffer.from("bonne:geheim").toString("base64")}`) return res.writeHead(401).end();
      if (req.method === "PUT") {
        files.set(key, Buffer.concat(chunks));
        return res.writeHead(kind === "s3" ? 200 : 201).end();
      }
      if (req.method === "DELETE") {
        files.delete(key);
        return res.writeHead(204).end();
      }
      if (req.method === "MKCOL") return res.writeHead(405).end();
      if (kind === "s3" && req.method === "GET") {
        const prefix = `/bucket/${url.searchParams.get("prefix") ?? ""}`;
        const keys = [...files.keys()].filter((k) => k.startsWith(prefix)).map((k) => `<Contents><Key>${k.slice("/bucket/".length)}</Key></Contents>`);
        return res.writeHead(200, { "content-type": "application/xml" }).end(`<ListBucketResult><IsTruncated>false</IsTruncated>${keys.join("")}</ListBucketResult>`);
      }
      if (kind === "webdav" && req.method === "PROPFIND") {
        const hrefs = [url.pathname, ...[...files.keys()].filter((k) => k.startsWith(url.pathname))].map((k) => `<d:response><d:href>${encodeURI(k)}</d:href></d:response>`);
        return res.writeHead(207).end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${hrefs.join("")}</d:multistatus>`);
      }
      res.writeHead(400).end();
    });
  });
  return {
    files,
    requests,
    start: () => new Promise<string>((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))),
    stop: () => new Promise((r) => server.close(r)),
  };
}

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  beheer = await signup(app, "Platform backup", "platform@beheer.nl");
  zwem = await signup(app, "Zwemschool Backup", "zwem@backup.nl");
});
afterAll(async () => {
  await app.close();
  await db.end();
});

describe("volledige backup", () => {
  it("bevat de database en de media, versleuteld zoals openssl", async () => {
    const up = multipart({ field: "file", filename: "logo.png", type: "image/png", data: PNG });
    await app.inject({ method: "POST", url: "/media", headers: { cookie: zwem, ...up.headers }, payload: up.payload });

    const dir = await tmp();
    const made = await createBackupFile(dir, { password: "heel-geheim" });
    expect(made.name).toMatch(/^dialoop-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.tar\.gz\.enc$/);
    // Met de standaard openssl-opdracht uit de handleiding te ontsleutelen.
    const tarFile = path.join(dir, "uit.tar.gz");
    execFileSync("openssl", ["enc", "-d", "-aes-256-cbc", "-pbkdf2", "-iter", "100000", "-in", made.file, "-out", tarFile, "-pass", "pass:heel-geheim"]);
    const list = execFileSync("tar", ["-tzf", tarFile]).toString();
    expect(list).toContain("database.sql.gz");
    expect(list).toContain("backup.json");
    expect(list).toMatch(/media\/[0-9a-f-]+\.png/);

    // Ook met onze eigen functie, en een verkeerd wachtwoord geeft een nette fout.
    await decryptFile(made.file, path.join(dir, "zelf.tar.gz"), "heel-geheim");
    expect(await fs.readFile(path.join(dir, "zelf.tar.gz"))).toEqual(await fs.readFile(tarFile));
    await expect(decryptFile(made.file, path.join(dir, "fout.tar.gz"), "verkeerd")).rejects.toThrow("verkeerd wachtwoord");

    // De database is terug te zetten in een lege database.
    execFileSync("tar", ["-xzf", tarFile, "-C", dir, "database.sql.gz"]);
    const url = new URL(process.env.DATABASE_URL!);
    const env = { ...process.env, PGHOST: url.hostname, PGPORT: url.port || "5432", PGUSER: url.username, PGPASSWORD: url.password };
    execFileSync("psql", ["-q", "-d", url.pathname.slice(1), "-c", "DROP DATABASE IF EXISTS signage_terugzet_test", "-c", "CREATE DATABASE signage_terugzet_test"], { env });
    try {
      execFileSync("sh", ["-c", `gunzip -c "${path.join(dir, "database.sql.gz")}" | psql -q -v ON_ERROR_STOP=1 -d signage_terugzet_test`], { env, stdio: "pipe" });
      const count = execFileSync("psql", ["-tA", "-d", "signage_terugzet_test", "-c", "SELECT name FROM organizations ORDER BY name"], { env }).toString();
      expect(count).toContain("Zwemschool Backup");
    } finally {
      execFileSync("psql", ["-q", "-d", url.pathname.slice(1), "-c", "DROP DATABASE IF EXISTS signage_terugzet_test"], { env });
    }
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("alleen voor de platformbeheerder", async () => {
    expect((await app.inject({ method: "GET", url: "/platform/backups", headers: { cookie: zwem } })).statusCode).toBe(404);
    const page = await app.inject({ method: "GET", url: "/platform/backups", headers: { cookie: beheer } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Externe opslag");
  });

  it("schrijft naar een map en ruimt oude backups op", async () => {
    const dir = await tmp();
    for (const n of ["dialoop-backup-2020-01-01T03-00-00Z.tar.gz", "dialoop-backup-2020-01-02T03-00-00Z.tar.gz", "ander-bestand.txt"]) await fs.writeFile(path.join(dir, n), "oud");
    let res = await post(app, beheer, "/platform/backups/test", { schedule: "dagelijks", hour: "3", keep: "2", target: "map", map_path: dir, notify: "1" });
    expect(decodeURIComponent(res.headers.location as string)).toContain("De verbinding werkt");
    res = await post(app, beheer, "/platform/backups/nu", {});
    expect(decodeURIComponent(res.headers.location as string)).toContain("wordt nu gemaakt");
    await autoBackup(db);
    const files = (await fs.readdir(dir)).sort();
    // De nieuwe backup en de nieuwste oude blijven; een bestand met een andere naam blijft altijd staan.
    expect(files).toHaveLength(3);
    expect(files).toContain("ander-bestand.txt");
    expect(files).toContain("dialoop-backup-2020-01-02T03-00-00Z.tar.gz");
    const nieuw = files.find((f) => f.startsWith("dialoop-backup-20") && !f.startsWith("dialoop-backup-2020"))!;
    expect(nieuw).toMatch(/\.tar\.gz$/);
    const { rows } = await db.query("SELECT * FROM backups WHERE trigger = 'handmatig'");
    expect(rows[0]).toMatchObject({ status: "klaar", file_name: nieuw, target: `Map: ${dir}`, encrypted: false, error: null });
    const page = await app.inject({ method: "GET", url: "/platform/backups", headers: { cookie: beheer } });
    expect(page.body).toContain(nieuw);
    expect(page.body).toContain("Laatste geslaagde backup");
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("plant één automatische backup per dag, na het ingestelde uur", async () => {
    const dir = await tmp();
    await saveBackupSettings(db, settings({ schedule: "dagelijks", hour: 3, target: "map", map: { path: dir } }));
    await db.query("DELETE FROM backups");
    // 01:30 in Nederland (00:30 UTC in de winter): te vroeg.
    expect(await queueScheduledBackup(db, new Date("2026-12-21T00:30:00Z"))).toBeNull();
    const id = await queueScheduledBackup(db, new Date("2026-12-21T02:30:00Z"));
    expect(id).toBeTruthy();
    // Dezelfde dag niet nog een keer, de volgende dag wel.
    await db.query("UPDATE backups SET created_at = '2026-12-21T02:30:00Z'");
    expect(await queueScheduledBackup(db, new Date("2026-12-21T20:00:00Z"))).toBeNull();
    expect(await queueScheduledBackup(db, new Date("2026-12-22T03:00:00Z"))).toBeTruthy();
    // Wekelijks: alleen op zondag (27 december 2026).
    await saveBackupSettings(db, settings({ schedule: "wekelijks", hour: 3, target: "map", map: { path: dir } }));
    await db.query("DELETE FROM backups");
    expect(await queueScheduledBackup(db, new Date("2026-12-26T04:00:00Z"))).toBeNull();
    expect(await queueScheduledBackup(db, new Date("2026-12-27T04:00:00Z"))).toBeTruthy();
    await db.query("DELETE FROM backups");
    await saveBackupSettings(db, settings({}));
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("uploadt naar S3 met een ondertekend verzoek, versleuteld", async () => {
    const s3 = fakeStorage("s3");
    const endpoint = await s3.start();
    try {
      const s = settings({ target: "s3", keep: 1, password: "pw", s3: { endpoint, region: "eu-central-1", bucket: "bucket", prefix: "dialoop", accessKey: "AK", secretKey: "SK" } });
      await testTarget({ kind: "s3", s3: s.s3 }, await tmp());
      expect(s3.files.size).toBe(0);
      s3.files.set("/bucket/dialoop/dialoop-backup-2020-01-01T03-00-00Z.tar.gz", Buffer.from("oud"));
      await saveBackupSettings(db, s);
      await db.query("INSERT INTO backups (trigger) VALUES ('handmatig')");
      await autoBackup(db);
      const keys = [...s3.files.keys()];
      expect(keys).toHaveLength(1);
      expect(keys[0]).toMatch(/^\/bucket\/dialoop\/dialoop-backup-.*\.tar\.gz\.enc$/);
      expect(s3.files.get(keys[0]!)!.subarray(0, 8).toString()).toBe("Salted__");
      const { rows } = await db.query("SELECT status, encrypted, target FROM backups ORDER BY created_at DESC LIMIT 1");
      expect(rows[0]).toMatchObject({ status: "klaar", encrypted: true, target: `S3: ${new URL(endpoint).host}/bucket/dialoop` });
      // Verkeerde sleutel: een duidelijke fout.
      await expect(testTarget({ kind: "s3", s3: { ...s.s3, accessKey: "FOUT" } }, await tmp())).rejects.toThrow(/HTTP 403 AccessDenied/);
    } finally {
      await s3.stop();
      await saveBackupSettings(db, settings({}));
    }
  });

  it("uploadt naar WebDAV", async () => {
    const dav = fakeStorage("webdav");
    const base = await dav.start();
    try {
      const webdav = { url: `${base}/remote.php/dav/files/bonne/Backups`, user: "bonne", pass: "geheim" };
      await testTarget({ kind: "webdav", webdav }, await tmp());
      await saveBackupSettings(db, settings({ target: "webdav", webdav }));
      await db.query("INSERT INTO backups (trigger) VALUES ('handmatig')");
      await autoBackup(db);
      expect([...dav.files.keys()][0]).toMatch(/^\/remote\.php\/dav\/files\/bonne\/Backups\/dialoop-backup-.*\.tar\.gz$/);
      await expect(testTarget({ kind: "webdav", webdav: { ...webdav, pass: "fout" } }, await tmp())).rejects.toThrow(/HTTP 401/);
    } finally {
      await dav.stop();
      await saveBackupSettings(db, settings({}));
    }
  });

  it("een mislukte automatische backup komt in het overzicht", async () => {
    // Een "map" onder een bestand: schrijven kan niet.
    const file = path.join(await tmp(), "bestand");
    await fs.writeFile(file, "x");
    await saveBackupSettings(db, settings({ schedule: "dagelijks", hour: 0, target: "map", map: { path: `${file}/backups` }, notify: false }));
    await db.query("DELETE FROM backups");
    await autoBackup(db);
    const { rows } = await db.query("SELECT trigger, status, error FROM backups");
    expect(rows[0]).toMatchObject({ trigger: "auto", status: "mislukt" });
    expect(rows[0].error).toBeTruthy();
    await saveBackupSettings(db, settings({}));
  });

  it("bewaart geheimen als het veld leeg blijft", async () => {
    await post(app, beheer, "/platform/backups", { schedule: "uit", hour: "3", keep: "14", target: "webdav", webdav_url: "https://dav.voorbeeld.nl/b/", webdav_user: "u", webdav_pass: "p1", password: "Wachtwoord-7Q" });
    await post(app, beheer, "/platform/backups", { schedule: "uit", hour: "3", keep: "14", target: "webdav", webdav_url: "https://dav.voorbeeld.nl/b/", webdav_user: "u", webdav_pass: "", password: "" });
    let s = await backupSettings(db);
    expect(s.webdav.pass).toBe("p1");
    expect(s.password).toBe("Wachtwoord-7Q");
    const page = await app.inject({ method: "GET", url: "/platform/backups", headers: { cookie: beheer } });
    expect(page.body).not.toContain("p1");
    expect(page.body).not.toContain("Wachtwoord-7Q");
    await post(app, beheer, "/platform/backups", { schedule: "uit", hour: "3", keep: "14", target: "webdav", webdav_url: "https://dav.voorbeeld.nl/b/", webdav_user: "u", password_clear: "1" });
    s = await backupSettings(db);
    expect(s.password).toBe("");
    const res = await post(app, beheer, "/platform/backups", { schedule: "dagelijks", hour: "3", keep: "14", target: "" });
    expect(decodeURIComponent(res.headers.location as string)).toContain("Kies een externe opslag");
    await saveBackupSettings(db, settings({}));
  });
});

describe("Stack, WebDAV-mappen en SFTP", () => {
  it("maakt van een Stack-adres uit de browser het WebDAV-adres", () => {
    // Zonder map: een eigen map Dialoop-backups.
    expect(webdavBase("https://bonne.stackstorage.com").href).toBe("https://bonne.stackstorage.com/remote.php/webdav/Dialoop-backups/");
    expect(webdavBase("https://cloud.voorbeeld.nl/remote.php/dav/files/bonne").href).toBe("https://cloud.voorbeeld.nl/remote.php/dav/files/bonne/Dialoop-backups/");
    expect(webdavBase("bonne.stackstorage.com/files/Backups/Dialoop").href).toBe("https://bonne.stackstorage.com/remote.php/webdav/Backups/Dialoop/");
    expect(webdavBase("https://bonne.stackstorage.com/remote.php/webdav/Backups").href).toBe("https://bonne.stackstorage.com/remote.php/webdav/Backups/");
    expect(webdavBase("https://cloud.voorbeeld.nl/remote.php/dav/files/b/Backups/").href).toBe("https://cloud.voorbeeld.nl/remote.php/dav/files/b/Backups/");
  });

  it("WebDAV: maakt ontbrekende mappen aan, volgt een omleiding en legt een 405 uit", async () => {
    const dirs = new Set(["/", "/remote.php/", "/remote.php/webdav/"]);
    const files = new Map<string, number>();
    const server = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        const p = decodeURIComponent(new URL(req.url!, "http://x").pathname);
        if (p === "/oud/") return res.writeHead(301, { location: "/remote.php/webdav/Backups/Dialoop/" }).end();
        if (p === "/files/Backups/") return res.writeHead(405).end();
        if (req.method === "PROPFIND") return dirs.has(p) ? res.writeHead(207).end(`<d:multistatus xmlns:d="DAV:"><d:response><d:href>${p}</d:href></d:response>${[...files.keys()].filter((f) => f.startsWith(p)).map((f) => `<d:response><d:href>${f}</d:href></d:response>`).join("")}</d:multistatus>`) : res.writeHead(404).end();
        if (req.method === "MKCOL") {
          if (dirs.has(p)) return res.writeHead(405).end();
          if (!dirs.has(p.replace(/[^/]+\/$/, ""))) return res.writeHead(409).end();
          dirs.add(p);
          return res.writeHead(201).end();
        }
        if (req.method === "PUT") {
          if (!dirs.has(p.replace(/[^/]+$/, ""))) return res.writeHead(409).end();
          files.set(p, 1);
          return res.writeHead(201).end();
        }
        if (req.method === "DELETE") return files.delete(p), res.writeHead(204).end();
        res.writeHead(400).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      await testTarget({ kind: "webdav", webdav: { url: `${base}/remote.php/webdav/Backups/Dialoop`, user: "", pass: "" } }, await tmp());
      expect(dirs.has("/remote.php/webdav/Backups/Dialoop/")).toBe(true);
      await testTarget({ kind: "webdav", webdav: { url: `${base}/oud/`, user: "", pass: "" } }, await tmp());
      await expect(testTarget({ kind: "webdav", webdav: { url: `${base}/files/Backups/`, user: "", pass: "" } }, await tmp())).rejects.toThrow(/HTTP 405.*geen WebDAV-map/);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it("SFTP: schrijft, vindt terug, ruimt op en onthoudt de vingerafdruk van de server", async () => {
    const root = await tmp();
    const sftp = fakeSftp(root, "bonne", "geheim");
    const port = await sftp.start();
    try {
      // Zonder map komt er een map Dialoop-backups.
      expect(makeTarget({ kind: "sftp", sftp: { host: "h", port: 22, user: "u", pass: "p", privateKey: "", path: "", hostKey: "" } }).describe()).toBe("SFTP: u@h:Dialoop-backups");
      const form = { schedule: "uit", hour: "3", keep: "1", target: "sftp", sftp_host: "127.0.0.1", sftp_port: String(port), sftp_user: "bonne", sftp_pass: "geheim", sftp_path: "backups/dialoop" };
      let res = await post(app, beheer, "/platform/backups/test", form);
      expect(decodeURIComponent(res.headers.location as string)).toContain("De verbinding werkt");
      const s = await backupSettings(db);
      expect(s.sftp.hostKey).toMatch(/^SHA256:/);
      expect(fsSync.existsSync(path.join(root, "backups", "dialoop"))).toBe(true);

      await fs.writeFile(path.join(root, "backups", "dialoop", "dialoop-backup-2020-01-01T03-00-00Z.tar.gz"), "oud");
      await db.query("INSERT INTO backups (trigger) VALUES ('handmatig')");
      await autoBackup(db);
      const names = await fs.readdir(path.join(root, "backups", "dialoop"));
      expect(names).toHaveLength(1);
      expect(names[0]).toMatch(/^dialoop-backup-.*\.tar\.gz$/);
      const t = makeTarget({ kind: "sftp", sftp: s.sftp });
      const local = path.join(await tmp(), "terug.tar.gz");
      await t.download(names[0]!, local);
      expect((await fs.stat(local)).size).toBe((await fs.stat(path.join(root, "backups", "dialoop", names[0]!))).size);

      // Verkeerd wachtwoord, en een server met een andere sleutel.
      res = await post(app, beheer, "/platform/backups/test", { ...form, sftp_pass: "fout" });
      expect(decodeURIComponent(res.headers.location as string)).toContain("Inloggen bij SFTP mislukt");
      await expect(testTarget({ kind: "sftp", sftp: { ...s.sftp, hostKey: "SHA256:iets-anders" } }, await tmp())).rejects.toThrow(/andere sleutel/);
    } finally {
      await sftp.stop();
      await saveBackupSettings(db, settings({}));
    }
  });
});

describe("backup van een organisatie", () => {
  it("downloaden en terugzetten in een andere organisatie, met huisstijl en menukaart", async () => {
    const orgId = (await db.query("SELECT id FROM organizations WHERE name = 'Zwemschool Backup'")).rows[0].id;
    const mediaId = (await db.query("SELECT id FROM media WHERE org_id = $1", [orgId])).rows[0].id;
    await db.query("UPDATE organizations SET brand_primary = '#0057a3', logo_media_id = $2, slide_style = $3 WHERE id = $1", [orgId, mediaId, { bg_image: mediaId, panel: "licht" }]);
    const pres = (await db.query("INSERT INTO presentations (org_id, name) VALUES ($1, 'Hal') RETURNING id", [orgId])).rows[0].id;
    await db.query("INSERT INTO slides (org_id, presentation_id, position, label, template, fields) VALUES ($1, $2, 0, 'Welkom', 'foto', $3)", [orgId, pres, { image: mediaId, title: "Welkom" }]);
    const cat = (await db.query("INSERT INTO menu_categories (org_id, name) VALUES ($1, 'Friet') RETURNING id", [orgId])).rows[0].id;
    await db.query("INSERT INTO menu_items (org_id, category_id, name, prices) VALUES ($1, $2, 'Patat', '{295,395}')", [orgId, cat]);

    const dl = await app.inject({ method: "POST", url: "/settings/backup/download", headers: { cookie: zwem } });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers["content-disposition"]).toMatch(/zwemschool-backup-backup-\d{4}-\d{2}-\d{2}\.tar\.gz/);
    const archive = dl.rawPayload;

    // Terugzetten in een andere organisatie.
    const ander = await signup(app, "Andere zaak", "ander@backup.nl");
    const up = multipart({ field: "file", filename: "backup.tar.gz", type: "application/gzip", data: archive }, { brand: "1", menu: "1" });
    const res = await app.inject({ method: "POST", url: "/settings/backup/restore", headers: { cookie: ander, ...up.headers }, payload: up.payload });
    expect(res.statusCode).toBe(303);
    expect(decodeURIComponent(res.headers.location as string)).toMatch(/Teruggezet: \d+ presentaties met \d+ dia's en 1 mediabestanden, plus de huisstijl en de menukaart/);

    const anderId = (await db.query("SELECT id FROM organizations WHERE name = 'Andere zaak'")).rows[0].id;
    const newMedia = (await db.query("SELECT id, stored_name FROM media WHERE org_id = $1", [anderId])).rows;
    expect(newMedia).toHaveLength(1);
    expect(newMedia[0].id).not.toBe(mediaId);
    await fs.stat(path.join(process.env.DATA_DIR!, "media", newMedia[0].stored_name));
    const org = (await db.query("SELECT * FROM organizations WHERE id = $1", [anderId])).rows[0];
    expect(org).toMatchObject({ brand_primary: "#0057a3", logo_media_id: newMedia[0].id, slide_style: { bg_image: newMedia[0].id, panel: "licht" } });
    const slide = (await db.query("SELECT s.fields, s.render_status, p.name FROM slides s JOIN presentations p ON p.id = s.presentation_id WHERE s.org_id = $1 AND p.name = 'Hal'", [anderId])).rows;
    expect(slide).toEqual([{ fields: { image: newMedia[0].id, title: "Welkom" }, render_status: "pending", name: "Hal" }]);
    const items = (await db.query("SELECT name, prices FROM menu_items WHERE org_id = $1", [anderId])).rows;
    expect(items).toEqual([{ name: "Patat", prices: [295, 395] }]);

    // Zonder vinkjes blijven huisstijl en menukaart zoals ze zijn.
    await db.query("UPDATE organizations SET brand_primary = '#111111' WHERE id = $1", [anderId]);
    const again = multipart({ field: "file", filename: "backup.tar.gz", type: "application/gzip", data: archive });
    await app.inject({ method: "POST", url: "/settings/backup/restore", headers: { cookie: ander, ...again.headers }, payload: again.payload });
    expect((await db.query("SELECT brand_primary FROM organizations WHERE id = $1", [anderId])).rows[0].brand_primary).toBe("#111111");
    expect((await db.query("SELECT count(*)::int AS n FROM presentations WHERE org_id = $1 AND name = 'Hal'", [anderId])).rows[0].n).toBe(2);
    expect((await db.query("SELECT count(*)::int AS n FROM menu_items WHERE org_id = $1", [anderId])).rows[0].n).toBe(1);
  });

  it("weigert een ander bestand", async () => {
    const up = multipart({ field: "file", filename: "x.tar.gz", type: "application/gzip", data: Buffer.from("geen backup") });
    const res = await app.inject({ method: "POST", url: "/settings/backup/restore", headers: { cookie: zwem, ...up.headers }, payload: up.payload });
    expect(decodeURIComponent(res.headers.location as string)).toContain("Terugzetten mislukt: Dit is geen backup van een organisatie");
  });

  it("de pagina staat bij Instellingen, alleen voor beheerders", async () => {
    const page = await app.inject({ method: "GET", url: "/settings/backup", headers: { cookie: zwem } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Backup downloaden");
    expect(page.body).toContain('href="/settings/backup"');
  });
});

describe("volledige backup terugzetten", () => {
  const orgNames = async () => (await db.query("SELECT name FROM organizations ORDER BY name")).rows.map((r) => r.name);

  it("van de opslag, met bevestiging en wachtwoord, na een backup van de huidige stand", async () => {
    const dir = await tmp();
    await saveBackupSettings(db, settings({ target: "map", map: { path: dir }, password: "pw-terug" }));
    await db.query("INSERT INTO backups (trigger) VALUES ('handmatig')");
    await autoBackup(db);
    const [naam] = await fs.readdir(dir);
    // De veiligheidsbackup straks krijgt een latere tijd in zijn naam.
    await new Promise((r) => setTimeout(r, 1100));
    expect(naam).toMatch(/\.tar\.gz\.enc$/);
    const voor = await orgNames();
    const mediaVoor = (await fs.readdir(path.join(process.env.DATA_DIR!, "media"))).sort();

    // Na de backup verandert er iets.
    await signup(app, "Na de backup", "na@backup.nl");
    await fs.rm(path.join(process.env.DATA_DIR!, "media", mediaVoor[0]!));

    const page = await app.inject({ method: "GET", url: "/platform/backups", headers: { cookie: beheer } });
    expect(page.body).toContain(`/platform/backups/terugzetten?naam=${naam}`);
    const confirm = await app.inject({ method: "GET", url: `/platform/backups/terugzetten?naam=${naam}`, headers: { cookie: beheer } });
    expect(confirm.body).toContain("Wachtwoord van de backup");

    // Zonder bevestiging gebeurt er niets; met een verkeerd wachtwoord mislukt het zonder iets te veranderen.
    let res = await post(app, beheer, "/platform/backups/terugzetten", { naam: naam!, bevestig: "ja", password: "pw-terug" });
    expect(decodeURIComponent(res.headers.location as string)).toContain("Typ TERUGZETTEN");
    expect(await runRestore(db)).toBe(false);
    res = await post(app, beheer, "/platform/backups/terugzetten", { naam: naam!, bevestig: "terugzetten", password: "fout" });
    expect(decodeURIComponent(res.headers.location as string)).toContain("begonnen");
    expect(await runRestore(db)).toBe(true);
    expect(await readRestoreJob()).toMatchObject({ status: "mislukt" });
    expect(await orgNames()).toContain("Na de backup");

    res = await post(app, beheer, "/platform/backups/terugzetten", { naam: naam!, bevestig: "TERUGZETTEN", password: "pw-terug" });
    expect(await runRestore(db)).toBe(true);
    const job = await readRestoreJob();
    expect(job).toMatchObject({ status: "klaar", source: { kind: "opslag", name: naam } });
    expect(await orgNames()).toEqual(voor);
    expect((await fs.readdir(path.join(process.env.DATA_DIR!, "media"))).sort()).toEqual(mediaVoor);
    // De stand van vlak ervoor staat als extra backup op de opslag.
    expect(job!.safety).toMatch(new RegExp(`^Map: ${dir}/dialoop-backup-`));
    expect(await fs.readdir(dir)).toHaveLength(2);
    expect((await db.query("SELECT count(*)::int AS n FROM slides WHERE render_status <> 'pending'")).rows[0].n).toBe(0);
    const status = await app.inject({ method: "GET", url: "/platform/backups", headers: { cookie: beheer } });
    expect(status.body).toContain("teruggezet");
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("uit een geüpload bestand, ook als de backup van een oudere versie is", async () => {
    await saveBackupSettings(db, settings({}));
    // Een backup van "voor migratie 014": zonder de tabel backups.
    await db.query("DELETE FROM schema_migrations WHERE name = '014_backups.sql'");
    await db.query("DROP TABLE backups");
    const dl = await app.inject({ method: "POST", url: "/platform/backups/download", headers: { cookie: beheer } });
    expect(dl.statusCode).toBe(200);
    await migrate(db);
    await signup(app, "Weer weg", "weg@backup.nl");

    const up = multipart({ field: "file", filename: "dialoop-backup.tar.gz", type: "application/gzip", data: dl.rawPayload }, { bevestig: "TERUGZETTEN" });
    const res = await app.inject({ method: "POST", url: "/platform/backups/terugzetten/upload", headers: { cookie: beheer, ...up.headers }, payload: up.payload });
    expect(decodeURIComponent(res.headers.location as string)).toContain("begonnen");
    expect(await runRestore(db)).toBe(true);
    expect(await readRestoreJob()).toMatchObject({ status: "klaar", source: { kind: "upload" } });
    expect(await orgNames()).not.toContain("Weer weg");
    // De migratie heeft de tabel weer aangemaakt.
    expect((await db.query("SELECT count(*)::int AS n FROM schema_migrations WHERE name = '014_backups.sql'")).rows[0].n).toBe(1);
    await db.query("SELECT 1 FROM backups");
  });
});
