import crypto from "node:crypto";

export type PlaylistSlide = {
  id: string;
  position: number;
  enabled: boolean;
  show_from: string | null;
  show_until: string | null;
  clip_sha: string | null;
  clip_duration_ms: number | null;
};

/** Datum van vandaag als 'YYYY-MM-DD' in de opgegeven tijdzone. */
export function todayIn(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/**
 * Bepaalt welke dia's nu op het scherm horen: aan, binnen hun begin- en einddatum
 * (beide inclusief) en met een gerenderde clip. Volgorde = positie.
 */
export function activeSlides<T extends PlaylistSlide>(slides: T[], today: string): T[] {
  return slides
    .filter((s) => s.enabled)
    .filter((s) => !s.show_from || s.show_from <= today)
    .filter((s) => !s.show_until || s.show_until >= today)
    .filter((s) => s.clip_sha && s.clip_duration_ms)
    .sort((a, b) => a.position - b.position);
}

/** Korte versie-string: verandert zodra iets wijzigt dat de speler moet weten. */
export function manifestVersion(parts: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}
