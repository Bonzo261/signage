/**
 * Dia-sjablonen. Elk sjabloon heeft invulvelden voor de beheerder en een opmaak
 * die satori omzet naar een 1920x1080-afbeelding. De beheerder kiest alleen een
 * sjabloon en vult de velden in; kleuren en logo komen uit de huisstijl.
 */

import QRCode from "qrcode";
import { canvaLink } from "./canva.js";
import { daysUntil, isDay } from "./countdown.js";
import { IMAGE_SLOTS, cleanFreeFields, freeCanvas, initialLayout, itemsFor, shapeBehind, type FreeItem } from "./free.js";
import { formatPrice } from "./menu.js";

export const WIDTH = 1920;
export const HEIGHT = 1080;

/**
 * Klein scherm (zoals een Lenovo Smart Clock, 4 inch): de dia wordt op een kleiner vlak opgemaakt, zodat
 * de letters in verhouding groter zijn, en de clip is SMALL_OUT groot. De eerste breedte is de gewone; past
 * de inhoud daar niet op, dan neemt fitSmall (render.ts) een volgende. 1920 is even dicht als op een tv.
 */
export const SMALL_WIDTHS = [1280, 1408, 1536, 1728, 1920] as const;
export const SMALL_OUT = { w: 800, h: 450 } as const;

/**
 * "categories": vinkjes voor de categorieën van de menukaart (komma-gescheiden id's).
 * "layout": de indeling van een vrije dia (JSON, zie free.ts).
 */
export type FieldKind = "text" | "textarea" | "lines" | "image" | "video" | "pdf" | "date" | "select" | "color" | "categories" | "layout";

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
  /** Lettertype (familienaam) voor koppen en voor gewone tekst; standaard Inter. */
  fonts?: { heading: string; body: string };
  /** Staand scherm: de dia is 1080x1920 in plaats van 1920x1080. */
  portrait?: boolean;
  /** Klein scherm: breedte van het vlak waarop de dia wordt opgemaakt (een van SMALL_WIDTHS). */
  small?: number;
};

/** Vorm van het scherm waarvoor een dia wordt opgemaakt. */
export type Format = Pick<Brand, "portrait" | "small">;

/** Afmetingen van een dia: liggend 1920x1080, staand 1080x1920, klein scherm een van SMALL_WIDTHS breed (16:9). */
export function canvas(brand: Format): { w: number; h: number } {
  if (brand.small) return { w: brand.small, h: (brand.small * 9) / 16 };
  return brand.portrait ? { w: HEIGHT, h: WIDTH } : { w: WIDTH, h: HEIGHT };
}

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

/** Opgehaald weer voor de weerdia (zie weather.ts). `kind` is een van de soorten in WEATHER_ICONS. */
export type WeatherData = {
  place: string;
  now: { temp: number; kind: string; night: boolean; label: string; wind: number; rain: number };
  hours: Array<{ label: string; temp: number; kind: string; night: boolean; rain: number }>;
  days: Array<{ label: string; max: number; min: number; kind: string; night: boolean; rain: number }>;
  /** Alleen in het voorbeeld in de editor: waarom het ophalen mislukte. */
  error?: string;
};

/** Opgehaalde agenda voor de agendadia (zie agenda.ts): afspraken per dag. */
export type AgendaData = {
  days: Array<{ label: string; items: Array<{ time: string; title: string; location: string }> }>;
  /** Afspraken die niet meer op de dia passen (meer dan het gekozen aantal). */
  more: number;
  /** Alleen in het voorbeeld in de editor: waarom het ophalen mislukte. */
  error?: string;
};

/** De menukaart van de organisatie (zie menu.ts), alleen de categorieën die de dia toont. */
export type MenuData = {
  categories: Array<{
    name: string;
    note: string;
    /** Koppen boven de prijzen, bijvoorbeeld ["Klein", "Groot"]. */
    priceLabels: string[];
    items: Array<{ name: string; description: string; prices: number[]; badge: string; soldOut: boolean }>;
  }>;
};

/** De nieuwste berichten van het gekoppelde Instagram-account (zie instagram.ts). */
export type InstagramData = {
  username: string;
  posts: Array<{ id: string; caption: string; date: string; video: boolean; image: string }>;
  /** Berichten na elkaar: welk bericht er nu op de dia staat (standaard het eerste). */
  show?: number;
  /** Alleen in het voorbeeld in de editor: waarom het ophalen mislukte. */
  error?: string;
};

/** Momentopname van een webpagina (zie webpage.ts), op schermformaat. */
export type WebData = { png: Buffer; sha: string };

/** Gegevens die een dia niet zelf bevat: nieuws, weer, agenda, een momentopname van een webpagina, de menukaart, of de dag waarvoor de dia is ('YYYY-MM-DD', bij `daily`). `clock` is de plek van de klok op een dia met `clockSpot`. */
export type LiveData = { news?: NewsData; weather?: WeatherData; agenda?: AgendaData; web?: WebData; webError?: string; menu?: MenuData; instagram?: InstagramData; today?: string; clock?: string | null };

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
  videoFrame?: (fields: SlideFields, format?: Format) => FrameBox;
  /**
   * De dia toont gegevens van buiten (een RSS-feed of het weer): de server haalt die op en maakt
   * de dia regelmatig opnieuw. "menu": de menukaart van de organisatie; die dia wordt opnieuw
   * gemaakt zodra de menukaart verandert. "instagram": het gekoppelde account van de organisatie.
   */
  feed?: "news" | "weather" | "agenda" | "web" | "menu" | "instagram";
  /**
   * Als de velden bepalen wat er wordt opgehaald (scherm in vakken): welke feed, en met welke velden.
   * null = deze dia haalt niets op.
   */
  feedFor?: (fields: SlideFields) => { feed: "news" | "weather" | "agenda"; fields: SlideFields } | null;
  /** Lichtkrant: een balk waar de tekst doorheen schuift, over de opgemaakte dia heen (zie composeClip). */
  ticker?: (fields: SlideFields, brand: Brand, clock?: string | null) => TickerDef | null;
  /** De opmaak houdt ruimte vrij voor de klok: opnieuw maken als de klok van de presentatie verandert. */
  clockSpot?: boolean;
  /** De dia is elke dag anders (aftellen): de worker maakt de clips voor vandaag en de komende dagen (slides.day_clips). */
  daily?: boolean;
  /** De pagina's van een pdf na elkaar in één clip; `build` krijgt een pagina als afbeelding "pdf". */
  pdf?: boolean;
  /** Velden waarmee een nieuwe dia van dit sjabloon begint. */
  initial?: SlideFields;
  /** Zelfde, voor een sjabloon waarvan het begin afhangt van de stand van het scherm. */
  initialFor?: (portrait: boolean) => SlideFields;
  /** Of een video in het kader het kader vult of helemaal getoond wordt; anders bepaalt het veld "fit" dat. */
  videoFit?: (fields: SlideFields) => "vullen" | "passend";
  /** Maakt velden uit een formulier of importbestand netjes voordat ze worden opgeslagen. */
  clean?: (fields: SlideFields) => SlideFields;
  build: (fields: SlideFields, images: ResolvedImages, brand: Brand, data?: LiveData) => El;
};

// Minimale JSX-vervanger voor satori.
export type El = { type: string; key?: string; props: Record<string, unknown> & { children?: unknown } };
type Style = Record<string, string | number>;

export function h(type: string, style: Style, ...children: unknown[]): El {
  const flat = children.flat().filter((c) => c !== null && c !== undefined && c !== false && c !== "");
  return { type, props: { style, children: flat.length === 1 ? flat[0] : flat } };
}

/** Geeft een onderdeel een naam, zodat "Zelf indelen" (free-convert.ts) terug kan vinden waar het staat. */
function named(key: string, el: El): El {
  return { ...el, key };
}

/** Naam van de regel die zegt dat niet alles op de dia past; op een klein scherm probeert fitSmall dan kleinere letters. */
export const TOO_MUCH = "te-veel";

function img(src: string, style: Style): El {
  return { type: "img", props: { src, style } };
}

const INK = "#1b2430";
const MUTED = "#5b6675";
const LIGHT_BG = "#f6f8fb";
const FOOTER_H = 120;
/** Hoogte van de balk onderin. Op een klein scherm altijd hetzelfde deel van het beeld, want de speler zet er de klok in. */
const footerH = (f: Format) => (f.small ? (FOOTER_H * f.small) / SMALL_WIDTHS[0] : FOOTER_H);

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
  /** Breedte en hoogte van de dia, en of hij staand is. */
  w: number;
  h: number;
  portrait: boolean;
  /** Klein scherm: zie Brand. */
  small?: number;
  /** Hoogte van de balk onderin (ook als de dia die niet heeft). */
  footerH: number;
  /** Marge links en rechts van de inhoud. */
  padX: number;
  /** Lettertypen voor tekst en koppen. */
  font: string;
  headFont: string;
};

function theme(f: SlideFields, images: ResolvedImages, brand: Brand, defaultBg: string): Theme {
  const mode = pick(f, bgMode);
  const c1 = colorOf(f, bgColor);
  const c2 = colorOf(f, bgColor2);
  const { w, h: hgt } = canvas(brand);
  const full: Style = { position: "absolute", top: 0, left: 0, width: w, height: hgt };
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
    w,
    h: hgt,
    portrait: !!brand.portrait,
    small: brand.small,
    footerH: footerH(brand),
    padX: brand.portrait || brand.small ? 64 : 100,
    font: brand.fonts?.body ?? "Inter",
    headFont: brand.fonts?.heading ?? brand.fonts?.body ?? "Inter",
  };
}

/** Een kader om een foto (of een plek voor een video): rand, hoeken en schaduw volgens het thema. */
function framed(t: Theme, src: string | null, style: Style, fill = "#000000"): El {
  const { radius, border, borderColor, shadow } = t.frame;
  const inner = Math.max(0, radius - border);
  return named("image", h(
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
  ));
}

/** Logo op een wit vlak, zodat een logo met donkere tekst ook op de hoofdkleur leesbaar is. */
function logoBadge(src: string, height: number): El {
  return h(
    "div",
    { display: "flex", alignItems: "center", backgroundColor: "#ffffff", borderRadius: Math.round(height / 4), padding: `${Math.round(height / 8)}px ${Math.round(height / 4)}px` },
    img(src, { height, objectFit: "contain" }),
  );
}

/**
 * Klein scherm: inhoud en balk niet laten krimpen, dan steekt te veel inhoud onder het beeld uit en probeert
 * fitSmall een groter vlak. Op het grootste vlak wel krimpen, net als op een tv.
 */
const measuring = (t: Theme) => !!t.small && t.small < WIDTH;

function footer(brand: Brand, t: Theme): El {
  const k = t.footerH / FOOTER_H;
  return h(
    "div",
    {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      height: t.footerH,
      ...(measuring(t) ? { flexShrink: 0 } : {}),
      padding: `0 ${t.padX}px 0 ${t.padX + 28}px`,
      backgroundColor: brand.primary,
      color: "#ffffff",
      fontSize: 40 * k,
      fontWeight: 700,
    },
    brand.logo ? logoBadge(brand.logo, 76 * k) : h("div", { display: "flex" }, brand.orgName),
    // Staand: rechts in de balk is plek voor de klok van de speler, dus geen naam naast het logo.
    brand.logo && !t.portrait ? h("div", { display: "flex" }, brand.orgName) : null,
  );
}

/** Ruimte boven de inhoud. */
const padTop = (t: Theme) => (t.portrait ? 110 : t.small ? 50 : 90);
/** Ruimte boven en onder de inhoud samen. */
const padY = (t: Theme) => padTop(t) + (t.small ? 40 : 60);

/** Scherm met achtergrondlagen; de inhoud komt er bovenop. */
function screen(t: Theme, ...content: Array<El | null>): El {
  return h("div", { display: "flex", position: "relative", width: t.w, height: t.h, fontFamily: t.font, color: t.ink }, ...t.background, ...content);
}

function page(t: Theme, brand: Brand, ...content: Array<El | null>): El {
  return screen(
    t,
    h(
      "div",
      { display: "flex", flexDirection: "column", position: "absolute", top: 0, left: 0, width: t.w, height: t.h },
      h(
        "div",
        {
          display: "flex",
          flexGrow: 1,
          // Staand: de inhoud onder elkaar in plaats van naast elkaar.
          flexDirection: t.portrait ? "column" : "row",
          ...(measuring(t) ? { flexShrink: 0 } : {}),
          padding: `${padTop(t)}px ${t.padX}px ${t.small ? 40 : 60}px ${t.padX}px`,
          ...(t.sideBar ? { borderLeft: `28px solid ${brand.accent}` } : {}),
        },
        ...content,
      ),
      t.footer ? footer(brand, t) : null,
    ),
  );
}

/** Zet de tekst in een vlak als dat gekozen is. */
function textBlock(t: Theme, style: Style, ...children: Array<El | null>): El {
  const el = h("div", { display: "flex", flexDirection: "column", ...style, ...(t.panel ?? {}) }, ...children);
  return t.panel ? named("panel", el) : el;
}

function title(text: string, t: Theme, size = 96): El {
  return named("title", h("div", { display: "flex", fontFamily: t.headFont, fontSize: size, fontWeight: 700, color: t.heading, lineHeight: 1.1, marginBottom: 48 }, text));
}

