/**
 * Vormen en bewerkte afbeeldingen uit een PowerPoint die onze dia zelf niet kan tekenen (pijlen,
 * sterren, verloop, uitgesneden of gedraaide foto's): die worden hier een PNG of JPEG.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Resvg } from "@resvg/resvg-js";
import type { AnyFill, Box, Geometry, Line, Picture, Placed } from "./pptx.js";
import { detectImageType } from "./storage.js";

const run = promisify(execFile);

type P = [number, number];
const poly = (pts: P[]) => `M${pts.map((p) => p.map((n) => n.toFixed(2)).join(" ")).join("L")}Z`;
const ellipse = (w: number, h: number) => `M0 ${h / 2}A${w / 2} ${h / 2} 0 0 1 ${w} ${h / 2}A${w / 2} ${h / 2} 0 0 1 0 ${h / 2}Z`;
/** Rechthoek met per hoek een straal: linksboven, rechtsboven, rechtsonder, linksonder. */
function rounded(w: number, h: number, r: [number, number, number, number]): string {
  const [a, b, c, d] = r;
  return `M${a} 0H${w - b}A${b} ${b} 0 0 1 ${w} ${b}V${h - c}A${c} ${c} 0 0 1 ${w - c} ${h}H${d}A${d} ${d} 0 0 1 0 ${h - d}V${a}A${a} ${a} 0 0 1 ${a} 0Z`;
}
const regular = (w: number, h: number, n: number, inner = 1): P[] =>
  Array.from({ length: inner === 1 ? n : n * 2 }, (_, i) => {
    const a = (i * 2 * Math.PI) / (inner === 1 ? n : n * 2) - Math.PI / 2;
    const r = inner !== 1 && i % 2 ? inner : 1;
    return [w / 2 + (w / 2) * r * Math.cos(a), h / 2 + (h / 2) * r * Math.sin(a)] as P;
  });

