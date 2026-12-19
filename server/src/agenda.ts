import ICAL from "ical.js";
import { config } from "./config.js";
import { cached, FetchError, safeGet } from "./news.js";
import type { AgendaData, SlideFields } from "./templates.js";

/**
 * Agenda-dia: afspraken uit een iCal-link (Google Agenda, Outlook/Microsoft 365, Apple). De server
 * leest de agenda, dus dit werkt ook op een speler zonder browser.
 */

const ICS_MAX_BYTES = 5 * 1024 * 1024;

export function icalUrl(raw: string | undefined): string {
  const url = (raw ?? "").trim().replace(/^webcal:\/\//i, "https://");
  if (!url) throw new FetchError("Vul de iCal-link van de agenda in.");
  return url;
}

export function fetchCalendar(url: string): Promise<string> {
  return cached(`ics:${url}`, async () => {
    const res = await safeGet(url, ICS_MAX_BYTES, 3, { accept: "text/calendar, */*;q=0.5" });
    const text = res.body.toString("utf8");
    if (!/BEGIN:VCALENDAR/i.test(text.slice(0, 2000))) throw new FetchError("Dit adres geeft geen agenda (iCal) terug.");
    return text;
  });
}

/** Verschil tussen de tijd in `timeZone` en UTC, in milliseconden, op moment `at`. */
function tzOffset(at: number, timeZone: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(at))
      .map((x) => [x.type, Number(x.value)]),
  );
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - at;
}

/** Klokentijd in een tijdzone naar een echt moment. */
export function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, timeZone: string): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let at = guess - tzOffset(guess, timeZone);
  at = guess - tzOffset(at, timeZone);
  return new Date(at);
}

function validZone(tz: string | null | undefined): string | null {
  if (!tz) return null;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

/** Een ICAL-tijd als moment. Zwevende tijden (zonder bekende zone) gelden in `fallbackZone`. */
function toDate(t: ICAL.Time, fallbackZone: string): Date {
  const tzid = t.zone?.tzid;
  if (tzid === "UTC" || tzid === "Z") return new Date(Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second));
  if (t.zone && tzid && tzid !== "floating") return new Date(t.toUnixTime() * 1000);
  return zonedToUtc(t.year, t.month, t.day, t.hour, t.minute, t.second, fallbackZone);
}

export type Occurrence = { start: Date; end: Date; allDay: boolean; startDay: string; endDay: string; title: string; location: string };

/** 'YYYY-MM-DD' van een moment in de tijdzone van het scherm. */
function dayOf(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
}

const dateKey = (t: ICAL.Time) => `${t.year}-${String(t.month).padStart(2, "0")}-${String(t.day).padStart(2, "0")}`;

/**
 * Alle afspraken die (deels) vallen tussen `now` en het einde van dag `days` (1 = vandaag), met
 * herhalende afspraken uitgeschreven. Gesorteerd op begintijd.
 */