function paragraphs(text: string, size: number, t: Theme): El {
  const parts = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  return named(
    "body",
    h(
      "div",
      { display: "flex", flexDirection: "column", fontSize: size, lineHeight: 1.35, color: t.ink },
      ...parts.map((p) => h("div", { display: "flex", marginBottom: Math.round(size * 0.5) }, p)),
    ),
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
    if (t.portrait) {
      // Staand: foto boven, tekst eronder.
      const text = textBlock(t, { alignSelf: "stretch" }, title(f.title ?? "", t), paragraphs(body, fitFontSize(body.length, 54, 32), t));
      return page(t, brand, image ? framed(t, image, { width: "100%", height: 620, flexShrink: 0, marginBottom: 64 }) : null, text);
    }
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

/** Deel van de breedte voor de linkerkolom van een lijst op een klein scherm: de letters zijn daar groter. */
const SMALL_LEFT = 0.46;

type ListStyle = { size: number; leftW: number; stack: boolean; left: string; right: string; line: string; bullet: string };

/** Rijen van een lijst: twee kolommen als er ergens een "|" staat, anders een stip voor elke regel. */
function listRows(rows: ReturnType<typeof parseLines>, s: ListStyle): El {
  const twoCols = rows.some((r) => r.right !== null);
  const row: Style = { display: "flex", fontSize: s.size, color: s.right, padding: `${Math.round(s.size * 0.32)}px 0`, borderBottom: `2px solid ${s.line}` };
  return h(
    "div",
    { display: "flex", flexDirection: "column", fontSize: s.size },
    ...rows.map((r) =>
      s.stack && twoCols
        ? // Staand is er geen ruimte voor twee kolommen: links vet, rechts eronder.
          h(
            "div",
            { ...row, flexDirection: "column" },
            h("div", { display: "flex", fontWeight: 700, color: s.left }, r.left),
            r.right ? h("div", { display: "flex" }, r.right) : null,
          )
        : h(
            "div",
            { ...row, alignItems: "center" },
            twoCols
              ? h("div", { display: "flex", width: s.leftW, fontWeight: 700, color: s.left }, r.left)
              : h("div", { display: "flex", width: 28, height: 28, borderRadius: 14, backgroundColor: s.bullet, marginRight: 36 }),
            h("div", { display: "flex", flex: 1 }, twoCols ? (r.right ?? "") : r.left),
          ),
    ),
  );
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
    const list = named("list", listRows(rows, { size, leftW: t.small ? Math.round((t.w - 2 * t.padX - 28) * SMALL_LEFT) : 520, stack: t.portrait && twoCols, left: t.heading, right: t.ink, line: t.line, bullet: brand.accent }));
    return page(
      t,
      brand,
      textBlock(
        t,
        { width: "100%", alignSelf: "flex-start" },
        title(f.title ?? "", t),
        list,
        f.footnote ? named("footnote", h("div", { display: "flex", marginTop: 36, fontSize: 36, color: t.muted }, f.footnote)) : null,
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
    const { w, h: hgt } = canvas(brand);
    const pad = brand.portrait ? 64 : 100;
    return h(
      "div",
      { display: "flex", position: "relative", width: w, height: hgt, backgroundColor: brand.primary, fontFamily: brand.fonts?.body ?? "Inter" },
      image ? img(image, { position: "absolute", top: 0, left: 0, width: w, height: hgt, objectFit: "cover" }) : null,
      f.caption
        ? h(
            "div",
            {
              display: "flex",
              position: "absolute",
              left: 0,
              // right i.p.v. width: met width telt de padding er in satori bij op en loopt lange tekst rechts buiten beeld.
              right: 0,
              color: "#ffffff",
              fontFamily: brand.fonts?.heading ?? brand.fonts?.body ?? "Inter",
              fontWeight: 700,
              ...(shade
                ? {
                    [pos === "boven" ? "top" : "bottom"]: 0,
                    padding: pos === "boven" ? `80px ${pad}px 160px ${pad}px` : `160px ${pad}px 80px ${pad}px`,
                    backgroundImage: `linear-gradient(${shade}, rgba(0,0,0,0), rgba(0,0,0,0.7))`,
                    fontSize: 64,
                  }
                : { top: 0, height: hgt, alignItems: "center", justifyContent: "center", textAlign: "center", padding: `0 ${brand.portrait ? 90 : 160}px`, backgroundColor: "rgba(0,0,0,0.35)", fontSize: brand.portrait ? 96 : 110 }),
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
        { display: "flex", alignItems: "center", justifyContent: "center", position: "absolute", top: 0, left: 0, width: t.w, height: t.h },
        textBlock(
          t,
          { alignItems: "center", textAlign: "center", maxWidth: t.w - 220 },
          named("bar", h("div", { display: "flex", width: 160, height: 16, borderRadius: 8, backgroundColor: brand.accent, marginBottom: 60 })),
          named("title", h("div", { display: "flex", justifyContent: "center", maxWidth: t.w - 320, fontFamily: t.headFont, fontSize: fitFontSize((f.headline ?? "").length * 3, t.portrait ? 104 : 120, t.portrait ? 64 : 72), fontWeight: 700, lineHeight: 1.1, color: t.ink }, f.headline ?? "")),
          f.subline ? named("body", h("div", { display: "flex", justifyContent: "center", maxWidth: t.w - 420, fontSize: t.portrait ? 46 : 52, marginTop: 48, opacity: 0.9, color: t.ink }, f.subline)) : null,
          brand.logo && showLogo ? h("div", { display: "flex", marginTop: 90 }, named("logo", logoBadge(brand.logo, 110))) : null,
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
    const { w, h: hgt } = canvas(brand);
    return h(
      "div",
      { display: "flex", alignItems: "center", justifyContent: "center", width: w, height: hgt, backgroundColor: brand.primary, color: "#ffffff", fontFamily: brand.fonts?.body ?? "Inter", fontSize: 72, fontWeight: 700 },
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
  const top = padTop(t);
  const bottom = t.h - (t.footer ? t.footerH + (t.small ? 40 : 60) : t.small ? 50 : 90);
  const left = t.padX + (t.sideBar ? 28 : 0);
  const right = t.w - t.padX;
  let area = { x: left, y: top, w: right - left, h: bottom - top };
  let text: Style | null = null;
  if (t.portrait && (layout === "rechts" || layout === "links")) {
    // Staand is er geen ruimte naast elkaar: tekst boven, kader eronder. Hoogte van de tekst geschat.
    const body = f.body ?? "";
    const size = fitFontSize(body.length, 46, 30);
    const perLine = Math.floor((right - left) / (size * 0.5));
    const bodyLines = body.split(/\n+/).filter((p) => p.trim()).reduce((n, p) => n + Math.ceil(p.length / perLine), 0);
    const titleH = f.title ? Math.ceil(f.title.length / 20) * 88 + 48 : 0;
    const textH = Math.min(760, Math.max(160, titleH + bodyLines * size * 1.35 + (t.panel ? 112 : 0)));
    const gap = 50;
    area = { x: left, y: top + textH + gap, w: right - left, h: bottom - top - textH - gap };
    text = { position: "absolute", top, left, width: right - left, height: textH, justifyContent: "flex-start" };
  } else if (layout === "rechts" || layout === "links") {
    const textW = Math.round(((shape === "breed" ? 680 : 860) * t.w) / WIDTH);
    const gap = t.small ? 50 : 70;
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
  // Staand met tekst erboven: kader direct onder de tekst, niet midden in de ruimte eronder.
  const topAligned = t.portrait && text !== null && layout !== "alleen";
  const outer = { x: even(area.x + (area.w - w) / 2), y: even(topAligned ? area.y : area.y + (area.h - hgt) / 2), w: even(w), h: even(hgt), radius: t.frame.radius };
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
  videoFrame(f, format) {
    return kaderBox(f, theme(f, {}, { orgName: "", primary: "#000000", accent: "#000000", logo: null, ...format }, LIGHT_BG)).inner;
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
      t.sideBar ? h("div", { display: "flex", position: "absolute", top: 0, left: 0, width: 28, height: t.footer ? t.h - t.footerH : t.h, backgroundColor: brand.accent }) : null,
      textEl,
      frame,
      t.footer ? h("div", { display: "flex", position: "absolute", left: 0, bottom: 0, width: t.w, flexDirection: "column" }, footer(brand, t)) : null,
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
  feed: "news",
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
  build(f, images, brand, data) {
    const t = theme(f, images, brand, LIGHT_BG);
    const layout = pick(f, newsLayout);
    // Klein scherm: minder berichten, anders worden de letters te klein.
    const news = data?.news && t.small ? { ...data.news, items: data.news.items.slice(0, layout === "uitgelicht" ? 3 : 4) } : data?.news;
    const header = h(
      "div",
      { display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 40 },
      h("div", { display: "flex", fontFamily: t.headFont, fontSize: t.portrait ? 76 : 84, fontWeight: 700, color: t.heading, lineHeight: 1.1 }, f.title || "Laatste nieuws"),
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
    const pageW = t.w - 2 * t.padX - (t.sideBar ? 28 : 0) - (t.panel ? 128 : 0);
    const listH = t.h - padY(t) - (t.footer ? t.footerH : 0) - 132 - (t.panel ? 112 : 0);
    const timeW = (size: number) => (news.items.some((i) => i.time) ? Math.round(size * 3.6) : Math.round(size * 1.2));

    if (layout === "uitgelicht" && t.portrait) {
      // Staand: het eerste bericht groot bovenaan, de rest eronder.
      const [top, ...rest] = news.items;
      const leadH = (news.image ? 520 + 28 : 0) + 2 * 60 + 40 + (top!.summary ? 140 : 0);
      const size = fitNewsSize(rest.map((i) => i.title), (s) => pageW - timeW(s), listH - leadH, 44, 24);
      const lead = h(
        "div",
        { display: "flex", flexDirection: "column", marginBottom: 40, flexShrink: 0 },
        news.image ? framed(t, news.image, { width: "100%", height: 520, marginBottom: 28, flexShrink: 0 }) : null,
        h("div", { display: "flex", fontFamily: t.headFont, fontSize: 52, fontWeight: 700, lineHeight: 1.15, color: t.ink }, top!.title),
        top!.summary ? h("div", { display: "flex", fontSize: 30, lineHeight: 1.35, color: t.muted, marginTop: 18 }, top!.summary) : null,
      );
      const list = h("div", { display: "flex", flexDirection: "column" }, ...rest.map((it, i) => row(it, size, i === rest.length - 1)));
      return page(t, brand, textBlock(t, { width: "100%", alignSelf: "flex-start" }, header, lead, list));
    }

    if (layout === "uitgelicht") {
      const [top, ...rest] = news.items;
      const colW = (pageW - 60) * 0.44;
      const size = fitNewsSize(rest.map((i) => i.title), (s) => colW - timeW(s), listH, 40, 24);
      const lead = h(
        "div",
        { display: "flex", flexDirection: "column", flexBasis: "56%", marginRight: 60 },
        news.image ? framed(t, news.image, { width: "100%", height: 320, marginBottom: 28, flexShrink: 0 }) : null,
        h("div", { display: "flex", fontFamily: t.headFont, fontSize: news.image ? 46 : 64, fontWeight: 700, lineHeight: 1.15, color: t.ink }, top!.title),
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

// ---------- Weer ----------

const SUN = "#f5b301";
const CLOUD = "#c9d3df";
const CLOUD_DARK = "#8e9aab";
const DROP = "#2f7de1";

const sunSvg = (cx: number, cy: number, r: number) =>
  `<g stroke="${SUN}" stroke-width="${r * 0.18}" stroke-linecap="round">${[0, 45, 90, 135, 180, 225, 270, 315]
    .map((a) => {
      const rad = (a * Math.PI) / 180;
      const [c, s] = [Math.cos(rad), Math.sin(rad)];
      return `<line x1="${cx + c * r * 1.35}" y1="${cy + s * r * 1.35}" x2="${cx + c * r * 1.75}" y2="${cy + s * r * 1.75}"/>`;
    })
    .join("")}</g><circle cx="${cx}" cy="${cy}" r="${r}" fill="${SUN}"/>`;
const moonSvg = (cx: number, cy: number, r: number) => `<path d="M${cx + r * 0.3} ${cy - r} A${r} ${r} 0 1 0 ${cx + r} ${cy + r * 0.45} A${r * 0.8} ${r * 0.8} 0 0 1 ${cx + r * 0.3} ${cy - r}Z" fill="#f2d16b"/>`;
const cloudSvg = (x: number, y: number, s: number, fill = CLOUD) =>
  `<g fill="${fill}"><circle cx="${x + 26 * s}" cy="${y + 30 * s}" r="${16 * s}"/><circle cx="${x + 48 * s}" cy="${y + 22 * s}" r="${22 * s}"/><circle cx="${x + 70 * s}" cy="${y + 32 * s}" r="${14 * s}"/><rect x="${x + 10 * s}" y="${y + 30 * s}" width="${74 * s}" height="${16 * s}" rx="${8 * s}"/></g>`;
const drops = (n: number) =>
  `<g stroke="${DROP}" stroke-width="5" stroke-linecap="round">${Array.from({ length: n }, (_, i) => `<line x1="${34 + i * 16}" y1="76" x2="${28 + i * 16}" y2="90"/>`).join("")}</g>`;
const flakes = (n: number, from = 0) =>
  `<g fill="#6aa9e9">${Array.from({ length: n }, (_, i) => `<circle cx="${32 + (i + from) * 16}" cy="${i % 2 ? 88 : 80}" r="4.5"/>`).join("")}</g>`;

/** Weericonen als SVG (viewBox 0 0 100 100), per soort weer; met maan in plaats van zon 's nachts. */
export function weatherIcon(kind: string, night: boolean): string {
  const sky = (cx: number, cy: number, r: number) => (night ? moonSvg(cx, cy, r) : sunSvg(cx, cy, r));
  const body: Record<string, string> = {
    zon: sky(50, 50, 20),
    "half-bewolkt": `${sky(38, 36, 15)}${cloudSvg(14, 38, 0.95)}`,
    bewolkt: `${cloudSvg(2, 18, 0.8, CLOUD_DARK)}${cloudSvg(10, 34, 0.95)}`,
    buien: `${sky(36, 28, 13)}${cloudSvg(12, 26, 0.95)}${drops(3)}`,
    regen: `${cloudSvg(6, 24, 1, CLOUD_DARK)}${drops(4)}`,
    "natte-sneeuw": `${cloudSvg(6, 24, 1, CLOUD_DARK)}<g stroke="${DROP}" stroke-width="5" stroke-linecap="round"><line x1="34" y1="76" x2="28" y2="90"/><line x1="66" y1="76" x2="60" y2="90"/></g>${flakes(1, 1)}${flakes(1, 3)}`,
    sneeuw: `${cloudSvg(6, 24, 1)}${flakes(4)}`,
    onweer: `${cloudSvg(6, 22, 1, CLOUD_DARK)}<path d="M52 66 L40 84 H50 L44 98 L62 76 H52 L58 66Z" fill="${SUN}"/>`,
    mist: `${cloudSvg(10, 14, 0.9)}<g stroke="${CLOUD_DARK}" stroke-width="6" stroke-linecap="round"><line x1="14" y1="70" x2="86" y2="70"/><line x1="22" y1="82" x2="78" y2="82"/><line x1="30" y1="94" x2="70" y2="94"/></g>`,
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${body[kind] ?? body.bewolkt}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

const weatherLayout: FieldDef = {
  name: "layout",
  label: "Indeling",
  kind: "select",
  options: [
    ["dagen", "Nu en de komende dagen"],
    ["uren", "Nu en de komende uren"],
  ],
};
const weatherDays: FieldDef = {
  name: "days",
  label: "Aantal dagen",
  kind: "select",
  showIf: { field: "layout", values: ["dagen"] },
  options: [
    ["5", "5"],
    ["3", "3"],
    ["4", "4"],
    ["6", "6"],
  ],
};
const weatherRefresh: FieldDef = {
  name: "refresh",
  label: "Verversen",
  kind: "select",
  help: "Hoe vaak de server de verwachting opnieuw ophaalt. De tv krijgt alleen een nieuwe versie als er iets verandert.",
  options: [
    ["60", "Elk uur"],
    ["30", "Elk half uur"],
    ["180", "Elke drie uur"],
  ],
};

const weer: TemplateDef = {
  id: "weer",
  label: "Weer",
  description: "Het weer van nu en de verwachting voor de komende uren of dagen, voor een plaats naar keuze. Ververst vanzelf.",
  feed: "weather",
  initial: { place: "", title: "" },
  fields: [
    { name: "place", label: "Plaats", kind: "text", required: true, placeholder: "Drunen", help: "Een plaats in Nederland, of coördinaten zoals 51.68, 5.13." },
    { name: "title", label: "Titel (optioneel)", kind: "text", help: "Leeg = \"Het weer in\" met de plaatsnaam." },
    weatherLayout,
    weatherDays,
    weatherRefresh,
    ...pageStyleFields,
  ],
  build(f, images, brand, data) {
    const weather = data?.weather;
    const t = theme(f, images, brand, LIGHT_BG);
    const heading = f.title || `Het weer in ${weather?.place || f.place || "…"}`;
    const header = h(
      "div",
      { display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: t.portrait ? 50 : 40 },
      h("div", { display: "flex", fontFamily: t.headFont, fontSize: t.portrait ? 76 : 84, fontWeight: 700, color: t.heading, lineHeight: 1.1 }, heading),
      t.portrait ? null : h("div", { display: "flex", fontSize: 26, color: t.muted, marginLeft: 30 }, "Bron: MET Norway"),
    );
    if (!weather || weather.error) {
      return page(t, brand, textBlock(t, { width: "100%", alignSelf: "flex-start" }, header, h("div", { display: "flex", fontSize: 46, color: t.muted }, weather?.error ?? "Het weer wordt opgehaald…")));
    }
    const icon = (kind: string, night: boolean, size: number) => img(weatherIcon(kind, night), { width: size, height: size });
    const n = weather.now;
    const nowBlock = h(
      "div",
      { display: "flex", alignItems: "center", flexShrink: 0, ...(t.portrait ? { marginBottom: 60 } : { flexBasis: "36%", marginRight: 50 }) },
      icon(n.kind, n.night, t.portrait ? 260 : 300),
      h(
        "div",
        { display: "flex", flexDirection: "column", marginLeft: 36 },
        h("div", { display: "flex", fontSize: 180, fontWeight: 700, lineHeight: 1, color: t.heading }, `${n.temp}°`),
        h("div", { display: "flex", fontSize: 46, fontWeight: 700, marginTop: 16 }, n.label),
        h("div", { display: "flex", fontSize: 34, color: t.muted, marginTop: 10 }, `Windkracht ${n.wind}${n.rain > 0 ? ` · ${String(n.rain).replace(".", ",")} mm` : ""}`),
      ),
    );
    const uren = pick(f, weatherLayout) === "uren";
    const items = uren
      ? weather.hours.map((x) => ({ label: x.label, kind: x.kind, night: x.night, main: `${x.temp}°`, sub: x.rain > 0 ? `${String(x.rain).replace(".", ",")} mm` : "droog" }))
      : weather.days.map((x) => ({ label: x.label, kind: x.kind, night: false, main: `${x.max}°`, sub: `${x.min}°${x.rain >= 0.5 ? ` · ${Math.round(x.rain)} mm` : ""}` }));
    // Klein scherm: minder kolommen, zodat ze groot genoeg blijven.
    if (t.small) items.splice(uren ? 4 : 3);
    const list = t.portrait
      ? // Staand: één regel per dag of uur.
        h(
          "div",
          { display: "flex", flexDirection: "column" },
          ...items.map((x, i) =>
            h(
              "div",
              { display: "flex", alignItems: "center", padding: "22px 0", borderTop: i ? `2px solid ${t.line}` : "none" },
              h("div", { display: "flex", width: 260, fontSize: 50, fontWeight: 700, color: t.heading }, x.label),
              icon(x.kind, x.night, 130),
              h("div", { display: "flex", width: 170, justifyContent: "flex-end", fontSize: 62, fontWeight: 700 }, x.main),
              h("div", { display: "flex", flex: 1, justifyContent: "flex-end", fontSize: 38, color: t.muted }, x.sub),
            ),
          ),
        )
      : // Liggend: kolommen naast elkaar.
        h(
          "div",
          { display: "flex", flex: 1, justifyContent: "space-between", alignItems: "stretch" },
          ...items.map((x, i) =>
            h(
              "div",
              { display: "flex", flexDirection: "column", alignItems: "center", flex: 1, padding: "16px 6px", borderLeft: i ? `2px solid ${t.line}` : "none" },
              h("div", { display: "flex", fontSize: 42, fontWeight: 700, color: t.heading }, x.label),
              icon(x.kind, x.night, 170),
              h("div", { display: "flex", fontSize: 68, fontWeight: 700 }, x.main),
              h("div", { display: "flex", fontSize: 34, color: t.muted, marginTop: 8 }, x.sub),
            ),
          ),
        );
    const body = h(
      "div",
      // Liggend: midden in de ruimte onder de titel.
      { display: "flex", flexDirection: t.portrait ? "column" : "row", alignItems: t.portrait ? "stretch" : "center", ...(t.portrait ? {} : { flexGrow: 1 }) },
      nowBlock,
      list,
      t.portrait ? h("div", { display: "flex", fontSize: 26, color: t.muted, marginTop: 30 }, "Bron: MET Norway") : null,
    );
    return page(t, brand, textBlock(t, { width: "100%", alignSelf: t.portrait ? "flex-start" : "stretch" }, header, body));
  },
};

// ---------- Agenda uit een iCal-link ----------

const agendaPeriod: FieldDef = {
  name: "period",
  label: "Periode",
  kind: "select",
  options: [
    ["1", "Vandaag"],
    ["2", "Vandaag en morgen"],
    ["7", "Komende 7 dagen"],
    ["14", "Komende 14 dagen"],
  ],
};
const agendaCount: FieldDef = {
  name: "count",
  label: "Hoogstens aantal afspraken",
  kind: "select",
  options: [
    ["6", "6"],
    ["4", "4"],
    ["8", "8"],
    ["10", "10"],
  ],
};
const agendaLocation: FieldDef = {
  name: "show_location",
  label: "Locatie bij elke afspraak",
  kind: "select",
  options: [
    ["ja", "Ja"],
    ["nee", "Nee"],
  ],
};
const agendaRefresh: FieldDef = {
  name: "refresh",
  label: "Verversen",
  kind: "select",
  help: "Hoe vaak de server de agenda opnieuw ophaalt. De tv krijgt alleen een nieuwe versie als er iets veranderd is.",
  options: [
    ["15", "Elk kwartier"],
    ["5", "Elke 5 minuten"],
    ["30", "Elk half uur"],
    ["60", "Elk uur"],
  ],
};

/** De eerste `max` afspraken; de rest telt mee in "En nog … afspraken". */
function firstItems(cal: AgendaData, max: number): AgendaData {
  let left = max;
  let more = cal.more;
  const days = cal.days.map((d) => {
    const items = d.items.slice(0, left);
    left -= items.length;
    more += d.items.length - items.length;
    return { ...d, items };
  });
  return { ...cal, days: days.filter((d) => d.items.length), more };
}

const agenda: TemplateDef = {
  id: "agenda",
  label: "Agenda",
  description: "Afspraken uit een agenda van Google, Outlook/Microsoft 365 of Apple, bijvoorbeeld van een vergaderruimte of het lesrooster. Ververst vanzelf.",
  feed: "agenda",
  initial: { title: "Vandaag", ical_url: "" },
  fields: [
    {
      name: "ical_url",
      label: "iCal-link van de agenda",
      kind: "text",
      required: true,
      placeholder: "https://calendar.google.com/calendar/ical/…/basic.ics",
      help: "Google Agenda: Instellingen van de agenda > \"Geheim adres in iCal-indeling\". Outlook: Agenda > Delen > Publiceren > ICS-link. Iedereen met de link kan de agenda lezen.",
    },
    { name: "title", label: "Titel", kind: "text", placeholder: "Vandaag" },
    agendaPeriod,
    agendaCount,
    agendaLocation,
    agendaRefresh,
    ...pageStyleFields,
  ],
  build(f, images, brand, data) {
    const t = theme(f, images, brand, LIGHT_BG);
    // Klein scherm: hoogstens vier afspraken, anders worden de letters te klein.
    const cal = data?.agenda && t.small ? firstItems(data.agenda, 4) : data?.agenda;
    const header = h(
      "div",
      { display: "flex", marginBottom: 40 },
      h("div", { display: "flex", fontFamily: t.headFont, fontSize: t.portrait ? 76 : 84, fontWeight: 700, color: t.heading, lineHeight: 1.1 }, f.title || "Agenda"),
    );
    const note = (text: string) => h("div", { display: "flex", fontSize: 46, color: t.muted }, text);
    if (!cal || cal.error) return page(t, brand, textBlock(t, { width: "100%", alignSelf: "flex-start" }, header, note(cal?.error ?? "De agenda wordt opgehaald…")));
    if (!cal.days.length) {
      const period = pick(f, agendaPeriod);
      return page(t, brand, textBlock(t, { width: "100%", alignSelf: "flex-start" }, header, note(period === "1" ? "Vandaag staan er geen afspraken meer in de agenda." : "Er staan geen afspraken in de agenda.")));
    }

    // Lettergrootte zo kiezen dat alle afspraken (en de dagkoppen) in de hoogte passen.
    // Dagkoppen bij meer dan één dag, ook als alle afspraken toevallig op dezelfde dag vallen.
    const showDays = pick(f, agendaPeriod) !== "1" || cal.days[0]!.label !== "Vandaag";
    const rows = cal.days.reduce((n, d) => n + d.items.length, 0);
    const withLocation = cal.days.reduce((n, d) => n + d.items.filter((i) => i.location).length, 0);
    const availH = t.h - padY(t) - (t.footer ? t.footerH : 0) - 132 - (t.panel ? 112 : 0) - (cal.more ? 60 : 0);
    let size = 52;
    for (; size > 26; size -= 2) {
      const rowH = size * 1.25 + Math.round(size * 0.5) * 2 + 2;
      const dayH = showDays ? size * 0.8 * 1.2 + 36 : 0;
      if (rows * rowH + withLocation * (size * 0.75 * 1.3 + 4) + cal.days.length * dayH <= availH) break;
    }
    const longest = Math.max(...cal.days.flatMap((d) => d.items.map((i) => i.time.length)));
    const timeW = Math.round(size * 0.8 * (0.56 * longest + 1.2));
    const item = (it: AgendaData["days"][number]["items"][number], last: boolean) =>
      h(
        "div",
        { display: "flex", alignItems: "flex-start", padding: `${Math.round(size * 0.5)}px 0`, borderBottom: last ? "none" : `2px solid ${t.line}` },
        h("div", { display: "flex", width: timeW, flexShrink: 0, fontSize: Math.round(size * 0.8), fontWeight: 700, color: t.heading, paddingTop: Math.round(size * 0.14), whiteSpace: "nowrap" }, it.time),
        h(
          "div",
          { display: "flex", flexDirection: "column", flex: 1 },
          h("div", { display: "flex", fontSize: size, lineHeight: 1.25, color: t.ink, fontWeight: 700 }, it.title),
          it.location ? h("div", { display: "flex", fontSize: Math.round(size * 0.75), lineHeight: 1.3, color: t.muted, marginTop: 4 }, it.location) : null,
        ),
      );
    const list = h(
      "div",
      { display: "flex", flexDirection: "column" },
      ...cal.days.flatMap((d, di) => [
        showDays
          ? h(
              "div",
              { display: "flex", fontSize: Math.round(size * 0.8), fontWeight: 700, color: brand.primary === t.heading ? brand.primary : t.heading, textTransform: "uppercase", letterSpacing: 2, marginTop: di ? 26 : 0, paddingBottom: 10, borderBottom: `4px solid ${brand.accent}` },
              d.label,
            )
          : null,
        ...d.items.map((it, i) => item(it, i === d.items.length - 1)),
      ]),
      cal.more ? h("div", { display: "flex", fontSize: 30, color: t.muted, marginTop: 24 }, `En nog ${cal.more} ${cal.more === 1 ? "afspraak" : "afspraken"}`) : null,
    );
    return page(t, brand, textBlock(t, { width: "100%", alignSelf: "flex-start" }, header, list));
  },
};

// ---------- Menukaart ----------

const menuCategoriesField: FieldDef = {
  name: "categories",
  label: "Categorieën op deze dia",
  kind: "categories",
  help: "Niets aangevinkt = de hele menukaart. Wil je per scherm of per tijdstip een ander menu, maak dan meerdere menudia's met elk hun eigen categorieën.",
};
const menuColumns: FieldDef = {
  name: "columns",
  label: "Kolommen",
  kind: "select",
  help: "Automatisch kiest het aantal kolommen waarbij de tekst zo groot mogelijk is.",
  options: [
    ["auto", "Automatisch"],
    ["1", "1 kolom"],
    ["2", "2 kolommen"],
    ["3", "3 kolommen"],
  ],
};
const menuSoldOut: FieldDef = {
  name: "sold_out",
  label: "Uitverkochte producten",
  kind: "select",
  options: [
    ["doorstrepen", "Doorgestreept met \"Uitverkocht\""],
    ["verbergen", "Niet tonen"],
  ],
};
const menuDescriptions: FieldDef = {
  name: "show_desc",
  label: "Omschrijving onder de producten",
  kind: "select",
  options: [
    ["ja", "Tonen"],
    ["nee", "Niet tonen"],
  ],
};
const menuEuro: FieldDef = {
  name: "euro",
  label: "Prijzen",
  kind: "select",
  options: [
    ["ja", "Met euroteken (€ 4,50)"],
    ["nee", "Zonder euroteken (4,50)"],
  ],
};

/** Ruwe schatting van de breedte van een tekst in pixels (Inter: ongeveer een halve letterhoogte per teken). */
const textW = (text: string, size: number, bold = false) => text.length * size * (bold ? 0.55 : 0.5);
const linesFor = (text: string, size: number, width: number, bold = false) => Math.max(1, Math.ceil(textW(text, size, bold) / Math.max(1, width)));

type MenuCat = MenuData["categories"][number];
type MenuItem = MenuCat["items"][number];
/** Een stuk van een kolom: de kop van een categorie, of een product. */
type MenuUnit = { head: true; cat: MenuCat } | { head: false; cat: MenuCat; item: MenuItem };

/** Maten van de menudia bij letterhoogte `s` (van de productnamen). */
function menuMetrics(s: number, euro: boolean) {
  const head = Math.round(s * 1.15);
  const small = Math.round(s * 0.62);
  return { s, head, small, euro, padY: Math.round(s * 0.28), gap: Math.round(s * 0.95) };
}

/** Aantal prijskolommen in een categorie: het aantal koppen, of het grootste aantal prijzen van een product. */
const priceCount = (cat: MenuCat) => Math.max(1, cat.priceLabels.length, ...cat.items.map((i) => i.prices.length));

/** Breedte van één prijskolom in deze categorie: de langste prijs (of kop) plus wat ruimte ervoor. */
function priceColW(cat: MenuCat, m: ReturnType<typeof menuMetrics>): number {
  const longest = Math.max(4, ...cat.items.flatMap((i) => i.prices.map((p) => formatPrice(p, m.euro).length)));
  const label = Math.max(0, ...cat.priceLabels.map((l) => textW(l, m.small, true)));
  return Math.ceil(Math.max(longest * 0.56 * m.s, label) + m.s * 0.6);
}

/** Breedte van de prijzen naast een product in deze categorie. */
const pricesWidth = (cat: MenuCat, m: ReturnType<typeof menuMetrics>) => priceColW(cat, m) * priceCount(cat);

function unitHeight(u: MenuUnit, first: boolean, colW: number, m: ReturnType<typeof menuMetrics>, desc: boolean): number {
  if (u.head) {
    let hgt = m.head * 1.2 + 10 + 4 + 12;
    if (u.cat.note) hgt += linesFor(u.cat.note, m.small, colW) * m.small * 1.3 + 8;
    return Math.ceil(hgt + (first ? 0 : m.gap));
  }
  const textWidth = colW - pricesWidth(u.cat, m) - 8;
  const extra = (u.item.badge ? u.item.badge.length + 4 : 0) + (u.item.soldOut ? 15 : 0);
  let hgt = linesFor(u.item.name + " ".repeat(extra), m.s, textWidth, true) * m.s * 1.2 + 2 * m.padY + 2;
  if (desc && u.item.description) hgt += linesFor(u.item.description, m.small, textWidth) * m.small * 1.3 + 2;
  return Math.ceil(hgt);
}

/**
 * Verdeelt de categorieën over kolommen van hoogstens `cap` pixels hoog, op volgorde. Een
 * categorie die nog in een lege kolom past, wordt niet gesplitst; een kop staat nooit los
 * onderaan een kolom.
 */
function fillColumns(cats: MenuCat[], cap: number, colW: number, m: ReturnType<typeof menuMetrics>, desc: boolean): MenuUnit[][] {
  const cols: MenuUnit[][] = [[]];
  let used = 0;
  const add = (u: MenuUnit) => {
    let hgt = unitHeight(u, used === 0, colW, m, desc);
    if (used > 0 && used + hgt > cap) {
      cols.push([]);
      used = 0;
      hgt = unitHeight(u, true, colW, m, desc);
    }
    cols[cols.length - 1]!.push(u);
    used += hgt;
  };
  for (const cat of cats) {
    const units: MenuUnit[] = [{ head: true, cat }, ...cat.items.map((item) => ({ head: false as const, cat, item }))];
    const whole = units.reduce((n, u, i) => n + unitHeight(u, i === 0, colW, m, desc), 0);
    const headAndFirst = units.slice(0, 2).reduce((n, u, i) => n + unitHeight(u, i === 0 && used === 0, colW, m, desc), used ? m.gap : 0);
    if (used > 0 && (used + whole + m.gap > cap && whole <= cap || used + headAndFirst > cap)) {
      cols.push([]);
      used = 0;
    }
    for (const u of units) add(u);
  }
  return cols.filter((c) => c.length);
}

/** Kiest letterhoogte, aantal kolommen en de verdeling zodat de menukaart zo groot mogelijk past. */
export function layoutMenu(
  cats: MenuCat[],
  area: { w: number; h: number; gapX: number },
  opts: { columns: string; maxCols: number; euro: boolean; desc: boolean },
): { m: ReturnType<typeof menuMetrics>; n: number; colW: number; cols: MenuUnit[][]; overflow: boolean } {
  const choices = opts.columns === "auto" ? Array.from({ length: opts.maxCols }, (_, i) => i + 1) : [Math.min(Number(opts.columns), opts.maxCols)];
  const colWidth = (n: number) => (area.w - (n - 1) * area.gapX) / n;
  let best: { s: number; n: number } | null = null;
  for (const n of choices) {
    for (let s = 60; s >= 22; s -= 2) {
      const m = menuMetrics(s, opts.euro);
      // Naast de prijzen moet ruimte blijven voor een productnaam van zo'n tien tekens.
      const roomy = cats.every((c) => colWidth(n) - pricesWidth(c, m) >= s * 6);
      if (roomy && fillColumns(cats, area.h, colWidth(n), m, opts.desc).length <= n) {
        // Een kolom meer alleen als de letters dan duidelijk groter worden.
        if (!best || s >= best.s + 4) best = { s, n };
        break;
      }
    }
  }
  if (!best) {
    const n = choices[choices.length - 1]!;
    const m = menuMetrics(22, opts.euro);
    const cols = fillColumns(cats, area.h, colWidth(n), m, opts.desc);
    return { m, n, colW: colWidth(n), cols: cols.slice(0, n), overflow: cols.length > n };
  }
  // Kolommen even hoog maken: de kleinste hoogte waarbij het nog in evenveel kolommen past.
  const m = menuMetrics(best.s, opts.euro);
  const colW = colWidth(best.n);
  let lo = 0;
  let hi = area.h;
  while (hi - lo > 4) {
    const mid = Math.floor((lo + hi) / 2);
    if (fillColumns(cats, mid, colW, m, opts.desc).length <= best.n) hi = mid;
    else lo = mid;
  }
  return { m, n: best.n, colW, cols: fillColumns(cats, hi, colW, m, opts.desc), overflow: false };
}

const menu: TemplateDef = {
  id: "menu",
  label: "Menukaart",
  description: "Producten en prijzen uit de menukaart van je zaak, bijvoorbeeld boven de toonbank. Een prijs of \"uitverkocht\" aanpassen doe je één keer bij Menukaart; alle schermen volgen.",
  feed: "menu",
  initial: { title: "" },
  fields: [
    menuCategoriesField,
    { name: "title", label: "Titel (optioneel)", kind: "text", placeholder: "Bijvoorbeeld Lunch" },
    { name: "image", label: "Foto (optioneel)", kind: "image", help: "Bijvoorbeeld van een product of een actie. Liggend komt hij rechts, staand bovenaan." },
    menuColumns,
    menuSoldOut,
    menuDescriptions,
    menuEuro,
    ...pageStyleFields,
  ],
  build(f, images, brand, data) {
    const t = theme(f, images, brand, LIGHT_BG);
    const image = images.image;
    const euro = pick(f, menuEuro) === "ja";
    const desc = pick(f, menuDescriptions) === "ja";
    const hideSoldOut = pick(f, menuSoldOut) === "verbergen";
    const cats = (data?.menu?.categories ?? [])
      .map((c) => ({ ...c, items: hideSoldOut ? c.items.filter((i) => !i.soldOut) : c.items }))
      .filter((c) => c.items.length);

    const titleSize = t.portrait ? 80 : 84;
    const header = f.title
      ? h("div", { display: "flex", fontFamily: t.headFont, fontSize: titleSize, fontWeight: 700, color: t.heading, lineHeight: 1.1, marginBottom: 40 }, f.title)
      : null;
    const note = (text: string) => h("div", { display: "flex", fontSize: 46, color: t.muted }, text);
    if (!cats.length) {
      const text = !data?.menu
        ? "De menukaart wordt geladen…"
        : data.menu.categories.some((c) => c.items.length)
          ? "Alle producten op deze dia zijn uitverkocht."
          : "Nog geen producten. Vul de menukaart in bij Menukaart in het menu bovenin.";
      return page(t, brand, textBlock(t, { width: "100%", alignSelf: "flex-start" }, header ?? title("Menukaart", t, titleSize), note(text)));
    }

    // Ruimte voor de kolommen: het scherm min marges, titel, balk onderin, vlak en foto.
    const photoW = image && !t.portrait ? Math.round((t.w - 2 * t.padX) * 0.32) : 0;
    const photoH = image && t.portrait ? 480 : 0;
    const area = {
      w: t.w - 2 * t.padX - (t.sideBar ? 28 : 0) - (t.panel ? 128 : 0) - (photoW ? photoW + 60 : 0),
      h: t.h - padY(t) - (t.footer ? t.footerH : 0) - (t.panel ? 112 : 0) - (header ? titleSize * 1.1 + 40 : 0) - (photoH ? photoH + 50 : 0),
      gapX: t.portrait ? 50 : 70,
    };
    const { m, n, colW, cols, overflow } = layoutMenu(cats, area, { columns: pick(f, menuColumns), maxCols: t.portrait || photoW ? 2 : 3, euro, desc });

    const badgeInk = luminance(brand.accent) < 0.4 ? "#ffffff" : INK;
    const pill = (text: string, bg: string, ink: string) =>
      h(
        "div",
        { display: "flex", fontSize: Math.round(m.s * 0.5), fontWeight: 700, color: ink, backgroundColor: bg, borderRadius: 999, padding: `${Math.round(m.s * 0.08)}px ${Math.round(m.s * 0.3)}px`, marginLeft: Math.round(m.s * 0.3), textTransform: "uppercase", letterSpacing: 1, whiteSpace: "nowrap" },
        text,
      );
    const unit = (u: MenuUnit, i: number, col: MenuUnit[]) => {
      const pw = priceColW(u.cat, m);
      if (u.head) {
        const nPrices = priceCount(u.cat);
        return h(
          "div",
          { display: "flex", flexDirection: "column", marginTop: i ? m.gap : 0, marginBottom: 12 },
          h(
            "div",
            { display: "flex", alignItems: "flex-end", paddingBottom: 10, borderBottom: `4px solid ${brand.accent}` },
            h("div", { display: "flex", flex: 1, fontFamily: t.headFont, fontSize: m.head, fontWeight: 700, color: t.heading, lineHeight: 1.2 }, u.cat.name),
            ...(u.cat.priceLabels.length
              ? Array.from({ length: nPrices }, (_, k) =>
                  h("div", { display: "flex", justifyContent: "flex-end", width: pw, flexShrink: 0, fontSize: m.small, fontWeight: 700, color: t.muted, paddingBottom: 4 }, u.cat.priceLabels[k] ?? ""),
                )
              : []),
          ),
          u.cat.note ? h("div", { display: "flex", fontSize: m.small, color: t.muted, lineHeight: 1.3, marginTop: 8 }, u.cat.note) : null,
        );
      }
      const it = u.item;
      const nPrices = priceCount(u.cat);
      const last = !col[i + 1] || col[i + 1]!.head;
      const off: Style = it.soldOut ? { textDecoration: "line-through", opacity: 0.5 } : {};
      return h(
        "div",
        { display: "flex", alignItems: "flex-start", padding: `${m.padY}px 0`, borderBottom: last ? "none" : `2px solid ${t.line}` },
        h(
          "div",
          { display: "flex", flexDirection: "column", flex: 1 },
          h(
            "div",
            { display: "flex", alignItems: "center", flexWrap: "wrap" },
            h("div", { display: "flex", fontSize: m.s, fontWeight: 700, lineHeight: 1.2, color: t.ink, ...off }, it.name),
            it.badge && !it.soldOut ? pill(it.badge, brand.accent, badgeInk) : null,
            it.soldOut ? pill("Uitverkocht", "#c62828", "#ffffff") : null,
          ),
          desc && it.description ? h("div", { display: "flex", fontSize: m.small, lineHeight: 1.3, color: t.muted, marginTop: 2, ...off }, it.description) : null,
        ),
        // Prijzen rechts, onder de koppen (klein/groot) als de categorie die heeft.
        ...Array.from({ length: nPrices }, (_, k) => {
          // Eén prijs bij meerdere koppen: in de laatste kolom.
          const p = it.prices.length === 1 && nPrices > 1 ? (k === nPrices - 1 ? it.prices[0] : undefined) : it.prices[k];
          return h(
            "div",
            { display: "flex", justifyContent: "flex-end", width: pw, flexShrink: 0, fontSize: m.s, fontWeight: 700, lineHeight: 1.2, color: t.heading, whiteSpace: "nowrap", ...off },
            p === undefined ? "" : formatPrice(p, euro),
          );
        }),
      );
    };
    const columns = h(
      "div",
      { display: "flex", width: area.w, flexGrow: 1 },
      ...Array.from({ length: n }, (_, c) =>
        h("div", { display: "flex", flexDirection: "column", width: colW, flexShrink: 0, marginLeft: c ? area.gapX : 0 }, ...(cols[c] ?? []).map((u, i, col) => unit(u, i, col))),
      ),
    );
    const body = textBlock(
      t,
      { flexGrow: 1, alignSelf: "stretch" },
      header,
      columns,
      overflow ? named(TOO_MUCH, h("div", { display: "flex", fontSize: 26, color: t.muted, marginTop: 12 }, "Niet alles past op deze dia: kies minder categorieën of maak een tweede menudia.")) : null,
    );
    if (t.portrait) return page(t, brand, image ? framed(t, image, { width: "100%", height: photoH, flexShrink: 0, marginBottom: 50 }) : null, body);
    return page(t, brand, body, image ? framed(t, image, { width: photoW, flexShrink: 0, marginLeft: 60 }) : null);
  },
};

// ---------- Live webpagina ----------

const webZoom: FieldDef = {
  name: "zoom",
  label: "Zoom",
  kind: "select",
  help: "Groter maakt tekst op de tv beter leesbaar; er past dan minder van de pagina op het scherm.",
  options: [
    ["100", "100%"],
    ["125", "125%"],
    ["150", "150%"],
    ["200", "200%"],
    ["75", "75%"],
  ],
};
const webWithout: FieldDef = {
  name: "without_browser",
  label: "Op spelers zonder browser",
  kind: "select",
  help: "Een Pi Zero kan geen webpagina's tonen. Hij kan een momentopname laten zien die de server regelmatig maakt, of de dia overslaan.",
  options: [
    ["momentopname", "Momentopname tonen"],
    ["overslaan", "Dia overslaan"],
  ],
};
const webRefresh: FieldDef = {
  name: "refresh",
  label: "Momentopname verversen",
  kind: "select",
  help: "Hoe vaak de server een nieuwe momentopname maakt. Spelers met een browser tonen de pagina altijd live.",
  options: [
    ["15", "Elk kwartier"],
    ["5", "Elke 5 minuten"],
    ["30", "Elk half uur"],
    ["60", "Elk uur"],
    ["240", "Elke vier uur"],
  ],
};
const webWait: FieldDef = {
  name: "wait",
  label: "Wachten na laden",
  kind: "select",
  help: "Hoe lang de server na het laden wacht met de momentopname. Langer voor dashboards (Power BI) die zich na het laden nog opbouwen.",
  options: [
    ["5", "5 seconden"],
    ["2", "2 seconden"],
    ["10", "10 seconden"],
    ["20", "20 seconden"],
  ],
};

/** Hostnaam van een adres voor op de plaatshouder, of het adres zelf als het niet te lezen is. */
function hostOf(raw: string | undefined): string {
  try {
    return new URL((raw ?? "").trim()).hostname || (raw ?? "");
  } catch {
    return (raw ?? "").trim();
  }
}

const webpagina: TemplateDef = {
  id: "webpagina",
  label: "Live webpagina",
  description:
    "Een webpagina over het hele scherm, zoals een dashboard (Power BI \"publiceren op internet\"), een rooster of je eigen website. Spelers met een browser tonen hem live; andere spelers een momentopname.",
  feed: "web",
  initial: { url: "" },
  fields: [
    { name: "url", label: "Adres van de pagina", kind: "text", required: true, placeholder: "https://…", help: "De pagina moet zonder inloggen te openen zijn." },
    webZoom,
    webWithout,
    webRefresh,
    webWait,
  ],
  // Plaatshouder: in de editor, en op de tv als de server geen momentopname kan maken.
  build(f, images, brand, data) {
    const t = theme({}, images, brand, brand.primary);
    const error = data?.webError;
    return screen(
      t,
      h(
        "div",
        { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", position: "absolute", top: 0, left: 0, width: t.w, height: t.h, color: "#ffffff" },
        img(WEB_ICON, { width: 220, height: 220, marginBottom: 50 }),
        h("div", { display: "flex", fontFamily: t.headFont, fontSize: 84, fontWeight: 700, marginBottom: 24 }, "Live webpagina"),
        h("div", { display: "flex", fontSize: 48, opacity: 0.9, textAlign: "center", maxWidth: t.w - 2 * t.padX }, hostOf(f.url) || "Vul het adres van de pagina in"),
        h("div", { display: "flex", fontSize: 32, opacity: 0.75, marginTop: 40, textAlign: "center", maxWidth: t.w - 2 * t.padX }, error ?? "Spelers met een browser tonen deze pagina live."),
      ),
    );
  },
};

const WEB_ICON = `data:image/svg+xml;base64,${Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19"/><path d="M12 2.5c2.6 2.6 4 6 4 9.5s-1.4 6.9-4 9.5c-2.6-2.6-4-6-4-9.5s1.4-6.9 4-9.5z"/></svg>`,
).toString("base64")}`;

// ---------- Canva ----------

const canva: TemplateDef = {
  id: "canva",
  label: "Canva",
  description: "Een ontwerp uit Canva, via de insluitlink. Pas je het in Canva aan, dan verandert het scherm vanzelf mee.",
  feed: "web",
  fields: [
    {
      name: "url",
      label: "Link van het ontwerp",
      kind: "text",
      required: true,
      placeholder: "https://www.canva.com/design/…/view?embed",
      help: "Open het ontwerp in Canva en kies Delen > Meer > Insluiten. Kopieer de link voor slim insluiten en plak hem hier. Iedereen met die link kan het ontwerp bekijken.",
    },
    webWithout,
    webRefresh,
    webWait,
  ],
  // Verder is het een gewone webpagina-dia: de link wordt bij het opslaan omgezet naar het adres dat alleen het ontwerp toont.
  clean(f) {
    const { link_error: _, ...rest } = f;
    const link = canvaLink(f.url);
    return "url" in link ? { ...rest, url: link.url } : { ...rest, url: "", link_error: link.error };
  },
  build(f, images, brand, data) {
    const t = theme({}, images, brand, brand.primary);
    const text = !f.url ? f.link_error || "Plak de link van je Canva-ontwerp" : (data?.webError ?? "De link is goed. Na het opslaan maakt de server een voorbeeld van het ontwerp.");
    return screen(
      t,
      h(
        "div",
        { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", position: "absolute", top: 0, left: 0, width: t.w, height: t.h, color: "#ffffff" },
        h("div", { display: "flex", fontFamily: t.headFont, fontSize: 84, fontWeight: 700, marginBottom: 30 }, "Canva-ontwerp"),
        h("div", { display: "flex", justifyContent: "center", fontSize: 40, lineHeight: 1.35, opacity: 0.9, textAlign: "center", maxWidth: Math.min(1300, t.w - 2 * t.padX) }, text),
      ),
    );
  },
};

// ---------- Instagram ----------

const igLayout: FieldDef = {
  name: "layout",
  label: "Indeling",
  kind: "select",
  options: [
    ["groot", "Eén bericht tegelijk, met tekst"],
    ["raster", "Foto's naast elkaar"],
  ],
};
const igCount: FieldDef = {
  name: "count",
  label: "Aantal berichten",
  kind: "select",
  help: "De nieuwste berichten. Bij één bericht tegelijk geldt de duur van de dia per bericht.",
  options: [
    ["6", "6"],
    ["1", "1"],
    ["3", "3"],
    ["4", "4"],
    ["8", "8"],
  ],
};
const igDate: FieldDef = {
  name: "show_date",
  label: "Datum bij het bericht",
  kind: "select",
  showIf: { field: "layout", values: ["groot"] },
  options: [
    ["ja", "Tonen"],
    ["nee", "Niet tonen"],
  ],
};
const igRefresh: FieldDef = {
  name: "refresh",
  label: "Verversen",
  kind: "select",
  help: "Hoe vaak de server kijkt of er nieuwe berichten zijn. Een verwijderd bericht verdwijnt dan ook.",
  options: [
    ["60", "Elk uur"],
    ["30", "Elk half uur"],
    ["180", "Elke drie uur"],
  ],
};

/** Toont deze Instagram-dia de berichten één voor één? */
export const oneByOne = (f: SlideFields) => pick(f, igLayout) === "groot";

const instagram: TemplateDef = {
  id: "instagram",
  label: "Instagram",
  description: "De nieuwste berichten van je eigen Instagram-account. Ververst vanzelf. Een beheerder koppelt het account bij Instellingen > Koppelingen.",
  feed: "instagram",
  initial: { title: "Volg ons op Instagram" },
  fields: [
    { name: "title", label: "Titel", kind: "text", placeholder: "Volg ons op Instagram" },
    igLayout,
    igCount,
    { name: "hashtag", label: "Alleen met deze hashtag (optioneel)", kind: "text", placeholder: "#opdetv", help: "Handig om zelf te kiezen wat er op het scherm komt: alleen berichten met deze hashtag in de tekst." },
    igDate,
    igRefresh,
    ...pageStyleFields,
  ],
  build(f, images, brand, data) {
    const t = theme(f, images, brand, LIGHT_BG);
    const ig = data?.instagram;
    const heading = (size: number, style: Style = {}) =>
      f.title ? h("div", { display: "flex", fontFamily: t.headFont, fontSize: size, fontWeight: 700, color: t.heading, lineHeight: 1.1, ...style }, f.title) : null;
    if (!ig || ig.error || !ig.posts.length) {
      return page(t, brand, textBlock(t, { width: "100%", alignSelf: "flex-start" }, heading(84, { marginBottom: 40 }), h("div", { display: "flex", fontSize: 46, lineHeight: 1.35, color: t.muted }, ig?.error ?? "De berichten worden opgehaald…")));
    }
    const account = (size: number) => h("div", { display: "flex", fontSize: size, fontWeight: 700, color: t.muted }, `@${ig.username}`);
    // Ruimte binnen de marges (zie page), en binnen het vlak achter de tekst als dat aan staat.
    const inW = t.w - 2 * t.padX - (t.sideBar ? 28 : 0);
    const inH = t.h - padY(t) - (t.footer ? t.footerH : 0);

    if (oneByOne(f)) {
      const post = ig.posts[ig.show ?? 0] ?? ig.posts[0]!;
      const photo = t.portrait
        ? framed(t, post.image, { width: inW, height: Math.round(inH * 0.6), flexShrink: 0, marginBottom: 50 })
        : framed(t, post.image, { width: Math.round(inH * 0.95), height: inH, flexShrink: 0, marginRight: 80 });
      const size = fitFontSize(post.caption.length, t.portrait ? 44 : 48, 32);
      const text = textBlock(
        t,
        t.portrait ? { alignSelf: "stretch" } : { flexGrow: 1, flexShrink: 1, flexBasis: 0, alignSelf: "center" },
        heading(t.portrait ? 60 : 64, { marginBottom: 12 }),
        account(38),
        post.caption ? h("div", { display: "flex", flexDirection: "column", marginTop: 36 }, paragraphs(post.caption, size, t)) : null,
        post.date && pick(f, igDate) === "ja" ? h("div", { display: "flex", fontSize: 32, color: t.muted, marginTop: 20 }, post.date) : null,
      );
      return page(t, brand, photo, text);
    }

    // Raster: liggend hoogstens vier naast elkaar, staand twee.
    const n = ig.posts.length;
    const cols = t.portrait ? (n <= 3 ? 1 : 2) : n <= 4 ? n : Math.ceil(n / 2);
    const rows = Math.ceil(n / cols);
    const gap = 28;
    const [padW, padH] = t.panel ? [128, 112] : [0, 0];
    const headH = 130;
    const w = Math.floor((inW - padW - gap * (cols - 1)) / cols);
    const cell = Math.floor((inH - padH - headH - gap * (rows - 1)) / rows);
    return page(
      t,
      brand,
      textBlock(
        t,
        { width: "100%", alignSelf: "flex-start" },
        h("div", { display: "flex", alignItems: "center", justifyContent: "space-between", height: headH - 30, marginBottom: 30 }, heading(t.portrait ? 56 : 72) ?? h("div", { display: "flex" }), account(t.portrait ? 32 : 40)),
        ...Array.from({ length: rows }, (_, r) =>
          h(
            "div",
            { display: "flex", justifyContent: "center", marginTop: r ? gap : 0 },
            ...ig.posts.slice(r * cols, (r + 1) * cols).map((p, i) => framed(t, p.image, { width: w, height: cell, flexShrink: 0, marginLeft: i ? gap : 0 })),
          ),
        ),
      ),
    );
  },
};

// ---------- Aftellen ----------

const countUnit: FieldDef = {
  name: "unit",
  label: "Tellen in",
  kind: "select",
  options: [
    ["dagen", "Dagen"],
    ["nachtjes", "Nachtjes slapen"],
  ],
};
const countShowDate: FieldDef = {
  name: "show_date",
  label: "Datum eronder",
  kind: "select",
  options: [
    ["ja", "Tonen"],
    ["nee", "Niet tonen"],
  ],
};

/** 'YYYY-MM-DD' als "zaterdag 17 januari". */
function longDate(day: string): string {
  return new Intl.DateTimeFormat("nl-NL", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${day}T00:00:00Z`));
}

const aftellen: TemplateDef = {
  id: "aftellen",
  label: "Aftellen",
  description: "Telt de dagen af tot een datum, bijvoorbeeld \"Nog 5 dagen tot diplomazwemmen\". Klopt elke dag vanzelf en verdwijnt na de datum.",
  daily: true,
  fields: [
    { name: "event", label: "Waar tel je naar af?", kind: "text", required: true, placeholder: "diplomazwemmen", help: "Komt achter \"Nog 5 dagen tot\". Bijvoorbeeld: diplomazwemmen, de zomervakantie." },
    { name: "date", label: "Datum", kind: "date", required: true, help: "Na deze dag verdwijnt de dia vanzelf van het scherm." },
    { name: "today_text", label: "Tekst op de dag zelf", kind: "text", placeholder: "Vandaag is het zover!" },
    { name: "body", label: "Kleine tekst (optioneel)", kind: "text" },
    countUnit,
    countShowDate,
    ...pageStyleFields,
  ],
  build(f, images, brand, data) {
    const t = theme(f, images, brand, brand.primary);
    const today = data?.today;
    const left = isDay(f.date) && today ? daysUntil(f.date, today) : null;
    const event = f.event || "…";
    const line = (text: string, size: number, style: Style = {}) =>
      h("div", { display: "flex", justifyContent: "center", textAlign: "center", maxWidth: t.w - 2 * t.padX - (t.panel ? 128 : 0) - 60, fontSize: size, lineHeight: 1.2, color: t.ink, ...style }, text);
    const heading: Style = { fontFamily: t.headFont, fontWeight: 700, lineHeight: 1.1, color: t.heading };
    const big = (text: string) => line(text, fitFontSize(text.length * 3, t.portrait ? 110 : 130, 64), heading);
    const sub = left !== null && left >= 0 ? [left > 0 && pick(f, countShowDate) === "ja" ? longDate(f.date!) : "", f.body ?? ""].filter(Boolean) : [];
    let content: Array<El | null>;
    if (left === null) content = [big("Kies een datum")];
    else if (left < 0) content = [big("Deze datum is voorbij"), line("De dia staat niet meer op het scherm.", 48, { marginTop: 40 })];
    else if (left === 0) {
      content = [big(f.today_text || "Vandaag is het zover!"), f.today_text ? null : line(event, fitFontSize(event.length * 3, 72, 44), { marginTop: 40, fontWeight: 700 })];
    } else {
      const one = left === 1;
      const unit = pick(f, countUnit) === "nachtjes" ? (one ? "nachtje slapen tot" : "nachtjes slapen tot") : one ? "dag tot" : "dagen tot";
      const eventSize = fitFontSize(event.length * 3, t.portrait ? 88 : 96, 48);
      // Het getal zo groot als past, ook als de tekst eronder over meer regels loopt.
      const textW = t.w - 2 * t.padX - (t.panel ? 128 : 0) - 60;
      const free = t.h - (t.small ? padY(t) : 170) - (t.footer ? t.footerH : 0) - (t.panel ? 112 : 0);
      const rest = 2 * 64 * 1.2 + linesFor(event, eventSize, textW * 0.9, true) * eventSize * 1.1 + 12 + sub.reduce((n, s) => n + linesFor(s, 44, textW) * 44 * 1.2 + 10, 32);
      const count = String(left);
      const size = Math.round(Math.max(160, Math.min(t.portrait ? 480 : 400, free - rest, textW / (count.length * 0.65))));
      content = [
        line("Nog", 64, { fontWeight: 700 }),
        line(count, size, { ...heading, lineHeight: 1 }),
        line(unit, 64, { fontWeight: 700 }),
        line(event, eventSize, { ...heading, marginTop: 12 }),
      ];
    }
    return page(
      t,
      brand,
      h(
        "div",
        { display: "flex", flexGrow: 1, alignItems: "center", justifyContent: "center" },
        textBlock(t, { alignItems: "center" }, ...content, ...sub.map((s, i) => line(s, fitFontSize(s.length * 2, 44, 32), { color: t.muted, marginTop: i ? 10 : 32 }))),
      ),
    );
  },
};

// ---------- QR-code ----------

/** Langere teksten geven een code met zulke kleine blokjes dat een telefoon hem vanaf een afstand niet meer leest. */
export const MAX_QR_CHARS = 300;

/** Wat er in de QR-code komt. Een adres zonder https:// ervoor krijgt dat, anders opent een telefoon het niet. */
export function qrText(raw: string | undefined): string {
  const text = (raw ?? "").trim();
  return /^(?![\w.+-]+@)([a-z0-9-]+\.)+[a-z]{2,}([/?#:]\S*)?$/i.test(text) ? `https://${text}` : text;
}

/** De QR-code als SVG, zwart op wit met de verplichte witte rand van vier blokjes. */
export function qrSvg(text: string): string {
  const { size, data } = QRCode.create(text, { errorCorrectionLevel: "M" }).modules;
  let path = "";
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (data[y * size + x]) path += `M${x + 4} ${y + 4}h1v1h-1z`;
  const n = size + 8;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#ffffff"/><path d="${path}" fill="#000000"/></svg>`;
}

const qrShowUrl: FieldDef = {
  name: "show_url",
  label: "Adres onder de code",
  kind: "select",
  help: "Handig voor wie niet kan scannen.",
  options: [
    ["ja", "Tonen"],
    ["nee", "Niet tonen"],
  ],
};

const qr: TemplateDef = {
  id: "qr",
  label: "QR-code",
  description: "Tekst met een grote QR-code die Dialoop zelf maakt, bijvoorbeeld naar je website, inschrijfformulier of reserveringspagina.",
  initial: { title: "Scan de code" },
  fields: [
    { name: "url", label: "Link in de QR-code", kind: "text", required: true, placeholder: "https://www.voorbeeld.nl/inschrijven", help: `Een webadres of andere tekst, hoogstens ${MAX_QR_CHARS} tekens. Hoe korter, hoe makkelijker te scannen.` },
    { name: "title", label: "Titel", kind: "text", placeholder: "Scan de code" },
    { name: "body", label: "Tekst", kind: "textarea", help: "Vertel wat je krijgt als je scant. Een witregel begint een nieuwe alinea." },
    qrShowUrl,
    ...pageStyleFields,
  ],
  build(f, images, brand) {
    const t = theme(f, images, brand, LIGHT_BG);
    const text = qrText(f.url);
    const problem = !text ? "Vul een link in" : text.length > MAX_QR_CHARS ? `De link is te lang (hoogstens ${MAX_QR_CHARS} tekens)` : null;
    const side = t.portrait ? 800 : 640;
    const shown = text.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
    // Lange adressen (en andere tekst dan een adres) leest niemand over; die blijven weg.
    const caption = !problem && /^https?:/i.test(text) && shown.length <= 60 && pick(f, qrShowUrl) === "ja" ? shown : null;
    const code = h(
      "div",
      { display: "flex", flexDirection: "column", alignItems: "center", flexShrink: 0, width: side, alignSelf: "center" },
      problem
        ? h("div", { display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center", width: side, height: side, padding: 60, backgroundColor: "#ffffff", color: MUTED, fontSize: 44 }, problem)
        : img(`data:image/svg+xml;base64,${Buffer.from(qrSvg(text)).toString("base64")}`, { width: side, height: side, borderRadius: Math.min(t.frame.radius, 32) }),
      caption
        ? h("div", { display: "flex", justifyContent: "center", textAlign: "center", width: side, marginTop: 24, fontSize: Math.min(40, Math.floor(side / (caption.length * 0.56))), fontWeight: 700, color: t.ink }, caption)
        : null,
    );
    const body = f.body ?? "";
    const words =
      f.title || body
        ? textBlock(
            t,
            t.portrait ? { alignSelf: "stretch", marginBottom: 60 } : { flexGrow: 1, flexShrink: 1, flexBasis: 0, marginRight: 80, alignSelf: "center" },
            f.title ? title(f.title, t) : null,
            body ? paragraphs(body, fitFontSize(body.length, 50, 32), t) : null,
          )
        : null;
    // Zonder tekst staat de code in het midden.
    return page(t, brand, words, words ? code : h("div", { display: "flex", flexGrow: 1, justifyContent: "center" }, code));
  },
};

// ---------- Pdf ----------

const pdfFit: FieldDef = {
  name: "fit",
  label: "Als de pagina niet precies past",
  kind: "select",
  help: "Een liggende pagina past het best op een liggend scherm. Op een staande A4 zijn de letters op een liggende tv klein.",
  options: [
    ["passend", "Hele pagina tonen, met de achtergrond eromheen"],
    ["vullen", "Hele scherm vullen (randen vallen weg)"],
  ],
};

const pdf: TemplateDef = {
  id: "pdf",
  label: "Pdf",
  description: "Een pdf over het hele scherm, bijvoorbeeld een poster, rooster of folder. Meerdere pagina's komen na elkaar.",
  pdf: true,
  fields: [
    { name: "pdf", label: "Pdf-bestand", kind: "pdf", required: true },
    { name: "pages", label: "Welke pagina's", kind: "text", placeholder: "Alle", help: "Bijvoorbeeld 1 of 1-3, 5. Leeg = alle pagina's." },
    pdfFit,
    bgMode, bgColor, bgColor2, bgDirection, bgImage, bgDim,
  ],
  build(f, images, brand) {
    const t = theme(f, images, brand, brand.primary);
    const full: Style = { position: "absolute", top: 0, left: 0, width: t.w, height: t.h };
    if (images.pdf) return screen(t, img(images.pdf, { ...full, objectFit: pick(f, pdfFit) === "vullen" ? "cover" : "contain" }));
    return screen(t, h("div", { ...full, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 72, fontWeight: 700 }, "Kies een pdf"));
  },
};

const freeMedia: FieldDef[] = [
  ...IMAGE_SLOTS.map((name, i): FieldDef => ({ name, label: `Afbeelding ${i + 1}`, kind: "image" })),
  { name: "video", label: "Video", kind: "video" },
];

/** Opmaak van een vrije dia. Een vlak achter de tekst maak je daar zelf, dus die keuze telt niet mee. */
function freeTheme(f: SlideFields, images: ResolvedImages, brand: Brand): Theme {
  return theme({ ...f, [panel.name]: "geen" }, images, brand, LIGHT_BG);
}

/** Wat de editor nodig heeft om onderdelen tijdens het slepen te tekenen zoals op de dia. */
export function freeStage(f: SlideFields, images: ResolvedImages, brand: Brand) {
  const t = freeTheme(f, images, brand);
  return { ink: t.ink, heading: t.heading, line: t.line, frame: t.frame, footerTop: t.footer ? ((t.h - t.footerH) * freeCanvas(t.portrait).h) / t.h : null, primary: brand.primary, accent: brand.accent, orgName: brand.orgName };
}

/** Kleuren voor tekst op een vrije dia; "auto" kijkt naar het vlak waar de tekst op ligt. */
function freeColors(items: FreeItem[], i: number, t: Theme, brand: Brand) {
  const fixed = (c: string, auto: string) => ({ auto, hoofdkleur: brand.primary, accent: brand.accent, wit: "#ffffff", donker: INK })[c] ?? c;
  const it = items[i]!;
  const behind = shapeBehind(items, i);
  const light = behind ? luminance(fixed(behind.color, brand.accent)) < 0.3 : t.ink === "#ffffff";
  const ink = fixed(it.color, light ? "#ffffff" : INK);
  return {
    ink,
    heading: it.color === "auto" ? (light ? "#ffffff" : brand.primary) : ink,
    line: light ? "rgba(255,255,255,0.35)" : "#dde3ea",
    fill: fixed(it.color, brand.accent),
  };
}

const ALIGN = { links: ["flex-start", "left"], midden: ["center", "center"], rechts: ["flex-end", "right"] } as const;
const VALIGN = { boven: "flex-start", midden: "center", onder: "flex-end" } as const;

/** De binnenkant van het kader om een afbeelding of video op een vrije dia. */
function freeFrame(it: FreeItem, t: Theme): { radius: number; border: number } {
  if (!it.frame) return { radius: 0, border: 0 };
  // Een rand die niet in een klein vak past, wordt dunner (even, want de video ligt erbinnen).
  const border = Math.min(t.frame.border, even(Math.min(it.w, it.h) / 8));
  return { radius: Math.min(t.frame.radius, Math.floor(Math.min(it.w, it.h) / 2)), border };
}

function freeElement(items: FreeItem[], i: number, t: Theme, images: ResolvedImages, brand: Brand): El | null {
  const it = items[i]!;
  const box: Style = { display: "flex", position: "absolute", left: it.x, top: it.y, width: it.w, height: it.h };
  const c = freeColors(items, i, t, brand);
  switch (it.type) {
    case "title":
    case "text": {
      const head = it.type === "title";
      const [justifyContent, textAlign] = ALIGN[it.align];
      return h(
        "div",
        {
          ...box,
          flexDirection: "column",
          justifyContent: VALIGN[it.valign],
          fontFamily: head ? t.headFont : t.font,
          fontWeight: head || it.bold ? 700 : 400,
          fontSize: it.size,
          lineHeight: head ? 1.1 : 1.35,
          color: head ? c.heading : c.ink,
        },
        // Een lege regel is een halve regel wit, net als tussen alinea's op de andere dia's.
        ...it.text.split("\n").map((l) =>
          l.trim()
            ? h("div", { display: "flex", flexShrink: 0, width: it.w, justifyContent, textAlign, wordBreak: "break-word" }, l.trim())
            : h("div", { display: "flex", flexShrink: 0, height: Math.round(it.size * 0.5) }),
        ),
      );
    }
    case "list":
      return h(
        "div",
        { ...box, flexDirection: "column", justifyContent: VALIGN[it.valign] },
        listRows(parseLines(it.text), { size: it.size, leftW: Math.round(it.w * (t.small ? SMALL_LEFT : 0.307)), stack: (it.w * freeCanvas(t.portrait).w) / t.w < 1000, left: c.heading, right: c.ink, line: c.line, bullet: brand.accent }),
      );
    case "shape": {
      const radius = { huisstijl: t.frame.radius, recht: 0, rond: 9999 }[it.corners];
      return h("div", { ...box, backgroundColor: c.fill, opacity: it.opacity / 100, borderRadius: Math.min(radius, Math.floor(Math.min(it.w, it.h) / 2)) });
    }
    case "logo": {
      if (!brand.logo) return h("div", { ...box, alignItems: "center", fontFamily: t.headFont, fontWeight: 700, fontSize: Math.round(it.h * 0.5), color: c.heading }, brand.orgName);
      const pad = it.badge ? Math.round(it.h * 0.1) : 0;
      return h(
        "div",
        { ...box, ...(it.badge ? { backgroundColor: "#ffffff", borderRadius: Math.round(it.h / 5) } : {}) },
        img(brand.logo, { position: "absolute", left: pad * 2, top: pad, width: Math.max(1, it.w - pad * 4), height: Math.max(1, it.h - pad * 2), objectFit: "contain" }),
      );
    }
    default: {
      // Zonder gekozen afbeelding of video komt er niets op de tv; de editor laat wel een leeg vak zien.
      const src = it.type === "video" ? images.video : it.src && images[it.src];
      if (!src) return null;
      const { radius, border } = freeFrame(it, t);
      const contain = it.fit === "passend";
      const inner: Style = { width: it.w - 2 * border, height: it.h - 2 * border, borderRadius: Math.max(0, radius - border) };
      return h(
        "div",
        {
          ...box,
          borderRadius: radius,
          ...(border ? { backgroundColor: t.frame.borderColor } : {}),
          // Een passende afbeelding heeft lege randen; daar hoort geen schaduw om een onzichtbaar vak.
          ...(it.frame && t.frame.shadow && (!contain || border || it.type === "video") ? { boxShadow: "0 18px 50px rgba(0,0,0,0.35)" } : {}),
        },
        h(
          "div",
          { display: "flex", position: "absolute", left: border, top: border, overflow: "hidden", ...inner, ...(contain && (border || it.type === "video") ? { backgroundColor: brand.primary } : {}) },
          img(src, { ...inner, objectFit: contain ? "contain" : "cover" }),
        ),
      );
    }
  }
}

/** Tekst of een lijst op een vrije dia zonder vaste hoogte, om te meten hoe hoog die wordt (zie measureHeight in render.ts). */
export function freeText(it: FreeItem, brand: Brand): El {
  const el = freeElement([it], 0, freeTheme({}, {}, brand), {}, brand)!;
  const { height, position, left, top, ...style } = el.props.style as Style;
  return { ...el, props: { ...el.props, style } };
}

/** De onderdelen van een vrije dia op de maat van het vlak; de indeling zelf staat altijd in tv-maten (freeCanvas). */
function freeItems(f: SlideFields, t: Theme): FreeItem[] {
  const items = itemsFor(f.layout, t.portrait);
  const k = t.w / freeCanvas(t.portrait).w;
  if (k === 1) return items;
  return items.map((i) => ({ ...i, x: Math.round(i.x * k), y: Math.round(i.y * k), w: Math.max(1, Math.round(i.w * k)), h: Math.max(1, Math.round(i.h * k)), size: Math.round(i.size * k) }));
}

const vrij: TemplateDef = {
  id: "vrij",
  label: "Vrij indelen",
  description: "Zelf titel, tekst, afbeeldingen, video, logo en vlakken op de dia slepen. Voor als de andere soorten niet passen.",
  initialFor: (portrait) => ({ layout: initialLayout(portrait) }),
  fields: [{ name: "layout", label: "Indeling", kind: "layout" }, ...freeMedia, ...pageStyleFields.filter((f) => f !== panel)],
  clean: cleanFreeFields,
  videoFit: (f) => itemsFor(f.layout, false).find((i) => i.type === "video")?.fit ?? "vullen",
  videoFrame(f, format) {
    const t = freeTheme(f, {}, { orgName: "", primary: "#000000", accent: "#000000", logo: null, ...format });
    const it = freeItems(f, t).find((i) => i.type === "video");
    if (!it) return { x: 0, y: 0, w: t.w, h: t.h, radius: 0 };
    const { radius, border: b } = freeFrame(it, t);
    return { x: it.x + b, y: it.y + b, w: it.w - 2 * b, h: it.h - 2 * b, radius: Math.max(0, radius - b) };
  },
  build(f, images, brand) {
    const t = freeTheme(f, images, brand);
    const items = freeItems(f, t);
    return screen(
      t,
      t.sideBar ? h("div", { display: "flex", position: "absolute", top: 0, left: 0, width: 28, height: t.footer ? t.h - t.footerH : t.h, backgroundColor: brand.accent }) : null,
      t.footer ? h("div", { display: "flex", position: "absolute", left: 0, bottom: 0, width: t.w, flexDirection: "column" }, footer(brand, t)) : null,
      ...items.map((_, i) => freeElement(items, i, t, images, brand)),
    );
  },
};

// ---------- Scherm in vakken ----------

/** Lichtkrant: `text` is één keer de tekst (met ruimte erachter), `box` waar hij doorheen schuift. */
export type TickerDef = { text: El; box: Omit<FrameBox, "radius">; color: string };

const zoneSide: FieldDef = {
  name: "side",
  label: "Wat staat er in het vak ernaast?",
  kind: "select",
  options: [
    ["agenda", "Agenda"],
    ["weer", "Weer"],
    ["nieuws", "Nieuws (RSS-feed)"],
    ["tekst", "Eigen tekst"],
  ],
};
const zonePlace: FieldDef = {
  name: "side_place",
  label: "Plek van dat vak",
  kind: "select",
  help: "Op een staand scherm staat het vak altijd onder de video of foto.",
  options: [
    ["rechts", "Rechts"],
    ["links", "Links"],
  ],
};
const zoneIf = (...values: string[]) => ({ field: "side", values });
const zoneRefresh: FieldDef = {
  name: "refresh",
  label: "Verversen",
  kind: "select",
  showIf: zoneIf("agenda", "weer", "nieuws"),
  help: "Verandert er iets, dan maakt de server de hele dia opnieuw en downloadt de speler hem. Kies bij een lange video dus liever niet te vaak.",
  options: [
    ["30", "Elk half uur"],
    ["15", "Elk kwartier"],
    ["60", "Elk uur"],
    ["180", "Elke drie uur"],
  ],
};

/** Waar de vakken staan. Liggend naast elkaar, staand onder elkaar; de lichtkrant altijd onderin. */
export function zoneBoxes(f: SlideFields, format: Format): { main: FrameBox; side: FrameBox; ticker: FrameBox | null } {
  const { w, h: hgt } = canvas(format);
  const bar = footerH(format);
  const ticker = tickerLines(f).length ? { x: 0, y: hgt - bar, w, h: bar, radius: 0 } : null;
  const bottom = ticker ? ticker.y : hgt;
  if (format.portrait) {
    const mainH = 608; // 16:9 over de hele breedte
    return { main: { x: 0, y: 0, w, h: mainH, radius: 0 }, side: { x: 0, y: mainH, w, h: bottom - mainH, radius: 0 }, ticker };
  }
  const sideW = format.small ? 540 : 600;
  const left = pick(f, zonePlace) === "links";
  return {
    main: { x: left ? sideW : 0, y: 0, w: w - sideW, h: bottom, radius: 0 },
    side: { x: left ? 0 : w - sideW, y: 0, w: sideW, h: bottom, radius: 0 },
    ticker,
  };
}

const tickerLines = (f: SlideFields) => (f.ticker ?? "").split(/\n+/).map((l) => l.trim()).filter(Boolean);

/** Kant van de lichtkrant waar de klok van de speler staat (met wat ruimte eromheen), of null. */
const CLOCK_W = 250;
function clockInTicker(clock: string | null | undefined): "links" | "rechts" | null {
  if (!clock || clock.startsWith("top")) return null;
  return clock === "bottom-left" ? "links" : "rechts";
}

function zoneTicker(f: SlideFields, brand: Brand, clock?: string | null): TickerDef | null {
  const bar = zoneBoxes(f, brand).ticker;
  if (!bar) return null;
  const spot = clockInTicker(clock);
  const box = { x: spot === "links" ? CLOCK_W + 4 : 0, y: bar.y, w: bar.w - (spot ? CLOCK_W + 4 : 0), h: bar.h };
  const color = luminance(brand.primary) > 0.5 ? INK : "#ffffff";
  const text = h(
    "div",
    { display: "flex", alignItems: "center", flexShrink: 0, height: bar.h, color, fontFamily: brand.fonts?.body ?? "Inter", fontSize: 52, fontWeight: 700, whiteSpace: "nowrap" },
    ...tickerLines(f).flatMap((line) => [
      h("div", { display: "flex", flexShrink: 0, marginLeft: 50, whiteSpace: "nowrap" }, line),
      h("div", { display: "flex", flexShrink: 0, width: 18, height: 18, borderRadius: 9, marginLeft: 50, backgroundColor: brand.accent }),
    ]),
  );
  return { text, box, color: brand.primary };
}

/** Neemt regels tot de hoogte vol is; `more` telt de rest. */
function takeFitting<T>(items: T[], height: number, need: (item: T, i: number) => number): T[] {
  let used = 0;
  const n = items.findIndex((it, i) => (used += need(it, i)) > height);
  return n < 0 ? items : items.slice(0, n);
}

/** Inhoud van het vak naast de video. `w` en `hgt` zijn de ruimte binnen de marges. */
function zoneContent(f: SlideFields, t: Theme, brand: Brand, data: LiveData | undefined, w: number, hgt: number): El[] {
  const side = pick(f, zoneSide);
  const big = t.portrait ? 1.3 : 1;
  const heading = f.side_title || { agenda: "Agenda", weer: `Het weer in ${data?.weather?.place || f.place || "…"}`, nieuws: "Laatste nieuws", tekst: "" }[side]!;
  let headSize = Math.round(60 * big);
  while (headSize > 42 && linesFor(heading, headSize, w, true) > 1) headSize -= 2;
  const headH = heading ? linesFor(heading, headSize, w, true) * headSize * 1.1 + 52 : 0;
  const header = heading
    ? h("div", { display: "flex", flexShrink: 0, fontFamily: t.headFont, fontSize: headSize, fontWeight: 700, lineHeight: 1.1, color: t.heading, paddingBottom: 18, marginBottom: 28, borderBottom: `6px solid ${brand.accent}` }, heading)
    : null;
  const avail = hgt - headH;
  const note = (text: string) => h("div", { display: "flex", fontSize: Math.round(36 * big), lineHeight: 1.35, color: t.muted }, text);
  const done = (...els: Array<El | null>) => [header, ...els].filter((e): e is El => !!e);

  if (side === "tekst") {
    const body = f.side_body ?? "";
    const parts = body.split(/\n+/).map((p) => p.trim()).filter(Boolean);
    let size = Math.round(48 * big);
    while (size > 24 && parts.reduce((n, p) => n + linesFor(p, size, w) * size * 1.35 + size * 0.5, 0) > avail) size -= 2;
    return done(paragraphs(body, size, t));
  }

  if (side === "nieuws") {
    const news = data?.news;
    if (!news || news.error) return done(note(news?.error ?? "Het nieuws wordt opgehaald…"));
    const source = news.source ? h("div", { display: "flex", fontSize: 26, color: t.muted, marginTop: 20 }, news.source) : null;
    const room = avail - (source ? 56 : 0);
    const need = (size: number) => (it: NewsData["items"][number]) => (it.time ? size * 0.72 * 1.3 : 0) + linesFor(it.title, size, w, true) * size * 1.22 + size;
    let size = Math.round(42 * big);
    while (size > 32 && takeFitting(news.items, room, need(size)).length < Math.min(4, news.items.length)) size -= 2;
    const items = takeFitting(news.items, room, need(size));
    return done(
      ...items.map((it, i) =>
        h(
          "div",
          { display: "flex", flexDirection: "column", paddingBottom: Math.round(size * 0.48), marginBottom: Math.round(size * 0.48), borderBottom: i < items.length - 1 ? `2px solid ${t.line}` : "none" },
          it.time ? h("div", { display: "flex", fontSize: Math.round(size * 0.72), lineHeight: 1.3, color: t.muted }, it.time) : null,
          h("div", { display: "flex", fontSize: size, fontWeight: 700, lineHeight: 1.22 }, it.title),
        ),
      ),
      source,
    );
  }

  if (side === "weer") {
    const weather = data?.weather;
    if (!weather || weather.error) return done(note(weather?.error ?? "Het weer wordt opgehaald…"));
    const px = (n: number) => Math.round(n * big);
    const icon = (kind: string, night: boolean, size: number) => img(weatherIcon(kind, night), { width: size, height: size });
    const n = weather.now;
    const rowH = px(94);
    const days = weather.days.slice(0, Math.max(0, Math.floor((avail - px(290) - 50) / rowH)));
    return done(
      h(
        "div",
        { display: "flex", alignItems: "center", flexShrink: 0, height: px(180) },
        icon(n.kind, n.night, px(180)),
        h("div", { display: "flex", fontSize: px(130), fontWeight: 700, lineHeight: 1, color: t.heading, marginLeft: px(28) }, `${n.temp}°`),
      ),
      h("div", { display: "flex", flexShrink: 0, fontSize: px(42), fontWeight: 700, lineHeight: 1.2, marginTop: px(8) }, n.label),
      h("div", { display: "flex", flexShrink: 0, fontSize: px(30), lineHeight: 1.2, color: t.muted, marginBottom: px(8) }, `Windkracht ${n.wind}`),
      ...days.map((d) =>
        h(
          "div",
          { display: "flex", alignItems: "center", flexShrink: 0, height: rowH, borderTop: `2px solid ${t.line}` },
          h("div", { display: "flex", width: px(170), fontSize: px(36), fontWeight: 700, color: t.heading }, d.label),
          icon(d.kind, false, px(76)),
          h("div", { display: "flex", width: px(120), justifyContent: "flex-end", fontSize: px(44), fontWeight: 700 }, `${d.max}°`),
          h("div", { display: "flex", flex: 1, justifyContent: "flex-end", fontSize: px(32), color: t.muted }, `${d.min}°`),
        ),
      ),
      h("div", { display: "flex", fontSize: 24, color: t.muted, marginTop: 14 }, "Bron: MET Norway"),
    );
  }

  const cal = data?.agenda;
  if (!cal || cal.error) return done(note(cal?.error ?? "De agenda wordt opgehaald…"));
  const today = pick(f, agendaPeriod) === "1";
  const all = cal.days.flatMap((d) => d.items.map((it, i) => ({ ...it, day: i === 0 && !today ? d.label : "" })));
  if (!all.length) return done(note(today ? "Vandaag staan er geen afspraken meer in de agenda." : "Er staan geen afspraken in de agenda."));
  const need = (size: number) => (it: (typeof all)[number]) =>
    (it.day ? size * 0.8 * 1.3 + 22 : 0) + size * 0.8 * 1.3 + linesFor(it.title, size, w, true) * size * 1.2 + (it.location ? linesFor(it.location, size * 0.75, w) * size * 0.75 * 1.3 : 0) + size * 0.8 + 2;
  const room = avail - 50; // regel "En nog … afspraken"
  let size = Math.round(44 * big);
  while (size > 32 && takeFitting(all, room, need(size)).length < all.length) size -= 2;
  const items = takeFitting(all, room, need(size));
  const more = cal.more + all.length - items.length;
  return done(
    ...items.flatMap((it, i) => [
      it.day
        ? h("div", { display: "flex", flexShrink: 0, fontSize: Math.round(size * 0.8), lineHeight: 1.3, fontWeight: 700, textTransform: "uppercase", letterSpacing: 2, color: t.muted, marginTop: i ? 12 : 0, marginBottom: 10 }, it.day)
        : null,
      h(
        "div",
        { display: "flex", flexDirection: "column", flexShrink: 0, paddingBottom: Math.round(size * 0.4), marginBottom: Math.round(size * 0.4), borderBottom: i < items.length - 1 && !items[i + 1]!.day ? `2px solid ${t.line}` : "none" },
        h("div", { display: "flex", fontSize: Math.round(size * 0.8), lineHeight: 1.3, fontWeight: 700, color: t.heading }, it.time),
        h("div", { display: "flex", fontSize: size, lineHeight: 1.2, fontWeight: 700 }, it.title),
        it.location ? h("div", { display: "flex", fontSize: Math.round(size * 0.75), lineHeight: 1.3, color: t.muted }, it.location) : null,
      ),
    ]),
    more ? h("div", { display: "flex", fontSize: 30, color: t.muted }, `En nog ${more} ${more === 1 ? "afspraak" : "afspraken"}`) : null,
  );
}

const vakken: TemplateDef = {
  id: "vakken",
  label: "Scherm in vakken",
  description: "Een video of foto met de agenda, het weer, nieuws of tekst ernaast, en een lichtkrant onderin.",
  clockSpot: true,
  fields: [
    { name: "video", label: "Video in het grote vak", kind: "video", help: "Speelt zonder geluid. De dia duurt zo lang als de video, tenzij je hieronder een duur invult." },
    { name: "image", label: "Of een foto in het grote vak", kind: "image", help: "Wordt gebruikt als er geen video gekozen is." },
    { ...kaderFit, label: "Foto of video in het vak", options: [["vullen", "Vak helemaal vullen (randen vallen weg)"], ["passend", "Helemaal tonen, met de hoofdkleur eromheen"]] },
    zoneSide,
    zonePlace,
    { name: "side_title", label: "Titel van het vak (optioneel)", kind: "text", placeholder: "Agenda" },
    { name: "ical_url", label: "iCal-link van de agenda", kind: "text", placeholder: "https://calendar.google.com/calendar/ical/…/basic.ics", help: "Dezelfde link als bij een agendadia.", showIf: zoneIf("agenda") },
    { ...agendaPeriod, showIf: zoneIf("agenda") },
    { ...agendaLocation, showIf: zoneIf("agenda") },
    { name: "place", label: "Plaats", kind: "text", placeholder: "Drunen", help: "Een plaats in Nederland, of coördinaten zoals 51.68, 5.13.", showIf: zoneIf("weer") },
    { name: "feed_url", label: "Adres van de RSS-feed", kind: "text", placeholder: "https://www.nu.nl/rss/Algemeen", showIf: zoneIf("nieuws") },
    { name: "side_body", label: "Tekst in het vak", kind: "textarea", help: "Een witregel begint een nieuwe alinea.", showIf: zoneIf("tekst") },
    zoneRefresh,
    { name: "ticker", label: "Lichtkrant onderin (optioneel)", kind: "textarea", help: "Schuift door het beeld zolang deze dia te zien is. Elke regel is een eigen bericht. Leeg = geen lichtkrant." },
    bgMode, bgColor, bgColor2, bgDirection, bgImage, bgDim, textColor,
  ],
  feedFor(f) {
    const side = pick(f, zoneSide);
    if (side === "agenda") return { feed: "agenda", fields: { ...f, count: "8" } };
    if (side === "weer") return { feed: "weather", fields: { ...f, days: "7" } };
    return side === "nieuws" ? { feed: "news", fields: { ...f, count: "6" } } : null;
  },
  ticker: zoneTicker,
  videoFrame: (f, format) => zoneBoxes(f, format ?? {}).main,
  build(f, images, brand, data) {
    const t = theme(f, images, brand, LIGHT_BG);
    const { main, side, ticker } = zoneBoxes(f, brand);
    const at = (b: Omit<FrameBox, "radius">): Style => ({ display: "flex", position: "absolute", left: b.x, top: b.y, width: b.w, height: b.h, overflow: "hidden" });
    // De worker geeft bij een video een beeld uit die video mee als "video".
    const src = images.video ?? images.image ?? null;
    const mainEl = h(
      "div",
      { ...at(main), alignItems: "center", justifyContent: "center", backgroundColor: brand.primary, color: "#ffffff", fontSize: 56, fontWeight: 700 },
      src ? img(src, { width: main.w, height: main.h, objectFit: pick(f, kaderFit) === "passend" ? "contain" : "cover" }) : "Kies een video of foto",
    );
    // De klok staat in een hoek van het scherm: daar in het vak ruimte vrijhouden.
    const clock = data?.clock;
    const onSide = !!clock && (t.portrait || (clock.endsWith("left") ? side.x === 0 : side.x > 0));
    const pad = { x: t.portrait ? 64 : 48, top: onSide && clock!.startsWith("top") && !t.portrait ? 120 : 48, bottom: onSide && !clock!.startsWith("top") && !ticker ? 120 : 40 };
    const sideEl = h(
      "div",
      at(side),
      // De achtergrond hoort alleen bij dit vak.
      ...t.background.map((el) => ({ ...el, props: { ...el.props, style: { ...(el.props.style as Style), width: side.w, height: side.h } } })),
      h(
        "div",
        { display: "flex", flexDirection: "column", position: "absolute", top: pad.top, left: pad.x, width: side.w - 2 * pad.x, height: side.h - pad.top - pad.bottom, overflow: "hidden" },
        ...zoneContent(f, t, brand, data, side.w - 2 * pad.x, side.h - pad.top - pad.bottom),
      ),
    );
    const strip = zoneTicker(f, brand, clock);
    return h(
      "div",
      { display: "flex", position: "relative", width: t.w, height: t.h, fontFamily: t.font, color: t.ink, backgroundColor: brand.primary },
      mainEl,
      sideEl,
      ticker ? h("div", { ...at(ticker), backgroundColor: brand.primary }) : null,
      strip ? h("div", at(strip.box), strip.text) : null,
      // Streepje tussen de lichtkrant en de klok.
      ticker && strip && strip.box.w < ticker.w
        ? h("div", { display: "flex", position: "absolute", left: strip.box.x ? strip.box.x - 4 : strip.box.w, top: ticker.y + 30, width: 3, height: ticker.h - 60, backgroundColor: "rgba(255,255,255,0.4)" })
        : null,
    );
  },
};

export const templates: Record<string, TemplateDef> = { info, lijst, foto, mededeling, kader, vakken, vrij, menu, nieuws, weer, agenda, instagram, aftellen, qr, pdf, canva, webpagina, video };

export function getTemplate(id: string): TemplateDef {
  const t = templates[id];
  if (!t) throw new Error(`Onbekend sjabloon: ${id}`);
  return t;
}
