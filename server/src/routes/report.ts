import fs from "node:fs/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { chromium } from "playwright-core";
import { dateNl } from "../billing.js";
import { config } from "../config.js";
import type { Db } from "../db.js";
import { localNow } from "../playlist.js";
import { isDate, playRows, shiftDate, slideReport, slideTotals, type ReportFilter, type SlideReport } from "../plays.js";
import { previewPath } from "../storage.js";
import { html, raw, type Raw } from "../views.js";
import { chromiumPath } from "../webpage.js";
import { send, uuid } from "./common.js";
import { loadGroups, type PlayerGroup } from "./player-groups.js";

/**
 * Afspeelrapport (/players/rapport): hoe vaak elke dia is getoond, per periode en per scherm of groep, met een
 * pdf per dia voor een sponsor en een CSV. Onder /players, dus alleen voor beheerders.
 */

const BASE = "/players/rapport";
const count = (n: number) => n.toLocaleString("nl-NL");
const times = (n: number) => (n === 1 ? "1 keer" : `${count(n)} keer`);

/** Schermtijd leesbaar: "45 s", "12 min" of "3 u 05 min". */
export function durationText(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  return min < 60 ? `${min} min` : `${count(Math.floor(min / 60))} u ${String(min % 60).padStart(2, "0")} min`;
}

/** Tekst voor een cel in de CSV; een teken waarmee Excel een formule begint, maken we onschadelijk. */
export function csvCell(value: string): string {
  const v = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
}

const shortDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("nl-NL", { day: "numeric", month: "short", timeZone: "UTC" });

type Bar = { label: string; title: string; plays: number };

/** De staafjes: per dag, of bij een lange periode per week of per maand. Ook dagen zonder vertoning staan erin. */
export function chartBars(days: SlideReport["days"], from: string, until: string): { unit: string; bars: Bar[] } {
  const plays = new Map(days.map((d) => [d.day, d.plays]));
  const all: string[] = [];
  for (let d = from; d <= until; d = shiftDate(d, 1)) all.push(d);
  const unit = all.length <= 45 ? "dag" : all.length <= 190 ? "week" : "maand";
  const groups = new Map<string, string[]>();
  for (const d of all) {
    const monday = shiftDate(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));
    const key = unit === "dag" ? d : unit === "week" ? monday : d.slice(0, 7);
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  const bars = [...groups.values()].map((g) => {
    const n = g.reduce((sum, d) => sum + (plays.get(d) ?? 0), 0);
    const label = unit === "maand" ? new Date(`${g[0]}T12:00:00Z`).toLocaleDateString("nl-NL", { month: "short", year: "2-digit", timeZone: "UTC" }) : shortDate(g[0]!);
    return { label, title: `${g.length > 1 ? `${shortDate(g[0]!)} t/m ${shortDate(g.at(-1)!)}` : label}: ${times(n)}`, plays: n };
  });
  return { unit, bars };
}