/** De standaardvormen van PowerPoint als pad. Een onbekende vorm wordt een rechthoek. */
function presetPath(g: Geometry, w: number, h: number): string {
  const s = Math.min(w, h);
  const adj = (name: string, d: number) => g.adj[name] ?? d;
  const arrow = (len: number, thick: number): P[] => {
    // Pijl naar rechts in een vak van len bij thick.
    const head = Math.min(len, Math.min(len, thick) * adj("adj2", 0.5));
    const t = (thick * (1 - Math.min(1, adj("adj1", 0.5)))) / 2;
    return [[0, t], [len - head, t], [len - head, 0], [len, thick / 2], [len - head, thick], [len - head, thick - t], [0, thick - t]];
  };
  switch (g.preset) {
    case "ellipse":
    case "flowChartConnector":
      return ellipse(w, h);
    case "donut": {
      const t = s * Math.min(0.5, adj("adj", 0.25));
      const [iw, ih] = [w - 2 * t, h - 2 * t];
      return `${ellipse(w, h)}M${t} ${h / 2}A${iw / 2} ${ih / 2} 0 0 0 ${w - t} ${h / 2}A${iw / 2} ${ih / 2} 0 0 0 ${t} ${h / 2}Z`;
    }
    case "roundRect":
    case "flowChartAlternateProcess": {
      const r = s * Math.min(0.5, adj("adj", 0.16667));
      return rounded(w, h, [r, r, r, r]);
    }
    case "flowChartTerminator":
      return rounded(w, h, [s / 2, s / 2, s / 2, s / 2]);
    case "round1Rect":
      return rounded(w, h, [0, s * Math.min(0.5, adj("adj", 0.16667)), 0, 0]);
    case "round2SameRect": {
      const [a, b] = [s * Math.min(0.5, adj("adj1", 0.16667)), s * Math.min(0.5, adj("adj2", 0))];
      return rounded(w, h, [a, a, b, b]);
    }
    case "round2DiagRect": {
      const [a, b] = [s * Math.min(0.5, adj("adj1", 0.16667)), s * Math.min(0.5, adj("adj2", 0))];
      return rounded(w, h, [a, b, a, b]);
    }
    case "triangle":
    case "flowChartExtract":
      return poly([[w * adj("adj", 0.5), 0], [w, h], [0, h]]);
    case "rtTriangle":
      return poly([[0, 0], [w, h], [0, h]]);
    case "diamond":
    case "flowChartDecision":
      return poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]);
    case "parallelogram": {
      const d = Math.min(w, s * adj("adj", 0.25));
      return poly([[d, 0], [w, 0], [w - d, h], [0, h]]);
    }
    case "trapezoid": {
      const d = Math.min(w / 2, s * adj("adj", 0.25));
      return poly([[d, 0], [w - d, 0], [w, h], [0, h]]);
    }
    case "pentagon":
      return poly(regular(w, h, 5));
    case "hexagon": {
      const d = Math.min(w / 2, s * adj("adj", 0.25));
      return poly([[d, 0], [w - d, 0], [w, h / 2], [w - d, h], [d, h], [0, h / 2]]);
    }
    case "octagon": {
      const d = s * Math.min(0.5, adj("adj", 0.29289));
      return poly([[d, 0], [w - d, 0], [w, d], [w, h - d], [w - d, h], [d, h], [0, h - d], [0, d]]);
    }
    case "star4":
      return poly(regular(w, h, 4, 0.27));
    case "star5":
      return poly(regular(w, h, 5, 0.382));
    case "star6":
      return poly(regular(w, h, 6, 0.577));
    case "star8":
      return poly(regular(w, h, 8, 0.75));
    case "homePlate": {
      const d = Math.min(w, s * adj("adj", 0.5));
      return poly([[0, 0], [w - d, 0], [w, h / 2], [w - d, h], [0, h]]);
    }
    case "chevron": {
      const d = Math.min(w, s * adj("adj", 0.5));
      return poly([[0, 0], [w - d, 0], [w, h / 2], [w - d, h], [0, h], [d, h / 2]]);
    }
    case "rightArrow":
      return poly(arrow(w, h));
    case "leftArrow":
      return poly(arrow(w, h).map(([x, y]) => [w - x, y]));
    case "downArrow":
      return poly(arrow(h, w).map(([x, y]) => [y, x]));
    case "upArrow":
      return poly(arrow(h, w).map(([x, y]) => [y, h - x]));
    case "plus":
    case "mathPlus": {
      const d = s * Math.min(0.49, g.preset === "plus" ? adj("adj", 0.25) : 0.38);
      return poly([[d, 0], [w - d, 0], [w - d, d], [w, d], [w, h - d], [w - d, h - d], [w - d, h], [d, h], [d, h - d], [0, h - d], [0, d], [d, d]]);
    }
    case "wedgeRectCallout":
    case "wedgeRoundRectCallout":
    case "wedgeEllipseCallout": {
      // De punt van een tekstballon mag buiten het vak steken.
      const tip: P = [w / 2 + w * adj("adj1", -0.20833), h / 2 + h * adj("adj2", 0.625)];
      const r = s * 0.16667;
      const body = g.preset === "wedgeEllipseCallout" ? ellipse(w, h) : g.preset === "wedgeRectCallout" ? poly([[0, 0], [w, 0], [w, h], [0, h]]) : rounded(w, h, [r, r, r, r]);
      const c: P = [w / 2 + (tip[0] - w / 2) * 0.35, h / 2 + (tip[1] - h / 2) * 0.35];
      const len = Math.hypot(tip[0] - w / 2, tip[1] - h / 2) || 1;
      const [nx, ny] = [((tip[1] - h / 2) / len) * s * 0.14, (-(tip[0] - w / 2) / len) * s * 0.14];
      return `${body}${poly([[c[0] + nx, c[1] + ny], tip, [c[0] - nx, c[1] - ny]])}`;
    }
    case "line":
    case "straightConnector1":
      return `M0 0L${w} ${h}`;
    default:
      // Een gebogen of geknikte verbindingslijn wordt een rechte lijn.
      if (/Connector\d$/.test(g.preset)) return `M0 0L${w} ${h}`;
      return poly([[0, 0], [w, 0], [w, h], [0, h]]);
  }
}

