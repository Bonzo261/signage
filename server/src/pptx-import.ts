/**
 * Importeert een PowerPoint als nieuwe presentatie. Elke dia wordt een dia "Vrij indelen" (zie
 * free.ts) met losse teksten, vlakken en afbeeldingen die je daarna gewoon kunt aanpassen.
 *
 * Lettertypen komen uit de huisstijl, want die van de PowerPoint zitten meestal niet in het bestand.
 * Omdat die breder kunnen zijn, meten we elke tekst en maken we hem zo nodig iets kleiner.
 */
import fs from "node:fs/promises";
import { Readable } from "node:stream";
import type { Db } from "./db.js";
import type { SatoriFont } from "./fonts.js";
import { IMAGE_SLOTS, MAX_ITEMS, freeCanvas, freeItem, type FreeItem } from "./free.js";
import { storeUpload, type StoredMedia } from "./media.js";
import { PptxPackage } from "./pptx-package.js";
import { convertImage, drawPicture, drawShape, isLine, rasterize, type Raster } from "./pptx-shapes.js";
import { readPptx, type AnyFill, type Box, type Element, type Fill, type Paragraph, type Picture, type PptxSlide } from "./pptx.js";
import { measureHeight } from "./render.js";
import { mediaPath } from "./storage.js";
import { freeText, getTemplate, type Brand, type SlideFields } from "./templates.js";
import { loadBrand, type OrgRow } from "./worker.js";

/** Tekst op één dia in totaal; meer past niet leesbaar op een scherm en niet in het dia-veld. */
const MAX_TEXT = 12_000;

type NewMedia = StoredMedia & { filename: string };

/** Bewaart media uit de PowerPoint; dezelfde afbeelding op meer dia's wordt één bestand bij Media. */
class MediaStore {
  readonly all: NewMedia[] = [];
  private byKey = new Map<string, Promise<string | null>>();
  constructor(
    private pkg: PptxPackage,
    private name: string,
  ) {}

  /** Verwijzing naar een bewaard bestand, die bij het opslaan de media-id wordt. */
  private once(key: string, make: () => Promise<string | null>) {
    let hit = this.byKey.get(key);
    if (!hit) this.byKey.set(key, (hit = make()));
    return hit;
  }
  private async store(stream: Readable, original: string, label: string): Promise<string> {
    const stored = await storeUpload(stream, original, () => false);
    const same = this.all.findIndex((m) => m.sha256 === stored.sha256);
    if (same >= 0) {
      await fs.rm(mediaPath(stored.storedName), { force: true });
      return `media:${same}`;
    }
    const ext = stored.storedName.split(".").pop();
    this.all.push({ ...stored, filename: `${this.name} - ${label} ${this.all.filter((m) => m.filename.includes(` - ${label} `)).length + 1}.${ext}`.slice(-200) });
    return `media:${this.all.length - 1}`;
  }

  /** De bijgesneden afbeelding zelf, of null als we het soort bestand niet kennen. */
  private images = new Map<string, Promise<Buffer | null>>();
  image(p: Picture): Promise<Buffer | null> {
    const key = JSON.stringify(p);
    let hit = this.images.get(key);
    if (!hit) {
      hit = this.pkg.read(p.part).then((buf) => buf && convertImage(buf, p.crop));
      this.images.set(key, hit);
    }
    return hit;
  }
  picture(p: Picture): Promise<string | null> {
    return this.once(JSON.stringify(p), async () => {
      const buf = await this.image(p);
      return buf ? this.store(Readable.from([buf]), "afbeelding", "afbeelding") : null;
    });
  }
  png(png: Buffer, label: string): Promise<string> {
    return this.store(Readable.from([png]), "vorm.png", label);
  }
  video(part: string): Promise<string | null> {
    return this.once(part, async () => {
      try {
        return await this.store(await this.pkg.stream(part), part, "video");
      } catch {
        return null;
      }
    });
  }
  /** Gooit de bestanden weg waar geen dia naar verwijst, zoals wat bij het samenvoegen van vormen overbleef. */
  async discard(keep = new Set<string>()) {
    await Promise.all(this.all.map((m, i) => (keep.has(`media:${i}`) ? null : fs.rm(mediaPath(m.storedName), { force: true }))));
  }
}