const CSS = `
.report .tiles{display:flex;gap:12px;flex-wrap:wrap;margin:16px 0}.report .tile{flex:1;min-width:130px;background:#fff;border:1px solid #e1e4ee;border-radius:12px;padding:12px 16px}
.report .tile strong{display:block;font-size:26px;color:#1b2a6b;line-height:1.2}.report .tile span{color:#5a6078;font-size:14px}
.report table{width:100%;border-collapse:collapse}.report th{text-align:left;font-size:13px;color:#5a6078;padding:6px 8px;border-bottom:1px solid #c7cbd9}.report td{padding:8px;border-bottom:1px solid #e1e4ee;vertical-align:middle}
.report .num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}.report .thumb{width:96px;height:54px}.report .scroll{overflow-x:auto}
.chart{position:relative;height:180px;margin:24px 0 28px 48px;border-bottom:1px solid #9aa0b5}.chart .line{position:absolute;left:0;right:0;border-top:1px solid #e1e4ee}.chart .line span{position:absolute;right:100%;margin-right:8px;transform:translateY(-50%);font-size:12px;color:#5a6078}
.chart .bars{position:absolute;inset:0;display:flex;gap:2px}.chart .bar{flex:1;position:relative;height:100%}.chart .bar i{position:absolute;bottom:0;left:50%;transform:translateX(-50%);width:100%;max-width:36px;background:#1b2a6b;border-radius:4px 4px 0 0}
.chart .bar:hover i,.chart .bar:focus i{background:#e4572e}.chart .bar:hover:after,.chart .bar:focus:after{content:attr(data-tip);position:absolute;bottom:100%;left:50%;transform:translateX(-50%);background:#1c2033;color:#fff;font-size:13px;padding:4px 8px;border-radius:6px;white-space:nowrap;z-index:2}
.chart .bar:first-child:after,.chart .bar:nth-child(2):after{left:0!important;transform:none!important}.chart .bar:last-child:after,.chart .bar:nth-last-child(2):after{left:auto!important;right:0;transform:none!important}
.chart .bar b{position:absolute;top:100%;left:50%;transform:translateX(-50%);margin-top:6px;font-size:12px;font-weight:400;color:#5a6078;white-space:nowrap}
@media(max-width:600px){.chart .bar b.alt{display:none}}
@media print{.report .tile{padding:10px 12px}.report .tile strong{font-size:20px;white-space:nowrap}}
`;

/** Mooie bovenkant voor de as: 1, 2 of 5 maal een macht van tien, met hele tussenstappen. */
function axisStep(max: number): number {
  const raw = Math.max(1, max / 4);
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw)!;
}

function chart(bars: Bar[], unit: string): Raw {
  const max = Math.max(...bars.map((b) => b.plays));
  const step = axisStep(max);
  const top = Math.ceil(max / step) * step || step;
  const every = Math.ceil(bars.length / 8);
  return html`<div class="chart" role="group" aria-label="Aantal vertoningen per ${unit}">
    ${Array.from({ length: Math.round(top / step) }, (_, i) => (i + 1) * step).map((v) => html`<div class="line" style="bottom:${(v / top) * 100}%"><span>${count(v)}</span></div>`)}
    <div class="bars">${bars.map(
      (b, i) => html`<div class="bar" tabindex="0" role="img" aria-label="${b.title}" data-tip="${b.title}"><i style="height:${(b.plays / top) * 100}%"></i>${i % every === 0 ? html`<b class="${(i / every) % 2 ? "alt" : ""}">${b.label}</b>` : ""}</div>`,
    )}</div></div>`;
}

/** De inhoud van het rapport van één dia, voor de pagina en voor de pdf. */
function slideFragment(r: SlideReport, f: ReportFilter): Raw {
  const { unit, bars } = chartBars(r.days, f.from, f.until);
  return html`<div class="tiles">
      <div class="tile"><strong>${count(r.plays)}</strong><span>${r.plays === 1 ? "vertoning" : "vertoningen"}</span></div>
      <div class="tile"><strong>${durationText(r.ms)}</strong><span>in beeld</span></div>
      <div class="tile"><strong>${r.screens.length}</strong><span>${r.screens.length === 1 ? "scherm" : "schermen"}</span></div>
      <div class="tile"><strong>${r.days.length}</strong><span>${r.days.length === 1 ? "dag getoond" : "dagen getoond"}</span></div></div>
    ${r.plays
      ? html`<h2>Vertoningen per ${unit}</h2><div class="card">${chart(bars, unit)}</div>
      <h2>Per scherm</h2><div class="card scroll"><table><tr><th>Scherm</th><th class="num">Vertoningen</th><th class="num">In beeld</th><th class="num">Dagen</th></tr>
        ${r.screens.map((s) => html`<tr><td>${s.name}</td><td class="num">${count(s.plays)}</td><td class="num">${durationText(s.ms)}</td><td class="num">${s.days}</td></tr>`)}</table></div>`
      : html`<div class="card">In deze periode is deze dia niet getoond.</div>`}`;
}

