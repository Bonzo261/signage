import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import { chromium, type Browser } from "playwright-core";
import { sha256 } from "./auth.js";
import { config } from "./config.js";
import { FetchError, isBlockedAddress } from "./news.js";
import type { SlideFields } from "./templates.js";

/**
 * Momentopname van een webpagina voor de webpagina-dia. Spelers met een browser tonen de pagina
 * live; spelers zonder browser (Pi Zero) krijgen deze momentopname als gewone clip.
 */

export class NoBrowserError extends Error {
  constructor() {
    super("Er staat geen browser (Chromium) op de server, dus er kan geen momentopname worden gemaakt.");
  }
}

/** Pad naar Chromium: CHROMIUM_PATH, of de gebruikelijke plekken. Null als er geen is. */
export function chromiumPath(): string | null {
  const candidates = [config.chromiumPath, "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

/** Het adres van de dia, of een fout in gewone taal. webcal:// wordt https://. */
export function webUrl(raw: string | undefined): URL {
  const text = (raw ?? "").trim().replace(/^webcal:\/\//i, "https://");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new FetchError("Dit is geen geldig webadres.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new FetchError("Het adres moet met http:// of https:// beginnen.");
  return url;
}

export const ZOOMS = ["100", "125", "150", "200", "75"] as const;

export function zoomOf(fields: SlideFields): number {
  const z = fields.zoom && (ZOOMS as readonly string[]).includes(fields.zoom) ? Number(fields.zoom) : 100;
  return z / 100;
}

export function waitOf(fields: SlideFields): number {
  const w = Number(fields.wait);
  return Number.isInteger(w) && w >= 0 && w <= 30 ? w : 5;
}

const allowPrivate = () => process.env.FEED_ALLOW_PRIVATE === "true";

/** Mag de browser dit adres ophalen? Niet het eigen netwerk van de server (zoals bij RSS-feeds). */
async function allowedHost(host: string, seen: Map<string, Promise<boolean>>): Promise<boolean> {
  if (allowPrivate()) return true;
  const bare = host.replace(/^\[|\]$/g, "");
  if (net.isIP(bare)) return !isBlockedAddress(bare);
  let check = seen.get(bare);
  if (!check) {
    check = dns
      .lookup(bare, { all: true })
      .then((list) => list.length > 0 && list.every((a) => !isBlockedAddress(a.address)))
      .catch(() => false);
    seen.set(bare, check);
  }
  return check;
}

export type Snapshot = { png: Buffer; sha: string };

/**
 * Opent de pagina in een onzichtbare Chromium op schermformaat (w x h, met zoom), wacht tot hij
 * geladen is plus `waitS` seconden, en maakt een schermafbeelding van precies w x h.
 */
export async function snapshot(rawUrl: string, opts: { w: number; h: number; zoom: number; waitS: number }): Promise<Snapshot> {
  const url = webUrl(rawUrl);
  const exe = chromiumPath();
  if (!exe) throw new NoBrowserError();
  const seen = new Map<string, Promise<boolean>>();
  if (!(await allowedHost(url.hostname, seen))) throw new FetchError("Dit adres is niet toegestaan.");

  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ executablePath: exe, headless: true, args: ["--no-sandbox", "--hide-scrollbars", "--disable-dev-shm-usage"], timeout: 30_000 });
    const context = await browser.newContext({
      viewport: { width: Math.round(opts.w / opts.zoom), height: Math.round(opts.h / opts.zoom) },
      deviceScaleFactor: opts.zoom,
      locale: "nl-NL",
      timezoneId: config.timezone,
      serviceWorkers: "block",
      userAgent: undefined,
    });
    const page = await context.newPage();
    // Elk verzoek van de pagina (ook plaatjes en scripts) mag niet naar het eigen netwerk.
    await page.route("**/*", async (route) => {
      const req = new URL(route.request().url());
      if (req.protocol === "data:" || req.protocol === "blob:") return route.continue();
      if ((req.protocol === "http:" || req.protocol === "https:") && (await allowedHost(req.hostname, seen))) return route.continue();
      return route.abort("blockedbyclient");
    });
    let res;
    try {
      res = await page.goto(url.toString(), { waitUntil: "load", timeout: 30_000 });
    } catch (err) {
      const msg = (err as Error).message;
      if (/Timeout/i.test(msg)) throw new FetchError("De pagina laadde niet binnen 30 seconden.");
      throw new FetchError(`De pagina kon niet worden geopend (${msg.split("\n")[0]!.replace(/^page\.goto: /, "").slice(0, 120)}).`);
    }
    if (res && res.status() >= 400) throw new FetchError(`De server antwoordde met code ${res.status()}.`);
    if (opts.waitS) await page.waitForTimeout(opts.waitS * 1000);
    const png = await page.screenshot({ type: "png", animations: "disabled", timeout: 20_000 });
    return { png, sha: sha256(png) };
  } finally {
    await browser?.close().catch(() => undefined);
  }
}
