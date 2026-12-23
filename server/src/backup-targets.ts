/**
 * Externe opslag voor backups: S3-compatibele opslag (Amazon S3, Backblaze B2, Wasabi, Hetzner,
 * Scaleway, MinIO, ...), WebDAV (Nextcloud, Stack, ownCloud, de meeste NAS'en) of een map op de
 * server (bijvoorbeeld een gekoppelde netwerkschijf). Zonder extra pakketten: S3 ondertekent zelf
 * met AWS Signature V4.
 */
import crypto from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Client as SshClient, type SFTPWrapper } from "ssh2";

export type S3Settings = { endpoint: string; region: string; bucket: string; prefix: string; accessKey: string; secretKey: string };
export type WebdavSettings = { url: string; user: string; pass: string };
export type FolderSettings = { path: string };
/** `hostKey`: vingerafdruk (SHA256:...) van de server, vastgelegd bij de eerste verbinding. */
export type SftpSettings = { host: string; port: number; user: string; pass: string; privateKey: string; path: string; hostKey: string };
export type TargetKind = "s3" | "webdav" | "sftp" | "map";

export type TargetSettings =
  | { kind: "s3"; s3: S3Settings }
  | { kind: "webdav"; webdav: WebdavSettings }
  | { kind: "sftp"; sftp: SftpSettings }
  | { kind: "map"; map: FolderSettings };

export interface BackupTarget {
  /** Leesbaar, voor in het overzicht: "S3: bucket/map". Zonder wachtwoorden. */
  describe(): string;
  upload(name: string, file: string): Promise<void>;
  list(): Promise<string[]>;
  remove(name: string): Promise<void>;
  /** Haalt een bestand op en schrijft het naar `file`. */
  download(name: string, file: string): Promise<void>;
}

type HttpResult = { status: number; body: Buffer; location?: string; /** Het adres na omleidingen. */ url?: URL };

/**
 * Eén HTTP-verzoek; `body` mag een bestand zijn (wordt gestreamd). Volgt tot drie omleidingen
 * (bijvoorbeeld van http naar https of naar een adres met een / erachter); het wachtwoord gaat
 * alleen mee naar dezelfde server.
 */
async function request(method: string, url: URL, headers: Record<string, string>, body?: { file: string } | Buffer, timeoutMs = 60_000): Promise<HttpResult> {
  let current = url;
  let h = headers;
  for (let i = 0; ; i++) {
    const res = await requestOnce(method, current, h, body, timeoutMs);
    if (![301, 302, 307, 308].includes(res.status) || !res.location || i === 3) return { ...res, url: current };
    const next = new URL(res.location, current);
    if (next.host !== current.host) h = Object.fromEntries(Object.entries(h).filter(([k]) => k.toLowerCase() !== "authorization"));
    current = next;
  }
}

function requestOnce(method: string, url: URL, headers: Record<string, string>, body?: { file: string } | Buffer, timeoutMs = 60_000): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.request(url, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => {
        if (chunks.reduce((n, b) => n + b.length, 0) < 4 * 1024 * 1024) chunks.push(c);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), location: res.headers.location }));
      res.on("error", reject);
    });
    // Geen antwoord binnen de tijd (een upload van een groot bestand mag lang duren, zolang er iets gebeurt).
    req.setTimeout(timeoutMs, () => req.destroy(new Error("Geen antwoord van de opslag (time-out).")));
    req.on("error", (err: NodeJS.ErrnoException) =>
      reject(err.code === "ENOTFOUND" ? new Error(`Server ${url.hostname} niet gevonden.`) : err.code === "ECONNREFUSED" ? new Error(`Geen verbinding met ${url.host}.`) : err),
    );
    if (body && !Buffer.isBuffer(body)) {
      pipeline(createReadStream(body.file), req).catch((err) => req.destroy(err));
    } else req.end(body);
  });
}

/** GET naar een bestand op schijf; bij een fout (geen 200) een korte melding. */
function downloadTo(url: URL, headers: Record<string, string>, file: string, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.request(url, { method: "GET", headers }, (res) => {
      if (res.statusCode !== 200) {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => reject(httpError(what, { status: res.statusCode ?? 0, body: Buffer.concat(chunks) })));
        return;
      }
      pipeline(res, createWriteStream(file)).then(resolve, reject);
    });
    req.setTimeout(10 * 60_000, () => req.destroy(new Error("Geen antwoord van de opslag (time-out).")));
    req.on("error", reject);
    req.end();
  });
}

