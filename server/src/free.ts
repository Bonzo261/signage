/**
 * De dia "Vrij indelen": onderdelen (titel, tekst, afbeelding, ...) die je in de editor zelf op de
 * dia sleept. De indeling staat als JSON in het dia-veld "layout". Media staan niet in die JSON
 * maar in gewone dia-velden (image1, image2, ... en video), waar de JSON naar verwijst. Zo werken
 * exporteren, backups en "wordt nog gebruikt in" bij Media zonder dat ze de indeling hoeven te kennen.
 *
 * Dit bestand kent alleen de gegevens; het tekenen staat in templates.ts en de editor in
 * editor/vrij.js. De regels voor maten en automatische kleuren staan ook in editor/vrij.js.
 */
import { z } from "zod";

export const FREE_TYPES = ["title", "text", "list", "image", "video", "logo", "shape"] as const;
export type FreeType = (typeof FREE_TYPES)[number];

/** Hoeveel verschillende afbeeldingen er op een dia passen (velden image1 tot en met image12). */
export const IMAGE_SLOTS = Array.from({ length: 12 }, (_, i) => `image${i + 1}`);
export const MAX_ITEMS = 40;
/** Langste layout-veld in tekens. */
export const MAX_LAYOUT = 40_000;
export const MIN_SIZE = 20;

