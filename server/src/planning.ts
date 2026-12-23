import { config } from "./config.js";
import type { Db } from "./db.js";
import { tvShouldBeOn } from "./monitor.js";
import { localNow, shownNow, whenOf, type When } from "./playlist.js";
import { loadPlaylist, webMode, type PlaylistRow, type PresentationClock } from "./presentation-playlist.js";

/**
 * Dagplanning: op vaste tijden een andere presentatie op een scherm of een groep schermen.
 * De speler krijgt het hele plan (alle presentaties die aan de beurt kunnen komen, met hun
 * tijden) en kiest zelf, zodat het wisselen ook zonder internet doorgaat. Dezelfde keuze staat
 * in player/signage_player/schedule.py en android/.../Schedule.kt.
 */

export type PresentationWindow = {
  id: string;
  player_id: string | null;
  group_id: string | null;
  presentation_id: string;
  days: number[];
  time_from: string;
  time_until: string;
};

type Screen = { id: string; group_id: string | null; presentation_id: string | null };

export type PlanClip = {
  id: string;
  sha256: string;
  durationMs: number;
  url: string;
  footer: boolean;
  clock: boolean;
  web?: { url: string; zoom: number };
  when?: When;
};

export type PlanPlaylist = {
  id: string;
  screen: string;
  clock: PresentationClock;
  clips: PlanClip[];
  /** Spoedmelding die aan staat; untilMs is een tijdstip (epoch in ms), null = tot hij gestopt wordt. */
  urgent: { untilMs: number | null; clips: PlanClip[] } | null;
};

export type Plan = {
  /** Presentatie buiten de tijdvakken. */
  default: string | null;
  /** Op volgorde van voorrang: eerst de vakken van het scherm zelf, dan die van zijn groep. */
  windows: Array<{ playlist: string; schedule: { on: string; off: string; days: number[] } }>;
  playlists: PlanPlaylist[];
};

export async function loadWindows(db: Db, orgId: string): Promise<PresentationWindow[]> {
  const { rows } = await db.query(
    `SELECT id, player_id, group_id, presentation_id, days, time_from, time_until FROM presentation_windows
      WHERE org_id = $1 ORDER BY time_from, days, created_at`,
    [orgId],
  );
  return rows;
}

/** De tijdvakken die voor een scherm gelden, op volgorde van voorrang. */
export function windowsFor(screen: Screen, windows: PresentationWindow[]): PresentationWindow[] {
  return [...windows.filter((w) => w.player_id === screen.id), ...windows.filter((w) => w.group_id !== null && w.group_id === screen.group_id)];
}

const windowSchedule = (w: PresentationWindow) => ({ on: w.time_from, off: w.time_until, days: w.days });

/** Welk tijdvak geldt nu? Null buiten de planning. */
export function currentWindow(mine: PresentationWindow[], now: Date, timezone = config.timezone): PresentationWindow | null {
  return mine.find((w) => tvShouldBeOn(windowSchedule(w), now, timezone)) ?? null;
}

/** SQL-voorwaarde: speler `pl` toont de presentatie in $1, gewoon of volgens de planning. */
export const PLAYS_PRESENTATION = `(pl.presentation_id = $1 OR EXISTS (
  SELECT 1 FROM presentation_windows w WHERE w.presentation_id = $1 AND (w.player_id = pl.id OR w.group_id = pl.group_id)))`;

const MINUTES_PER_DAY = 24 * 60;
const WEEK = 7 * MINUTES_PER_DAY;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export type WeekSpan = { start: number; end: number };

/** Een tijdvak als stukken van de week, in minuten vanaf maandag 00:00. */
export function weekSpans(w: Pick<PresentationWindow, "days" | "time_from" | "time_until">): WeekSpan[] {
  const from = minutes(w.time_from);
  const until = minutes(w.time_until);
  return w.days.flatMap((d) => {
    const day = (d - 1) * MINUTES_PER_DAY;
    if (from === until) return [{ start: day, end: day + MINUTES_PER_DAY }];
    const start = day + from;
    const end = day + until + (until < from ? MINUTES_PER_DAY : 0);
    // Zondagnacht loopt door in maandagochtend.
    return end > WEEK ? [{ start, end: WEEK }, { start: 0, end: end - WEEK }] : [{ start, end }];
  });
}

/** Zijn er momenten waarop beide tijdvakken gelden? */
export function windowsOverlap(a: Parameters<typeof weekSpans>[0], b: Parameters<typeof weekSpans>[0]): boolean {
  return weekSpans(a).some((x) => weekSpans(b).some((y) => x.start < y.end && y.start < x.end));
}