export const isLine = (g: Geometry) => g.preset === "line" || /Connector\d$/.test(g.preset);

/** Een vorm als PNG, met de plek waar hij op de dia hoort (gedraaid neemt hij meer ruimte in). */
export type Raster = { png: Buffer; box: Box };

type Canvas = { w: number; h: number };

/** Tekening op zijn plek op de dia; `margin` is wat er buiten het vak kan steken (lijndikte). */
type Drawing = { svg: string; box: Box };

function draw(place: Placed, margin: number, content: string): Drawing {
  const { x, y, w, h, rot, flipH, flipV } = place;
  const a = (rot * Math.PI) / 180;
  const bw = Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a)) + 2 * margin;
  const bh = Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a)) + 2 * margin;
  const [cx, cy] = [x + w / 2, y + h / 2];
  return {
    svg: `<g transform="translate(${cx} ${cy}) rotate(${rot}) scale(${flipH ? -1 : 1} ${flipV ? -1 : 1}) translate(${-w / 2} ${-h / 2})">${content}</g>`,
    box: { x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh },
  };
}

/** Eén of meer tekeningen als PNG. Wat buiten de dia steekt, valt eraf; dan houdt de rest zijn plek en maat. */
export function rasterize(drawings: Drawing[], canvas: Canvas): Raster {
  const edge = (read: (b: Box) => number, pickOne: (...n: number[]) => number) => pickOne(...drawings.map((d) => read(d.box)));
  const left = Math.max(0, Math.floor(edge((b) => b.x, Math.min)));
  const top = Math.max(0, Math.floor(edge((b) => b.y, Math.min)));
  const W = Math.max(1, Math.min(canvas.w, Math.ceil(edge((b) => b.x + b.w, Math.max))) - left);
  const H = Math.max(1, Math.min(canvas.h, Math.ceil(edge((b) => b.y + b.h, Math.max))) - top);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="${left} ${top} ${W} ${H}">` +
    drawings.map((d) => d.svg).join("") +
    "</svg>";
  return { png: Buffer.from(new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng()), box: { x: left, y: top, w: W, h: H } };
}

/** Verlopen en uitsneden hebben een eigen naam nodig als er meer tekeningen in één afbeelding komen. */
let ids = 0;

function outlines(g: Geometry, w: number, h: number): Array<{ d: string; fill: boolean; stroke: boolean }> {
  if (!g.paths?.length) return [{ d: presetPath(g, w, h), fill: !isLine(g), stroke: true }];
  return g.paths.map((p) => ({ ...p, d: scalePath(p.d, p.w ? w / p.w : 1, p.h ? h / p.h : 1) }));
}
/** Schaalt een pad met alleen M, L, C, Q, A en Z (zoals customPaths het maakt). */
function scalePath(d: string, sx: number, sy: number): string {
  return d.replace(/([MLCQA])([^MLCQAZ]*)/g, (_, c: string, args: string) => {
    const n = args.trim().split(/\s+/).map(Number);
    const scaled = c === "A" ? [n[0]! * sx, n[1]! * sy, n[2], n[3], n[4], n[5]! * sx, n[6]! * sy] : n.map((v, i) => v * (i % 2 ? sy : sx));
    return c + scaled.join(" ");
  });
}

export function drawShape(place: Placed, g: Geometry, fill: AnyFill, line: Line | null): Drawing {
  const { w, h } = place;
  let defs = "";
  let paint = "none";
  let opacity = 1;
  const id = `g${ids++}`;
  if (fill && "solid" in fill) {
    paint = fill.solid.color;
    opacity = fill.solid.alpha;
  } else if (fill && "gradient" in fill) {
    const a = (fill.gradient.angle * Math.PI) / 180;
    const [dx, dy] = [Math.cos(a) / 2, Math.sin(a) / 2];
    defs = `<defs><linearGradient id="${id}" x1="${0.5 - dx}" y1="${0.5 - dy}" x2="${0.5 + dx}" y2="${0.5 + dy}">${fill.gradient.stops
      .map((s) => `<stop offset="${s.pos}" stop-color="${s.color}" stop-opacity="${s.alpha}"/>`)
      .join("")}</linearGradient></defs>`;
    paint = `url(#${id})`;
  }
  const stroke = line ? `stroke="${line.color}" stroke-width="${line.width}" stroke-opacity="${line.alpha}" stroke-linejoin="round"` : "";
  const content = outlines(g, w, h).map((p) => `<path d="${p.d}" fill="${p.fill ? paint : "none"}" fill-opacity="${opacity}" fill-rule="${g.paths?.length ? "evenodd" : "nonzero"}" ${p.stroke ? stroke : ""}/>`).join("");
  // Punten van een tekstballon steken buiten het vak uit.
  const margin = (line ? line.width : 0) + (/Callout$/.test(g.preset) ? Math.max(w, h) : 0);
  return draw(place, margin, defs + content);
}

