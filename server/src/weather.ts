/**
 * Weerbericht voor de weerdia. De server haalt de verwachting op (nooit de speler) en ververst
 * de dia zelf zolang hij aan staat, net als bij de nieuwsdia.
 *
 * - Plaatsnaam naar coördinaten: PDOK Locatieserver (Nederlandse overheid, vrij te gebruiken).
 *   Buiten Nederland vul je zelf "breedtegraad, lengtegraad" in.
 * - Verwachting: MET Norway (api.met.no, gratis, ook voor commercieel gebruik, met
 *   bronvermelding). Zij vragen een User-Agent waaraan ze de toepassing herkennen.
 */
import { config } from "./config.js";
import { cached, FetchError, safeGet } from "./news.js";
import { localNow } from "./playlist.js";
import type { SlideFields, WeatherData } from "./templates.js";

const MAX_BYTES = 2 * 1024 * 1024;

const geocoderUrl = () => process.env.GEOCODER_URL ?? "https://api.pdok.nl/bzk/locatieserver/search/v3_1/free";
const forecastUrl = () => process.env.WEATHER_API_URL ?? "https://api.met.no/weatherapi/locationforecast/2.0/compact";
const userAgent = () =>
  process.env.WEATHER_USER_AGENT ?? `Dialoop-signage/1.0 ${config.publicUrl || "https://github.com/bonzo261/signage"}`;

export type Place = { name: string; lat: number; lon: number };

