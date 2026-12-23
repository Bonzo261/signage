import type { SlideFields } from "./templates.js";

/**
 * Aftellen naar een datum. Alles rekent met kalenderdagen ('YYYY-MM-DD') in de tijdzone van het
 * scherm, dus zomertijd of het tijdstip van de dag maakt niet uit.
 */

/** Zoveel dagen vooruit staan de clips klaar, naast die van vandaag. */
export const DAYS_AHEAD = 7;

const parse = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y!, m! - 1, d!);
};

/** Is dit een bestaande datum als 'YYYY-MM-DD'? (Dus niet 2026-02-30.) */
export function isDay(v: string | undefined): v is string {
  return !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(parse(v)) && new Date(parse(v)).toISOString().slice(0, 10) === v;
}

export function addDays(day: string, n: number): string {
  return new Date(parse(day) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Aantal dagen van `today` tot `day`; negatief als `day` voorbij is. */
export function daysUntil(day: string, today: string): number {
  return Math.round((parse(day) - parse(today)) / 86_400_000);
}

/** De dagen waarvoor een aftel-dia een clip nodig heeft: vandaag en de komende dagen, tot en met de datum zelf. */
export function countdownDays(fields: SlideFields, today: string): string[] {
  if (!isDay(fields.date)) return [];
  const last = Math.min(DAYS_AHEAD, daysUntil(fields.date, today));
  return Array.from({ length: Math.max(0, last + 1) }, (_, i) => addDays(today, i));
}
