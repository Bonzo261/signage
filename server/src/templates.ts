/**
 * Dia-sjablonen. Elk sjabloon heeft invulvelden voor de beheerder en een opmaak
 * die satori omzet naar een 1920x1080-afbeelding. De beheerder kiest alleen een
 * sjabloon en vult de velden in; kleuren en logo komen uit de huisstijl.
 */

export const WIDTH = 1920;
export const HEIGHT = 1080;

export type FieldKind = "text" | "textarea" | "lines" | "image" | "video" | "select" | "color";

export type FieldGroup = "inhoud" | "achtergrond" | "opmaak";

export type FieldDef = {
  name: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  help?: string;
  /** Keuzes bij kind "select": [waarde, omschrijving]. De eerste is de standaard. */
  options?: Array<[string, string]>;
  /** Standaardwaarde bij kind "color". */
  default?: string;
  /** In de editor onder welk kopje (standaard "inhoud"). */
  group?: FieldGroup;
  /** Alleen tonen in de editor als een ander veld een van deze waarden heeft. */
  showIf?: { field: string; values: string[] };
  /** Voorbeeldtekst in een leeg tekstveld. */
  placeholder?: string;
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

/** Opgehaald nieuws voor de nieuwsdia (zie news.ts). */
export type NewsData = {
  source: string;
  items: Array<{ title: string; time: string; summary: string }>;
  /** Foto bij het eerste bericht als data-URI, of null. */
  image: string | null;
  imageSha: string | null;
  /** Alleen in het voorbeeld in de editor: waarom het ophalen mislukte. */
  error?: string;
};

export type TemplateDef = {
  id: string;
  label: string;
  description: string;
  fields: FieldDef[];
  /** Langzame zoom over de afbeelding (Ken Burns) in de clip. */
  kenBurns?: boolean;
  /** De clip komt uit een geüploade video in plaats van uit een opgemaakte afbeelding. */
  video?: boolean;
  /** Plek van het kader waarin een video speelt (alleen sjablonen met een optioneel videoveld). */
  videoFrame?: (fields: SlideFields) => FrameBox;
  /** De dia toont een RSS-feed: de server haalt die op en maakt de dia regelmatig opnieuw. */
  feed?: boolean;
  /** Velden waarmee een nieuwe dia van dit sjabloon begint. */
  initial?: SlideFields;
  build: (fields: SlideFields, images: ResolvedImages, brand: Brand, news?: NewsData) => El;
};

// Minimale JSX-vervanger voor satori.
export type El = { type: string; props: Record<string, unknown> & { children?: unknown } };
type Style = Record<string, string | number>;

export function h(type: string, style: Style, ...children: unknown[]): El {
  const flat = children.flat().filter((c) => c !== null && c !== undefined && c !== false && c !== "");
  return { type, props: { style, children: flat.length === 1 ? flat[0] : flat } };
}

function img(src: string, style: Style): El {
  return { type: "img", props: { src, style } };
}

const INK = "#1b2430";
const MUTED = "#5b6675";
const LIGHT_BG = "#f6f8fb";
const FOOTER_H = 120;

// ---------- Opmaakopties die meerdere sjablonen delen ----------

/** Geeft de gekozen waarde van een keuzeveld, of de eerste (standaard) als die ongeldig is. */
export function pick(fields: SlideFields, def: FieldDef): string {
  const v = fields[def.name];
  return def.options?.some(([o]) => o === v) ? v! : def.options![0]![0];
}

const HEX = /^#[0-9a-fA-F]{6}$/;
function colorOf(fields: SlideFields, def: FieldDef): string {
  const v = fields[def.name];
  return v && HEX.test(v) ? v : def.default!;
}

/** Relatieve helderheid (0 = zwart, 1 = wit) van een #rrggbb-kleur. */
export function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

const bgMode: FieldDef = {
  name: "bg",
  label: "Achtergrond",
  kind: "select",
  group: "achtergrond",
  options: [
    ["standaard", "Standaard van dit sjabloon"],
    ["licht", "Licht"],
    ["hoofdkleur", "Hoofdkleur van de huisstijl"],
    ["accent", "Accentkleur van de huisstijl"],
    ["kleur", "Eigen kleur"],
    ["verloop", "Kleurverloop"],
    ["afbeelding", "Foto of afbeelding"],
  ],
};
const bgColor: FieldDef = { name: "bg_color", label: "Kleur", kind: "color", default: "#0b5fa5", group: "achtergrond", showIf: { field: "bg", values: ["kleur", "verloop"] } };
const bgColor2: FieldDef = { name: "bg_color2", label: "Tweede kleur (verloop)", kind: "color", default: "#96d6f2", group: "achtergrond", showIf: { field: "bg", values: ["verloop"] } };
const bgDirection: FieldDef = {
  name: "bg_direction",
  label: "Richting van het verloop",
  kind: "select",
  group: "achtergrond",
  showIf: { field: "bg", values: ["verloop"] },
  options: [
    ["diagonaal", "Diagonaal"],
    ["omlaag", "Van boven naar beneden"],
    ["opzij", "Van links naar rechts"],
  ],
};
const bgImage: FieldDef = { name: "bg_image", label: "Achtergrondfoto", kind: "image", group: "achtergrond", showIf: { field: "bg", values: ["afbeelding"] } };
const bgDim: FieldDef = {
  name: "bg_dim",
  label: "Foto donkerder maken",
  kind: "select",
  group: "achtergrond",
  showIf: { field: "bg", values: ["afbeelding"] },
  help: "Maakt tekst op een drukke foto beter leesbaar.",
  options: [
    ["licht", "Een beetje"],
    ["geen", "Nee"],
    ["sterk", "Flink"],
    ["wit", "Lichter maken (voor donkere tekst)"],
  ],
};
const textColor: FieldDef = {
  name: "text_color",
  label: "Tekstkleur",
  kind: "select",
  group: "opmaak",
  options: [
    ["auto", "Automatisch (past bij de achtergrond)"],
    ["donker", "Donker"],
    ["licht", "Wit"],
  ],
};
const panel: FieldDef = {
  name: "panel",
  label: "Vlak achter de tekst",
  kind: "select",
  group: "opmaak",
  help: "Handig op een foto of kleurverloop als achtergrond.",
  options: [
    ["geen", "Geen"],
    ["wit", "Wit vlak"],
    ["donker", "Donker, doorzichtig vlak"],
  ],
};
const frameCorners: FieldDef = {
  name: "frame_corners",
  label: "Hoeken van kaders",
  kind: "select",
  group: "opmaak",
  options: [
    ["afgerond", "Afgerond"],
    ["recht", "Recht"],
    ["rond", "Sterk afgerond"],
  ],
};
const frameBorder: FieldDef = {
  name: "frame_border",
  label: "Rand om kaders",
  kind: "select",
  group: "opmaak",
  options: [
    ["geen", "Geen rand"],
    ["dun", "Dunne rand"],
    ["dik", "Dikke rand"],
  ],
};
const frameBorderColor: FieldDef = {
  name: "frame_border_color",
  label: "Kleur van de rand",
  kind: "select",
  group: "opmaak",
  showIf: { field: "frame_border", values: ["dun", "dik"] },
  options: [
    ["accent", "Accentkleur"],
    ["hoofdkleur", "Hoofdkleur"],
    ["wit", "Wit"],
    ["kleur", "Eigen kleur"],
  ],
};
const frameColor: FieldDef = { name: "frame_color", label: "Eigen randkleur", kind: "color", default: "#ffffff", group: "opmaak", showIf: { field: "frame_border_color", values: ["kleur"] } };
const frameShadow: FieldDef = {
  name: "frame_shadow",
  label: "Schaduw onder kaders",
  kind: "select",
  group: "opmaak",
  options: [
    ["ja", "Ja"],
    ["nee", "Nee"],
  ],
};
const sideBar: FieldDef = {
  name: "side_bar",
  label: "Gekleurde streep links",
  kind: "select",
  group: "opmaak",
  options: [
    ["ja", "Ja"],
    ["nee", "Nee"],
  ],
};
const footerBar: FieldDef = {
  name: "footer",
  label: "Balk onderin met logo",
  kind: "select",
  group: "opmaak",
  options: [
    ["ja", "Ja"],
    ["nee", "Nee"],
  ],
};

/** Achtergrond, tekstkleur en kaderopties; voor sjablonen met tekst. */
const styleFields: FieldDef[] = [bgMode, bgColor, bgColor2, bgDirection, bgImage, bgDim, textColor, panel, frameCorners, frameBorder, frameBorderColor, frameColor, frameShadow];
/** Plus streep links en balk onderin, voor sjablonen met de standaard paginaopmaak. */
const pageStyleFields: FieldDef[] = [...styleFields, sideBar, footerBar];

/** Alle opmaakvelden; die stel je bij Huisstijl in als standaard voor alle dia's. */
export const STYLE_FIELDS: readonly FieldDef[] = pageStyleFields;
const STYLE_NAMES = new Set(STYLE_FIELDS.map((f) => f.name));
export const isStyleField = (f: FieldDef) => STYLE_NAMES.has(f.name);

/** Heeft een dia met deze (al opgeloste) velden de balk onderin? Daar kan de klok van de speler in. */
export function hasFooter(def: TemplateDef, fields: SlideFields): boolean {
  return def.fields.includes(footerBar) && pick(fields, footerBar) === "ja";
}

/**
 * De velden waarmee een dia wordt gemaakt: wat de dia zelf invult, en voor opmaakvelden die de
 * dia niet zelf kiest de standaard uit de huisstijl. Een afhankelijk veld (bijv. de kleur bij
 * "eigen kleur") komt van dezelfde plek als de keuze waar het bij hoort, zodat een oude kleur
 * in de dia niet de kleur uit de huisstijl overschrijft.
 */
export function resolveFields(def: TemplateDef, orgStyle: SlideFields, slide: SlideFields): SlideFields {
  const out: SlideFields = { ...slide };
  const byName = new Map(def.fields.map((f) => [f.name, f]));
  const fromSlide = (f: FieldDef): boolean => {
    if (f.showIf && STYLE_NAMES.has(f.showIf.field) && byName.has(f.showIf.field)) return fromSlide(byName.get(f.showIf.field)!);
    return slide[f.name] !== undefined && slide[f.name] !== "";
  };
  for (const f of def.fields) {
    if (!STYLE_NAMES.has(f.name) || fromSlide(f)) continue;
    if (orgStyle[f.name] !== undefined) out[f.name] = orgStyle[f.name]!;
    else delete out[f.name];
  }
  return out;
}

type Theme = {
  /** Lagen voor de achtergrond (absoluut gepositioneerd over het hele scherm). */
  background: El[];
  ink: string;
  muted: string;
  heading: string;
  line: string;
  /** Stijl voor het vlak achter de tekst, of null. */
  panel: Style | null;
  sideBar: boolean;
  footer: boolean;
  frame: { radius: number; border: number; borderColor: string; shadow: boolean };
};

function theme(f: SlideFields, images: ResolvedImages, brand: Brand, defaultBg: string): Theme {
  const mode = pick(f, bgMode);
  const c1 = colorOf(f, bgColor);
  const c2 = colorOf(f, bgColor2);
  const full: Style = { position: "absolute", top: 0, left: 0, width: WIDTH, height: HEIGHT };
  const background: El[] = [];
  // Ongeveer de kleur die achter de tekst ligt, om automatisch licht of donker te kiezen.
  let base = defaultBg;
  if (mode === "afbeelding" && images.bg_image) {
    const dim = pick(f, bgDim);
    background.push(img(images.bg_image, { ...full, objectFit: "cover" }));
    const overlay = { geen: null, licht: "rgba(0,0,0,0.35)", sterk: "rgba(0,0,0,0.6)", wit: "rgba(255,255,255,0.7)" }[dim];
    if (overlay) background.push(h("div", { ...full, display: "flex", backgroundColor: overlay }));
    base = dim === "wit" ? "#ffffff" : dim === "geen" ? "#808080" : "#202020";
  } else if (mode === "verloop") {
    const dir = { diagonaal: "135deg", omlaag: "180deg", opzij: "90deg" }[pick(f, bgDirection)];
    background.push(h("div", { ...full, display: "flex", backgroundImage: `linear-gradient(${dir}, ${c1}, ${c2})` }));
    base = luminance(c1) < luminance(c2) ? c1 : c2;
  } else {
    base = { standaard: defaultBg, licht: LIGHT_BG, hoofdkleur: brand.primary, accent: brand.accent, kleur: c1, afbeelding: defaultBg, verloop: c1 }[mode]!;
    background.push(h("div", { ...full, display: "flex", backgroundColor: base }));
  }

  const panelMode = pick(f, panel);
  const panelStyle: Style | null =
    panelMode === "wit"
      ? { backgroundColor: "rgba(255,255,255,0.94)", padding: "56px 64px" }
      : panelMode === "donker"
        ? { backgroundColor: "rgba(10,20,35,0.6)", padding: "56px 64px" }
        : null;
  const behindText = panelMode === "wit" ? "#ffffff" : panelMode === "donker" ? "#1a2230" : base;
  const tc = pick(f, textColor);
  const light = tc === "licht" || (tc === "auto" && luminance(behindText) < 0.3);

  const radius = { afgerond: 32, recht: 0, rond: 64 }[pick(f, frameCorners)]!;
  const border = { geen: 0, dun: 6, dik: 16 }[pick(f, frameBorder)]!;
  const borderColor = { accent: brand.accent, hoofdkleur: brand.primary, wit: "#ffffff", kleur: colorOf(f, frameColor) }[pick(f, frameBorderColor)]!;
  return {
    background,
    ink: light ? "#ffffff" : INK,
    muted: light ? "rgba(255,255,255,0.8)" : MUTED,
    heading: light ? "#ffffff" : brand.primary,
    line: light ? "rgba(255,255,255,0.35)" : "#dde3ea",
    panel: panelStyle ? { ...panelStyle, borderRadius: radius } : null,
    sideBar: pick(f, sideBar) === "ja",
    footer: pick(f, footerBar) === "ja",
    frame: { radius, border, borderColor, shadow: pick(f, frameShadow) === "ja" },
  };
}

/** Een kader om een foto (of een plek voor een video): rand, hoeken en schaduw volgens het thema. */
function framed(t: Theme, src: string | null, style: Style, fill = "#000000"): El {
  const { radius, border, borderColor, shadow } = t.frame;
  const inner = Math.max(0, radius - border);
  return h(
    "div",
    {
      display: "flex",
      padding: border,
      borderRadius: radius,
      backgroundColor: border ? borderColor : "transparent",
      ...(shadow ? { boxShadow: "0 18px 50px rgba(0,0,0,0.35)" } : {}),
      ...style,
    },
    src
      ? img(src, { width: "100%", height: "100%", objectFit: "cover", borderRadius: inner })
      : h("div", { display: "flex", width: "100%", height: "100%", borderRadius: inner, backgroundColor: fill }),
  );
}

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
      height: FOOTER_H,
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

/** Scherm met achtergrondlagen; de inhoud komt er bovenop. */
function screen(t: Theme, ...content: Array<El | null>): El {
  return h("div", { display: "flex", position: "relative", width: WIDTH, height: HEIGHT, fontFamily: "Inter", color: t.ink }, ...t.background, ...content);
}

function page(t: Theme, brand: Brand, ...content: Array<El | null>): El {
  return screen(
    t,
    h(
      "div",
      { display: "flex", flexDirection: "column", position: "absolute", top: 0, left: 0, width: WIDTH, height: HEIGHT },
      h(
        "div",
        { display: "flex", flexGrow: 1, padding: "90px 100px 60px 100px", ...(t.sideBar ? { borderLeft: `28px solid ${brand.accent}` } : {}) },
        ...content,
      ),
      t.footer ? footer(brand) : null,
    ),
  );
}

/** Zet de tekst in een vlak als dat gekozen is. */
function textBlock(t: Theme, style: Style, ...children: Array<El | null>): El {
  return h("div", { display: "flex", flexDirection: "column", ...style, ...(t.panel ?? {}) }, ...children);
}

function title(text: string, t: Theme, size = 96): El {
  return h("div", { display: "flex", fontSize: size, fontWeight: 700, color: t.heading, lineHeight: 1.1, marginBottom: 48 }, text);
}

function paragraphs(text: string, size: number, t: Theme): El {
  const parts = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  return h(
    "div",
    { display: "flex", flexDirection: "column", fontSize: size, lineHeight: 1.35, color: t.ink },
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
    ...pageStyleFields,
  ],
  build(f, images, brand) {
    const t = theme(f, images, brand, LIGHT_BG);
    const body = f.body ?? "";
    const image = images.image;
    const size = fitFontSize(body.length, image ? 50 : 58, 32);
    const text = textBlock(t, { flexBasis: image ? "55%" : "100%", marginRight: image ? 60 : 0, alignSelf: "flex-start" }, title(f.title ?? "", t), paragraphs(body, size, t));
    return page(t, brand, text, image ? framed(t, image, { flexBasis: "45%" }) : null);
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
    ...pageStyleFields,
  ],
  build(f, images, brand) {
    const t = theme(f, images, brand, LIGHT_BG);
    const rows = parseLines(f.lines ?? "");
    const size = rows.length <= 5 ? 54 : rows.length <= 8 ? 44 : 34;
    const twoCols = rows.some((r) => r.right !== null);
    const list = h(
      "div",
      { display: "flex", flexDirection: "column" },
      ...rows.map((r) =>
        h(
          "div",
          { display: "flex", alignItems: "center", fontSize: size, padding: `${Math.round(size * 0.32)}px 0`, borderBottom: `2px solid ${t.line}` },
          twoCols
            ? h("div", { display: "flex", width: 520, fontWeight: 700, color: t.heading }, r.left)
            : h("div", { display: "flex", width: 28, height: 28, borderRadius: 14, backgroundColor: brand.accent, marginRight: 36 }),
          h("div", { display: "flex", flex: 1 }, twoCols ? (r.right ?? "") : r.left),
        ),
      ),
    );
    return page(
      t,
      brand,
      textBlock(
        t,
        { width: "100%", alignSelf: "flex-start" },
        title(f.title ?? "", t),
        list,
        f.footnote ? h("div", { display: "flex", marginTop: 36, fontSize: 36, color: t.muted }, f.footnote) : null,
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
    {
      name: "caption_pos",
      label: "Plaats van het bijschrift",
      kind: "select",
      group: "opmaak",
      options: [
        ["onder", "Onderaan"],
        ["boven", "Bovenaan"],
        ["midden", "In het midden, groot"],
      ],
    },
  ],
  build(f, images, brand) {
    const image = images.image;
    const pos = pick(f, foto.fields[2]!);
    const shade = pos === "boven" ? "to top" : pos === "onder" ? "to bottom" : null;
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
              width: WIDTH,
              color: "#ffffff",
              fontWeight: 700,
              ...(shade
                ? {
                    [pos === "boven" ? "top" : "bottom"]: 0,
                    padding: pos === "boven" ? "80px 100px 160px 100px" : "160px 100px 80px 100px",
                    backgroundImage: `linear-gradient(${shade}, rgba(0,0,0,0), rgba(0,0,0,0.7))`,
                    fontSize: 64,
                  }
                : { top: 0, height: HEIGHT, alignItems: "center", justifyContent: "center", textAlign: "center", padding: "0 160px", backgroundColor: "rgba(0,0,0,0.35)", fontSize: 110 }),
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
    {
      name: "show_logo",
      label: "Logo tonen",
      kind: "select",
      group: "opmaak",
      options: [
        ["ja", "Ja"],
        ["nee", "Nee"],
      ],
    },
    ...styleFields,
  ],
  build(f, images, brand) {
    const t = theme(f, images, brand, brand.primary);
    const showLogo = pick(f, mededeling.fields[2]!) === "ja";
    return screen(
      t,
      h(
        "div",
        { display: "flex", alignItems: "center", justifyContent: "center", position: "absolute", top: 0, left: 0, width: WIDTH, height: HEIGHT },
        textBlock(
          t,
          { alignItems: "center", textAlign: "center", maxWidth: 1700 },
          h("div", { display: "flex", width: 160, height: 16, borderRadius: 8, backgroundColor: brand.accent, marginBottom: 60 }),
          h("div", { display: "flex", justifyContent: "center", maxWidth: 1600, fontSize: fitFontSize((f.headline ?? "").length * 3, 120, 72), fontWeight: 700, lineHeight: 1.1, color: t.ink }, f.headline ?? ""),
          f.subline ? h("div", { display: "flex", justifyContent: "center", maxWidth: 1500, fontSize: 52, marginTop: 48, opacity: 0.9, color: t.ink }, f.subline) : null,
          brand.logo && showLogo ? h("div", { display: "flex", marginTop: 90 }, logoBadge(brand.logo, 110)) : null,
        ),
      ),
    );
  },
};

export const VIDEO_FIT_OPTIONS: Array<[string, string]> = [
  ["vullen", "Vullen: hele scherm, randen vallen weg"],
  ["vervaagd", "Passend, met vage kopie van de video erachter"],
  ["kleur", "Passend, met de hoofdkleur eromheen"],
  ["zwart", "Passend, met zwarte balken"],
];

const video: TemplateDef = {
  id: "video",
  label: "Video",
  description: "Een filmpje over het hele scherm, zonder geluid. De dia duurt zo lang als de video (maximaal 10 minuten).",
  video: true,
  fields: [
    { name: "video", label: "Video", kind: "video", required: true, help: "MP4, MOV of WebM. Liggend (16:9) werkt het best." },
    {
      name: "fit",
      label: "Als de video niet precies 16:9 is",
      kind: "select",
      options: VIDEO_FIT_OPTIONS,
      help: "Bij een staande video (telefoon) werkt 'vage kopie' meestal het mooist.",
    },
  ],
  // Voorbeeldafbeelding als er (nog) geen video is gekozen; anders gebruikt de worker een beeld uit de video.
  build(_f, _images, brand) {
    return h(
      "div",
      { display: "flex", alignItems: "center", justifyContent: "center", width: WIDTH, height: HEIGHT, backgroundColor: brand.primary, color: "#ffffff", fontFamily: "Inter", fontSize: 72, fontWeight: 700 },
      "Kies een video",
    );
  },
};

/** Een rechthoek op het scherm in pixels. */
export type FrameBox = { x: number; y: number; w: number; h: number; radius: number };

const kaderLayout: FieldDef = {
  name: "layout",
  label: "Indeling",
  kind: "select",
  options: [
    ["rechts", "Tekst links, kader rechts"],
    ["links", "Kader links, tekst rechts"],
    ["boven", "Titel boven, groot kader eronder"],
    ["alleen", "Alleen het kader, zo groot mogelijk"],
  ],
};
const kaderSize: FieldDef = {
  name: "frame_shape",
  label: "Vorm van het kader",
  kind: "select",
  options: [
    ["breed", "Breed (16:9)"],
    ["vierkant", "Vierkant"],
    ["staand", "Staand (9:16, voor telefoonvideo's)"],
  ],
};
const kaderFit: FieldDef = {
  name: "fit",
  label: "Foto of video in het kader",
  kind: "select",
  options: [
    ["vullen", "Kader helemaal vullen (randen vallen weg)"],
    ["passend", "Helemaal tonen, met de hoofdkleur eromheen"],
  ],
};

const even = (n: number) => Math.round(n / 2) * 2;

/**
 * Waar het kader van het sjabloon "kader" staat. De worker gebruikt dit om de video precies
 * binnen de rand te laten spelen; daarom ook hier de rand al van de maten af.
 */
function kaderBox(f: SlideFields, t: Theme): { outer: FrameBox; inner: FrameBox; text: Style | null } {
  const layout = pick(f, kaderLayout);
  const shape = pick(f, kaderSize);
  const top = 90;
  const bottom = HEIGHT - (t.footer ? FOOTER_H + 60 : 90);
  const left = t.sideBar ? 128 : 100;
  const right = WIDTH - 100;
  let area = { x: left, y: top, w: right - left, h: bottom - top };
  let text: Style | null = null;
  if (layout === "rechts" || layout === "links") {
    const textW = shape === "breed" ? 680 : 860;
    const gap = 70;
    area = { x: layout === "rechts" ? left + textW + gap : left, y: top, w: right - left - textW - gap, h: bottom - top };
    text = { position: "absolute", top, left: layout === "rechts" ? left : right - textW, width: textW, height: bottom - top, justifyContent: "center" };
  } else if (layout === "boven") {
    const titleH = 170;
    area = { x: left, y: top + titleH, w: right - left, h: bottom - top - titleH };
    text = { position: "absolute", top, left, width: right - left, height: titleH, justifyContent: "flex-start" };
  }
  const ratio = { breed: 16 / 9, vierkant: 1, staand: 9 / 16 }[shape]!;
  let w = area.w;
  let hgt = w / ratio;
  if (hgt > area.h) {
    hgt = area.h;
    w = hgt * ratio;
  }
  const outer = { x: even(area.x + (area.w - w) / 2), y: even(area.y + (area.h - hgt) / 2), w: even(w), h: even(hgt), radius: t.frame.radius };
  const b = t.frame.border;
  const inner = { x: outer.x + b, y: outer.y + b, w: outer.w - 2 * b, h: outer.h - 2 * b, radius: Math.max(0, t.frame.radius - b) };
  return { outer, inner, text };
}

const kader: TemplateDef = {
  id: "kader",
  label: "Kader met foto of video",
  description: "Tekst met een kader waarin een foto staat of een video speelt, zonder zwarte balken. Vrij in te delen.",
  fields: [
    { name: "title", label: "Titel", kind: "text" },
    { name: "body", label: "Tekst", kind: "textarea", help: "Een witregel begint een nieuwe alinea. Bij 'titel boven' wordt alleen de titel getoond." },
    { name: "video", label: "Video in het kader", kind: "video", help: "Speelt zonder geluid. De dia duurt dan zo lang als de video, tenzij je hieronder een duur invult." },
    { name: "image", label: "Of een foto in het kader", kind: "image", help: "Wordt gebruikt als er geen video gekozen is." },
    kaderLayout,
    kaderSize,
    kaderFit,
    ...pageStyleFields,
  ],
  videoFrame(f) {
    return kaderBox(f, theme(f, {}, { orgName: "", primary: "#000000", accent: "#000000", logo: null }, LIGHT_BG)).inner;
  },
  build(f, images, brand) {
    const t = theme(f, images, brand, LIGHT_BG);
    const { outer, text } = kaderBox(f, t);
    const layout = pick(f, kaderLayout);
    // De worker geeft bij een video een beeld uit die video mee als "video".
    const src = images.video ?? images.image ?? null;
    const contain = pick(f, kaderFit) === "passend";
    const frame = framed(t, contain ? null : src, { position: "absolute", left: outer.x, top: outer.y, width: outer.w, height: outer.h }, brand.primary);
    if (contain && src) {
      // Hele foto tonen in het kader, met de hoofdkleur eromheen.
      const inner = Math.max(0, t.frame.radius - t.frame.border);
      (frame.props as { children: unknown }).children = h(
        "div",
        { display: "flex", width: "100%", height: "100%", borderRadius: inner, backgroundColor: brand.primary, overflow: "hidden" },
        img(src, { width: "100%", height: "100%", objectFit: "contain" }),
      );
    }
    const body = f.body ?? "";
    const textEl =
      text && (f.title || (layout !== "boven" && body))
        ? h(
            "div",
            { display: "flex", flexDirection: "column", ...text },
            textBlock(
            t,
            {},
            f.title ? title(f.title, t, layout === "boven" ? 88 : 80) : null,
            layout !== "boven" && body ? paragraphs(body, fitFontSize(body.length, 46, 30), t) : null,
            ),
          )
        : null;
    return screen(
      t,
      t.sideBar ? h("div", { display: "flex", position: "absolute", top: 0, left: 0, width: 28, height: t.footer ? HEIGHT - FOOTER_H : HEIGHT, backgroundColor: brand.accent }) : null,
      textEl,
      frame,
      t.footer ? h("div", { display: "flex", position: "absolute", left: 0, bottom: 0, width: WIDTH, flexDirection: "column" }, footer(brand)) : null,
    );
  },
};

// ---------- Nieuws uit een RSS-feed ----------

const newsLayout: FieldDef = {
  name: "layout",
  label: "Indeling",
  kind: "select",
  options: [
    ["lijst", "Koppen onder elkaar"],
    ["uitgelicht", "Eerste bericht groot met foto, de rest ernaast"],
  ],
};
const newsCount: FieldDef = {
  name: "count",
  label: "Aantal berichten",
  kind: "select",
  options: [
    ["5", "5"],
    ["3", "3"],
    ["4", "4"],
    ["6", "6"],
    ["7", "7"],
  ],
};
const newsTime: FieldDef = {
  name: "show_time",
  label: "Tijd bij elk bericht",
  kind: "select",
  options: [
    ["ja", "Ja"],
    ["nee", "Nee"],
  ],
};
const newsRefresh: FieldDef = {
  name: "refresh",
  label: "Verversen",
  kind: "select",
  help: "Hoe vaak de server de feed opnieuw ophaalt. De tv krijgt de nieuwe versie alleen als er echt nieuws is.",
  options: [
    ["15", "Elk kwartier"],
    ["30", "Elk half uur"],
    ["60", "Elk uur"],
    ["180", "Elke drie uur"],
  ],
};

/**
 * Grootste lettergrootte (stappen van 2 px) waarbij alle koppen in de hoogte passen. Schat per
 * kop het aantal regels uit het aantal tekens (Inter is gemiddeld ~0,48 em breed).
 */
export function fitNewsSize(titles: string[], width: (size: number) => number, height: number, max: number, min: number): number {
  for (let size = max; size > min; size -= 2) {
    const perLine = Math.max(1, Math.floor(width(size) / (size * 0.48)));
    const total = titles.reduce((sum, t) => sum + Math.ceil(t.length / perLine) * size * 1.25 + Math.round(size * 0.42) * 2 + 2, 0);
    if (total <= height) return size;
  }
  return min;
}

const nieuws: TemplateDef = {
  id: "nieuws",
  label: "Nieuws (RSS-feed)",
  description: "De laatste berichten uit een RSS-feed, bijvoorbeeld van een nieuwssite of je eigen website. Ververst vanzelf.",
  feed: true,
  initial: { title: "Laatste nieuws", feed_url: "https://www.nu.nl/rss/Algemeen" },
  fields: [
    {
      name: "feed_url",
      label: "Adres van de RSS-feed",
      kind: "text",
      required: true,
      placeholder: "https://www.nu.nl/rss/Algemeen",
      help: "Bijvoorbeeld https://www.nu.nl/rss/Algemeen of https://feeds.nos.nl/nosnieuwsalgemeen. Werkt met elke RSS- of Atom-feed.",
    },
    { name: "title", label: "Titel", kind: "text", placeholder: "Laatste nieuws" },
    { name: "source", label: "Bron (optioneel)", kind: "text", help: "Staat klein naast de titel. Leeg = de naam uit de feed." },
    newsCount,
    newsLayout,
    newsTime,
    newsRefresh,
    ...pageStyleFields,
  ],
  build(f, images, brand, news) {
    const t = theme(f, images, brand, LIGHT_BG);
    const layout = pick(f, newsLayout);
    const header = h(
      "div",
      { display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 40 },
      h("div", { display: "flex", fontSize: 84, fontWeight: 700, color: t.heading, lineHeight: 1.1 }, f.title || "Laatste nieuws"),
      news?.source ? h("div", { display: "flex", fontSize: 34, color: t.muted, marginLeft: 40 }, news.source) : null,
    );
    if (!news || news.error || !news.items.length) {
      return page(
        t,
        brand,
        textBlock(t, { width: "100%", alignSelf: "flex-start" }, header, h("div", { display: "flex", fontSize: 46, color: t.muted }, news?.error ?? "Het nieuws wordt opgehaald…")),
      );
    }
    const row = (item: NewsData["items"][number], size: number, last: boolean) =>
      h(
        "div",
        { display: "flex", alignItems: "flex-start", padding: `${Math.round(size * 0.42)}px 0`, borderBottom: last ? "none" : `2px solid ${t.line}` },
        item.time
          ? h("div", { display: "flex", width: Math.round(size * 3.6), flexShrink: 0, fontSize: Math.round(size * 0.8), fontWeight: 700, color: t.heading, paddingTop: Math.round(size * 0.12) }, item.time)
          : h("div", { display: "flex", width: Math.round(size * 0.5), height: Math.round(size * 0.5), flexShrink: 0, borderRadius: size, backgroundColor: brand.accent, marginRight: Math.round(size * 0.7), marginTop: Math.round(size * 0.35) }),
        h("div", { display: "flex", flex: 1, fontSize: size, lineHeight: 1.25, color: t.ink }, item.title),
      );

    // Ruimte onder de titel, en breedte van de tekst naast de tijd.
    const pageW = WIDTH - 200 - (t.sideBar ? 28 : 0) - (t.panel ? 128 : 0);
    const listH = HEIGHT - 150 - (t.footer ? FOOTER_H : 0) - 132 - (t.panel ? 112 : 0);
    const timeW = (size: number) => (news.items.some((i) => i.time) ? Math.round(size * 3.6) : Math.round(size * 1.2));

    if (layout === "uitgelicht") {
      const [top, ...rest] = news.items;
      const colW = (pageW - 60) * 0.44;
      const size = fitNewsSize(rest.map((i) => i.title), (s) => colW - timeW(s), listH, 40, 24);
      const lead = h(
        "div",
        { display: "flex", flexDirection: "column", flexBasis: "56%", marginRight: 60 },
        news.image ? framed(t, news.image, { width: "100%", height: 320, marginBottom: 28, flexShrink: 0 }) : null,
        h("div", { display: "flex", fontSize: news.image ? 46 : 64, fontWeight: 700, lineHeight: 1.15, color: t.ink }, top!.title),
        top!.time || top!.summary
          ? h(
              "div",
              { display: "flex", alignItems: "flex-start", fontSize: 30, lineHeight: 1.35, color: t.muted, marginTop: 18 },
              top!.time ? h("div", { display: "flex", flexShrink: 0, fontWeight: 700, color: t.heading, marginRight: 18 }, top!.time) : null,
              top!.summary ? h("div", { display: "flex", flex: 1 }, top!.summary) : null,
            )
          : null,
      );
      const list = h("div", { display: "flex", flexDirection: "column", flexBasis: "44%" }, ...rest.map((it, i) => row(it, size, i === rest.length - 1)));
      return page(t, brand, textBlock(t, { width: "100%", alignSelf: "flex-start" }, header, h("div", { display: "flex" }, lead, list)));
    }

    const n = news.items.length;
    const size = fitNewsSize(news.items.map((i) => i.title), (s) => pageW - timeW(s), listH, 56, 28);
    return page(
      t,
      brand,
      textBlock(t, { width: "100%", alignSelf: "flex-start" }, header, h("div", { display: "flex", flexDirection: "column" }, ...news.items.map((it, i) => row(it, size, i === n - 1)))),
    );
  },
};

export const templates: Record<string, TemplateDef> = { info, lijst, foto, mededeling, kader, nieuws, video };

export function getTemplate(id: string): TemplateDef {
  const t = templates[id];
  if (!t) throw new Error(`Onbekend sjabloon: ${id}`);
  return t;
}