/** "51.68, 5.13" als coördinaten, anders null. */
export function parseCoordinates(text: string): { lat: number; lon: number } | null {
  const m = /^\s*(-?\d{1,2}(?:[.]\d+)?)\s*[,;]\s*(-?\d{1,3}(?:[.]\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

async function getJson(url: string): Promise<unknown> {
  const res = await safeGet(url, MAX_BYTES, 3, { "user-agent": userAgent(), accept: "application/json" });
  try {
    return JSON.parse(res.body.toString("utf8"));
  } catch {
    throw new FetchError("Het antwoord van de weerdienst kon niet worden gelezen.");
  }
}

/** Zoekt een plaats in Nederland op (woonplaats, en anders het beste resultaat, bijv. een postcode). */
export function geocode(text: string): Promise<Place> {
  const q = text.trim();
  const coords = parseCoordinates(q);
  if (coords) return Promise.resolve({ name: "", ...coords });
  return cached(`geo:${q.toLowerCase()}`, async () => {
    for (const fq of ["type:woonplaats", null]) {
      const url = new URL(geocoderUrl());
      url.searchParams.set("q", q);
      if (fq) url.searchParams.set("fq", fq);
      url.searchParams.set("rows", "1");
      url.searchParams.set("fl", "weergavenaam,woonplaatsnaam,centroide_ll");
      const data = (await getJson(url.toString())) as { response?: { docs?: Array<{ weergavenaam?: string; woonplaatsnaam?: string; centroide_ll?: string }> } };
      const doc = data.response?.docs?.[0];
      const m = doc?.centroide_ll ? /POINT\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)/.exec(doc.centroide_ll) : null;
      if (doc && m) return { name: doc.woonplaatsnaam ?? doc.weergavenaam?.split(",")[0] ?? q, lat: Number(m[2]), lon: Number(m[1]) };
    }
    throw new FetchError(`Plaats "${q}" niet gevonden. Vul een plaats in Nederland in, of coördinaten zoals 51.68, 5.13.`);
  });
}

type Series = Array<{
  time: string;
  data: {
    instant: { details: { air_temperature?: number; wind_speed?: number } };
    next_1_hours?: { summary: { symbol_code: string }; details?: { precipitation_amount?: number } };
    next_6_hours?: { summary: { symbol_code: string }; details?: { precipitation_amount?: number } };
    next_12_hours?: { summary: { symbol_code: string } };
  };
}>;

export function fetchForecast(lat: number, lon: number): Promise<Series> {
  // MET Norway wil hoogstens 4 decimalen (dan cachen ze beter).
  const url = `${forecastUrl()}?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`;
  return cached(`weer:${url}`, async () => {
    const data = (await getJson(url)) as { properties?: { timeseries?: Series } };
    const series = data.properties?.timeseries;
    if (!Array.isArray(series) || !series.length) throw new FetchError("De weerdienst gaf geen verwachting.");
    return series;
  });
}

// ---------- Omzetten naar wat de dia toont ----------

/** Soort weer uit een symbool van MET Norway, bijv. "partlycloudy_day" of "heavyrainshowers_night". */
export function weatherKind(symbol: string | undefined): { kind: string; night: boolean; label: string } {
  const s = symbol ?? "cloudy";
  const night = s.endsWith("_night") || s.endsWith("_polartwilight");
  const base = s.replace(/_(day|night|polartwilight)$/, "");
  const table: Array<[RegExp, string, string]> = [
    [/thunder/, "onweer", "Onweer"],
    [/sleet/, "natte-sneeuw", "Natte sneeuw"],
    [/snow/, "sneeuw", "Sneeuw"],
    [/^heavyrain/, "regen", "Zware regen"],
    [/^lightrain/, "regen", "Lichte regen"],
    [/rainshowers/, "buien", "Regenbuien"],
    [/rain/, "regen", "Regen"],
    [/fog/, "mist", "Mist"],
    [/^cloudy/, "bewolkt", "Bewolkt"],
    [/^partlycloudy/, "half-bewolkt", "Half bewolkt"],
    [/^fair/, "half-bewolkt", "Licht bewolkt"],
    [/^clearsky/, "zon", night ? "Helder" : "Zonnig"],
  ];
  const hit = table.find(([re]) => re.test(base));
  return { kind: hit?.[1] ?? "bewolkt", night, label: hit?.[2] ?? "Bewolkt" };
}

/** Windsnelheid in m/s naar windkracht (Beaufort). */
export function beaufort(ms: number): number {
  const limits = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];
  const i = limits.findIndex((l) => ms < l);
  return i === -1 ? 12 : i;
}

const WEEKDAYS = ["ma", "di", "wo", "do", "vr", "za", "zo"];
const round = (n: number | undefined) => Math.round(n ?? 0);
const mm = (n: number) => Math.round(n * 10) / 10;

/** Zet een verwachting van MET Norway om naar de gegevens op de dia (in de tijdzone van de server). */
export function summarize(series: Series, place: string, opts: { days: number; hours: number }, now = new Date(), timezone = config.timezone): WeatherData {
  const entries = series
    .map((e) => ({ ...e, at: new Date(e.time), local: localNow(timezone, new Date(e.time)) }))
    .filter((e) => !Number.isNaN(e.at.getTime()))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  // "Nu": het laatste uur dat al begonnen is, anders het eerste in de lijst.
  const current = [...entries].reverse().find((e) => e.at.getTime() <= now.getTime()) ?? entries[0]!;
  const nowSymbol = current.data.next_1_hours?.summary.symbol_code ?? current.data.next_6_hours?.summary.symbol_code;
  const nowKind = weatherKind(nowSymbol);

  // Komende uren: ronde tijden per 3 uur (bijv. 15:00, 18:00, 21:00).
  const hours = entries
    .filter((e) => e.at.getTime() > now.getTime() && Number(e.local.time.slice(0, 2)) % 3 === 0 && e.local.time.endsWith(":00"))
    .slice(0, opts.hours)
    .map((e) => {
      const sym = e.data.next_1_hours?.summary.symbol_code ?? e.data.next_6_hours?.summary.symbol_code;
      const k = weatherKind(sym);
      return { label: e.local.time, temp: round(e.data.instant.details.air_temperature), kind: k.kind, night: k.night, rain: mm(e.data.next_1_hours?.details?.precipitation_amount ?? 0) };
    });

  // Komende dagen: hoogste en laagste temperatuur, het weer rond het middaguur en de neerslag.
  const today = localNow(timezone, now);
  const byDate = new Map<string, typeof entries>();
  for (const e of entries) byDate.set(e.local.date, [...(byDate.get(e.local.date) ?? []), e]);
  const dates = [...byDate.keys()].filter((d) => d > today.date || (d === today.date && Number(today.time.slice(0, 2)) < 16));
  const days = dates.slice(0, opts.days).map((date) => {
    const list = byDate.get(date)!;
    const temps = list.map((e) => e.data.instant.details.air_temperature).filter((t): t is number => typeof t === "number");
    const midday = [...list].sort((a, b) => Math.abs(Number(a.local.time.slice(0, 2)) - 12) - Math.abs(Number(b.local.time.slice(0, 2)) - 12));
    const sym = midday.map((e) => e.data.next_6_hours?.summary.symbol_code ?? e.data.next_1_hours?.summary.symbol_code).find(Boolean);
    let rain = 0;
    for (const e of list) {
      if (e.data.next_1_hours) rain += e.data.next_1_hours.details?.precipitation_amount ?? 0;
      else if (Number(e.local.time.slice(0, 2)) % 6 === 0) rain += e.data.next_6_hours?.details?.precipitation_amount ?? 0;
    }
    const k = weatherKind(sym);
    const weekday = WEEKDAYS[localNow(timezone, list[0]!.at).weekday - 1]!;
    const label = date === today.date ? "Vandaag" : date === localNow(timezone, new Date(now.getTime() + 86_400_000)).date ? "Morgen" : `${weekday} ${Number(date.slice(8, 10))}`;
    return { label, max: round(Math.max(...temps)), min: round(Math.min(...temps)), kind: k.kind, night: false, rain: mm(rain) };
  });

  return {
    place,
    now: {
      temp: round(current.data.instant.details.air_temperature),
      kind: nowKind.kind,
      night: nowKind.night,
      label: nowKind.label,
      wind: beaufort(current.data.instant.details.wind_speed ?? 0),
      rain: mm(current.data.next_1_hours?.details?.precipitation_amount ?? 0),
    },
    hours,
    days,
  };
}

/** Haalt het weer voor een weerdia op. */
export async function loadWeather(fields: SlideFields, now = new Date()): Promise<WeatherData> {
  const text = (fields.place ?? "").trim();
  if (!text) throw new FetchError("Vul een plaats in.");
  const place = await geocode(text);
  const series = await fetchForecast(place.lat, place.lon);
  const days = Math.min(Math.max(Number(fields.days) || 5, 3), 7);
  return summarize(series, place.name || text, { days, hours: 6 }, now);
}