type Notes = Map<string, Set<number>>;
type Out = FreeItem & { ref?: string };
type Env = { brand: Brand; fonts?: SatoriFont[]; media: MediaStore; canvas: { w: number; h: number }; note: (what: string) => void };

// ---------- Tekst ----------

/** Alinea's met dezelfde opmaak bij elkaar: een onderdeel op onze dia heeft één grootte en kleur. */
function groups(paragraphs: Paragraph[]): Paragraph[][] {
  const out: Paragraph[][] = [];
  for (const p of paragraphs) {
    const last = out.at(-1);
    const prev = last?.findLast((q) => q.text);
    const same =
      !p.text ||
      !prev ||
      (p.align === prev.align && p.bullet === prev.bullet && p.color === prev.color && p.bold === prev.bold && (p.bullet || Math.abs(p.size - prev.size) <= prev.size * 0.15));
    if (last && same) last.push(p);
    else out.push([p]);
  }
  return out;
}

/** De waarde die bij de meeste tekst hoort. */
function dominant<T>(ps: Paragraph[], read: (p: Paragraph) => T): T {
  const n = new Map<T, number>();
  for (const p of ps) n.set(read(p), (n.get(read(p)) ?? 0) + p.text.length);
  return [...n].sort((a, b) => b[1] - a[1])[0]![0];
}

const textItem = (ps: Paragraph[], box: Box, title: boolean) =>
  freeItem({
    type: title ? "title" : "text",
    ...box,
    text: ps.map((p) => p.text).join("\n").slice(0, 2000),
    size: Math.min(400, Math.max(16, dominant(ps, (p) => p.size))),
    align: dominant(ps, (p) => p.align),
    bold: dominant(ps, (p) => p.bold),
    color: dominant(ps, (p) => p.color),
  });

const heightOf = (env: Env, it: FreeItem) => measureHeight(freeText(it, env.brand), it.w, env.fonts);

type TextBox = Box & { paragraphs: Paragraph[]; anchor: FreeItem["valign"]; wrap?: boolean; title?: boolean };

async function textItems(env: Env, t: TextBox): Promise<FreeItem[]> {
  const { canvas } = env;
  let { x, w } = t;
  if (!w || t.wrap === false) {
    // Een vak zonder terugloop is net zo breed als de tekst in het lettertype van de PowerPoint.
    const need = Math.min(canvas.w * 0.95, Math.max(...t.paragraphs.flatMap((p) => p.text.split("\n").map((l) => l.length * p.size * 0.62))));
    const align = t.paragraphs[0]!.align;
    if (need > w) {
      x -= align === "midden" ? (need - w) / 2 : align === "rechts" ? need - w : 0;
      w = need;
    }
  }
  x = Math.max(0, x);
  w = Math.min(w, canvas.w - x);

  // Koppen zijn bij ons altijd vet. Een klein titelvak is in feite een lopende tekst.
  const title = !!t.title && dominant(t.paragraphs, (p) => p.size) >= 48;
  const items = groups(t.paragraphs).map((g) => textItem(g, { x, y: t.y, w, h: 20 }, title));
  const sizes = items.map((i) => i.size);
  // Zoveel hoogte had de tekst als niets hoefde terug te lopen; daaronder krimpen heeft geen zin.
  const natural = items.reduce((n, i) => n + i.text.split("\n").length * i.size * (title ? 1.1 : 1.35), 0);
  const room = Math.max(t.h, natural);
  let heights: number[] = [];
  let total = 0;
  for (let f = 1; ; f -= 0.08) {
    items.forEach((it, i) => (it.size = Math.max(16, Math.round(sizes[i]! * f))));
    heights = await Promise.all(items.map((it) => heightOf(env, it)));
    total = heights.reduce((a, b) => a + b, 0);
    if (total <= room + 2 || f < 0.6) break;
  }
  const top = (h: number) => t.y + (t.anchor === "boven" ? 0 : t.anchor === "midden" ? (t.h - h) / 2 : t.h - h);
  if (items.length === 1) {
    const h = Math.max(t.h, total);
    return [{ ...items[0]!, y: Math.round(top(h)), h: Math.round(h), x: Math.round(x), w: Math.round(w), valign: t.anchor }];
  }
  let y = top(total);
  return items.map((it, i) => {
    const placed = { ...it, x: Math.round(x), w: Math.round(w), y: Math.round(y), h: heights[i]! };
    y += heights[i]!;
    return placed;
  });
}