/** Wat er per dag van de week staat, in minuten van die dag; null = de gewone presentatie. */
export function weekOverview(mine: PresentationWindow[]): Array<Array<WeekSpan & { window: PresentationWindow | null }>> {
  const spans = mine.map((window) => ({ window, spans: weekSpans(window) }));
  return Array.from({ length: 7 }, (_, d) => {
    const day = d * MINUTES_PER_DAY;
    const edges = new Set([0, MINUTES_PER_DAY]);
    for (const s of spans.flatMap((x) => x.spans)) for (const e of [s.start - day, s.end - day]) if (e > 0 && e < MINUTES_PER_DAY) edges.add(e);
    const points = [...edges].sort((a, b) => a - b);
    const out: Array<WeekSpan & { window: PresentationWindow | null }> = [];
    points.slice(0, -1).forEach((start, i) => {
      const window = spans.find((x) => x.spans.some((s) => s.start <= day + start && s.end > day + start))?.window ?? null;
      const last = out.at(-1);
      if (last && last.window?.presentation_id === window?.presentation_id) last.end = points[i + 1]!;
      else out.push({ start, end: points[i + 1]!, window });
    });
    return out;
  });
}

function planClips(slides: PlaylistRow[], capabilities: string[], screen: string, planned: boolean): PlanClip[] {
  return slides.flatMap((s) => {
    // Webpagina: live op een speler met browser (de clip met de momentopname loopt eronder en
    // bepaalt hoe lang hij blijft staan), anders de momentopname, of overslaan.
    const mode = webMode(s, capabilities, screen);
    if (mode === "overslaan") return [];
    const when = planned ? whenOf(s) : undefined;
    return [
      {
        id: s.id,
        sha256: s.clip_sha!,
        durationMs: s.clip_duration_ms!,
        url: `/api/player/clips/${s.clip_sha}.mp4`,
        footer: s.footer,
        // false: op deze dia staat de klok uit.
        clock: s.show_clock,
        ...(mode === "live" ? { web: { url: s.web!.url, zoom: s.web!.zoom } } : {}),
        ...(when ? { when } : {}),
      },
    ];
  });
}

/** Het plan van een scherm: alle presentaties die er kunnen komen en wanneer. */
export async function loadPlan(db: Db, player: Screen & { org_id: string; clock_enabled: boolean; capabilities: string[] }, now = new Date()): Promise<Plan> {
  const windows = windowsFor(player, await loadWindows(db, player.org_id));
  const ids = [...new Set([...(player.presentation_id ? [player.presentation_id] : []), ...windows.map((w) => w.presentation_id)])];
  const today = localNow(config.timezone, now).date;
  const playlists = await Promise.all(
    ids.map(async (id): Promise<PlanPlaylist> => {
      const list = await loadPlaylist(db, id, player.org_id, config.timezone);
      // Dia's die uit staan of voorgoed voorbij zijn, hoeft de speler niet te bewaren.
      const slides = list.slides.filter((s) => s.enabled && !(s.show_until && s.show_until < today));
      return {
        id,
        screen: list.orientation,
        // Per speler kan de klok uit (players.clock_enabled = false).
        clock: { enabled: list.clock.enabled && player.clock_enabled, position: list.clock.position },
        clips: planClips(slides, player.capabilities, list.orientation, true),
        urgent: list.urgent ? { untilMs: list.urgent.until?.getTime() ?? null, clips: planClips(list.urgent.slides, player.capabilities, list.orientation, false) } : null,
      };
    }),
  );
  return { default: player.presentation_id, windows: windows.map((w) => ({ playlist: w.presentation_id, schedule: windowSchedule(w) })), playlists };
}

export type Resolved = { playlist: string | null; clips: PlanClip[]; urgent: boolean; screen: string; clock: PresentationClock };

/**
 * Wat hoort er nu op het scherm? Een spoedmelding gaat voor alles, ook als hij bij een andere
 * presentatie van dit scherm hoort. Daarna het tijdvak van het scherm, dat van de groep en de
 * gewone presentatie; een presentatie die nu niets te tonen heeft, slaan we over.
 */
export function resolvePlan(plan: Plan, now: Date, timezone: string): Resolved {
  const local = localNow(timezone, now);
  const byId = new Map(plan.playlists.map((p) => [p.id, p]));
  const due = [...plan.windows.filter((w) => tvShouldBeOn(w.schedule, now, timezone)).map((w) => w.playlist), plan.default].flatMap((id) => byId.get(id ?? "") ?? []);
  const result = (p: PlanPlaylist | undefined, clips: PlanClip[], urgent: boolean): Resolved => ({
    playlist: p?.id ?? null,
    clips,
    urgent,
    screen: p?.screen ?? "liggend",
    clock: p?.clock ?? { enabled: false, position: "footer" },
  });
  for (const p of [...due, ...plan.playlists]) {
    if (p.urgent && (p.urgent.untilMs === null || p.urgent.untilMs > now.getTime()) && p.urgent.clips.length) return result(p, p.urgent.clips, true);
  }
  for (const p of due) {
    const clips = p.clips.filter((c) => shownNow(c.when, local));
    if (clips.length) return result(p, clips, false);
  }
  return result(due[0], [], false);
}
