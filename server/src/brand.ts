import { Resvg } from "@resvg/resvg-js";
import type { FastifyInstance } from "fastify";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/** Naam en kleuren van het product zelf (los van de huisstijl van een organisatie). */
export const BRAND = { name: "Dialoop", navy: "#1b2a6b", coral: "#ff6b4a" } as const;

const markPaths = (stroke: string, cls = "") =>
  `<path${cls} d="M14 24V52H31A19 19 0 0 0 31 12H25" fill="none" stroke="${stroke}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>` +
  `<path d="M13.5 12L23.5 6V18Z" fill="${BRAND.coral}" stroke="${BRAND.coral}" stroke-width="2" stroke-linejoin="round"/>` +
  `<path d="M27 24.5L40 32L27 39.5Z" fill="${BRAND.coral}" stroke="${BRAND.coral}" stroke-width="3" stroke-linejoin="round"/>`;

/** Beeldmerk: de D als lus met een afspeelknop erin. */
export const LOGO_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" aria-hidden="true">${markPaths(BRAND.navy)}</svg>`;

/** Favicon: wordt wit in een donkere browserbalk, zodat de D zichtbaar blijft. */
export const FAVICON_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><style>@media (prefers-color-scheme: dark){.d{stroke:#fff}}</style>` +
  `${markPaths(BRAND.navy, ' class="d"')}</svg>`;

/** App-icoon (iOS/Android): het beeldmerk op een witte tegel. */
const APP_ICON_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#fff"/>` +
  `<g transform="translate(9.6 9.6) scale(0.7)">${markPaths(BRAND.navy)}</g></svg>`;

const require = createRequire(import.meta.url);
const fontDir = (pkg: string) => path.join(path.dirname(require.resolve(`${pkg}/package.json`)), "files");

/** Lettertypen voor de beheeromgeving, lokaal geserveerd (geen Google Fonts nodig). */
const FONTS: Record<string, string> = {
  "inter-400.woff2": path.join(fontDir("@fontsource/inter"), "inter-latin-400-normal.woff2"),
  "inter-600.woff2": path.join(fontDir("@fontsource/inter"), "inter-latin-600-normal.woff2"),
  "inter-700.woff2": path.join(fontDir("@fontsource/inter"), "inter-latin-700-normal.woff2"),
  "space-grotesk-700.woff2": path.join(fontDir("@fontsource/space-grotesk"), "space-grotesk-latin-700-normal.woff2"),
};

const png = (svg: string, size: number) => new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng();

export async function brandRoutes(app: FastifyInstance) {
  const cache = "public, max-age=86400";
  const touchIcon = png(APP_ICON_SVG, 180);
  const faviconPng = png(FAVICON_SVG.replace(/<style>.*?<\/style>/, ""), 64);

  app.get("/favicon.svg", async (_req, reply) => reply.type("image/svg+xml").header("cache-control", cache).send(FAVICON_SVG));
  // Oudere browsers vragen altijd /favicon.ico; een PNG daar werkt overal.
  app.get("/favicon.ico", async (_req, reply) => reply.type("image/png").header("cache-control", cache).send(faviconPng));
  app.get("/apple-touch-icon.png", async (_req, reply) => reply.type("image/png").header("cache-control", cache).send(touchIcon));
  app.get<{ Params: { file: string } }>("/assets/fonts/:file", async (req, reply) => {
    const file = FONTS[req.params.file];
    if (!file) return reply.code(404).send("Niet gevonden");
    return reply.type("font/woff2").header("cache-control", "public, max-age=31536000, immutable").send(fs.createReadStream(file));
  });
}