const EXPLAIN = "Een vertoning telt als de dia helemaal is afgespeeld. De speler telt zelf, ook zonder internet. Of iemand de tv met de afstandsbediening heeft uitgezet, kan hij niet zien.";

async function slidePdf(r: SlideReport, f: ReportFilter, orgName: string, scope: string): Promise<Buffer | null> {
  const exe = chromiumPath();
  if (!exe) return null;
  const png = r.previewId ? await fs.readFile(previewPath(r.previewId)).catch(() => null) : null;
  const doc = `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>Afspeelrapport</title><style>@page{size:A4;margin:16mm}*{box-sizing:border-box}
body{margin:0;font-family:Inter,"Liberation Sans",Arial,sans-serif;color:#1c2033;font-size:14px;line-height:1.45}h1{font-size:26px;margin:0 0 4px;color:#1b2a6b}h2{font-size:16px;color:#1b2a6b;margin:22px 0 6px}
.head{display:flex;justify-content:space-between;gap:24px}.head img{max-width:220px;max-height:180px;border-radius:8px;border:1px solid #e1e4ee}.muted{color:#5a6078}.foot{margin-top:24px;font-size:12px}tr{break-inside:avoid}${CSS}</style></head>
<body class="report">${html`<div class="head"><div><div class="muted">Afspeelrapport · ${orgName}</div><h1>${r.label}</h1><div>${dateNl(f.from)} t/m ${dateNl(f.until)}</div>${scope ? html`<div>${scope}</div>` : ""}</div>
    ${png ? html`<img src="data:image/png;base64,${png.toString("base64")}" alt="">` : ""}</div>${slideFragment(r, f)}
  <p class="muted foot">${EXPLAIN} Gemaakt op ${dateNl(localNow(config.timezone).date)}.</p>`}</body></html>`;
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"], timeout: 30_000 });
  try {
    const page = await browser.newPage();
    // Geen netwerk nodig: alles staat in de HTML.
    await page.route("**/*", (route) => route.abort());
    await page.setContent(doc, { waitUntil: "load" });
    return await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true });
  } finally {
    await browser.close();
  }
}

type Screen = { id: string; name: string | null; group_id: string | null; counts: boolean; behind: Date | null };