/** Soorten afbeeldingen die ffmpeg voor ons omzet naar PNG. Andere (EMF en WMF) kunnen niet mee. */
function demuxer(buf: Buffer): string | null {
  const head = buf.subarray(0, 12).toString("latin1");
  if (head.startsWith("GIF8")) return "gif";
  if (head.startsWith("BM")) return "bmp_pipe";
  if (head.startsWith("II*\0") || head.startsWith("MM\0*")) return "tiff_pipe";
  if (head.startsWith("RIFF") && head.endsWith("WEBP")) return "webp_pipe";
  return null;
}

/** Langste zijde die een afbeelding op een Full HD-scherm nuttig kan hebben. */
const MAX_SIDE = 1920;

/** Maakt van een afbeelding uit de PowerPoint een PNG of JPEG, bijgesneden zoals op de dia. Null als dat niet kan. */
export async function convertImage(buf: Buffer, crop: Picture["crop"]): Promise<Buffer | null> {
  const type = detectImageType(buf);
  const other = type ? null : demuxer(buf);
  if (!type && !other) return null;
  const w = Math.max(0.01, 1 - crop.l - crop.r);
  const h = Math.max(0.01, 1 - crop.t - crop.b);
  const cropped = w < 0.999 || h < 0.999;
  if (type && !cropped && buf.length < 3 * 1024 * 1024) return buf;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "signage-pptx-"));
  try {
    const ext = type?.ext ?? "png";
    const [input, output] = [path.join(dir, "in"), path.join(dir, `uit.${ext}`)];
    await fs.writeFile(input, buf);
    const filters = [
      ...(cropped ? [`crop=max(1\\,floor(iw*${w})):max(1\\,floor(ih*${h})):floor(iw*${crop.l}):floor(ih*${crop.t}):exact=1`] : []),
      `scale=w='min(iw,${MAX_SIDE})':h='min(ih,${MAX_SIDE})':force_original_aspect_ratio=decrease`,
    ];
    await run(
      "ffmpeg",
      ["-y", "-loglevel", "error", "-f", other ?? (type!.ext === "png" ? "png_pipe" : "jpeg_pipe"), "-i", input, "-frames:v", "1", "-update", "1", "-vf", filters.join(","), ...(ext === "jpg" ? ["-q:v", "2"] : []), output],
      { timeout: 30_000 },
    );
    return await fs.readFile(output);
  } catch {
    return null;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Een foto, eventueel gedraaid, gespiegeld of in een vorm uitgesneden. */
export function drawPicture(place: Placed, g: Geometry, img: Buffer): Drawing {
  const mime = detectImageType(img)!.mime;
  const id = `c${ids++}`;
  const d = outlines(g, place.w, place.h).map((p) => p.d).join("");
  return draw(
    place,
    0,
    `<defs><clipPath id="${id}"><path d="${d}"/></clipPath></defs><g clip-path="url(#${id})"><image width="${place.w}" height="${place.h}" preserveAspectRatio="none" xlink:href="data:${mime};base64,${img.toString("base64")}"/></g>`,
  );
}