/** Korte foutmelding uit een HTTP-antwoord (S3 geeft XML met <Code> en <Message>). */
function httpError(what: string, res: HttpResult): Error {
  const text = res.body.toString("utf8");
  const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
  const message = /<Message>([^<]+)<\/Message>/.exec(text)?.[1];
  const hint =
    res.status === 401
      ? " Controleer de gebruikersnaam en het wachtwoord (of de sleutel en het geheim)."
      : res.status === 403
        ? " Geen toegang: controleer de gebruikersnaam/sleutel, het wachtwoord/geheim en of je in deze map mag schrijven."
      : res.status === 405
        ? " Dit adres is geen WebDAV-map. Bij Stack is het https://jouwnaam.stackstorage.com/remote.php/webdav/ met de map erachter."
        : res.status === 404 || res.status === 409
        ? " Bestaat de bucket of map? Controleer het adres."
        : "";
  return new Error(`${what} mislukt (HTTP ${res.status}${code ? ` ${code}` : ""})${message ? `: ${message}` : "."}${hint}`);
}

// ---------- S3 ----------

/** RFC 3986-codering zoals AWS die wil. */
const awsEncode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const hmac = (key: Buffer | string, data: string) => crypto.createHmac("sha256", key).update(data, "utf8").digest();
const hex = (data: Buffer | string) => crypto.createHash("sha256").update(data).digest("hex");
export const EMPTY_SHA256 = hex("");

/**
 * Ondertekent een S3-verzoek met AWS Signature V4 en geeft de headers terug (inclusief Authorization).
 * `payloadHash` is de SHA-256 van de inhoud, of "UNSIGNED-PAYLOAD" voor een gestreamd bestand.
 */
export function signS3(opts: {
  method: string;
  url: URL;
  region: string;
  accessKey: string;
  secretKey: string;
  payloadHash: string;
  headers?: Record<string, string>;
  now?: Date;
}): Record<string, string> {
  const amzDate = (opts.now ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = { ...(opts.headers ?? {}), host: opts.url.host, "x-amz-content-sha256": opts.payloadHash, "x-amz-date": amzDate };
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, " ")]));
  const query = [...opts.url.searchParams.entries()]
    .map(([k, v]) => [awsEncode(k), awsEncode(v)])
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  // Het pad staat al gecodeerd in de URL (zie objectUrl); S3 wil het niet nog een keer coderen.
  const canonical = [opts.method, opts.url.pathname || "/", query, names.map((n) => `${n}:${lower[n]}\n`).join(""), names.join(";"), opts.payloadHash].join("\n");
  const scope = `${day}/${opts.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, hex(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${opts.secretKey}`, day), opts.region), "s3"), "aws4_request");
  const signature = crypto.createHmac("sha256", key).update(toSign, "utf8").digest("hex");
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${opts.accessKey}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

class S3Target implements BackupTarget {
  private base: URL;
  constructor(private s: S3Settings) {
    this.base = new URL(s.endpoint.includes("://") ? s.endpoint : `https://${s.endpoint}`);
  }
  describe() {
    return `S3: ${this.base.host}/${this.s.bucket}${this.s.prefix ? `/${this.s.prefix}` : ""}`;
  }
  private prefix() {
    return this.s.prefix ? `${this.s.prefix.replace(/^\/+|\/+$/g, "")}/` : "";
  }
  /** Pad-stijl (endpoint/bucket/sleutel): werkt bij vrijwel elke S3-compatibele aanbieder. */
  private url(key = "", query: Record<string, string> = {}) {
    const basePath = this.base.pathname.replace(/\/+$/, "");
    const u = new URL(this.base.origin);
    u.pathname = `${basePath}/${awsEncode(this.s.bucket)}${key ? `/${key.split("/").map(awsEncode).join("/")}` : "/"}`;
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    return u;
  }
  private send(method: string, url: URL, payloadHash: string, extra: Record<string, string> = {}, body?: { file: string } | Buffer, timeoutMs?: number) {
    const headers = signS3({ method, url, region: this.s.region || "us-east-1", accessKey: this.s.accessKey, secretKey: this.s.secretKey, payloadHash, headers: extra });
    return request(method, url, headers, body, timeoutMs);
  }
  async upload(name: string, file: string) {
    const size = (await fs.stat(file)).size;
    const res = await this.send("PUT", this.url(this.prefix() + name), "UNSIGNED-PAYLOAD", { "content-length": String(size), "content-type": "application/octet-stream" }, { file }, 10 * 60_000);
    if (res.status !== 200) throw httpError("Uploaden naar S3", res);
  }
  async list() {
    const names: string[] = [];
    let token: string | undefined;
    do {
      const query: Record<string, string> = { "list-type": "2", prefix: this.prefix() };
      if (token) query["continuation-token"] = token;
      const res = await this.send("GET", this.url("", query), EMPTY_SHA256);
      if (res.status !== 200) throw httpError("Bestanden opvragen bij S3", res);
      const xml = res.body.toString("utf8");
      for (const m of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) names.push(decodeXml(m[1]).slice(this.prefix().length));
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? decodeXml(/<NextContinuationToken>([^<]+)</.exec(xml)?.[1] ?? "") || undefined : undefined;
    } while (token);
    return names.filter((n) => n && !n.includes("/"));
  }
  async download(name: string, file: string) {
    const url = this.url(this.prefix() + name);
    const headers = signS3({ method: "GET", url, region: this.s.region || "us-east-1", accessKey: this.s.accessKey, secretKey: this.s.secretKey, payloadHash: EMPTY_SHA256 });
    await downloadTo(url, headers, file, "Ophalen bij S3");
  }
  async remove(name: string) {
    const res = await this.send("DELETE", this.url(this.prefix() + name), EMPTY_SHA256);
    if (res.status !== 204 && res.status !== 200) throw httpError("Verwijderen bij S3", res);
  }
}