// ---------- Vlakken, afbeeldingen en tabellen ----------

const rect = (b: Box, f: Fill, corners: FreeItem["corners"] = "recht") =>
  freeItem({ type: "shape", x: b.x, y: b.y, w: Math.max(2, b.w), h: Math.max(2, b.h), color: f.color, opacity: Math.max(5, f.alpha * 100), corners });

const visible = (fill: AnyFill) => !!fill && !("solid" in fill && fill.solid.alpha < 0.05);

async function rasterItem(env: Env, r: Raster, label: string): Promise<Out> {
  return { ...freeItem({ type: "image", ...r.box, frame: false, fit: "passend" }), ref: await env.media.png(r.png, label) };
}

async function shapeItems(env: Env, e: Extract<Element, { kind: "shape" }>): Promise<Out[]> {
  const { geometry: g, line } = e;
  const fill = visible(e.fill) ? e.fill : null;
  if ((!fill && !line) || outside(env, e)) return [];
  if (isLine(g) || !e.w || !e.h) {
    if (!line) return [];
    // Rechte lijnen zijn dunne vlakken; die kun je in de editor verslepen en kleuren.
    const quarter = e.rot % 90 === 0;
    if (quarter && (e.w < 2 || e.h < 2)) {
      const upright = e.w < e.h !== (e.rot % 180 === 90);
      const len = Math.max(e.w, e.h);
      const [cx, cy, t] = [e.x + e.w / 2, e.y + e.h / 2, Math.max(2, line.width)];
      return [rect(upright ? { x: cx - t / 2, y: cy - len / 2, w: t, h: len } : { x: cx - len / 2, y: cy - t / 2, w: len, h: t }, line)];
    }
    return [await rasterItem(env, rasterize([drawShape(e, g, null, line)], env.canvas), "lijn")];
  }
  const round = (["ellipse", "flowChartConnector"].includes(g.preset) && Math.abs(e.w - e.h) < 0.03 * e.w) || g.preset === "flowChartTerminator" || (g.preset === "roundRect" && (g.adj.adj ?? 0) >= 0.4);
  const corners = round ? "rond" : g.preset === "roundRect" || g.preset === "flowChartAlternateProcess" ? "huisstijl" : ["rect", "flowChartProcess"].includes(g.preset) ? "recht" : null;
  if (corners && fill && "solid" in fill && e.rot % 180 === 0) {
    // Een dunne rand om een gevuld vlak valt op een tv nauwelijks op; een dikke wordt een vlak eronder.
    if (!line || line.width < 3 || fill.solid.alpha < 1) return [rect(e, fill.solid, corners)];
    const b = line.width / 2;
    return [rect({ x: e.x - b, y: e.y - b, w: e.w + 2 * b, h: e.h + 2 * b }, line, corners), rect({ x: e.x + b, y: e.y + b, w: e.w - 2 * b, h: e.h - 2 * b }, fill.solid, corners)];
  }
  return [await rasterItem(env, rasterize([drawShape(e, g, fill, line)], env.canvas), "vorm")];
}

