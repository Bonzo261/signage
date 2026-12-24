import type { Db } from "./db.js";
import { isDay } from "./countdown.js";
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
  /** Dia die elke dag anders is (aftellen): de datum waar deze clip bij hoort; anders null. */
  day: string | null;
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

type Row = PlaylistRow & { day_clips: Record<string, string>; template: string; fields: Record<string, string>; slide_style: Record<string, string> | null };

/** Adres, zoom en keuze voor spelers zonder browser van een webpagina-dia; null voor andere dia's. */
export function webSlide(template: string, fields: Record<string, string>): WebSlide | null {
  if (templates[template]?.feed !== "web") return null;
  return { url: (fields.url ?? "").trim(), zoom: zoomOf(fields), withoutBrowser: fields.without_browser === "overslaan" ? "overslaan" : "momentopname" };
}

function withFooter(r: Row): PlaylistRow {
  const def = templates[r.template];
  const { template: _t, fields: _f, slide_style: _s, day_clips: _d, ...rest } = r;
  const fields = def ? resolveFields(def, r.slide_style ?? {}, r.fields ?? {}) : {};
  return { ...rest, day: null, footer: def ? hasFooter(def, fields) : false, web: webSlide(r.template, fields) };
}

/** SQL-voorwaarde: de rij in `slides` gebruikt clip `$n`, gewoon of als clip van een van de komende dagen. */
export const usesClip = (n: number) => `(clip_sha = $${n} OR EXISTS (SELECT 1 FROM jsonb_each_text(day_clips) WHERE value = $${n}))`;

/**
 * Een dia die elke dag anders is, wordt één rij per datum met een eigen clip, die alleen op die
 * datum te zien is. Zonder clip voor een datum is de dia er die dag niet: liever geen dia dan een
 * verkeerd aantal dagen, en na de datum zelf ook niet meer. Andere dia's blijven zoals ze zijn.
 */
export function expandDays(r: Row): PlaylistRow[] {
  const row = withFooter(r);
  if (!templates[r.template]?.daily) return [row];
  return Object.keys(r.day_clips)
    .filter((day) => isDay(r.fields.date) && day <= r.fields.date)
    .filter((day) => (!r.show_from || r.show_from <= day) && (!r.show_until || r.show_until >= day))
    .sort()
    .map((day) => ({ ...row, day, clip_sha: r.day_clips[day]!, show_from: day, show_until: day }));
}

/** Kan een speler met deze mogelijkheden de dia tonen, en hoe? */
export function webMode(s: Pick<PlaylistRow, "web" | "clip_placeholder">, capabilities: string[], orientation: string): "live" | "clip" | "overslaan" {
  if (!s.web) return "clip";
  // Live niet op een staand scherm: dat krijgt de (gedraaide) momentopname.
  if (capabilities.includes("web") && !orientation.startsWith("staand") && /^https?:\/\//i.test(s.web.url)) return "live";
  return s.web.withoutBrowser === "overslaan" || s.clip_placeholder ? "overslaan" : "clip";
}

export type LoadedPlaylist = {
  /** Alle dia's met een clip, in volgorde; ook dia's die uit staan of nu niet aan de beurt zijn. */
  slides: PlaylistRow[];
  /** Hetzelfde, maar van een dia die elke dag anders is alleen de clip van vandaag, los van de planning. */
  today: PlaylistRow[];
  /** Spoedmelding die nu aan staat en waar een clip van is. */
  urgent: { slides: PlaylistRow[]; label: string; until: Date | null } | null;
  orientation: string;
  clock: PresentationClock;
};

/** Alles wat er van een presentatie op een scherm kan komen, nog zonder op tijd te kiezen. */
export async function loadPlaylist(db: Db, presentationId: string, orgId: string, timezone: string): Promise<LoadedPlaylist> {
  const { rows } = await db.query(
    `SELECT s.id, s.label, s.position, s.enabled, s.show_from, s.show_until, s.show_days, s.show_time_from, s.show_time_until,
            s.clip_sha, s.clip_duration_ms, s.clip_placeholder, s.day_clips, s.show_clock, (s.id = p.urgent_slide_id AND (p.urgent_until IS NULL OR p.urgent_until > now())) AS urgent,
            p.urgent_until, p.orientation, p.clock_enabled, p.clock_position, s.template, s.fields, o.slide_style
       FROM slides s JOIN presentations p ON p.id = s.presentation_id JOIN organizations o ON o.id = s.org_id
      WHERE s.presentation_id = $1 AND s.org_id = $2`,
    [presentationId, orgId],
  );
  const own = rows as Array<Row & { urgent: boolean; urgent_until: Date | null; orientation: string; clock_enabled: boolean; clock_position: string }>;
  const ready = (list: PlaylistRow[]) => list.filter((r) => r.clip_sha && r.clip_duration_ms).sort((a, b) => a.position - b.position);
  const { date } = localNow(timezone);
  const todayOf = (list: Row[]) => ready(list.flatMap((r) => expandDays({ ...r, show_from: null, show_until: null })).filter((r) => !r.day || r.day === date));
  const urgentRow = own.find((r) => r.urgent);
  const urgent = urgentRow ? todayOf([urgentRow]) : [];
  const pres: { orientation?: string; clock_enabled?: boolean; clock_position?: string } | undefined =
    rows[0] ?? (await db.query("SELECT orientation, clock_enabled, clock_position FROM presentations WHERE id = $1", [presentationId])).rows[0];
  return {
    slides: ready(own.flatMap(expandDays)),
    today: todayOf(own),
    urgent: urgentRow && urgent.length ? { slides: urgent, label: urgentRow.label, until: urgentRow.urgent_until } : null,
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
  const { slides, today, urgent, orientation, clock } = await loadPlaylist(db, presentationId, orgId, timezone);
  // Voor een deellink "alle dia's": ook dia's die uit staan of nu niet aan de beurt zijn, zonder spoedmelding.
  if (opts.everything) return { slides: today, urgent: null, orientation, clock };
  if (urgent) return { slides: urgent.slides, urgent: { label: urgent.label, until: urgent.until }, orientation, clock };
  return { slides: activeSlides(slides, localNow(timezone)), urgent: null, orientation, clock };
}