const colorChoice = z.string().regex(/^(auto|hoofdkleur|accent|wit|donker|#[0-9a-fA-F]{6})$/);
const px = z.number().finite().transform(Math.round);

const itemSchema = z.object({
  type: z.enum(FREE_TYPES),
  /** Plek en maat in pixels van de dia (1920x1080, staand 1080x1920). */
  x: px,
  y: px,
  w: px,
  h: px,
  /** Titel, tekst en lijst. */
  text: z.string().max(2000).catch("").default(""),
  size: z.number().min(16).max(400).transform(Math.round).catch(48).default(48),
  align: z.enum(["links", "midden", "rechts"]).catch("links").default("links"),
  valign: z.enum(["boven", "midden", "onder"]).catch("boven").default("boven"),
  bold: z.boolean().catch(false).default(false),
  /** Tekstkleur of de kleur van een vlak; "auto" past bij wat erachter ligt. */
  color: colorChoice.catch("auto").default("auto"),
  /** Vlak: dekking in procenten. */
  opacity: z.number().min(5).max(100).transform(Math.round).catch(100).default(100),
  /** Vlak: hoeken zoals bij de huisstijl, recht of helemaal rond. */
  corners: z.enum(["huisstijl", "recht", "rond"]).catch("huisstijl").default("huisstijl"),
  /** Afbeelding en video: het vak vullen of helemaal tonen. */
  fit: z.enum(["vullen", "passend"]).catch("vullen").default("vullen"),
  /** Afbeelding: hoeken, rand en schaduw uit de huisstijl. */
  frame: z.boolean().catch(true).default(true),
  /** Afbeelding: veld met de media-id. */
  src: z.enum(IMAGE_SLOTS as [string, ...string[]]).nullable().catch(null).default(null),
  /** Logo: op een wit vlak. */
  badge: z.boolean().catch(true).default(true),
});

export type FreeItem = z.output<typeof itemSchema>;
export type FreeLayout = { portrait: boolean; items: FreeItem[] };

export const freeCanvas = (portrait: boolean) => (portrait ? { w: 1080, h: 1920 } : { w: 1920, h: 1080 });

const even = (n: number) => Math.round(n / 2) * 2;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** Houdt een onderdeel binnen de dia. Een video krijgt even maten; dat vraagt de videocodering. */
function place(it: FreeItem, portrait: boolean): FreeItem {
  const c = freeCanvas(portrait);
  const snap = it.type === "video" ? even : Math.round;
  // Een vlak mag ook een dunne lijn zijn, liggend of staand.
  const min = it.type === "shape" ? 2 : MIN_SIZE;
  const w = snap(clamp(it.w, min, c.w));
  const h = snap(clamp(it.h, min, c.h));
  return { ...it, w, h, x: snap(clamp(it.x, 0, c.w - w)), y: snap(clamp(it.y, 0, c.h - h)) };
}

/**
 * Leest een indeling. Onbekende of kapotte onderdelen vallen weg. Er blijft hooguit één video over
 * en die komt bovenop, omdat hij bij het maken van het filmpje over de dia heen wordt gelegd.
 */
export function parseLayout(raw: string | undefined): FreeLayout | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const { portrait, items } = (data ?? {}) as { portrait?: unknown; items?: unknown };
  if (!Array.isArray(items)) return null;
  const all = items.slice(0, MAX_ITEMS).flatMap((i) => {
    const r = itemSchema.safeParse(i);
    return r.success ? [place(r.data, portrait === true)] : [];
  });
  return { portrait: portrait === true, items: [...all.filter((i) => i.type !== "video"), ...all.filter((i) => i.type === "video").slice(0, 1)] };
}

/**
 * De onderdelen voor een liggende of staande dia. Is de indeling voor de andere stand gemaakt, dan
 * komt hij verkleind in het midden, zodat alles leesbaar op de dia blijft staan tot iemand hem
 * opnieuw indeelt.
 */
export function itemsFor(raw: string | undefined, portrait: boolean): FreeItem[] {
  const layout = parseLayout(raw);
  if (!layout) return [];
  if (layout.portrait === portrait) return layout.items;
  const from = freeCanvas(layout.portrait);
  const to = freeCanvas(portrait);
  const k = Math.min(to.w / from.w, to.h / from.h);
  const dx = (to.w - from.w * k) / 2;
  const dy = (to.h - from.h * k) / 2;
  return layout.items.map((i) => place({ ...i, x: dx + i.x * k, y: dy + i.y * k, w: i.w * k, h: i.h * k, size: Math.max(16, Math.round(i.size * k)) }, portrait));
}

/** Maakt de velden van een vrije dia netjes: geldige indeling, en geen media die er niet (meer) op staan. */
export function cleanFreeFields(fields: Record<string, string>): Record<string, string> {
  const out = { ...fields };
  const layout = parseLayout(fields.layout);
  if (layout) out.layout = JSON.stringify(layout);
  else delete out.layout;
  const used = new Set(layout?.items.filter((i) => i.type === "image").map((i) => i.src));
  for (const slot of IMAGE_SLOTS) if (!used.has(slot)) delete out[slot];
  if (!layout?.items.some((i) => i.type === "video")) delete out.video;
  return out;
}

/** Onderdeel met de standaardwaarden voor wat je niet opgeeft. */
export const freeItem = (i: z.input<typeof itemSchema>): FreeItem => itemSchema.parse(i);

/** Waar een nieuwe vrije dia mee begint. */
export function initialLayout(portrait: boolean): string {
  const { w } = freeCanvas(portrait);
  const x = portrait ? 64 : 128;
  return JSON.stringify({
    portrait,
    items: [
      freeItem({ type: "title", x, y: 90, w: w - x - (portrait ? 64 : 100), h: 110, text: "Titel", size: 96 }),
      freeItem({ type: "text", x, y: 250, w: portrait ? w - 128 : 860, h: 400, text: "Klik op een onderdeel om het te wijzigen, of sleep het naar een andere plek.", size: 50 }),
    ],
  } satisfies FreeLayout);
}

/**
 * Het vlak waar een onderdeel op ligt (het bovenste vlak eronder dat het midden van het onderdeel
 * bedekt), of null als het direct op de achtergrond ligt. Bepaalt de automatische tekstkleur.
 */
export function shapeBehind(items: FreeItem[], index: number): FreeItem | null {
  const it = items[index]!;
  const cx = it.x + it.w / 2;
  const cy = it.y + it.h / 2;
  for (let j = index - 1; j >= 0; j--) {
    const s = items[j]!;
    if (s.type === "shape" && s.opacity >= 50 && cx >= s.x && cx <= s.x + s.w && cy >= s.y && cy <= s.y + s.h) return s;
  }
  return null;
}