const outside = (env: Env, b: Box) => b.x >= env.canvas.w || b.y >= env.canvas.h || b.x + b.w <= 0 || b.y + b.h <= 0;
const covers = (env: Env, b: Box) => b.x <= env.canvas.w * 0.01 && b.y <= env.canvas.h * 0.01 && b.x + b.w >= env.canvas.w * 0.99 && b.y + b.h >= env.canvas.h * 0.99;

/** Snijdt van een foto af wat buiten de dia steekt, zodat de rest op zijn plek blijft. */
function onSlide(env: Env, e: Extract<Element, { kind: "picture" }>): { picture: Picture; box: Box } {
  const [x, y] = [Math.max(0, e.x), Math.max(0, e.y)];
  const box = { x, y, w: Math.min(env.canvas.w, e.x + e.w) - x, h: Math.min(env.canvas.h, e.y + e.h) - y };
  const c = e.picture.crop;
  // Deel van het bronbeeld per pixel op de dia.
  const [px, py] = [(1 - c.l - c.r) / e.w, (1 - c.t - c.b) / e.h];
  // Een halve pixel verschil komt door afronden in PowerPoint en is geen reden om bij te snijden.
  const cut = (n: number) => (n > 1 ? n : 0);
  const crop = {
    l: c.l + cut(x - e.x) * px,
    t: c.t + cut(y - e.y) * py,
    r: c.r + cut(e.x + e.w - x - box.w) * px,
    b: c.b + cut(e.y + e.h - y - box.h) * py,
  };
  return { picture: { part: e.picture.part, crop }, box };
}

async function pictureItems(env: Env, e: Extract<Element, { kind: "picture" }>, hasVideo: boolean): Promise<Out[]> {
  if (outside(env, e) || !e.w || !e.h) return [];
  if (e.video && !hasVideo) {
    const ref = await env.media.video(e.video);
    if (ref) return [{ ...freeItem({ type: "video", x: e.x, y: e.y, w: e.w, h: e.h, frame: false, fit: "vullen" }), ref }];
  }
  if (e.video) env.note("video");
  if (!e.picture.part) return [];
  const plain = e.geometry.preset === "rect" && !e.rot && !e.flipH && !e.flipV;
  if (plain) {
    const p = onSlide(env, e);
    const ref = await env.media.picture(p.picture);
    if (ref) return [{ ...freeItem({ type: "image", ...p.box, frame: false, fit: "vullen" }), ref }];
  } else {
    const img = await env.media.image(e.picture);
    if (img) return [await rasterItem(env, rasterize([drawPicture(e, e.geometry, img)], env.canvas), "afbeelding")];
  }
  env.note("afbeelding in een onbekend formaat");
  return [];
}

async function tableItems(env: Env, e: Extract<Element, { kind: "table" }>, left: number): Promise<FreeItem[]> {
  const rows = e.rows.filter((r) => r.cells.some((c) => c.paragraphs.length));
  if (!rows.length) return [];
  const line = (r: (typeof rows)[number], sep: string) => r.cells.map((c) => c.paragraphs.map((p) => p.text).join(" ").replace(/[\n|]+/g, " ").trim()).join(sep);
  const all = rows.flatMap((r) => r.cells.flatMap((c) => c.paragraphs));
  const count = rows.reduce((n, r) => n + (r.fill ? 1 : 0) + r.cells.reduce((m, c) => m + (c.fill ? 1 : 0) + (c.paragraphs.length ? 1 : 0), 0), 0);
  const two = rows.every((r) => r.cells.length <= 2);
  if ((two && e.w >= 1000) || count > left) {
    // Twee kolommen passen bij ons onderdeel Lijst (links | rechts); een te grote tabel gaat ook als lijst mee.
    if (!two) env.note("opmaak van een grote tabel");
    const it = freeItem({ type: "list", x: e.x, y: e.y, w: e.w, h: e.h, text: rows.map((r) => (two ? line(r, " | ") : line(r, " · "))).join("\n").slice(0, 2000), size: Math.max(16, dominant(all, (p) => p.size)), color: dominant(all, (p) => p.color) });
    const room = Math.max(e.h, Math.min(env.canvas.h - e.y, e.h * 1.15));
    let h = await heightOf(env, it);
    while (h > room && it.size > 18) {
      it.size = Math.round(it.size * 0.93);
      h = await heightOf(env, it);
    }
    it.h = Math.round(Math.max(e.h, h));
    return [...(e.fill ? [rect({ ...e, h: it.h }, e.fill)] : []), it];
  }
  const out: FreeItem[] = [];
  for (const r of rows) if (r.fill) out.push(rect({ x: e.x, y: r.y, w: e.w, h: r.h - 2 }, r.fill));
  for (const c of rows.flatMap((r) => r.cells)) {
    if (c.fill) out.push(rect(c, c.fill));
    if (c.paragraphs.length) out.push(...(await textItems(env, { ...c, paragraphs: [merge(c.paragraphs)] })));
  }
  return out;
}
/** Alle alinea's van een cel als één tekst, zodat een cel één onderdeel blijft. */
const merge = (ps: Paragraph[]): Paragraph => ({ ...ps[0]!, text: ps.map((p) => p.text).join("\n") });

