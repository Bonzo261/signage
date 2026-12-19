/**
 * Lettertypen voor de dia's. Een organisatie kiest bij Huisstijl een lettertype voor koppen en
 * een voor gewone tekst: een van de meegeleverde, of een eigen lettertype dat ze bij Media
 * uploadt (TTF, OTF of WOFF). Redacteuren kunnen per dia geen ander lettertype kiezen.
 */
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

export type SatoriFont = { name: string; data: Buffer; weight: 400 | 700; style: "normal" };

/** Meegeleverde lettertypen (pakketten van @fontsource, alleen de Latijnse tekens). */
export const BUILTIN_FONTS: Record<string, { label: string; family: string; pkg: string }> = {
  inter: { label: "Inter (standaard)", family: "Inter", pkg: "inter" },
  roboto: { label: "Roboto", family: "Roboto", pkg: "roboto" },
  "open-sans": { label: "Open Sans", family: "Open Sans", pkg: "open-sans" },
  lato: { label: "Lato", family: "Lato", pkg: "lato" },
  montserrat: { label: "Montserrat", family: "Montserrat", pkg: "montserrat" },
  poppins: { label: "Poppins", family: "Poppins", pkg: "poppins" },
  nunito: { label: "Nunito (rond)", family: "Nunito", pkg: "nunito" },
  oswald: { label: "Oswald (smal, voor koppen)", family: "Oswald", pkg: "oswald" },
  "space-grotesk": { label: "Space Grotesk", family: "Space Grotesk", pkg: "space-grotesk" },
  merriweather: { label: "Merriweather (schreef)", family: "Merriweather", pkg: "merriweather" },
  "playfair-display": { label: "Playfair Display (schreef, voor koppen)", family: "Playfair Display", pkg: "playfair-display" },
};

/** Keuze voor een eigen, geüpload lettertype. */
export const CUSTOM_FONT = "eigen";
/** Naam waaronder het eigen lettertype aan satori wordt gegeven. */
export const CUSTOM_FAMILY = "Eigen lettertype";

export const FONT_CHOICES: Array<[string, string]> = [
  ...Object.entries(BUILTIN_FONTS).map(([k, v]) => [k, v.label] as [string, string]),
  [CUSTOM_FONT, "Eigen lettertype (uploaden bij Media)"],
];

const builtinCache = new Map<string, Promise<SatoriFont[]>>();

/** Normaal en vet van een meegeleverd lettertype. */
export function builtinFont(key: string): Promise<SatoriFont[]> {
  const def = BUILTIN_FONTS[key] ?? BUILTIN_FONTS.inter!;
  let hit = builtinCache.get(def.pkg);
  if (!hit) {
    hit = (async () => {
      const dir = path.join(path.dirname(require.resolve(`@fontsource/${def.pkg}/package.json`)), "files");
      const [regular, bold] = await Promise.all([
        fs.readFile(path.join(dir, `${def.pkg}-latin-400-normal.woff`)),
        fs.readFile(path.join(dir, `${def.pkg}-latin-700-normal.woff`)),
      ]);
      return [
        { name: def.family, data: regular, weight: 400 as const, style: "normal" as const },
        { name: def.family, data: bold, weight: 700 as const, style: "normal" as const },
      ];
    })();
    hit.catch(() => builtinCache.delete(def.pkg));
    builtinCache.set(def.pkg, hit);
  }
  return hit;
}

/** Herkent een lettertypebestand aan de eerste bytes. WOFF2 kan satori niet lezen. */
export function detectFontType(head: Buffer): { ext: string; mime: string } | "woff2" | null {
  const sig = head.subarray(0, 4);
  if (sig.equals(Buffer.from([0x00, 0x01, 0x00, 0x00])) || sig.toString("latin1") === "true") return { ext: "ttf", mime: "font/ttf" };
  if (sig.toString("latin1") === "OTTO") return { ext: "otf", mime: "font/otf" };
  if (sig.toString("latin1") === "wOFF") return { ext: "woff", mime: "font/woff" };
  if (sig.toString("latin1") === "wOF2") return "woff2";
  return null;
}

/** Wat de dia's van een organisatie aan lettertypen gebruiken. */
export type BrandFonts = {
  heading: string;
  body: string;
  /** Lettertypebestanden voor satori: altijd Inter (als reserve), plus de gekozen lettertypen. */
  files: SatoriFont[];
  /** Voor de render-hash: keuzes plus checksums van eigen bestanden. */
  key: string;
};

export type CustomFontFiles = { regular: { data: Buffer; sha: string } | null; bold: { data: Buffer; sha: string } | null };

/**
 * Bepaalt de lettertypen voor koppen en tekst. Een keuze voor "eigen" zonder geüpload bestand
 * valt terug op Inter. Zonder vet bestand gebruikt het eigen lettertype ook voor vet het normale.
 */
export async function resolveFonts(heading: string | null | undefined, body: string | null | undefined, custom: CustomFontFiles): Promise<BrandFonts> {
  const files: SatoriFont[] = [...(await builtinFont("inter"))];
  const have = new Set(["inter"]);
  const family = async (choice: string | null | undefined): Promise<string> => {
    if (choice === CUSTOM_FONT && custom.regular) {
      if (!have.has(CUSTOM_FONT)) {
        have.add(CUSTOM_FONT);
        files.push({ name: CUSTOM_FAMILY, data: custom.regular.data, weight: 400, style: "normal" });
        files.push({ name: CUSTOM_FAMILY, data: (custom.bold ?? custom.regular).data, weight: 700, style: "normal" });
      }
      return CUSTOM_FAMILY;
    }
    const key = choice && BUILTIN_FONTS[choice] ? choice : "inter";
    if (!have.has(key)) {
      have.add(key);
      files.push(...(await builtinFont(key)));
    }
    return BUILTIN_FONTS[key]!.family;
  };
  const bodyFamily = await family(body);
  const headingFamily = await family(heading);
  const usesCustom = have.has(CUSTOM_FONT);
  const key = JSON.stringify([headingFamily, bodyFamily, usesCustom ? [custom.regular?.sha ?? null, custom.bold?.sha ?? null] : null]);
  return { heading: headingFamily, body: bodyFamily, files, key };
}