export async function reportRoutes(app: FastifyInstance, { db }: { db: Db }) {
  /** Periode en schermen uit de URL; wat niet klopt, valt terug op de laatste 30 dagen en alle schermen. */
  async function load(req: FastifyRequest) {
    const orgId = req.user!.orgId;
    const q = (req.query ?? {}) as Record<string, unknown>;
    const today = localNow(config.timezone).date;
    let until = isDate(q.tot) && q.tot <= today ? q.tot : today;
    let from = isDate(q.van) ? q.van : shiftDate(until, -29);
    if (from > until) [from, until] = [until, from < today ? from : today];
    // Hoogstens twee jaar tegelijk.
    if (from < shiftDate(until, -730)) from = shiftDate(until, -730);
    const { rows: screens } = await db.query<Screen>(
      `SELECT id, name, group_id, 'plays' = ANY(capabilities) AS counts, CASE WHEN last_seen_at < now() - interval '1 hour' THEN last_seen_at END AS behind
         FROM players WHERE org_id = $1 ORDER BY name`,
      [orgId],
    );
    const groups = await loadGroups(db, orgId);
    const [kind, id] = String(q.scherm ?? "").split(":");
    const player = kind === "s" ? screens.find((s) => s.id === id) : undefined;
    const group = kind === "g" ? groups.find((g) => g.id === id) : undefined;
    const filter: ReportFilter = { from, until, playerId: player?.id, groupId: group?.id };
    const scope = player ? `s:${player.id}` : group ? `g:${group.id}` : "";
    const query = (over: { from?: string; until?: string } = {}) => `?van=${over.from ?? from}&tot=${over.until ?? until}${scope ? `&scherm=${scope}` : ""}`;
    const scopeName = player ? `Scherm: ${player.name ?? "zonder naam"}` : group ? `Groep: ${group.name}` : "";
    const inScope = screens.filter((s) => (!player || s.id === player.id) && (!group || s.group_id === group.id));
    return { orgId, today, filter, scope, scopeName, query, screens, inScope, groups };
  }
  type Loaded = Awaited<ReturnType<typeof load>>;

  function filterForm(l: Loaded, action: string): Raw {
    const { from, until } = l.filter;
    const month = `${l.today.slice(0, 7)}-01`;
    const lastEnd = shiftDate(month, -1);
    const presets: Array<[string, string, string]> = [
      ["Laatste 7 dagen", shiftDate(l.today, -6), l.today],
      ["Laatste 30 dagen", shiftDate(l.today, -29), l.today],
      ["Deze maand", month, l.today],
      ["Vorige maand", `${lastEnd.slice(0, 7)}-01`, lastEnd],
    ];
    const option = (value: string, label: string) => html`<option value="${value}" ${value === l.scope ? raw("selected") : ""}>${label}</option>`;
    return html`<form class="card" method="get" action="${action}">
      <div class="row" style="align-items:flex-end"><div><label for="van" style="margin-top:0">Van</label><input id="van" type="date" name="van" value="${from}" max="${l.today}" required></div>
        <div><label for="tot" style="margin-top:0">Tot en met</label><input id="tot" type="date" name="tot" value="${until}" max="${l.today}" required></div>
        <div class="grow"><label for="scherm" style="margin-top:0">Schermen</label><select id="scherm" name="scherm">${option("", "Alle schermen")}
          ${l.groups.length ? html`<optgroup label="Groepen">${l.groups.map((g: PlayerGroup) => option(`g:${g.id}`, g.name))}</optgroup>` : ""}
          <optgroup label="Schermen">${l.screens.map((s) => option(`s:${s.id}`, s.name ?? "Zonder naam"))}</optgroup></select></div>
        <button type="submit">Tonen</button></div>
      <div class="help">${presets.map(([label, a, b], i) => html`${i ? " · " : ""}${a === from && b === until ? html`<strong>${label}</strong>` : html`<a href="${action}${l.query({ from: a, until: b })}">${label}</a>`}`)}</div></form>`;
  }

  /** Schermen waarvan het aantal (nog) niet volledig is. */
  function gaps(l: Loaded): Raw | "" {
    const old = l.inScope.filter((s) => !s.counts);
    const behind = l.inScope.filter((s) => s.counts && s.behind);
    const names = (list: Screen[]) => list.map((s) => s.name ?? "Zonder naam").join(", ");
    if (!old.length && !behind.length) return "";
    return html`<div class="card">${old.length ? html`<div><span class="warn-text">Telt nog niet mee:</span> ${names(old)}. Een Raspberry Pi werkt zichzelf bij zodra hij online is; de Android-app werk je bij op het apparaat zelf.</div>` : ""}
      ${behind.length ? html`<div><span class="warn-text">Nu offline:</span> ${names(behind)}. Wat daar is getoond, komt erbij zodra het scherm weer internet heeft.</div>` : ""}</div>`;
  }

  app.get(BASE, async (req, reply) => {
    const l = await load(req);
    const totals = await slideTotals(db, l.orgId, l.filter);
    return send(
      reply,
      req,
      "Afspeelrapport",
      html`<style>${raw(CSS)}</style><div class="report"><div class="row"><h1 class="grow">Afspeelrapport</h1>${totals.length ? html`<a class="btn secondary" href="${BASE}/csv${l.query()}">Downloaden voor Excel (CSV)</a>` : ""}</div>
      <p class="muted">Hoe vaak is elke dia getoond? Klik op een dia voor de aantallen per dag en per scherm, en een pdf voor bijvoorbeeld een sponsor.</p>
      ${filterForm(l, BASE)}${gaps(l)}
      ${totals.length
        ? html`<div class="card scroll"><table><tr><th></th><th>Dia</th><th class="num">Vertoningen</th><th class="num">In beeld</th><th class="num">Schermen</th></tr>
          ${totals.map(
            (t) => html`<tr><td style="width:112px">${t.previewId ? html`<img class="thumb" src="/slides/${t.previewId}/preview.png" alt="" loading="lazy">` : ""}</td>
              <td><a href="${BASE}/dia/${t.key}${l.query()}"><strong>${t.label}</strong></a><div class="muted">${t.presentations.length ? t.presentations.join(", ") : "Verwijderde dia"}</div></td>
              <td class="num">${count(t.plays)}</td><td class="num">${durationText(t.ms)}</td><td class="num">${t.screens}</td></tr>`,
          )}</table></div>`
        : html`<div class="card">In deze periode is er nog niets geteld. Het tellen begint zodra de speler is bijgewerkt; de aantallen komen elke paar minuten binnen.</div>`}
      <p class="help">${EXPLAIN}</p></div>`,
    );
  });

  app.get(`${BASE}/csv`, async (req, reply) => {
    const l = await load(req);
    const rows = await playRows(db, l.orgId, l.filter);
    const lines = [["Datum", "Dia", "Scherm", "Vertoningen", "Seconden in beeld"], ...rows.map((r) => [r.day, csvCell(r.label), csvCell(r.screen), String(r.plays), String(Math.round(r.ms / 1000))])];
    return reply
      .type("text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="afspeelrapport-${l.filter.from}-${l.filter.until}.csv"`)
      // Puntkomma's en een BOM: zo opent een Nederlandse Excel het bestand goed.
      .send(`\ufeff${lines.map((c) => c.join(";")).join("\r\n")}\r\n`);
  });

  async function one(req: FastifyRequest, key: string) {
    if (!uuid.safeParse(key).success) return null;
    const l = await load(req);
    const report = await slideReport(db, l.orgId, key, l.filter);
    return report && { l, report };
  }

  app.get<{ Params: { key: string } }>(`${BASE}/dia/:key`, async (req, reply) => {
    const found = await one(req, req.params.key);
    if (!found) return reply.code(404).send("Niet gevonden");
    const { l, report: r } = found;
    const here = `${BASE}/dia/${r.key}`;
    return send(
      reply,
      req,
      `Afspeelrapport ${r.label}`,
      html`<style>${raw(CSS)}</style><div class="report"><p><a href="${BASE}${l.query()}">&larr; Alle dia's</a></p>
      <div class="row">${r.previewId ? html`<img class="thumb" src="/slides/${r.previewId}/preview.png" alt="">` : ""}<div class="grow"><h1 style="margin:0">${r.label}</h1>
        <div class="muted">${r.presentations.length ? r.presentations.join(", ") : "Verwijderde dia"}</div></div>
        <a class="btn" href="${here}/pdf${l.query()}" target="_blank">Pdf maken</a></div>
      <div style="height:16px"></div>${filterForm(l, here)}${gaps(l)}${slideFragment(r, l.filter)}<p class="help">${EXPLAIN}</p></div>`,
    );
  });

  app.get<{ Params: { key: string } }>(`${BASE}/dia/:key/pdf`, async (req, reply) => {
    const found = await one(req, req.params.key);
    if (!found) return reply.code(404).send("Niet gevonden");
    const { l, report } = found;
    const pdf = await slidePdf(report, l.filter, req.user!.orgName, l.scopeName);
    if (!pdf) return reply.code(503).type("text/plain; charset=utf-8").send("Er staat geen Chromium op de server, dus er kan geen pdf worden gemaakt. Gebruik Afdrukken in de browser.");
    return reply.type("application/pdf").header("content-disposition", `inline; filename="afspeelrapport-${l.filter.from}-${l.filter.until}.pdf"`).send(pdf);
  });
}