export function occurrences(ics: string, now: Date, days: number, timeZone = config.timezone): Occurrence[] {
  let root: ICAL.Component;
  try {
    root = new ICAL.Component(ICAL.parse(ics) as unknown[]);
  } catch {
    throw new FetchError("De agenda kon niet worden gelezen.");
  }
  for (const tz of root.getAllSubcomponents("vtimezone")) {
    try {
      ICAL.TimezoneService.register(tz);
    } catch {
      // Onbruikbare tijdzone: tijden vallen terug op de tijdzone van het scherm.
    }
  }
  const today = dayOf(now, timeZone);
  const lastDay = addDays(today, days - 1);
  const [ly, lm, ld] = addDays(today, days).split("-").map(Number);
  const windowEnd = zonedToUtc(ly!, lm!, ld!, 0, 0, 0, timeZone);

  const out: Occurrence[] = [];
  const vevents = root.getAllSubcomponents("vevent");
  // Gewijzigde losse keren van een herhaling (RECURRENCE-ID) horen bij hun hoofdafspraak.
  const exceptions = vevents.filter((v) => v.hasProperty("recurrence-id"));
  for (const vevent of vevents.filter((v) => !v.hasProperty("recurrence-id"))) {
    let event: ICAL.Event;
    try {
      event = new ICAL.Event(vevent);
      const uid = event.uid;
      for (const ex of exceptions) if (ex.getFirstPropertyValue("uid") === uid) event.relateException(ex);
    } catch {
      continue;
    }
    if (String(vevent.getFirstPropertyValue("status") ?? "").toUpperCase() === "CANCELLED") continue;
    const zone = validZone(String(vevent.getFirstProperty("dtstart")?.getParameter("tzid") ?? "")) ?? timeZone;
    const push = (start: ICAL.Time, end: ICAL.Time, item: ICAL.Event) => {
      if (String(item.component.getFirstPropertyValue("status") ?? "").toUpperCase() === "CANCELLED") return;
      const allDay = start.isDate;
      const s = allDay ? zonedToUtc(start.year, start.month, start.day, 0, 0, 0, timeZone) : toDate(start, zone);
      const e = end ? (end.isDate ? zonedToUtc(end.year, end.month, end.day, 0, 0, 0, timeZone) : toDate(end, zone)) : s;
      // Afgelopen of te ver weg: niet tonen. Een afspraak die nu bezig is wel.
      if (s >= windowEnd || (e <= now && !(allDay && dateKey(start) === today))) return;
      out.push({
        start: s,
        end: e,
        allDay,
        startDay: allDay ? dateKey(start) : dayOf(s, timeZone),
        endDay: allDay ? addDays(dateKey(end ?? start), end && end.compare(start) > 0 ? -1 : 0) : dayOf(new Date(Math.max(s.getTime(), e.getTime() - 1)), timeZone),
        title: String(item.summary || "(geen titel)").replace(/\s+/g, " ").trim(),
        location: String(item.location || "").replace(/\s+/g, " ").trim(),
      });
    };
    if (!event.isRecurring()) {
      push(event.startDate, event.endDate, event);
      continue;
    }
    const it = event.iterator();
    for (let n = 0; n < 5000; n++) {
      const next = it.next();
      if (!next) break;
      const details = event.getOccurrenceDetails(next);
      const s = details.startDate.isDate ? zonedToUtc(details.startDate.year, details.startDate.month, details.startDate.day, 0, 0, 0, timeZone) : toDate(details.startDate, zone);
      if (s >= windowEnd) break;
      push(details.startDate, details.endDate, details.item);
    }
  }
  // Meerdaagse afspraken beginnen voor wat de dia toont op vandaag.
  for (const o of out) if (o.startDay < today) o.startDay = today;
  return out.filter((o) => o.startDay <= lastDay).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.getTime() - b.start.getTime()).sort((a, b) => (a.startDay < b.startDay ? -1 : a.startDay > b.startDay ? 1 : 0));
}

const WEEKDAYS = ["zo", "ma", "di", "wo", "do", "vr", "za"];
const MONTHS = ["jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];

export function dayLabel(day: string, today: string): string {
  if (day === today) return "Vandaag";
  if (day === addDays(today, 1)) return "Morgen";
  const [y, m, d] = day.split("-").map(Number);
  const wd = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  return `${WEEKDAYS[wd]} ${d} ${MONTHS[m! - 1]}`;
}

function clock(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("nl-NL", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** Zet de afspraken om naar wat de dia toont: per dag, met tijden in de tijdzone van het scherm. */
export function summarizeAgenda(list: Occurrence[], opts: { count: number; location: boolean }, now: Date, timeZone = config.timezone): AgendaData {
  const today = dayOf(now, timeZone);
  const days: AgendaData["days"] = [];
  for (const o of list.slice(0, opts.count)) {
    const label = dayLabel(o.startDay, today);
    let day = days.find((d) => d.label === label);
    if (!day) days.push((day = { label, items: [] }));
    const multi = o.endDay > o.startDay;
    const time = o.allDay
      ? multi
        ? `t/m ${dayLabel(o.endDay, today).toLowerCase()}`
        : "Hele dag"
      : `${clock(o.start, timeZone)} – ${multi ? dayLabel(o.endDay, today).toLowerCase() : clock(o.end, timeZone)}`;
    day.items.push({ time, title: clip(o.title, 90), location: opts.location ? clip(o.location, 60) : "" });
  }
  return { days, more: Math.max(0, list.length - opts.count) };
}

export async function loadAgenda(fields: SlideFields, now = new Date()): Promise<AgendaData> {
  const ics = await fetchCalendar(icalUrl(fields.ical_url));
  const days = Math.min(Math.max(Number(fields.period) || 1, 1), 14);
  const count = Math.min(Math.max(Number(fields.count) || 6, 1), 12);
  return summarizeAgenda(occurrences(ics, now, days), { count, location: fields.show_location !== "nee" }, now);
}
