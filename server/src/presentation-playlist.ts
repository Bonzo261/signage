import type { Db } from "./db.js";
import { activeSlides, localNow, type PlaylistSlide } from "./playlist.js";
import { hasFooter, resolveFields, templates } from "./templates.js";
import { zoomOf } from "./webpage.js";

export type PlaylistRow = PlaylistSlide & {
  label: string;
  clip_sha: string | null;
  clip_duration_ms: number | null;
  /** De dia heeft de balk onderin; een klok "in de balk" komt daar dan in. */
  footer: boolean;
  /** De klok staat op deze dia (false: de klok is voor deze dia uitgezet). */
  show_clock: boolean;
  /** Live webpagina: adres, zoom en wat spelers zonder browser doen. De clip is de momentopname. */
  web: WebSlide | null;
  /** De clip is alleen een plaatshouder (geen momentopname gelukt). */
  clip_placeholder: boolean;
};

/** Klok van een presentatie: aan op alle dia's (behalve dia's waar hij uit staat) en de plek. */
export type PresentationClock = { enabled: boolean; position: string };

/** Plekken voor de klok, met de uitleg in de beheeromgeving. */
/** Overgang tussen dia's: de server rendert de fade in de clip zelf. */
export const TRANSITIONS: ReadonlyArray<[string, string]> = [
  ["fade", "Via zwart (rustig in- en uitfaden)"],
  ["direct", "Direct (meteen de volgende dia)"],
];

export const CLOCK_POSITIONS: ReadonlyArray<[string, string]> = [
  ["top-right", "Rechtsboven"],
  ["top-left", "Linksboven"],
  ["bottom-right", "Rechtsonder (boven de balk als de dia die heeft)"],
  ["bottom-left", "Linksonder (boven de balk als de dia die heeft)"],
  ["footer", "Midden in de balk onderin (dia zonder balk: rechtsonder)"],
];

export type WebSlide = { url: string; zoom: number; withoutBrowser: "momentopname" | "overslaan" };

type Row = PlaylistRow & { template: string; fields: Record<string, string>; slide_style: Record<string, string> | null };

/** Adres, zoom en keuze voor spelers zonder browser van een webpagina-dia; null voor andere dia's. */
export function webSlide(template: string, fields: Record<string, string>): WebSlide | null {
  if (templates[template]?.feed !== "web") return null;
  return { url: (fields.url ?? "").trim(), zoom: zoomOf(fields), withoutBrowser: fields.without_browser === "overslaan" ? "overslaan" : "momentopname" };
}

function withFooter(r: Row): PlaylistRow {
  const def = templates[r.template];
  const { template: _t, fields: _f, slide_style: _s, ...rest } = r;
  const fields = def ? resolveFields(def, r.slide_style ?? {}, r.fields ?? {}) : {};
  return { ...rest, footer: def ? hasFooter(def, fields) : false, web: webSlide(r.template, fields) };
}

/** Kan een speler met deze mogelijkheden de dia tonen, en hoe? */
export function webMode(s: Pick<PlaylistRow, "web" | "clip_placeholder">, capabilities: string[], orientation: string): "live" | "clip" | "overslaan" {
  if (!s.web) return "clip";
  // Live alleen liggend: een staand scherm krijgt de (gedraaide) momentopname.
  if (capabilities.includes("web") && orientation === "liggend" && /^https?:\/\//i.test(s.web.url)) return "live";
  return s.web.withoutBrowser === "overslaan" || s.clip_placeholder ? "overslaan" : "clip";
}

export type LoadedPlaylist = {
  /** Alle dia's met een clip, in volgorde; ook dia's die uit staan of nu niet aan de beurt zijn. */
  slides: PlaylistRow[];
  /** Spoedmelding die nu aan staat en waar een clip van is. */
  urgent: { slides: PlaylistRow[]; label: string; until: Date | null } | null;
  orientation: string;
  clock: PresentationClock;
};

/** Alles wat er van een presentatie op een scherm kan komen, nog zonder op tijd te kiezen. */
export async function loadPlaylist(db: Db, presentationId: string, orgId: string): Promise<LoadedPlaylist> {
  const { rows } = await db.query(
    `SELECT s.id, s.label, s.position, s.enabled, s.show_from, s.show_until, s.show_days, s.show_time_from, s.show_time_until,
            s.clip_sha, s.clip_duration_ms, s.clip_placeholder, s.show_clock, (s.id = p.urgent_slide_id AND (p.urgent_until IS NULL OR p.urgent_until > now())) AS urgent,
            p.urgent_until, p.orientation, p.clock_enabled, p.clock_position, s.template, s.fields, o.slide_style
       FROM slides s JOIN presentations p ON p.id = s.presentation_id JOIN organizations o ON o.id = s.org_id
      WHERE s.presentation_id = $1 AND s.org_id = $2`,
    [presentationId, orgId],
  );
  const all = (rows as Array<Row & { urgent: boolean; urgent_until: Date | null; orientation: string; clock_enabled: boolean; clock_position: string }>)
    .map((r) => ({ ...withFooter(r), urgent: r.urgent, urgent_until: r.urgent_until }))
    .filter((r) => r.clip_sha && r.clip_duration_ms)
    .sort((a, b) => a.position - b.position);
  const pres: { orientation?: string; clock_enabled?: boolean; clock_position?: string } | undefined =
    rows[0] ?? (await db.query("SELECT orientation, clock_enabled, clock_position FROM presentations WHERE id = $1", [presentationId])).rows[0];
  const urgent = all.filter((r) => r.urgent);
  return {
    slides: all,
    urgent: urgent[0] ? { slides: urgent, label: urgent[0].label, until: urgent[0].urgent_until } : null,
    orientation: pres?.orientation ?? "liggend",
    clock: { enabled: pres?.clock_enabled ?? false, position: pres?.clock_position ?? "footer" },
  };
}

/**
 * De dia's die een presentatie nu toont. Staat er een spoedmelding aan, dan alleen die dia
 * (ook als hij normaal uit staat of buiten zijn planning valt), zolang er een clip van is.
 * Met `everything` alle dia's met een clip, in volgorde (voor een deellink voor review).
 */
export async function currentPlaylist(
  db: Db,
  presentationId: string,
  orgId: string,
  timezone: string,
  opts: { everything?: boolean } = {},
): Promise<{ slides: PlaylistRow[]; urgent: { label: string; until: Date | null } | null; orientation: string; clock: PresentationClock }> {
  const { slides, urgent, orientation, clock } = await loadPlaylist(db, presentationId, orgId);
  // Voor een deellink "alle dia's": ook dia's die uit staan of nu niet aan de beurt zijn, zonder spoedmelding.
  if (opts.everything) return { slides, urgent: null, orientation, clock };
  if (urgent) return { slides: urgent.slides, urgent: { label: urgent.label, until: urgent.until }, orientation, clock };
  return { slides: activeSlides(slides, localNow(timezone)), urgent: null, orientation, clock };
}
