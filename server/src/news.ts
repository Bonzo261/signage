/**
 * Nieuws uit een RSS- of Atom-feed voor de nieuwsdia. De server haalt de feed op (nooit de
 * speler), maakt er een dia van en ververst die dia zelf zolang hij aan staat.
 */
import { execFile } from "node:child_process";
import dns from "node:dns";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { sha256 } from "./auth.js";
import { config } from "./config.js";
import { localNow } from "./playlist.js";
import type { NewsData, SlideFields } from "./templates.js";

const run = promisify(execFile);

export type FeedItem = { title: string; link: string | null; date: Date | null; summary: string; imageUrl: string | null };
export type Feed = { title: string; items: FeedItem[] };

const FEED_MAX_BYTES = 3 * 1024 * 1024;
const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
/** Hoe lang een opgehaalde feed of foto wordt hergebruikt (meerdere dia's met dezelfde feed). */
const CACHE_MS = 5 * 60_000;

// ---------- Veilig ophalen ----------

/** Adressen die een feed niet mag hebben: het eigen netwerk van de server, loopback, enz. */
const blocked = new net.BlockList();
for (const [addr, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) blocked.addSubnet(addr, prefix, "ipv4");
for (const [addr, prefix] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) blocked.addSubnet(addr, prefix, "ipv6");

export function isBlockedAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isBlockedAddress(mapped[1]!);
  const family = net.isIP(ip);
  if (!family) return true;
  return blocked.check(ip, family === 4 ? "ipv4" : "ipv6");
}

const allowPrivate = () => process.env.FEED_ALLOW_PRIVATE === "true";

/** DNS-lookup die weigert als de naam naar een intern adres wijst. */
const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return (callback as (e: Error) => void)(err);
    const list = addresses as dns.LookupAddress[];
    if (!allowPrivate() && list.some((a) => isBlockedAddress(a.address))) {
      return (callback as (e: Error) => void)(new Error(`${hostname} wijst naar een intern adres`));
    }
    if (options.all) return (callback as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    const first = list[0];
    if (!first) return (callback as (e: Error) => void)(new Error(`${hostname} niet gevonden`));
    (callback as (e: null, a: string, f: number) => void)(null, first.address, first.family);
  });
};

export class FetchError extends Error {}

/** Haalt een http(s)-adres op met tijdslimiet, maximale grootte en hoogstens 3 doorverwijzingen. */
export async function safeGet(
  rawUrl: string,
  maxBytes: number,
  redirects = 3,
  headers: Record<string, string> = {},
): Promise<{ body: Buffer; type: string; url: string }> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new FetchError("Dit is geen geldig webadres.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new FetchError("Het adres moet met http:// of https:// beginnen.");
  if (url.username || url.password) throw new FetchError("Een adres met gebruikersnaam of wachtwoord wordt niet ondersteund.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && !allowPrivate() && isBlockedAddress(host)) throw new FetchError("Dit adres is niet toegestaan.");

  const lib = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.get(
      url,
      {
        lookup: guardedLookup,
        timeout: TIMEOUT_MS,
        headers: { "user-agent": "Dialoop-signage/1.0 (RSS)", accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, image/*, */*;q=0.5", ...headers },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects <= 0) return reject(new FetchError("Te veel doorverwijzingen."));
          return resolve(safeGet(new URL(res.headers.location, url).toString(), maxBytes, redirects - 1, headers));
        }
        if (status !== 200) {
          res.resume();
          return reject(new FetchError(`De server antwoordde met code ${status}.`));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy();
            reject(new FetchError("Het bestand is te groot."));
          } else chunks.push(c);
        });
        res.on("end", () => resolve({ body: Buffer.concat(chunks), type: String(res.headers["content-type"] ?? ""), url: url.toString() }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new FetchError("Het ophalen duurde te lang.")));
    req.on("error", (err) => reject(err instanceof FetchError ? err : new FetchError(`Ophalen mislukt: ${err.message}`)));
  });
}

// ---------- Feed lezen ----------

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", euro: "€", hellip: "…", mdash: "—", ndash: "–",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", eacute: "é", euml: "ë", iuml: "ï", ouml: "ö", uuml: "ü",
  egrave: "è", agrave: "à", aacute: "á", ccedil: "ç", copy: "©", reg: "®", trade: "™", middot: "·", bull: "•",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/** Inhoud van een XML-element als platte tekst: CDATA uitgepakt, HTML-tags weg, entiteiten omgezet. */
