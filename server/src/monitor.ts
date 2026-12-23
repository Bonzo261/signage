/**
 * Bewaking van de schermen: stuurt een mail als een speler langer dan de ingestelde tijd niets
 * van zich laat horen, en nog een als hij weer online is. Buiten het tv-schema (bijvoorbeeld
 * 's nachts, als de stroom eraf kan) komt er geen melding.
 */
import { config } from "./config.js";
import type { Db } from "./db.js";
import { mailConfigured, parseEmails, sendMail } from "./mail.js";
import { localNow } from "./playlist.js";

type Schedule = { on: string; off: string; days?: number[] } | null;

/** Hoort de tv nu aan te staan volgens het schema? Zelfde regels als player/signage_player/schedule.py. */
export function tvShouldBeOn(schedule: Schedule, now: Date, timezone = config.timezone): boolean {
  if (!schedule) return true;
  const local = localNow(timezone, now);
  const days = new Set(schedule.days?.length ? schedule.days : [1, 2, 3, 4, 5, 6, 7]);
  const { on, off } = schedule;
  if (on === off) return days.has(local.weekday);
  if (on < off) return days.has(local.weekday) && local.time >= on && local.time < off;
  // Over middernacht: vanavond na 'on', of vannacht voor 'off' als gisteren een aan-dag was.
  if (local.time >= on) return days.has(local.weekday);
  if (local.time < off) return days.has(local.weekday === 1 ? 7 : local.weekday - 1);
  return false;
}

const fmt = (d: Date) =>
  d.toLocaleString("nl-NL", { timeZone: config.timezone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Controleert alle gekoppelde spelers en verstuurt meldingen. Geeft het aantal verstuurde mails. */
export async function checkPlayers(db: Db, now = new Date()): Promise<number> {
  if (!(await mailConfigured(db))) return 0;
  const { rows } = await db.query(
    `SELECT pl.id, pl.name, pl.schedule, pl.last_seen_at, pl.offline_alert_at, o.name AS org_name, o.alert_emails, o.alert_after_min, g.name AS group_name
       FROM players pl JOIN organizations o ON o.id = pl.org_id
       LEFT JOIN player_groups g ON g.id = pl.group_id
      WHERE o.alert_emails <> '' AND pl.last_seen_at IS NOT NULL
        AND ((pl.offline_alert_at IS NULL AND pl.last_seen_at < $1::timestamptz - make_interval(mins => o.alert_after_min))
          OR (pl.offline_alert_at IS NOT NULL AND pl.last_seen_at > pl.offline_alert_at))`,
    [now],
  );
  let sent = 0;
  for (const p of rows) {
    const to = parseEmails(p.alert_emails);
    if (!to.length) continue;
    // Met de groep erbij: "Tv ingang" kan op elke locatie hangen.
    const screen = p.group_name ? `${p.name} (${p.group_name})` : p.name;
    try {
      if (!p.offline_alert_at) {
        if (!tvShouldBeOn(p.schedule, now)) continue;
        await sendMail(
          db,
          to,
          `Scherm offline: ${screen}`,
          `Het scherm "${screen}" van ${p.org_name} heeft sinds ${fmt(p.last_seen_at)} niets van zich laten horen.\n\n` +
            `Mogelijke oorzaken: de stroom of de wifi is weg, of de speler hangt. Zonder internet speelt hij de laatste dia's door, ` +
            `maar wijzigingen komen niet aan.\n\nJe krijgt een mail zodra het scherm weer online is.\n\n${config.publicUrl ? `${config.publicUrl}/players` : ""}`,
        );
        await db.query("UPDATE players SET offline_alert_at = $2 WHERE id = $1", [p.id, now]);
      } else {
        await sendMail(db, to, `Scherm weer online: ${screen}`, `Het scherm "${screen}" van ${p.org_name} is sinds ${fmt(p.last_seen_at)} weer online.`);
        await db.query("UPDATE players SET offline_alert_at = NULL WHERE id = $1", [p.id]);
      }
      sent++;
    } catch (err) {
      console.error(`Melding voor speler ${p.id} versturen mislukt:`, err);
    }
  }
  return sent;
}