const decodeXml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

// ---------- WebDAV ----------

/** Map voor de backups als er geen gekozen is (WebDAV-hoofdmap of SFTP zonder map). */
export const DEFAULT_FOLDER = "Dialoop-backups";

/**
 * Maakt van wat iemand invult een bruikbaar WebDAV-adres. Bij Stack (TransIP) mag je ook alleen
 * https://naam.stackstorage.com of een map daarachter invullen: dan komt /remote.php/webdav ervoor.
 */
export function webdavBase(input: string): URL {
  const u = new URL(input.trim().includes("://") ? input.trim() : `https://${input.trim()}`);
  if (/\.stackstorage\.com$/i.test(u.hostname) && !/^\/remote\.php\/(web)?dav(\/|$)/i.test(u.pathname)) {
    // Een adres uit de browser, zoals /files/Backups of /s/..., wijst niet naar WebDAV.
    const folder = u.pathname.replace(/^\/(files|apps\/files)(\/|$)/i, "/").replace(/^\/+|\/+$/g, "");
    u.pathname = `/remote.php/webdav/${folder}`;
    u.search = "";
  }
  if (!u.pathname.endsWith("/")) u.pathname += "/";
  // Geen map gekozen (de hoofdmap van Stack of Nextcloud): dan een eigen map, niet los in de hoofdmap.
  if (/^\/remote\.php\/(webdav|dav\/files\/[^/]+)\/$/i.test(u.pathname)) u.pathname += `${DEFAULT_FOLDER}/`;
  return u;
}

class WebdavTarget implements BackupTarget {
  private base: URL;
  constructor(private s: WebdavSettings) {
    this.base = webdavBase(s.url);
  }
  describe() {
    return `WebDAV: ${this.base.host}${decodeURIComponent(this.base.pathname)}`;
  }
  private headers(extra: Record<string, string> = {}) {
    return { ...extra, ...(this.s.user ? { authorization: `Basic ${Buffer.from(`${this.s.user}:${this.s.pass}`).toString("base64")}` } : {}) };
  }
  private file(name: string) {
    return new URL(encodeURIComponent(name), this.base);
  }
  /**
   * Zorgt dat de map bestaat. Eerst kijken of hij er al is; zo niet, dan elke map in het pad
   * aanmaken (de bovenste bestaan meestal al en geven dan een fout die we negeren).
   */
  private async ensureFolder() {
    const probe = await request("PROPFIND", this.base, this.headers({ depth: "0" }));
    if (probe.status === 401) throw httpError("Inloggen bij WebDAV", probe);
    // 405: dit adres kent geen WebDAV (vaak het adres van de website in plaats van de WebDAV-map).
    if (probe.status === 405) throw httpError("Verbinden met WebDAV", probe);
    if (probe.status === 207 || probe.status === 200) {
      // Omgeleid (bijvoorbeeld naar een adres met een / erachter): de bestanden daar neerzetten.
      if (probe.url && probe.url.href !== this.base.href) this.base = new URL(probe.url.href.endsWith("/") ? probe.url.href : `${probe.url.href}/`);
      return;
    }
    const parts = this.base.pathname.split("/").filter(Boolean);
    for (let i = 1; i <= parts.length; i++) {
      const res = await request("MKCOL", new URL(`/${parts.slice(0, i).join("/")}/`, this.base), this.headers());
      if (res.status === 401) throw httpError("Inloggen bij WebDAV", res);
    }
  }
  async upload(name: string, file: string) {
    await this.ensureFolder();
    const size = (await fs.stat(file)).size;
    const res = await request("PUT", this.file(name), this.headers({ "content-length": String(size), "content-type": "application/octet-stream" }), { file }, 10 * 60_000);
    if (res.status < 200 || res.status >= 300) throw httpError("Uploaden naar WebDAV", res);
  }
  async list() {
    const res = await request("PROPFIND", this.base, this.headers({ depth: "1", "content-type": "application/xml" }), Buffer.from('<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'));
    if (res.status !== 207) throw httpError("Bestanden opvragen bij WebDAV", res);
    const names: string[] = [];
    for (const m of res.body.toString("utf8").matchAll(/<(?:[\w-]+:)?href>([^<]+)<\/(?:[\w-]+:)?href>/gi)) {
      const href = decodeXml(m[1]);
      const p = new URL(href, this.base).pathname;
      if (p.replace(/\/+$/, "") === this.base.pathname.replace(/\/+$/, "") || p.endsWith("/")) continue;
      names.push(decodeURIComponent(p.split("/").pop() ?? ""));
    }
    return names.filter(Boolean);
  }
  async download(name: string, file: string) {
    await downloadTo(this.file(name), this.headers(), file, "Ophalen bij WebDAV");
  }
  async remove(name: string) {
    const res = await request("DELETE", this.file(name), this.headers());
    if (res.status !== 204 && res.status !== 200 && res.status !== 404) throw httpError("Verwijderen bij WebDAV", res);
  }
}

