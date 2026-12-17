/**
 * Dia-sjablonen. Elk sjabloon heeft invulvelden voor de beheerder en een opmaak
 * die satori omzet naar een 1920x1080-afbeelding. De beheerder kiest alleen een
 * sjabloon en vult de velden in; kleuren en logo komen uit de huisstijl.
 */

export const WIDTH = 1920;
export const HEIGHT = 1080;

export type FieldKind = "text" | "textarea" | "lines" | "image" | "video";

export type FieldDef = {
  name: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  help?: string;
};

export type Brand = {
  orgName: string;
  primary: string;
  accent: string;
  /** Logo als data-URI, of null. */
  logo: string | null;
};

export type SlideFields = Record<string, string>;

/** Afbeeldingsvelden bevatten een media-id; bij het renderen wordt die vervangen door een data-URI. */
export type ResolvedImages = Record<string, string | null>;

export type TemplateDef = {
  id: string;
  label: string;
  description: string;
  fields: FieldDef[];
  /** Langzame zoom over de afbeelding (Ken Burns) in de clip. */
  kenBurns?: boolean;
  /** De clip komt uit een geüploade video in plaats van uit een opgemaakte afbeelding. */
  video?: boolean;
  build: (fields: SlideFields, images: ResolvedImages, brand: Brand) => El;
};

// Minimale JSX-vervanger voor satori.
export type El = { type: string; props: Record<string, unknown> & { children?: unknown } };
type Style = Record<string, string | number>;

function h(type: string, style: Style, ...children: unknown[]): El {
  const flat = children.flat().filter((c) => c !== null && c !== undefined && c !== false && c !== "");
  return { type, props: { style, children: flat.length === 1 ? flat[0] : flat } };
}

function img(src: string, style: Style): El {
  return { type: "img", props: { src, style } };
}

const INK = "#1b2430";
const MUTED = "#5b6675";

/** Logo op een wit vlak, zodat een logo met donkere tekst ook op de hoofdkleur leesbaar is. */
function logoBadge(src: string, height: number): El {
  return h(
    "div",
    { display: "flex", alignItems: "center", backgroundColor: "#ffffff", borderRadius: Math.round(height / 4), padding: `${Math.round(height / 8)}px ${Math.round(height / 4)}px` },
    img(src, { height, objectFit: "contain" }),
  );
}

function footer(brand: Brand): El {
  return h(
    "div",
    {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      height: 120,
      padding: "0 100px 0 128px",
      backgroundColor: brand.primary,
      color: "#ffffff",
      fontSize: 40,
      fontWeight: 700,
    },
    brand.logo ? logoBadge(brand.logo, 76) : h("div", { display: "flex" }, brand.orgName),
    brand.logo ? h("div", { display: "flex" }, brand.orgName) : null,
  );
}

function page(brand: Brand, ...content: Array<El | null>): El {
  return h(
    "div",
    { display: "flex", flexDirection: "column", width: WIDTH, height: HEIGHT, backgroundColor: "#f6f8fb", fontFamily: "Inter", color: INK },
    h(
      "div",
      { display: "flex", flexGrow: 1, padding: "90px 100px 60px 100px", borderLeft: `28px solid ${brand.accent}` },
      ...content,
    ),
    footer(brand),
  );
}

function title(text: string, brand: Brand, size = 96): El {
  return h("div", { display: "flex", fontSize: size, fontWeight: 700, color: brand.primary, lineHeight: 1.1, marginBottom: 48 }, text);
}

function paragraphs(text: string, size: number): El {
  const parts = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  return h(
    "div",
    { display: "flex", flexDirection: "column", fontSize: size, lineHeight: 1.35, color: INK },
    ...parts.map((p) => h("div", { display: "flex", marginBottom: Math.round(size * 0.5) }, p)),
  );
}

/** Kleiner lettertype naarmate er meer tekst is, zodat alles op het scherm past. */
export function fitFontSize(chars: number, base: number, min: number): number {
  if (chars <= 180) return base;
  const scaled = Math.round(base * Math.sqrt(180 / chars));
  return Math.max(min, scaled);
}

const info: TemplateDef = {
  id: "info",
  label: "Informatie",
  description: "Titel met tekst, eventueel met een foto ernaast. Bijvoorbeeld: betalen, openingstijden.",
  fields: [
    { name: "title", label: "Titel", kind: "text", required: true },
    { name: "body", label: "Tekst", kind: "textarea", help: "Een witregel begint een nieuwe alinea." },
    { name: "image", label: "Foto (optioneel)", kind: "image" },
  ],
  build(f, images, brand) {
    const body = f.body ?? "";
    const image = images.image;
    const size = fitFontSize(body.length, image ? 50 : 58, 32);
    const text = h("div", { display: "flex", flexDirection: "column", flexBasis: image ? "55%" : "100%", paddingRight: image ? 60 : 0 }, title(f.title ?? "", brand), paragraphs(body, size));
    return page(
      brand,
      text,
      image ? h("div", { display: "flex", flexBasis: "45%" }, img(image, { width: "100%", height: "100%", objectFit: "cover", borderRadius: 32 })) : null,
    );
  },
};

/** Een regel "links | rechts" wordt twee kolommen; zonder "|" is het één kolom. */
export function parseLines(text: string): Array<{ left: string; right: string | null }> {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const i = l.indexOf("|");
      return i === -1 ? { left: l, right: null } : { left: l.slice(0, i).trim(), right: l.slice(i + 1).trim() };
    });
}

