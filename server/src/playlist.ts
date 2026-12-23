import crypto from "node:crypto";

export type PlaylistSlide = {
  id: string;
  position: number;
  enabled: boolean;
  show_from: string | null;
  show_until: string | null;
  show_days?: number[] | null;
  show_time_from?: string | null;
  show_time_until?: string | null;
  clip_sha: string | null;
  clip_duration_ms: number | null;
};

/** Datum van vandaag als 'YYYY-MM-DD' in de opgegeven tijdzone. */
export function todayIn(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export type LocalNow = {
  /** 'YYYY-MM-DD' */
  date: string;
  /** 1 = maandag … 7 = zondag */
  weekday: number;
  /** 'HH:MM' */
  time: string;
};

/** Datum, weekdag en tijd zoals de klok in de opgegeven tijdzone ze aangeeft. */
export function localNow(timezone: string, now = new Date()): LocalNow {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const weekdays: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  return { date: `${parts.year}-${parts.month}-${parts.day}`, weekday: weekdays[parts.weekday!]!, time: `${parts.hour}:${parts.minute}` };
}

/** Valt `time` binnen het tijdvak? Een vak over middernacht (22:00 tot 02:00) mag ook. */
export function inTimeWindow(time: string, from: string | null | undefined, until: string | null | undefined): boolean {
  if (!from && !until) return true;
  if (from && !until) return time >= from;
  if (!from && until) return time < until;
  return from! <= until! ? time >= from! && time < until! : time >= from! || time < until!;
}

/** Wanneer een dia op het scherm hoort; een veld dat ontbreekt, beperkt niets. Gaat zo ook naar de speler. */
export type When = {
  /** Eerste en laatste datum (beide inclusief), 'YYYY-MM-DD'. */
  from?: string;
  until?: string;
  /** Weekdagen, 1 = maandag. */
  days?: number[];
  /** Tijdvak op de dag, 'HH:MM'. */
  timeFrom?: string;
  timeUntil?: string;
};

/** De planning van een dia, of undefined als hij altijd te zien is. */
export function whenOf(s: PlaylistSlide): When | undefined {
  const when: When = {
    ...(s.show_from ? { from: s.show_from } : {}),
    ...(s.show_until ? { until: s.show_until } : {}),
    ...(s.show_days?.length ? { days: s.show_days } : {}),
    ...(s.show_time_from ? { timeFrom: s.show_time_from } : {}),
    ...(s.show_time_until ? { timeUntil: s.show_time_until } : {}),
  };
  return Object.keys(when).length ? when : undefined;
}

/** Hoort de dia nu op het scherm? De spelers rekenen dit zelf ook uit, met dezelfde regels (schedule.py, Schedule.kt). */
export function shownNow(when: When | undefined, now: LocalNow): boolean {
  if (!when) return true;
  if (when.from && when.from > now.date) return false;
  if (when.until && when.until < now.date) return false;
  if (when.days?.length && !when.days.includes(now.weekday)) return false;
  return inTimeWindow(now.time, when.timeFrom, when.timeUntil);
}

/**
 * Bepaalt welke dia's nu op het scherm horen: aan, binnen hun begin- en einddatum
 * (beide inclusief), op een gekozen weekdag, binnen het tijdvak en met een gerenderde
 * clip. Volgorde = positie.
 */
export function activeSlides<T extends PlaylistSlide>(slides: T[], now: LocalNow): T[] {
  return slides
    .filter((s) => s.enabled && s.clip_sha && s.clip_duration_ms && shownNow(whenOf(s), now))
    .sort((a, b) => a.position - b.position);
}

/** Korte versie-string: verandert zodra iets wijzigt dat de speler moet weten. */
export function manifestVersion(parts: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}