// ---------- SFTP ----------

/** Vingerafdruk van een host key zoals ssh die toont: SHA256:... */
export const fingerprint = (key: Buffer) => `SHA256:${crypto.createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;

class SftpTarget implements BackupTarget {
  constructor(
    private s: SftpSettings,
    private onHostKey?: (fp: string) => Promise<void> | void,
  ) {}
  describe() {
    return `SFTP: ${this.s.user}@${this.s.host}${this.s.port && this.s.port !== 22 ? `:${this.s.port}` : ""}${this.dir().startsWith("/") ? "" : ":"}${this.dir()}`;
  }
  private dir() {
    return this.s.path.trim().replace(/\/+$/, "") || DEFAULT_FOLDER;
  }
  private remote(name: string) {
    return path.posix.join(this.dir(), name);
  }
  /** Opent een verbinding, voert `fn` uit en sluit weer. Weigert als de server een andere host key heeft dan eerder. */
  private session<T>(fn: (sftp: SFTPWrapper) => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const conn = new SshClient();
      let seen = "";
      let settled = false;
      const done = (err: Error | null, value?: T) => {
        if (settled) return;
        settled = true;
        conn.end();
        if (err) reject(err);
        else resolve(value as T);
      };
      conn.on("ready", () => {
        conn.sftp((err, sftp) => {
          if (err) return done(new Error(`SFTP is niet beschikbaar op deze server: ${err.message}`));
          Promise.resolve(seen && !this.s.hostKey ? this.onHostKey?.(seen) : undefined)
            .then(() => fn(sftp))
            .then((v) => done(null, v), (e) => done(e));
        });
      });
      conn.on("error", (err: Error & { level?: string; code?: string }) => {
        if (err.level === "client-authentication") return done(new Error("Inloggen bij SFTP mislukt: controleer de gebruikersnaam en het wachtwoord of de sleutel."));
        if (err.level === "client-timeout") return done(new Error(`Geen antwoord van ${this.s.host} (time-out).`));
        if (err.code === "ENOTFOUND") return done(new Error(`Server ${this.s.host} niet gevonden.`));
        if (err.code === "ECONNREFUSED") return done(new Error(`Geen verbinding met ${this.s.host}:${this.s.port || 22}. Klopt de poort?`));
        if (seen && this.s.hostKey && seen !== this.s.hostKey)
          return done(new Error(`De server ${this.s.host} heeft een andere sleutel (${seen}) dan eerder (${this.s.hostKey}). Is dit echt jouw server? Wis dan de opgeslagen vingerafdruk en test opnieuw.`));
        done(new Error(`SFTP: ${err.message}`));
      });
      try {
        conn.connect({
          host: this.s.host,
          port: this.s.port || 22,
          username: this.s.user,
          password: this.s.pass || undefined,
          privateKey: this.s.privateKey || undefined,
          readyTimeout: 20_000,
          hostVerifier: (key: Buffer) => {
            seen = fingerprint(key);
            return !this.s.hostKey || seen === this.s.hostKey;
          },
        });
      } catch (err) {
        done(new Error(`SFTP: ${(err as Error).message}`));
      }
    });
  }
  private static call<T>(fn: (cb: (err: Error | null | undefined, v?: T) => void) => void): Promise<T> {
    return new Promise((resolve, reject) => fn((err, v) => (err ? reject(err) : resolve(v as T))));
  }
  async upload(name: string, file: string) {
    await this.session(async (sftp) => {
      // De map (en de mappen erboven) aanmaken; bestaat hij al, dan geeft dat een fout die we negeren.
      const dir = this.dir();
      const parts = dir.split("/").filter(Boolean);
      for (let i = 1; i <= parts.length; i++) {
        const p = `${dir.startsWith("/") ? "/" : ""}${parts.slice(0, i).join("/")}`;
        await SftpTarget.call<void>((cb) => sftp.mkdir(p, (e) => cb(e))).catch(() => {});
      }
      const tmp = this.remote(`.${name}.tmp`);
      await SftpTarget.call<void>((cb) => sftp.fastPut(file, tmp, (e) => cb(e))).catch((e: Error) => {
        throw new Error(`Uploaden naar SFTP mislukt: ${e.message}. Bestaat de map ${dir} en mag je erin schrijven?`);
      });
      await SftpTarget.call<void>((cb) => sftp.rename(tmp, this.remote(name), (e) => cb(e))).catch(async () => {
        await SftpTarget.call<void>((cb) => sftp.unlink(this.remote(name), (e) => cb(e))).catch(() => {});
        await SftpTarget.call<void>((cb) => sftp.rename(tmp, this.remote(name), (e) => cb(e)));
      });
    });
  }
  async list() {
    return this.session(async (sftp) => {
      const entries = await SftpTarget.call<Array<{ filename: string; attrs: { mode: number } }>>((cb) => sftp.readdir(this.dir(), (e, l) => cb(e, l))).catch((e: Error) => {
        throw new Error(`Map ${this.dir()} lezen via SFTP mislukt: ${e.message}`);
      });
      // Alleen gewone bestanden (S_IFREG).
      return entries.filter((e) => (e.attrs.mode & 0o170000) === 0o100000).map((e) => e.filename);
    });
  }
  async download(name: string, file: string) {
    await this.session((sftp) => SftpTarget.call<void>((cb) => sftp.fastGet(this.remote(name), file, (e) => cb(e))));
  }
  async remove(name: string) {
    await this.session((sftp) => SftpTarget.call<void>((cb) => sftp.unlink(this.remote(name), (e) => cb(e))));
  }
}

// ---------- Map ----------

class FolderTarget implements BackupTarget {
  constructor(private s: FolderSettings) {}
  describe() {
    return `Map: ${this.s.path}`;
  }
  async upload(name: string, file: string) {
    await fs.mkdir(this.s.path, { recursive: true });
    const tmp = path.join(this.s.path, `.${name}.tmp`);
    await fs.copyFile(file, tmp);
    await fs.rename(tmp, path.join(this.s.path, name));
  }
  async list() {
    return (await fs.readdir(this.s.path, { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
  }
  async download(name: string, file: string) {
    await fs.copyFile(path.join(this.s.path, name), file);
  }
  async remove(name: string) {
    await fs.rm(path.join(this.s.path, name), { force: true });
  }
}

/** `onHostKey`: wordt aangeroepen met de vingerafdruk van een SFTP-server die nog niet bekend was. */
export function makeTarget(t: TargetSettings, opts: { onHostKey?: (fp: string) => Promise<void> | void } = {}): BackupTarget {
  if (t.kind === "s3") return new S3Target(t.s3);
  if (t.kind === "webdav") return new WebdavTarget(t.webdav);
  if (t.kind === "sftp") return new SftpTarget(t.sftp, opts.onHostKey);
  return new FolderTarget(t.map);
}

/** Probeert een klein testbestand te schrijven, terug te vinden en weer te verwijderen. */
export async function testTarget(t: TargetSettings, tmpDir: string, opts: { onHostKey?: (fp: string) => Promise<void> | void } = {}): Promise<void> {
  const target = makeTarget(t, opts);
  const name = `dialoop-verbindingstest-${Date.now()}.txt`;
  const file = path.join(tmpDir, name);
  await fs.mkdir(tmpDir, { recursive: true });
  await fs.writeFile(file, "Test van de backupverbinding. Dit bestand mag weg.\n");
  try {
    await target.upload(name, file);
    const names = await target.list();
    if (!names.includes(name)) throw new Error("Het testbestand is geschreven maar daarna niet teruggevonden. Klopt de map of het voorvoegsel?");
    await target.remove(name);
  } finally {
    await fs.rm(file, { force: true });
  }
}