// ---------- Samenvoegen ----------

/** Meer versiering uit de indeling dan dit wordt één afbeelding; losse sierlijntjes wil niemand verslepen. */
const MAX_DECORATION = 3;

type Drawable = Extract<Element, { kind: "shape" | "picture" }>;
type Layer = { merge: Drawable[] } | { keep: Element };

const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Verdeelt onderdelen in lagen: wat `join` aanwijst komt zoveel mogelijk bij elkaar, zonder dat
 * iets over een onderdeel heen schuift waar het eerst onder lag.
 */
function layers(elements: Element[], join: (e: Element, i: number) => boolean): Layer[] {
  const out: Layer[] = [];
  for (const [i, e] of elements.entries()) {
    if (!join(e, i)) {
      out.push({ keep: e });
      continue;
    }
    let target: Drawable[] | undefined;
    for (let j = out.length - 1; j >= 0 && !target; j--) {
      const l = out[j]!;
      if ("merge" in l) target = l.merge;
      else if (overlap(l.keep, e)) break;
    }
    if (target) target.push(e as Drawable);
    else out.push({ merge: [e as Drawable] });
  }
  return out;
}

async function mergedItem(env: Env, parts: Drawable[]): Promise<Out[]> {
  const drawings = [];
  for (const e of parts) {
    if (outside(env, e)) continue;
    if (e.kind === "shape") {
      if (visible(e.fill) || e.line) drawings.push(drawShape(e, e.geometry, visible(e.fill) ? e.fill : null, e.line));
    } else {
      const img = await env.media.image(e.picture);
      if (img) drawings.push(drawPicture(e, e.geometry, img));
      else env.note("afbeelding in een onbekend formaat");
    }
  }
  return drawings.length ? [await rasterItem(env, rasterize(drawings, env.canvas), "vormen")] : [];
}

async function toItems(env: Env, list: Layer[]): Promise<Out[]> {
  const out: Out[] = [];
  for (const [i, l] of list.entries()) {
    if ("merge" in l && l.merge.length > 1) {
      out.push(...(await mergedItem(env, l.merge)));
      continue;
    }
    const e = "merge" in l ? l.merge[0]! : l.keep;
    if (e.kind === "shape") out.push(...(await shapeItems(env, e)));
    else if (e.kind === "picture") out.push(...(await pictureItems(env, e, out.some((o) => o.type === "video"))));
    else if (e.kind === "text") out.push(...(await textItems(env, e)));
    else out.push(...(await tableItems(env, e, MAX_ITEMS - out.length - (list.length - i - 1))));
  }
  return out;
}

const imageRefs = (items: Out[]) => [...new Set(items.filter((i) => i.type === "image").map((i) => i.ref!))];
const fits = (items: Out[]) => items.length <= MAX_ITEMS && imageRefs(items).length <= IMAGE_SLOTS.length;