export function plainText(raw: string): string {
  let s = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  // Escaped HTML (&lt;p&gt;) eerst omzetten, dan de tags weghalen.
  if (/&lt;[a-z/!]/i.test(s)) s = decodeEntities(s);
  s = s.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/p>/gi, " ").replace(/<[^>]*>/g, "");
  s = decodeEntities(s);
  // Dubbel gecodeerd (bijv. "&amp;amp;" in een Atom-titel met type="html").
  if (/&(#x?[0-9a-f]+|amp|quot|lt|gt|apos|nbsp);/i.test(s)) s = decodeEntities(s).replace(/<[^>]*>/g, "");
  return s.replace(/\s+/g, " ").trim();
}

const esc = (name: string) => name.replace(/[:.]/g, (c) => `\\${c}`);

function tag(xml: string, names: string[]): string | null {
  for (const name of names) {
    const m = new RegExp(`<${esc(name)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(name)}>`, "i").exec(xml);
    if (m) return m[1]!;
  }
  return null;
}

function attr(el: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(el);
  return m ? decodeEntities(m[2] ?? m[3] ?? "") : null;
}

function selfOrOpen(xml: string, name: string): string[] {
  return xml.match(new RegExp(`<${esc(name)}\\b[^>]*>`, "gi")) ?? [];
}

function itemImage(xml: string): string | null {
  for (const el of selfOrOpen(xml, "enclosure")) {
    const type = attr(el, "type") ?? "";
    if (type.startsWith("image/") || (!type && /\.(jpe?g|png|webp|gif)(\?|$)/i.test(attr(el, "url") ?? ""))) return attr(el, "url");
  }
  for (const el of selfOrOpen(xml, "media:content")) {
    const medium = attr(el, "medium");
    const type = attr(el, "type") ?? "";
    if (medium === "image" || type.startsWith("image/") || (!medium && !type)) return attr(el, "url");
  }
  for (const el of selfOrOpen(xml, "media:thumbnail")) return attr(el, "url");
  // Eerste <img> in de beschrijving.
  const desc = tag(xml, ["description", "content:encoded", "content", "summary"]);
  if (desc) {
    const html = desc.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
    const img = /<img\b[^>]*>/i.exec(/&lt;img/i.test(html) ? decodeEntities(html) : html);
    if (img) return attr(img[0], "src");
  }
  return null;
}

function itemLink(xml: string): string | null {
  const text = tag(xml, ["link"]);
  if (text && plainText(text)) return plainText(text);
  const links = selfOrOpen(xml, "link");
  const alt = links.find((l) => (attr(l, "rel") ?? "alternate") === "alternate") ?? links[0];
  return alt ? attr(alt, "href") : null;
}

function parseDate(s: string | null): Date | null {
  if (!s) return null;
  const d = new Date(plainText(s));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Leest een RSS 2.0-, RSS 1.0- of Atom-feed. Gooit een fout als het geen feed is. */
export function parseFeed(xml: string): Feed {
  const items = xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) ?? xml.match(/<entry\b[^>]*>[\s\S]*?<\/entry>/gi);
  if (!items && !/<(rss|feed|rdf:RDF)\b/i.test(xml)) throw new FetchError("Op dit adres staat geen RSS- of Atom-feed.");
  const first = xml.search(/<(item|entry)\b/i);
  const head = first === -1 ? xml : xml.slice(0, first);
  return {
    title: plainText(tag(head, ["title"]) ?? ""),
    items: (items ?? [])
      .map((it) => ({
        title: plainText(tag(it, ["title"]) ?? ""),
        link: itemLink(it),
        date: parseDate(tag(it, ["pubDate", "dc:date", "published", "updated"])),
        summary: plainText(tag(it, ["description", "summary", "content"]) ?? ""),
        imageUrl: itemImage(it),
      }))
      .filter((i) => i.title),
  };
}

function decodeXml(body: Buffer, contentType: string): string {
  const head = body.subarray(0, 200).toString("latin1");
  const label = /encoding=["']([\w-]+)["']/i.exec(head)?.[1] ?? /charset=([\w-]+)/i.exec(contentType)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(label).decode(body);
  } catch {
    return body.toString("utf8");
  }
}

// ---------- Cache ----------

const cache = new Map<string, { at: number; value: Promise<unknown> }>();

export function cached<T>(key: string, load: () => Promise<T>, maxAgeMs = CACHE_MS): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.value as Promise<T>;
  const value = load();
  cache.set(key, { at: Date.now(), value });
  // Mislukt ophalen niet onthouden, zodat de volgende poging het opnieuw probeert.
  value.catch(() => cache.delete(key));
  for (const [k, v] of cache) if (Date.now() - v.at > CACHE_MS) cache.delete(k);
  return value;
}

