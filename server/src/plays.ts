/**
 * Afspeelrapport: hoe vaak is een dia getoond? De spelers tellen dit zelf (plays.py, PlayLog.kt), ook zonder
 * internet, en melden per dia het totaal van de dag tot nu toe. Dezelfde dia in meerdere presentaties
 * (slides.shared_id) telt in het rapport als één dia.
 */
import { config } from "./config.js";
import type { Db } from "./db.js";
import { localNow } from "./playlist.js";

export type PlayRow = { day: string; slideId: string; plays: number; ms: number };

const DAY_MS = 86_400_000;

export const isDate = (v: unknown): v is string => typeof v === "string" && /^20\d{2}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toJSON()?.slice(0, 10) === v;

export function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Slaat gemelde aantallen op. Het hoogste totaal van een dag blijft staan, zodat dubbel melden niet dubbel telt.
 * Dagen in de toekomst (klok verkeerd) en dia's van een andere organisatie slaan we over.
 */
export async function recordPlays(db: Db, player: { id: string; org_id: string }, rows: PlayRow[], now = new Date()): Promise<void> {
  // Eén dag speling: de klok van de speler kan rond middernacht iets voorlopen.
  const last = shiftDate(localNow(config.timezone, now).date, 1);
  const byKey = new Map(rows.filter((r) => isDate(r.day) && r.day <= last).map((r) => [`${r.day}|${r.slideId}`, r]));
  const list = [...byKey.values()];
  if (!list.length) return;
  await db.query(
    `INSERT INTO slide_plays (org_id, player_id, slide_id, day, plays, ms)
     SELECT $1, $2, x.slide_id, x.day, x.plays, x.ms
       FROM unnest($3::uuid[], $4::date[], $5::int[], $6::bigint[]) AS x(slide_id, day, plays, ms)
       JOIN slide_names n ON n.slide_id = x.slide_id AND n.org_id = $1
     ON CONFLICT (org_id, day, slide_id, player_id) DO UPDATE
        SET plays = greatest(slide_plays.plays, EXCLUDED.plays), ms = greatest(slide_plays.ms, EXCLUDED.ms)`,
    [player.org_id, player.id, list.map((r) => r.slideId), list.map((r) => r.day), list.map((r) => r.plays), list.map((r) => r.ms)],
  );
}

/** Welke dagen (beide inclusief) en welke schermen; zonder playerId en groupId alle schermen. */
export type ReportFilter = { from: string; until: string; playerId?: string; groupId?: string };

const params = (orgId: string, f: ReportFilter) => [orgId, f.from, f.until, f.playerId ?? null, f.groupId ?? null];

const FROM = `slide_plays sp JOIN slide_names n ON n.slide_id = sp.slide_id LEFT JOIN players pl ON pl.id = sp.player_id AND pl.org_id = sp.org_id`;
const WHERE = `sp.org_id = $1 AND sp.day BETWEEN $2::date AND $3::date AND ($4::uuid IS NULL OR sp.player_id = $4) AND ($5::uuid IS NULL OR pl.group_id = $5)`;
const KEY = "coalesce(n.shared_id, n.slide_id)";
const PLAYER_NAME = `coalesce(pl.name, (SELECT u.player_name FROM player_usage_days u WHERE u.org_id = sp.org_id AND u.player_id = sp.player_id AND u.player_name IS NOT NULL ORDER BY u.day DESC LIMIT 1), 'Verwijderd scherm')`;

export type SlideInfo = { key: string; label: string; presentations: string[]; previewId: string | null };
export type SlideTotal = SlideInfo & { plays: number; ms: number; screens: number };

/** Naam, presentaties en voorbeeld per dia; een verwijderde dia heeft geen presentaties meer. */
async function slideInfo(db: Db, orgId: string, keys: string[]): Promise<Map<string, SlideInfo>> {
  const { rows } = await db.query(
    `SELECT ${KEY} AS key, (array_agg(n.label ORDER BY (s.id IS NULL), n.slide_id))[1] AS label,
            coalesce(array_agg(DISTINCT p.name) FILTER (WHERE p.name IS NOT NULL), '{}') AS presentations,
            (array_agg(s.id ORDER BY s.id) FILTER (WHERE s.id IS NOT NULL))[1] AS "previewId"
       FROM slide_names n LEFT JOIN slides s ON s.id = n.slide_id LEFT JOIN presentations p ON p.id = s.presentation_id
      WHERE n.org_id = $1 AND ${KEY} = ANY($2::uuid[]) GROUP BY 1`,
    [orgId, keys],
  );
  return new Map(rows.map((r) => [r.key, r]));
}

/** Totalen per dia, meest getoond eerst. */
export async function slideTotals(db: Db, orgId: string, f: ReportFilter): Promise<SlideTotal[]> {
  const { rows } = await db.query(
    `SELECT ${KEY} AS key, sum(sp.plays)::int AS plays, sum(sp.ms)::float8 AS ms, count(DISTINCT sp.player_id)::int AS screens
       FROM ${FROM} WHERE ${WHERE} GROUP BY 1 ORDER BY 2 DESC, 1`,
    params(orgId, f),
  );
  const info = await slideInfo(db, orgId, rows.map((r) => r.key));
  return rows.map((r) => ({ ...info.get(r.key)!, ...r }));
}

export type SlideReport = SlideInfo & {
  plays: number;
  ms: number;
  days: Array<{ day: string; plays: number; ms: number }>;
  screens: Array<{ name: string; plays: number; ms: number; days: number }>;
};

/** Eén dia: per dag en per scherm. Null als de organisatie deze dia niet kent. */
export async function slideReport(db: Db, orgId: string, key: string, f: ReportFilter): Promise<SlideReport | null> {
  const info = (await slideInfo(db, orgId, [key])).get(key);
  if (!info) return null;
  const args = [...params(orgId, f), key];
  const { rows: days } = await db.query(
    `SELECT to_char(sp.day, 'YYYY-MM-DD') AS day, sum(sp.plays)::int AS plays, sum(sp.ms)::float8 AS ms
       FROM ${FROM} WHERE ${WHERE} AND ${KEY} = $6 GROUP BY 1 ORDER BY 1`,
    args,
  );
  const { rows: screens } = await db.query(
    `SELECT max(${PLAYER_NAME}) AS name, sum(sp.plays)::int AS plays, sum(sp.ms)::float8 AS ms, count(DISTINCT sp.day)::int AS days
       FROM ${FROM} WHERE ${WHERE} AND ${KEY} = $6 GROUP BY sp.player_id ORDER BY 2 DESC, 1`,
    args,
  );
  const sum = (k: "plays" | "ms") => days.reduce((n, d) => n + d[k], 0);
  return { ...info, plays: sum("plays"), ms: sum("ms"), days, screens };
}

/** Losse regels per dag, dia en scherm, voor de CSV. */
export async function playRows(db: Db, orgId: string, f: ReportFilter): Promise<Array<{ day: string; key: string; label: string; screen: string; plays: number; ms: number }>> {
  const { rows } = await db.query(
    `SELECT to_char(sp.day, 'YYYY-MM-DD') AS day, ${KEY} AS key, max(${PLAYER_NAME}) AS screen, sum(sp.plays)::int AS plays, sum(sp.ms)::float8 AS ms
       FROM ${FROM} WHERE ${WHERE} GROUP BY sp.day, 2, sp.player_id ORDER BY 1, 3, 2`,
    params(orgId, f),
  );
  const info = await slideInfo(db, orgId, [...new Set(rows.map((r) => r.key as string))]);
  return rows.map((r) => ({ ...r, label: info.get(r.key)!.label }));
}