// ---------- Dia ----------

async function background(env: Env, bg: AnyFill): Promise<SlideFields> {
  if (bg && "picture" in bg) {
    const ref = await env.media.picture(bg.picture);
    if (ref) return { bg: "afbeelding", bg_image: ref, bg_dim: "geen" };
  } else if (bg && "gradient" in bg) {
    const { stops, angle } = bg.gradient;
    const a = angle % 180;
    const direction = a < 23 || a > 157 ? "opzij" : a > 67 && a < 113 ? "omlaag" : "diagonaal";
    return { bg: "verloop", bg_color: stops[0]!.color, bg_color2: stops.at(-1)!.color, bg_direction: direction };
  }
  return { bg: "kleur", bg_color: bg && "solid" in bg ? bg.solid.color : "#ffffff" };
}

async function slideFields(env: Env, slide: PptxSlide, portrait: boolean): Promise<SlideFields> {
  let bg = slide.background;
  let elements = slide.elements;
  // Een foto of vlak achter alles is in feite de achtergrond; zo ligt hij niet in de weg bij het slepen.
  const first = elements[0];
  if (first && first.kind !== "text" && first.kind !== "table" && covers(env, first) && !first.rot && first.geometry.preset === "rect") {
    if (first.kind === "picture" && !first.video && !first.flipH && !first.flipV && (await env.media.picture(first.picture))) {
      const buf = await env.media.image(first.picture);
      // Een PNG kan doorzichtig zijn; dan moet de achtergrond eronder zichtbaar blijven.
      if (buf?.[0] === 0xff) [bg, elements] = [{ picture: first.picture }, elements.slice(1)];
    } else if (first.kind === "shape" && first.fill && !("picture" in first.fill) && (!("solid" in first.fill) || first.fill.solid.alpha > 0.99)) {
      [bg, elements] = [first.fill, elements.slice(1)];
    }
  }

  // Zoveel mogelijk losse onderdelen. Past dat niet op één dia, dan eerst de vormen samen in één
  // afbeelding en als het moet ook de foto's; tekst blijft altijd los.
  const decoration = slide.decoration - (slide.elements.length - elements.length);
  const drawable = (e: Element): e is Drawable => e.kind === "shape" || (e.kind === "picture" && !e.video && !!e.picture.part);
  const isDecoration = (e: Element, i: number) => i < decoration && drawable(e);
  const busy = elements.filter(isDecoration).length > MAX_DECORATION;
  let out: Out[] = [];
  for (const [step, join] of [(e: Element, i: number) => busy && isDecoration(e, i), (e: Element) => e.kind === "shape", drawable].entries()) {
    out = await toItems(env, layers(elements, join));
    if (step) env.note("vormen (samengevoegd tot één afbeelding)");
    if (fits(out)) break;
  }
  let textLeft = MAX_TEXT;
  for (const it of out) {
    it.text = it.text.slice(0, textLeft);
    textLeft -= it.text.length;
  }

  // Wat buiten de dia staat, is in PowerPoint ook niet te zien.
  let items = out.filter((i) => i.x < env.canvas.w && i.y < env.canvas.h && i.x + i.w > 0 && i.y + i.h > 0).map((i) => clip(i, env.canvas));
  // Past niet alles, dan vallen de kleinste versieringen weg en blijft de tekst staan.
  const area = (i: Out) => (i.text ? Infinity : i.w * i.h);
  const dropSmallest = (from: Out[]) => {
    const drop = from.reduce((a, b) => (area(b) <= area(a) ? b : a));
    items = items.filter((i) => i !== drop);
    env.note("kleine onderdelen (te veel op de dia)");
  };
  while (items.length > MAX_ITEMS) dropSmallest(items);
  while (imageRefs(items).length > IMAGE_SLOTS.length) dropSmallest(items.filter((i) => i.type === "image"));

  const fields: SlideFields = { ...(await background(env, bg)), side_bar: "nee", footer: "nee" };
  const slots = imageRefs(items);
  slots.forEach((ref, i) => (fields[IMAGE_SLOTS[i]!] = ref));
  const video = items.find((i) => i.type === "video");
  if (video) fields.video = video.ref!;
  fields.layout = JSON.stringify({ portrait, items: items.map(({ ref, ...i }) => ({ ...i, src: i.type === "image" ? IMAGE_SLOTS[slots.indexOf(ref!)]! : null })) });
  return getTemplate("vrij").clean!(fields);
}

