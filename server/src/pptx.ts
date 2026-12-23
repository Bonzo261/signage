/**
 * Zet de dia's van een PowerPoint (.pptx) om naar losse onderdelen met een plek in pixels van onze
 * dia: tekst, vlakken, afbeeldingen, video's en tabellen. Kleuren, lettergroottes en plekken die
 * PowerPoint overneemt van de indeling, het model (master) of het thema zijn hier al ingevuld.
 * Wat er daarna op een dia "Vrij indelen" komt, staat in pptx-import.ts.
 */
import path from "node:path";
import type { Node, PptxPackage } from "./pptx-package.js";
import { PptxError, parseXml } from "./pptx-package.js";
import { freeCanvas } from "./free.js";

export type Fill = { color: string; alpha: number };
export type Gradient = { stops: Array<Fill & { pos: number }>; angle: number };
/** Afbeelding uit het bestand; `crop` is het deel dat aan elke kant is weggesneden (0 tot 1). */
export type Picture = { part: string; crop: { l: number; t: number; r: number; b: number } };
export type AnyFill = { solid: Fill } | { gradient: Gradient } | { picture: Picture } | null;

export type Box = { x: number; y: number; w: number; h: number };
export type Placed = Box & { rot: number; flipH: boolean; flipV: boolean };

export type Paragraph = { text: string; size: number; bold: boolean; color: string; align: "links" | "midden" | "rechts"; bullet: boolean };

/** Vorm: een standaardvorm met zijn instellingen, of een eigen pad (SVG, in een vak van w bij h). */
export type Geometry = { preset: string; adj: Record<string, number>; paths?: Array<{ d: string; w: number; h: number; fill: boolean; stroke: boolean }> };
export type Line = Fill & { width: number };
export type Cell = Box & { fill: Fill | null; paragraphs: Paragraph[]; anchor: "boven" | "midden" | "onder" };

export type Element =
  | (Box & { kind: "text"; title: boolean; paragraphs: Paragraph[]; anchor: "boven" | "midden" | "onder"; wrap: boolean })
  | (Placed & { kind: "shape"; geometry: Geometry; fill: AnyFill; line: Line | null })
  | (Placed & { kind: "picture"; picture: Picture; geometry: Geometry; video: string | null })
  | (Box & { kind: "table"; fill: Fill | null; rows: Array<{ y: number; h: number; fill: Fill | null; cells: Cell[] }> });

/** Soorten inhoud die niet mee kunnen; de import meldt op welke dia's dat was. */
export type Skipped = "grafiek" | "object" | "gedraaide tekst";

export type PptxSlide = {
  title: string;
  hidden: boolean;
  /** Tijd per dia uit de overgang, in seconden. */
  advanceS: number | null;
  background: AnyFill;
  elements: Element[];
  /** Zoveel van de eerste onderdelen zijn versiering uit de indeling en het model. */
  decoration: number;
  skipped: Set<Skipped>;
};
export type PptxDeck = { portrait: boolean; slides: PptxSlide[] };

export const MAX_SLIDES = 200;
const EMU_PT = 12700;

// ---------- Kleuren ----------

const PRESET_COLORS: Record<string, string> = {
  black: "000000", white: "ffffff", red: "ff0000", green: "008000", lime: "00ff00", blue: "0000ff", yellow: "ffff00", cyan: "00ffff", aqua: "00ffff",
  magenta: "ff00ff", fuchsia: "ff00ff", orange: "ffa500", gray: "808080", grey: "808080", silver: "c0c0c0", ltGray: "d3d3d3", lightGray: "d3d3d3",
  dkGray: "a9a9a9", darkGray: "a9a9a9", navy: "000080", purple: "800080", maroon: "800000", teal: "008080", olive: "808000", brown: "a52a2a",
  pink: "ffc0cb", gold: "ffd700", dkBlue: "00008b", darkBlue: "00008b", ltBlue: "add8e6", lightBlue: "add8e6", dkGreen: "006400", darkGreen: "006400",
};

type Rgb = [number, number, number];
const toHex = (c: Rgb) => `#${c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("")}`;
const fromHex = (hex: string): Rgb => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;