export function clearNewsCache() {
  cache.clear();
}

export function fetchFeed(url: string): Promise<Feed> {
  return cached(`feed:${url}`, async () => {
    const res = await safeGet(url, FEED_MAX_BYTES);
    return parseFeed(decodeXml(res.body, res.type));
  });
}

/** Haalt een foto op en maakt er een JPEG van hoogstens 1280 breed van (ook uit WebP of GIF). */
export function fetchImage(url: string): Promise<{ uri: string; sha: string }> {
  return cached(`img:${url}`, async () => {
    const res = await safeGet(url, IMAGE_MAX_BYTES);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-news-"));
    try {
      const input = path.join(dir, "in");
      await fs.writeFile(input, res.body);
      const { stdout } = await run(
        "ffmpeg",
        ["-loglevel", "error", "-i", input, "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "3", "-"],
        { encoding: "buffer", maxBuffer: 20 * 1024 * 1024, timeout: 20_000 },
      );
      const jpg = stdout as unknown as Buffer;
      if (!jpg.length) throw new FetchError("Foto kon niet worden gelezen.");
      return { uri: `data:image/jpeg;base64,${jpg.toString("base64")}`, sha: sha256(jpg) };
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
}

// ---------- Voor de dia ----------

const MONTHS = ["jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];

/** "14:05" voor vandaag, "gisteren" of "17 dec" voor eerder. */
export function itemTime(date: Date | null, now = new Date(), timezone = config.timezone): string {
  if (!date) return "";
  const d = localNow(timezone, date);
  const today = localNow(timezone, now);
  if (d.date === today.date) return d.time;
  const yesterday = localNow(timezone, new Date(now.getTime() - 86_400_000));
  if (d.date === yesterday.date) return "gisteren";
  return `${Number(d.date.slice(8, 10))} ${MONTHS[Number(d.date.slice(5, 7)) - 1]}`;
}

function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:–-]+$/, "")}…`;
}

/** Naam van de bron: het ingevulde veld, anders de titel van de feed, anders de domeinnaam. */
function sourceName(fields: SlideFields, feed: Feed, url: string): string {
  if (fields.source?.trim()) return fields.source.trim();
  if (feed.title) return clip(feed.title, 60);
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * Haalt de feed van een nieuwsdia op en zet hem om naar wat de dia toont. Met een foto bij
 * het eerste bericht als de indeling "uitgelicht" is (een foto die niet lukt, laat hij weg).
 */
export async function loadNews(fields: SlideFields, now = new Date()): Promise<NewsData> {
  const url = (fields.feed_url ?? "").trim();
  if (!url) throw new FetchError("Vul het adres van de RSS-feed in.");
  const feed = await fetchFeed(url);
  if (!feed.items.length) throw new FetchError("De feed bevat geen berichten.");
  const count = Math.min(Math.max(Number(fields.count) || 5, 1), 8);
  const featured = fields.layout === "uitgelicht";
  const items = feed.items.slice(0, count).map((i, n) => ({
    title: clip(i.title, featured && n === 0 ? 110 : 120),
    time: fields.show_time === "nee" ? "" : itemTime(i.date, now),
    summary: featured && n === 0 ? clip(i.summary, 150) : "",
  }));
  let image: { uri: string; sha: string } | null = null;
  const imageUrl = feed.items[0]!.imageUrl;
  if (featured && imageUrl) {
    try {
      image = await fetchImage(new URL(imageUrl, url).toString());
    } catch {
      image = null;
    }
  }
  return { source: sourceName(fields, feed, url), items, image: image?.uri ?? null, imageSha: image?.sha ?? null };
}