/** Vlakken die over de rand steken, afsnijden; andere onderdelen schuift free.ts zelf binnen de dia. */
function clip(i: Out, c: { w: number; h: number }): Out {
  if (i.type !== "shape") return i;
  const [x, y] = [Math.max(0, i.x), Math.max(0, i.y)];
  return { ...i, x, y, w: Math.min(c.w, i.x + i.w) - x, h: Math.min(c.h, i.y + i.h) - y };
}

// ---------- Importeren ----------

export type PptxImport = { presentationId: string; slides: number; hidden: number; notes: string[] };

/** Leest het bestand en maakt er een presentatie van. Gooit een PptxError met een melding voor de gebruiker. */
export async function importPptx(db: Db, orgId: string, file: string, name: string): Promise<PptxImport> {
  const pkg = await PptxPackage.open(file);
  const media = new MediaStore(pkg, name);
  try {
    const deck = await readPptx(pkg);
    const org = (await db.query("SELECT * FROM organizations WHERE id = $1", [orgId])).rows[0] as OrgRow;
    const orientation = deck.portrait ? "staand-rechtsom" : "liggend";
    const { brand, fonts } = await loadBrand(db, org, orientation);
    const notes: Notes = new Map();
    const slides: Array<{ label: string; fields: SlideFields; enabled: boolean; durationS: number | null }> = [];
    for (const [i, slide] of deck.slides.entries()) {
      const note = (what: string) => notes.set(what, (notes.get(what) ?? new Set()).add(i + 1));
      for (const s of slide.skipped) note(s);
      const env: Env = { brand, fonts: fonts.files, media, canvas: freeCanvas(deck.portrait), note };
      slides.push({
        label: slide.title.slice(0, 100) || `Dia ${i + 1}`,
        fields: await slideFields(env, slide, deck.portrait),
        enabled: !slide.hidden,
        durationS: slide.advanceS,
      });
    }

    const used = new Set(slides.flatMap((s) => Object.values(s.fields)).filter((v) => v.startsWith("media:")));
    await media.discard(used);

    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const ids = new Map<string, string>();
      for (const [i, m] of media.all.entries()) {
        if (!used.has(`media:${i}`)) continue;
        const { rows } = await client.query("INSERT INTO media (org_id, filename, stored_name, mime, sha256, duration_ms) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id", [orgId, m.filename, m.storedName, m.mime, m.sha256, m.durationMs]);
        ids.set(`media:${i}`, rows[0].id);
      }
      const { rows } = await client.query("INSERT INTO presentations (org_id, name, orientation) VALUES ($1, $2, $3) RETURNING id", [orgId, name, orientation]);
      const presentationId: string = rows[0].id;
      for (const [i, s] of slides.entries()) {
        const fields = Object.fromEntries(Object.entries(s.fields).map(([k, v]) => [k, ids.get(v) ?? v]));
        await client.query("INSERT INTO slides (org_id, presentation_id, position, label, template, fields, enabled, duration_s) VALUES ($1, $2, $3, $4, 'vrij', $5, $6, $7)", [orgId, presentationId, i, s.label, fields, s.enabled, s.durationS]);
      }
      await client.query("COMMIT");
      return { presentationId, slides: slides.length, hidden: slides.filter((s) => !s.enabled).length, notes: [...notes].map(([what, on]) => `${what} (dia ${[...on].join(", ")})`) };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    await media.discard();
    throw err;
  } finally {
    pkg.close();
  }
}