function toHsl([r, g, b]: Rgb): Rgb {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function fromHsl([h, s, l]: Rgb): Rgb {
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** Themakleuren met de vertaling van het model (bijvoorbeeld bg1 is lt1), en de kleur die een stijl invult. */
type Colors = { scheme: Record<string, string>; map: Record<string, string>; ph?: Fill };

/** De kleur in een element als solidFill, gs of fontRef. */
function colorIn(parent: Node | undefined, colors: Colors): Fill | null {
  const c = parent?.children.find((n) => n.name.endsWith("Clr"));
  if (!c) return null;
  let alpha = 1;
  let hex: string | undefined;
  switch (c.name) {
    case "srgbClr":
      hex = c.attrs.val;
      break;
    case "sysClr":
      hex = c.attrs.lastClr ?? (c.attrs.val === "window" ? "ffffff" : "000000");
      break;
    case "prstClr":
      hex = PRESET_COLORS[c.attrs.val ?? ""];
      break;
    case "scrgbClr":
      hex = toHex(["r", "g", "b"].map((k) => ((c.num(k) ?? 0) / 100_000) ** (1 / 2.2)) as Rgb).slice(1);
      break;
    case "hslClr":
      hex = toHex(fromHsl([(c.num("hue") ?? 0) / 21_600_000, (c.num("sat") ?? 0) / 100_000, (c.num("lum") ?? 0) / 100_000])).slice(1);
      break;
    case "schemeClr": {
      const name = c.attrs.val ?? "";
      if (name === "phClr") {
        hex = colors.ph?.color.slice(1);
        alpha = colors.ph?.alpha ?? 1;
      } else hex = colors.scheme[colors.map[name] ?? name];
    }
  }
  if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return null;
  let rgb = fromHex(hex);
  const hsl = (change: (c: Rgb) => Rgb) => (rgb = fromHsl(change(toHsl(rgb)).map((v, i) => (i ? clamp01(v) : v)) as Rgb));
  for (const m of c.children) {
    const v = (m.num("val") ?? 0) / 100_000;
    switch (m.name) {
      case "alpha": alpha = v; break;
      case "alphaMod": alpha *= v; break;
      case "alphaOff": alpha += v; break;
      case "lumMod": hsl(([h, s, l]) => [h, s, l * v]); break;
      case "lumOff": hsl(([h, s, l]) => [h, s, l + v]); break;
      case "satMod": hsl(([h, s, l]) => [h, s * v, l]); break;
      case "shade": rgb = rgb.map((x) => x * v) as Rgb; break;
      case "tint": rgb = rgb.map((x) => 1 - (1 - x) * v) as Rgb; break;
    }
  }
  return { color: toHex(rgb), alpha: clamp01(alpha) };
}

// ---------- Context: de dia met zijn indeling, model en thema ----------

type Level = { part: string; root: Node; rels: Awaited<ReturnType<PptxPackage["rels"]>> };
type Theme = { root: Node | null; rels: Level["rels"] };

type Ctx = {
  pkg: PptxPackage;
  colors: Colors;
  theme: Theme;
  /** Dia, indeling en model, in die volgorde. */
  levels: Level[];
  defaults: Node | undefined;
  tableStyles: Node | null;
  /** Pixels per EMU (de maat van PowerPoint). */
  k: number;
  skipped: Set<Skipped>;
};

/** Van de maten in een (geneste) groep naar pixels op onze dia. */
type Map2 = { sx: number; sy: number; dx: number; dy: number };

type Ph = { type: string; idx: string | undefined };
const phOf = (sp: Node): Ph | null => {
  const ph = sp.children.find((c) => /^nv.*Pr$/.test(c.name))?.get("nvPr", "ph");
  return ph ? { type: ph.attrs.type ?? "obj", idx: ph.attrs.idx } : null;
};
const phClass = (type: string) => (type === "title" || type === "ctrTitle" ? "title" : ["dt", "ftr", "sldNum"].includes(type) ? type : "body");

/** Dezelfde tijdelijke aanduiding op de indeling en het model; daar komt over wat de dia niet zelf zegt. */
function inherited(ctx: Ctx, level: number, ph: Ph | null): Node[] {
  if (!ph) return [];
  const out: Node[] = [];
  let type = ph.type;
  for (let i = level + 1; i < ctx.levels.length; i++) {
    const list = (ctx.levels[i]!.root.get("cSld", "spTree")?.children ?? []).flatMap((sp) => {
      const p = phOf(sp);
      return p ? [{ sp, p }] : [];
    });
    // De indeling koppelt op nummer, het model kent van elke soort er maar één.
    const onMaster = i === ctx.levels.length - 1;
    const hit =
      (!onMaster && ph.idx !== undefined ? list.find((l) => l.p.idx === ph.idx) : undefined) ??
      list.find((l) => l.p.type === type) ??
      list.find((l) => phClass(l.p.type) === phClass(type));
    if (hit) {
      out.push(hit.sp);
      if (ph.type === "obj") type = hit.p.type;
    }
  }
  return out;
}

// ---------- Vulling, lijn en vorm ----------

const FILLS = ["noFill", "solidFill", "gradFill", "blipFill", "pattFill", "grpFill"];

function pictureOf(blipFill: Node, rels: Level["rels"]): Picture | null {
  const rel = rels.get(blipFill.get("blip")?.attrs["r:embed"] ?? "");
  if (!rel?.part) return null;
  const src = blipFill.get("srcRect");
  const side = (n: string) => clamp01((src?.num(n) ?? 0) / 100_000);
  return { part: rel.part, crop: { l: side("l"), t: side("t"), r: side("r"), b: side("b") } };
}

/** Vulling uit een element met eigenschappen; undefined als er niets over vulling in staat. */
function fillOf(props: Node | undefined, colors: Colors, rels: Level["rels"], group?: AnyFill): AnyFill | undefined {
  const f = props?.children.find((c) => FILLS.includes(c.name));
  if (!f) return undefined;
  switch (f.name) {
    case "solidFill": {
      const solid = colorIn(f, colors);
      return solid && { solid };
    }
    case "gradFill": {
      const stops = (f.get("gsLst")?.all("gs") ?? [])
        .flatMap((gs) => {
          const c = colorIn(gs, colors);
          return c ? [{ ...c, pos: (gs.num("pos") ?? 0) / 100_000 }] : [];
        })
        .sort((a, b) => a.pos - b.pos);
      if (!stops.length) return null;
      return stops.length === 1 ? { solid: stops[0]! } : { gradient: { stops, angle: (f.get("lin") ? (f.get("lin")!.num("ang") ?? 0) : 2_700_000) / 60_000 } };
    }
    case "blipFill": {
      const picture = pictureOf(f, rels);
      return picture && { picture };
    }
    case "pattFill": {
      const solid = colorIn(f.get("bgClr"), colors) ?? colorIn(f.get("fgClr"), colors);
      return solid && { solid };
    }
    case "grpFill":
      return group ?? null;
    default:
      return null;
  }
}

/** Vulling uit de lijst met stijlen in het thema, met de kleur die erbij is opgegeven. */
function styleFill(ctx: Ctx, ref: Node | undefined, list: "fillStyleLst" | "bgFillStyleLst"): AnyFill {
  const idx = ref?.num("idx") ?? 0;
  if (!ref || !idx) return null;
  const ph = colorIn(ref, ctx.colors) ?? undefined;
  const style = ctx.theme.root?.find(list)?.children[(idx > 1000 ? idx - 1000 : idx) - 1];
  if (!style) return ph ? { solid: ph } : null;
  const holder = { children: [style] } as unknown as Node;
  return fillOf(holder, { ...ctx.colors, ph }, ctx.theme.rels) ?? null;
}

function lineOf(ctx: Ctx, chain: Array<Node | undefined>, style: Node | undefined, connector: boolean): Line | null {
  const ref = style?.get("lnRef");
  const idx = ref?.num("idx") ?? 0;
  const themed = idx ? ctx.theme.root?.find("lnStyleLst")?.children[idx - 1] : undefined;
  let color: Fill | null | undefined;
  let width: number | undefined;
  for (const pr of chain) {
    const ln = pr?.get("ln");
    if (color === undefined) {
      const f = fillOf(ln, ctx.colors, new Map());
      if (f !== undefined) color = f && "solid" in f ? f.solid : f && "gradient" in f ? f.gradient.stops[0]! : null;
    }
    width ??= ln?.num("w");
  }
  if (color === undefined && idx) color = colorIn(ref, ctx.colors);
  if (color === undefined && connector && !ref) color = { color: "#000000", alpha: 1 };
  if (!color || color.alpha < 0.05) return null;
  return { ...color, width: Math.max(1, (width ?? themed?.num("w") ?? 9525) * ctx.k) };
}

/** Eigen vorm (custGeom) als SVG-paden. Formules in zo'n vorm zijn zeldzaam; daarvan tellen alleen vaste getallen. */
function customPaths(cust: Node): NonNullable<Geometry["paths"]> {
  return (cust.get("pathLst")?.all("path") ?? []).flatMap((p) => {
    const w = p.num("w") ?? 0;
    const h = p.num("h") ?? 0;
    if (!w && !h) return [];
    let d = "";
    let cur: [number, number] = [0, 0];
    let ok = true;
    const pts = (n: Node) =>
      n.all("pt").map((pt) => {
        const x = pt.num("x");
        const y = pt.num("y");
        if (x === undefined || y === undefined) ok = false;
        return [x ?? 0, y ?? 0] as [number, number];
      });
    for (const c of p.children) {
      const q = pts(c);
      const letter = { moveTo: "M", lnTo: "L", cubicBezTo: "C", quadBezTo: "Q" }[c.name];
      if (letter && q.length) {
        d += `${letter}${q.map((v) => v.join(" ")).join(" ")}`;
        cur = q.at(-1)!;
      } else if (c.name === "close") d += "Z";
      else if (c.name === "arcTo") {
        const [wR, hR, st, sw] = ["wR", "hR", "stAng", "swAng"].map((a) => c.num(a));
        if (wR === undefined || hR === undefined || st === undefined || sw === undefined) ok = false;
        else {
          const rad = (a: number) => (a / 60_000 / 180) * Math.PI;
          const cx = cur[0] - wR * Math.cos(rad(st));
          const cy = cur[1] - hR * Math.sin(rad(st));
          // In twee helften, want een hele cirkel heeft hetzelfde begin- als eindpunt.
          for (const part of [0.5, 1]) {
            cur = [cx + wR * Math.cos(rad(st + sw * part)), cy + hR * Math.sin(rad(st + sw * part))];
            d += `A${wR} ${hR} 0 ${Math.abs(sw) / 2 > 10_800_000 ? 1 : 0} ${sw > 0 ? 1 : 0} ${cur[0]} ${cur[1]}`;
          }
        }
      }
    }
    return ok && d ? [{ d, w, h, fill: p.attrs.fill !== "none", stroke: p.bool("stroke") !== false }] : [];
  });
}

function geometryOf(chain: Array<Node | undefined>): Geometry {
  for (const pr of chain) {
    const cust = pr?.get("custGeom");
    if (cust) {
      const paths = customPaths(cust);
      return { preset: paths.length ? "custom" : "rect", adj: {}, paths };
    }
    const prst = pr?.get("prstGeom");
    if (prst) {
      const adj: Record<string, number> = {};
      for (const gd of prst.get("avLst")?.all("gd") ?? []) {
        const v = Number(/^val (-?\d+)$/.exec(gd.attrs.fmla ?? "")?.[1] ?? NaN);
        if (Number.isFinite(v)) adj[gd.attrs.name ?? ""] = v / 100_000;
      }
      return { preset: prst.attrs.prst ?? "rect", adj };
    }
  }
  return { preset: "rect", adj: {} };
}

function placeOf(chain: Array<Node | undefined>, map: Map2): Placed | null {
  const xfrm = chain.map((c) => c?.get("xfrm")).find((x) => x?.get("off") && x.get("ext"));
  if (!xfrm) return null;
  return {
    x: map.dx + (xfrm.get("off")!.num("x") ?? 0) * map.sx,
    y: map.dy + (xfrm.get("off")!.num("y") ?? 0) * map.sy,
    w: (xfrm.get("ext")!.num("cx") ?? 0) * map.sx,
    h: (xfrm.get("ext")!.num("cy") ?? 0) * map.sy,
    rot: ((((xfrm.num("rot") ?? 0) / 60_000) % 360) + 360) % 360,
    flipH: xfrm.bool("flipH") ?? false,
    flipV: xfrm.bool("flipV") ?? false,
  };
}

// ---------- Tekst ----------

const ALIGN: Record<string, Paragraph["align"]> = { l: "links", just: "links", dist: "links", ctr: "midden", r: "rechts" };
const ANCHOR: Record<string, "boven" | "midden" | "onder"> = { t: "boven", ctr: "midden", b: "onder" };

/** Tekens uit symboollettertypen (Wingdings) bestaan in een gewoon lettertype niet. */
const cleanText = (s: string) =>
  s
    .replace(/[\u2028\u2029\v]/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\ue000-\uf8ff\u200b\ufeff]/g, (c) => (c === "\t" ? " " : ""))
    .replace(/\u00a0/g, " ");

/** Volgnummer van een genummerde alinea, bijvoorbeeld "3." of "c)". */
function numbering(type: string, n: number): string {
  const letters = (i: number): string => (i > 26 ? letters(Math.floor((i - 1) / 26)) : "") + String.fromCharCode(97 + ((i - 1) % 26));
  const base = type.startsWith("alphaLc") ? letters(n) : type.startsWith("alphaUc") ? letters(n).toUpperCase() : String(n);
  return base + (/ParenR|ParenBoth/.test(type) ? ")" : ".");
}

type TextStyle = {
  /** Bronnen met standaardwaarden per niveau, de belangrijkste eerst. */
  lists: Array<Node | undefined>;
  /** Kleur uit de stijl van een vorm; gaat voor de algemene standaard, niet voor `lists`. */
  color?: Fill | null;
  bold?: boolean;
};

function paragraphsOf(ctx: Ctx, body: Node, style: TextStyle, k: number): Paragraph[] {
  const fit = body.get("bodyPr", "normAutofit");
  const scale = (fit?.num("fontScale") ?? 100_000) / 100_000;
  const counters: number[] = [];
  const out: Paragraph[] = [];
  for (const p of body.all("p")) {
    const pPr = p.get("pPr");
    const lvl = Math.min(8, pPr?.num("lvl") ?? 0);
    const levels = [...style.lists, ctx.defaults].map((l) => l?.get(`lvl${lvl + 1}pPr`) ?? l?.get("defPPr"));
    const first = <T>(read: (n: Node) => T | undefined, nodes: Array<Node | undefined>): T | undefined => {
      for (const n of nodes) {
        const v = n && read(n);
        if (v !== undefined && v !== null) return v as T;
      }
      return undefined;
    };
    const runDefaults = levels.map((l) => l?.get("defRPr"));
    const runStyle = (rPr: Node | undefined) => {
      const read = (n: Node) => {
        const f = fillOf(n, ctx.colors, new Map());
        return f && "solid" in f ? f.solid : f && "gradient" in f ? f.gradient.stops[0] : undefined;
      };
      const color = first(read, [rPr, ...runDefaults.slice(0, -1)]) ?? style.color ?? first(read, runDefaults.slice(-1));
      return {
        size: ((first((n) => n.num("sz"), [rPr, ...runDefaults]) ?? 1800) / 100) * EMU_PT * k * scale,
        bold: rPr?.bool("b") ?? style.bold ?? first((n) => n.bool("b"), runDefaults) ?? false,
        color: color?.color ?? toHex(fromHex(ctx.colors.scheme[ctx.colors.map.tx1 ?? "dk1"] ?? "000000")),
        caps: first((n) => n.attrs.cap, [rPr, ...runDefaults]) === "all",
      };
    };

    // Een alinea krijgt één opmaak: die van het grootste deel van de tekst.
    let text = "";
    const weight = new Map<string, { n: number; s: ReturnType<typeof runStyle> }>();
    for (const r of p.children) {
      if (r.name === "br") text += "\n";
      if (r.name !== "r" && r.name !== "fld") continue;
      const s = runStyle(r.get("rPr"));
      const t = cleanText(r.get("t")?.text ?? "");
      text += s.caps ? t.toUpperCase() : t;
      const key = `${s.size}/${s.bold}/${s.color}`;
      const hit = weight.get(key) ?? { n: 0, s };
      hit.n += t.trim().length;
      weight.set(key, hit);
    }
    const s = [...weight.values()].sort((a, b) => b.n - a.n)[0]?.s ?? runStyle(p.get("endParaRPr"));

    const bu = first((n) => n.children.find((c) => ["buNone", "buChar", "buAutoNum", "buBlip"].includes(c.name)), [pPr, ...levels]);
    let prefix = "";
    if (text.trim() && bu && bu.name !== "buNone") {
      if (bu.name === "buAutoNum") {
        counters[lvl] = counters[lvl] === undefined ? (bu.num("startAt") ?? 1) : counters[lvl]! + 1;
        prefix = `${numbering(bu.attrs.type ?? "", counters[lvl]!)} `;
      } else prefix = lvl ? "– " : "• ";
    }
    if (text.trim()) counters.length = Math.min(counters.length, bu?.name === "buAutoNum" ? lvl + 1 : lvl);
    out.push({
      text: prefix + text.trim(),
      size: s.size,
      bold: s.bold,
      color: s.color,
      align: ALIGN[first((n) => n.attrs.algn, [pPr, ...levels]) ?? "l"] ?? "links",
      bullet: !!prefix,
    });
  }
  while (out.length && !out.at(-1)!.text) out.pop();
  while (out.length && !out[0]!.text) out.shift();
  return out;
}

// ---------- Onderdelen ----------

/** Waar tekst in een vorm begint, als deel van breedte en hoogte: links, boven, rechts en onder. */
const TEXT_INSET: Record<string, [number, number, number, number]> = {
  ellipse: [0.146, 0.146, 0.146, 0.146],
  flowChartConnector: [0.146, 0.146, 0.146, 0.146],
  wedgeEllipseCallout: [0.146, 0.146, 0.146, 0.146],
  diamond: [0.25, 0.25, 0.25, 0.25],
  flowChartDecision: [0.25, 0.25, 0.25, 0.25],
  triangle: [0.25, 0.5, 0.25, 0],
  star5: [0.31, 0.38, 0.31, 0.24],
  star4: [0.36, 0.36, 0.36, 0.36],
  star6: [0.21, 0.25, 0.21, 0.25],
  star8: [0.21, 0.21, 0.21, 0.21],
  hexagon: [0.12, 0.12, 0.12, 0.12],
};

type Scope = { ctx: Ctx; level: number; rels: Level["rels"]; map: Map2; group?: AnyFill; out: Element[] };

function shape(scope: Scope, sp: Node) {
  const { ctx, level, map, out, rels } = scope;
  const ph = phOf(sp);
  // Datum en dianummer veranderen niet mee op een tv.
  if (ph && ["dt", "sldNum", "hdr"].includes(ph.type)) return;
  const base = inherited(ctx, level, ph);
  const chain = [sp, ...base].map((n) => n.get("spPr"));
  const place = placeOf(chain, map);
  if (!place) return;
  const style = sp.get("style");
  let fill: AnyFill | undefined;
  // Afbeeldingen alleen van de dia zelf: een verwijzing uit de indeling betekent hier iets anders.
  for (const [i, pr] of chain.entries()) if ((fill = fillOf(pr, ctx.colors, i ? new Map() : rels, scope.group)) !== undefined) break;
  if (fill === undefined) fill = styleFill(ctx, style?.get("fillRef"), "fillStyleLst");
  const line = lineOf(ctx, chain, style, sp.name === "cxnSp");
  const geometry = geometryOf(chain);
  if (fill && "picture" in fill) out.push({ kind: "picture", ...place, picture: fill.picture, geometry, video: null });
  else if ((fill || line) && (place.w > 0 || place.h > 0)) out.push({ kind: "shape", ...place, geometry, fill, line });

  const body = sp.get("txBody");
  if (!body) return;
  const bodies = [sp, ...base].map((n) => n.get("txBody"));
  const cls = ph ? phClass(ph.type === "obj" ? (phOf(base[0] ?? sp)?.type ?? "obj") : ph.type) : null;
  const master = ctx.levels.at(-1)!.root.get("txStyles");
  const txStyle = master?.get(cls === "title" ? "titleStyle" : cls === "body" ? "bodyStyle" : "otherStyle");
  const paragraphs = paragraphsOf(ctx, body, { lists: [...bodies.map((b) => b?.get("lstStyle")), ...(ph ? [txStyle] : [])], color: colorIn(style?.get("fontRef"), ctx.colors) }, map.sy);
  if (!paragraphs.length) return;
  const props = bodies.map((b) => b?.get("bodyPr"));
  const attr = (name: string) => props.find((p) => p?.attrs[name] !== undefined)?.attrs[name];
  const inset = (name: string, fallback: number) => Number(attr(name) ?? fallback) * ctx.k;
  let box: Box = place;
  if (place.rot > 45 && place.rot < 315 && Math.abs(place.rot - 180) > 45) {
    // Tekst staat bij ons altijd recht: een smalle, gedraaide strook wordt een liggend vak op dezelfde plek.
    ctx.skipped.add("gedraaide tekst");
  } else if ((attr("vert") ?? "horz") !== "horz") {
    ctx.skipped.add("gedraaide tekst");
    if (place.h > place.w) box = { x: place.x + place.w / 2 - place.h / 2, y: place.y + place.h / 2 - place.w / 2, w: place.h, h: place.w };
  }
  const [il, it, ir, ib] = TEXT_INSET[geometry.preset] ?? [0, 0, 0, 0];
  const [l, r] = [inset("lIns", 91_440) + box.w * il, inset("rIns", 91_440) + box.w * ir];
  const [t, b] = [inset("tIns", 45_720) + box.h * it, inset("bIns", 45_720) + box.h * ib];
  out.push({
    kind: "text",
    title: cls === "title",
    paragraphs,
    anchor: ANCHOR[attr("anchor") ?? "t"] ?? "boven",
    wrap: attr("wrap") !== "none",
    x: box.x + l,
    y: box.y + t,
    w: Math.max(20, box.w - l - r),
    h: Math.max(1, box.h - t - b),
  });
}

function picture(scope: Scope, pic: Node) {
  const { ctx, level, map, out, rels } = scope;
  const base = inherited(ctx, level, phOf(pic));
  const chain = [pic, ...base].map((n) => n.get("spPr"));
  const place = placeOf(chain, map);
  const img = pic.get("blipFill") && pictureOf(pic.get("blipFill")!, rels);
  if (!place) return;
  const nv = pic.children.find((c) => /^nv.*Pr$/.test(c.name))?.get("nvPr");
  const media = nv?.get("videoFile") ? [nv.find("media")?.attrs["r:embed"], nv.get("videoFile")!.attrs["r:link"]] : [];
  const video = media.map((id) => rels.get(id ?? "")?.part).find((p) => p && ctx.pkg.has(p)) ?? null;
  if (img || video) out.push({ kind: "picture", ...place, picture: img ?? { part: "", crop: { l: 0, t: 0, r: 0, b: 0 } }, geometry: geometryOf(chain), video });
}

/** De standaardtabel van PowerPoint. Andere programma's gebruiken hem soms zonder hem in het bestand te zetten. */
const DEFAULT_TABLE = parseXml(`<tblStyle styleId="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}">
  <wholeTbl><tcTxStyle><schemeClr val="dk1"/></tcTxStyle><tcStyle><fill><solidFill><schemeClr val="accent1"><tint val="20000"/></schemeClr></solidFill></fill></tcStyle></wholeTbl>
  <band1H><tcStyle><fill><solidFill><schemeClr val="accent1"><tint val="40000"/></schemeClr></solidFill></fill></tcStyle></band1H>
  <firstRow><tcTxStyle b="on"><schemeClr val="lt1"/></tcTxStyle><tcStyle><fill><solidFill><schemeClr val="accent1"/></solidFill></fill></tcStyle></firstRow>
</tblStyle>`);

/** Opmaak van een tabel uit ppt/tableStyles.xml, voor het hele blok, de kopregel en de gestreepte rijen. */
function tableStyle(ctx: Ctx, id: string | undefined, props: Node | undefined, row: number) {
  const def = ctx.tableStyles?.all("tblStyle").find((s) => s.attrs.styleId === id) ?? (id === DEFAULT_TABLE.attrs.styleId ? DEFAULT_TABLE : undefined);
  const header = !!props?.bool("firstRow");
  const parts = ["wholeTbl"];
  if (props?.bool("bandRow") && !(header && row === 0) && (row - (header ? 1 : 0)) % 2 === 0) parts.unshift("band1H");
  if (header && row === 0) parts.unshift("firstRow");
  let fill: Fill | null = null;
  let color: Fill | null = null;
  let bold: boolean | undefined;
  for (const p of parts) {
    const n = def?.get(p);
    const f = fillOf(n?.get("tcStyle", "fill"), ctx.colors, new Map());
    if (!fill && f && "solid" in f) fill = f.solid;
    const tx = n?.get("tcTxStyle");
    color ??= colorIn(tx, ctx.colors);
    bold ??= tx?.bool("b");
  }
  return { fill, color, bold };
}

function table(scope: Scope, frame: Node, tbl: Node) {
  const { ctx, map, out } = scope;
  const place = placeOf([frame], map);
  if (!place) return;
  const cols = (tbl.get("tblGrid")?.all("gridCol") ?? []).map((c) => (c.num("w") ?? 0) * map.sx);
  const props = tbl.get("tblPr");
  const id = props?.get("tableStyleId")?.text.trim();
  const rows: Extract<Element, { kind: "table" }>["rows"] = [];
  const trs = tbl.all("tr");
  let y = place.y;
  for (const [ri, tr] of trs.entries()) {
    const h = (tr.num("h") ?? 0) * map.sy;
    const st = tableStyle(ctx, id, props, ri);
    const cells: Cell[] = [];
    let x = place.x;
    for (const [ci, tc] of tr.all("tc").entries()) {
      const left = x;
      x += cols[ci] ?? 0;
      if (tc.bool("hMerge") || tc.bool("vMerge")) continue;
      const span = (from: number, n: number, size: (i: number) => number) => Array.from({ length: n }, (_, i) => size(from + i)).reduce((a, b) => a + b, 0);
      const w = span(ci, tc.num("gridSpan") ?? 1, (i) => cols[i] ?? 0);
      const ch = span(ri, tc.num("rowSpan") ?? 1, (i) => (trs[i]?.num("h") ?? 0) * map.sy);
      const pr = tc.get("tcPr");
      const own = fillOf(pr, ctx.colors, new Map());
      const m = (name: string, d: number) => (pr?.num(name) ?? d) * ctx.k;
      const body = tc.get("txBody");
      cells.push({
        x: left + m("marL", 91_440),
        y: y + m("marT", 45_720),
        w: Math.max(20, w - m("marL", 91_440) - m("marR", 91_440)),
        h: Math.max(1, ch - m("marT", 45_720) - m("marB", 45_720)),
        fill: own && "solid" in own ? own.solid : null,
        paragraphs: body ? paragraphsOf(ctx, body, { lists: [body.get("lstStyle")], color: st.color, bold: st.bold }, map.sy) : [],
        anchor: ANCHOR[pr?.attrs.anchor ?? "t"] ?? "boven",
      });
    }
    rows.push({ y, h, fill: st.fill, cells });
    y += h;
  }
  const fill = tableStyle(ctx, id, { bool: () => false } as unknown as Node, 1).fill;
  out.push({ kind: "table", x: place.x, y: place.y, w: cols.reduce((a, b) => a + b, 0), h: y - place.y, fill, rows });
}

const nested = (map: Map2, xfrm: Node | undefined): Map2 => {
  const [off, ext, chOff, chExt] = ["off", "ext", "chOff", "chExt"].map((n) => xfrm?.get(n));
  if (!off || !ext || !chOff || !chExt) return map;
  const sx = (ext.num("cx") ?? 0) / (chExt.num("cx") || 1);
  const sy = (ext.num("cy") ?? 0) / (chExt.num("cy") || 1);
  return {
    sx: map.sx * sx,
    sy: map.sy * sy,
    dx: map.dx + ((off.num("x") ?? 0) - (chOff.num("x") ?? 0) * sx) * map.sx,
    dy: map.dy + ((off.num("y") ?? 0) - (chOff.num("y") ?? 0) * sy) * map.sy,
  };
};

async function walk(scope: Scope, tree: Node | undefined): Promise<void> {
  const { ctx, level } = scope;
  for (const n of tree?.children ?? []) {
    if (n.children.find((c) => /^nv.*Pr$/.test(c.name))?.get("cNvPr")?.bool("hidden")) continue;
    // Van de indeling en het model alleen de versiering; hun tijdelijke aanduidingen vult de dia zelf in.
    if (level > 0 && phOf(n)) continue;
    if (n.name === "sp" || n.name === "cxnSp") shape(scope, n);
    else if (n.name === "pic") picture(scope, n);
    else if (n.name === "grpSp") {
      const pr = n.get("grpSpPr");
      const own = fillOf(pr, ctx.colors, scope.rels, scope.group);
      await walk({ ...scope, map: nested(scope.map, pr?.get("xfrm")), group: own === undefined ? scope.group : own }, n);
    } else if (n.name === "graphicFrame") {
      const data = n.get("graphic", "graphicData");
      const uri = data?.attrs.uri ?? "";
      const tbl = data?.get("tbl");
      if (tbl) table(scope, n, tbl);
      else if (uri.endsWith("/diagram")) await diagram(scope, n, data!);
      else if (/chart/i.test(uri)) ctx.skipped.add("grafiek");
      else if (data?.find("pic")) picture(scope, data.find("pic")!);
      else ctx.skipped.add("object");
    }
  }
}

/** SmartArt: PowerPoint bewaart er een uitgetekende versie bij, met gewone vormen. */
async function diagram(scope: Scope, frame: Node, data: Node) {
  const { ctx } = scope;
  const place = placeOf([frame], scope.map);
  const model = scope.rels.get(data.get("relIds")?.attrs["r:dm"] ?? "")?.part;
  const root = model && (await ctx.pkg.xml(model));
  const id = root ? root.find("dataModelExt")?.attrs.relId : undefined;
  const drawing = scope.rels.get(id ?? "")?.part;
  const tree = drawing && (await ctx.pkg.xml(drawing));
  if (!place || !tree) return void ctx.skipped.add("object");
  const { sx, sy } = scope.map;
  await walk({ ...scope, rels: await ctx.pkg.rels(drawing), map: { sx, sy, dx: place.x, dy: place.y } }, tree.get("spTree"));
}

// ---------- Presentatie ----------

export async function readPptx(pkg: PptxPackage): Promise<PptxDeck> {
  const main = "ppt/presentation.xml";
  const root = await pkg.xml(main);
  if (!root) throw new PptxError("Dit PowerPoint-bestand is beschadigd en kan niet worden gelezen.");
  const rels = await pkg.rels(main);
  const cx = root.get("sldSz")?.num("cx") || 12_192_000;
  const cy = root.get("sldSz")?.num("cy") || 6_858_000;
  const portrait = cy > cx;
  const canvas = freeCanvas(portrait);
  const k = Math.min(canvas.w / cx, canvas.h / cy);
  const map: Map2 = { sx: k, sy: k, dx: (canvas.w - cx * k) / 2, dy: (canvas.h - cy * k) / 2 };
  const tableStyles = await pkg.xml("ppt/tableStyles.xml");

  const ids = root.get("sldIdLst")?.all("sldId") ?? [];
  if (!ids.length) throw new PptxError("Er staan geen dia's in deze PowerPoint.");
  if (ids.length > MAX_SLIDES) throw new PptxError(`Deze PowerPoint heeft ${ids.length} dia's; er kunnen er hooguit ${MAX_SLIDES} tegelijk worden geïmporteerd.`);

  const slides: PptxSlide[] = [];
  for (const id of ids) {
    const part = rels.get(id.attrs["r:id"] ?? "")?.part;
    const slide = part && (await pkg.xml(part));
    if (!part || !slide) continue;
    const levels: Level[] = [{ part, root: slide, rels: await pkg.rels(part) }];
    for (const type of ["slideLayout", "slideMaster"]) {
      const next = await pkg.related(levels.at(-1)!.part, type);
      const node = next && (await pkg.xml(next));
      if (node) levels.push({ part: next, root: node, rels: await pkg.rels(next) });
    }
    const master = levels.at(-1)!;
    const themePart = await pkg.related(master.part, "theme");
    const theme: Theme = { root: themePart ? await pkg.xml(themePart) : null, rels: themePart ? await pkg.rels(themePart) : new Map() };
    const scheme: Record<string, string> = {};
    for (const c of theme.root?.find("clrScheme")?.children ?? []) {
      const v = colorIn({ children: c.children } as unknown as Node, { scheme: {}, map: {} });
      if (v) scheme[c.name] = v.color.slice(1);
    }
    const override = levels.slice(0, -1).map((l) => l.root.get("clrMapOvr", "overrideClrMapping")).find(Boolean);
    const colors: Colors = { scheme, map: { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2", ...(override ?? master.root.get("clrMap"))?.attrs } };
    const skipped = new Set<Skipped>();
    const ctx: Ctx = { pkg, colors, theme, levels, defaults: root.get("defaultTextStyle"), tableStyles, k, skipped };

    let background: AnyFill = null;
    for (const l of levels) {
      const bg = l.root.get("cSld", "bg");
      if (!bg) continue;
      background = bg.get("bgPr") ? (fillOf(bg.get("bgPr"), colors, l.rels) ?? null) : styleFill(ctx, bg.get("bgRef"), "bgFillStyleLst");
      break;
    }

    const elements: Element[] = [];
    const shown = levels.findIndex((l) => l.root.bool("showMasterSp") === false);
    let decoration = 0;
    for (let i = levels.length - 1; i >= 0; i--) {
      if (i === 0) decoration = elements.length;
      if (shown !== -1 && i > shown) continue;
      await walk({ ctx, level: i, rels: levels[i]!.rels, map, out: elements }, levels[i]!.root.get("cSld", "spTree"));
    }

    const title = elements.find((e) => e.kind === "text" && e.title);
    const adv = slide.find("transition")?.num("advTm");
    slides.push({
      title: title?.kind === "text" ? title.paragraphs.map((p) => p.text).join(" ").replace(/\s+/g, " ").trim() : "",
      hidden: slide.bool("show") === false,
      advanceS: adv ? Math.min(600, Math.max(3, Math.round(adv / 1000))) : null,
      background,
      elements,
      decoration,
      skipped,
    });
  }
  if (!slides.length) throw new PptxError("Dit PowerPoint-bestand is beschadigd en kan niet worden gelezen.");
  return { portrait, slides };
}

/** Naam voor de presentatie: de bestandsnaam zonder extensie. */
export const deckName = (filename: string) => path.basename(filename).replace(/\.(pptx|potx|ppsx|pptm)$/i, "").replace(/[_\s]+/g, " ").trim().slice(0, 100) || "PowerPoint";