const lijst: TemplateDef = {
  id: "lijst",
  label: "Lijst of data",
  description: "Titel met een lijst. Gebruik 'datum | omschrijving' voor twee kolommen. Bijvoorbeeld: diplomazwemmen, vakanties, huisregels.",
  fields: [
    { name: "title", label: "Titel", kind: "text", required: true },
    { name: "lines", label: "Regels", kind: "lines", help: "Eén regel per item. Twee kolommen: links | rechts." },
    { name: "footnote", label: "Voetnoot (optioneel)", kind: "text" },
  ],
  build(f, _images, brand) {
    const rows = parseLines(f.lines ?? "");
    const size = rows.length <= 5 ? 54 : rows.length <= 8 ? 44 : 34;
    const twoCols = rows.some((r) => r.right !== null);
    const list = h(
      "div",
      { display: "flex", flexDirection: "column" },
      ...rows.map((r) =>
        h(
          "div",
          { display: "flex", alignItems: "center", fontSize: size, padding: `${Math.round(size * 0.32)}px 0`, borderBottom: "2px solid #dde3ea" },
          twoCols
            ? h("div", { display: "flex", width: 520, fontWeight: 700, color: brand.primary }, r.left)
            : h("div", { display: "flex", width: 28, height: 28, borderRadius: 14, backgroundColor: brand.accent, marginRight: 36 }),
          h("div", { display: "flex", flex: 1 }, twoCols ? (r.right ?? "") : r.left),
        ),
      ),
    );
    return page(
      brand,
      h(
        "div",
        { display: "flex", flexDirection: "column", width: "100%" },
        title(f.title ?? "", brand),
        list,
        f.footnote ? h("div", { display: "flex", marginTop: 36, fontSize: 36, color: MUTED }, f.footnote) : null,
      ),
    );
  },
};

const foto: TemplateDef = {
  id: "foto",
  label: "Foto",
  description: "Foto over het hele scherm met een bijschrift, met een langzame zoom.",
  kenBurns: true,
  fields: [
    { name: "image", label: "Foto", kind: "image", required: true },
    { name: "caption", label: "Bijschrift", kind: "text" },
  ],
  build(f, images, brand) {
    const image = images.image;
    return h(
      "div",
      { display: "flex", position: "relative", width: WIDTH, height: HEIGHT, backgroundColor: brand.primary, fontFamily: "Inter" },
      image ? img(image, { position: "absolute", top: 0, left: 0, width: WIDTH, height: HEIGHT, objectFit: "cover" }) : null,
      f.caption
        ? h(
            "div",
            {
              display: "flex",
              position: "absolute",
              left: 0,
              bottom: 0,
              width: WIDTH,
              padding: "160px 100px 80px 100px",
              backgroundImage: "linear-gradient(to bottom, rgba(0,0,0,0), rgba(0,0,0,0.7))",
              color: "#ffffff",
              fontSize: 64,
              fontWeight: 700,
            },
            f.caption,
          )
        : null,
    );
  },
};

const mededeling: TemplateDef = {
  id: "mededeling",
  label: "Mededeling",
  description: "Grote tekst in het midden op een gekleurde achtergrond. Voor korte, belangrijke berichten.",
  fields: [
    { name: "headline", label: "Grote tekst", kind: "text", required: true },
    { name: "subline", label: "Kleine tekst", kind: "text" },
  ],
  build(f, _images, brand) {
    return h(
      "div",
      {
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        width: WIDTH,
        height: HEIGHT,
        backgroundColor: brand.primary,
        color: "#ffffff",
        fontFamily: "Inter",
        textAlign: "center",
      },
      h("div", { display: "flex", width: 160, height: 16, borderRadius: 8, backgroundColor: brand.accent, marginBottom: 60 }),
      h("div", { display: "flex", justifyContent: "center", maxWidth: 1600, fontSize: fitFontSize((f.headline ?? "").length * 3, 120, 72), fontWeight: 700, lineHeight: 1.1 }, f.headline ?? ""),
      f.subline ? h("div", { display: "flex", justifyContent: "center", maxWidth: 1500, fontSize: 52, marginTop: 48, opacity: 0.9 }, f.subline) : null,
      brand.logo ? h("div", { display: "flex", marginTop: 90 }, logoBadge(brand.logo, 110)) : null,
    );
  },
};

const video: TemplateDef = {
  id: "video",
  label: "Video",
  description: "Een filmpje over het hele scherm, zonder geluid. De dia duurt zo lang als de video (maximaal 10 minuten).",
  video: true,
  fields: [{ name: "video", label: "Video", kind: "video", required: true, help: "MP4, MOV of WebM. Liggend (16:9) werkt het best." }],
  // Voorbeeldafbeelding als er (nog) geen video is gekozen; anders gebruikt de worker een beeld uit de video.
  build(_f, _images, brand) {
    return h(
      "div",
      { display: "flex", alignItems: "center", justifyContent: "center", width: WIDTH, height: HEIGHT, backgroundColor: brand.primary, color: "#ffffff", fontFamily: "Inter", fontSize: 72, fontWeight: 700 },
      "Kies een video",
    );
  },
};

export const templates: Record<string, TemplateDef> = { info, lijst, foto, mededeling, video };

export function getTemplate(id: string): TemplateDef {
  const t = templates[id];
  if (!t) throw new Error(`Onbekend sjabloon: ${id}`);
  return t;
}
