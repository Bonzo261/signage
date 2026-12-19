import type { FastifyInstance } from "fastify";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dayLabel, occurrences, summarizeAgenda, zonedToUtc } from "../src/agenda.js";
import { config } from "../src/config.js";
import type { Db } from "../src/db.js";
import { parseCapabilities } from "../src/routes/player.js";
import { previewPath } from "../src/storage.js";
import { chromiumPath, snapshot } from "../src/webpage.js";
import { renderNext } from "../src/worker.js";
import { post, setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;
let server: http.Server;
let base = "";

// Chromium van Playwright in de testomgeving; op de server is dat /usr/bin/chromium.
const TEST_CHROMIUM = ["/opt/pw-browsers/chromium", "/usr/bin/chromium"].find((p) => fs.existsSync(p));
const ICS = `BEGIN:VCALENDAR
VERSION:2.0
X-WR-CALNAME:Zaal 1
BEGIN:VTIMEZONE
TZID:W. Europe Standard Time
BEGIN:STANDARD
DTSTART:16011028T030000
RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:16010325T020000
RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
END:DAYLIGHT
END:VTIMEZONE
BEGIN:VEVENT
UID:wekelijks
SUMMARY:Teamoverleg
LOCATION:Zaal 1
DTSTART;TZID=W. Europe Standard Time:20261201T090000
DTEND;TZID=W. Europe Standard Time:20261201T100000
RRULE:FREQ=WEEKLY;BYDAY=TU,SA
EXDATE;TZID=W. Europe Standard Time:20261222T090000
END:VEVENT
BEGIN:VEVENT
UID:wekelijks
RECURRENCE-ID;TZID=W. Europe Standard Time:20261226T090000
SUMMARY:Teamoverleg (verzet)
DTSTART;TZID=W. Europe Standard Time:20261226T140000
DTEND;TZID=W. Europe Standard Time:20261226T150000
END:VEVENT
BEGIN:VEVENT
UID:utc
SUMMARY:Bezoek leverancier
DTSTART:20261219T130000Z
DTEND:20261219T143000Z
END:VEVENT
BEGIN:VEVENT
UID:afgelopen
SUMMARY:Ontbijt
DTSTART;TZID=Europe/Amsterdam:20261219T070000
DTEND;TZID=Europe/Amsterdam:20261219T080000
END:VEVENT
BEGIN:VEVENT
UID:heledag
SUMMARY:Open dag
DTSTART;VALUE=DATE:20261219
DTEND;VALUE=DATE:20261220
END:VEVENT
BEGIN:VEVENT
UID:meerdaags
SUMMARY:Kerstvakantie
DTSTART;VALUE=DATE:20261219
DTEND;VALUE=DATE:20270104
END:VEVENT
BEGIN:VEVENT
UID:geannuleerd
SUMMARY:Afgezegd
STATUS:CANCELLED
DTSTART:20261219T150000Z
DTEND:20261219T160000Z
END:VEVENT
END:VCALENDAR
`;

// Zaterdag 19 december 2026, 8:30 in Nederland: het ontbijt (7-8 uur) is net voorbij.
const NOW = new Date("2026-12-19T07:30:00Z");

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  server = http.createServer((req, res) => {
    if (req.url === "/agenda.ics") {
      res.writeHead(200, { "content-type": "text/calendar" });
      return res.end(ICS);
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><html><body style="margin:0;background:#0057a3;color:#fff;font:64px sans-serif">
      <h1 id="t">Omzet vandaag</h1><script>setTimeout(() => (document.getElementById("t").textContent = "Omzet: € 1.234"), 300)</script></body></html>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await app.close();
  await db.end();
});

async function orgOf(name: string) {
  const { rows } = await db.query("SELECT o.id AS org_id, p.id AS pres_id FROM organizations o JOIN presentations p ON p.org_id = o.id WHERE o.name = $1", [name]);
  return rows[0] as { org_id: string; pres_id: string };
}

async function pairPlayer(cookie: string, presId: string, name: string, capabilities?: string) {
  const reg = (await app.inject({ method: "POST", url: "/api/player/register", payload: {} })).json();
  await post(app, cookie, "/players/claim", { code: reg.pairingCode, name, presentation_id: presId });
  const headers: Record<string, string> = { authorization: `Bearer ${reg.secret}` };
  if (capabilities) headers["x-player-capabilities"] = capabilities;
  return async () => (await app.inject({ method: "GET", url: "/api/player/manifest", headers })).json();
}

async function addSlide(cookie: string, presId: string, template: string, fields: Record<string, string>) {
  const created = await post(app, cookie, `/presentations/${presId}/slides`, { template, label: template });
  const id = /\/slides\/([0-9a-f-]+)/.exec(String(created.headers.location))![1]!;
  const f = Object.fromEntries(Object.entries(fields).map(([k, v]) => [`f_${k}`, v]));
  await post(app, cookie, `/slides/${id}`, { label: template, enabled: "1", duration_s: "3", ...f });
  return id;
}

describe("agenda uit een iCal-link", () => {
  it("schrijft herhalingen uit, met tijdzones, uitzonderingen en hele dagen", () => {
    const today = occurrences(ICS, NOW, 1);
    expect(today.map((o) => o.title)).toEqual(["Open dag", "Kerstvakantie", "Teamoverleg", "Bezoek leverancier"]);
    // 09:00 in de tijdzone van Outlook (W. Europe Standard Time) is 09:00 in Nederland.
    const sum = summarizeAgenda(today, { count: 6, location: true }, NOW);
    expect(sum.days).toHaveLength(1);
    expect(sum.days[0]!.items).toEqual([
      { time: "Hele dag", title: "Open dag", location: "" },
      { time: "t/m zo 3 jan", title: "Kerstvakantie", location: "" },
      { time: "09:00 – 10:00", title: "Teamoverleg", location: "Zaal 1" },
      { time: "14:00 – 15:30", title: "Bezoek leverancier", location: "" },
    ]);
  });

  it("toont een week met verzette en overgeslagen keren", () => {
    const week = occurrences(ICS, NOW, 8).filter((o) => o.title.startsWith("Teamoverleg"));
    // Za 19 (9:00), di 22 valt uit (EXDATE), za 26 verzet naar 14:00.
    expect(week.map((o) => [o.startDay, o.title, o.start.toISOString()])).toEqual([
      ["2026-12-19", "Teamoverleg", "2026-12-19T08:00:00.000Z"],
      ["2026-12-26", "Teamoverleg (verzet)", "2026-12-26T13:00:00.000Z"],
    ]);
    const sum = summarizeAgenda(occurrences(ICS, NOW, 7), { count: 3, location: false }, NOW);
    expect(sum.more).toBe(1);
    expect(dayLabel("2026-12-20", "2026-12-19")).toBe("Morgen");
    expect(dayLabel("2026-12-26", "2026-12-19")).toBe("za 26 dec");
    expect(zonedToUtc(2026, 7, 1, 12, 0, 0, "Europe/Amsterdam").toISOString()).toBe("2026-07-01T10:00:00.000Z");
  });

  it("maakt een agendadia van een iCal-link", async () => {
    process.env.FEED_ALLOW_PRIVATE = "true";
    try {
      const cookie = await signup(app, "Agenda", "agenda@test.nl");
      const { org_id, pres_id } = await orgOf("Agenda");
      const id = await addSlide(cookie, pres_id, "agenda", { ical_url: `${base}/agenda.ics`, title: "Zaal 1", period: "7" });
      while (await renderNext(db, org_id));
      const s = (await db.query("SELECT render_status, render_error, clip_sha FROM slides WHERE id = $1", [id])).rows[0];
      expect(s).toMatchObject({ render_status: "done", render_error: null });
      expect(s.clip_sha).toMatch(/^[a-f0-9]{64}$/);

      // Geen agenda achter het adres: het voorbeeld zegt dat.
      const live = await post(app, cookie, `/slides/${id}/live-preview.png`, { f_ical_url: `${base}/pagina` });
      expect(live.headers["content-type"]).toBe("image/png");
    } finally {
      delete process.env.FEED_ALLOW_PRIVATE;
    }
  });
});

describe("mogelijkheden van een speler", () => {
  it("leest de kop X-Player-Capabilities", () => {
    expect(parseCapabilities("web, video,teleport")).toEqual(["video", "web"]);
    expect(parseCapabilities("")).toEqual(["video"]);
    expect(parseCapabilities(undefined)).toBeNull();
  });
});

describe.skipIf(!TEST_CHROMIUM)("live webpagina", () => {
  it("maakt een momentopname op schermformaat en weigert het eigen netwerk", async () => {
    config.chromiumPath = TEST_CHROMIUM!;
    process.env.FEED_ALLOW_PRIVATE = "true";
    const shot = await snapshot(`${base}/`, { w: 1920, h: 1080, zoom: 1.5, waitS: 1 });
    expect([shot.png.readUInt32BE(16), shot.png.readUInt32BE(20)]).toEqual([1920, 1080]);
    delete process.env.FEED_ALLOW_PRIVATE;
    await expect(snapshot(`${base}/`, { w: 1920, h: 1080, zoom: 1, waitS: 0 })).rejects.toThrow("niet toegestaan");
    await expect(snapshot("ftp://example.com/", { w: 1920, h: 1080, zoom: 1, waitS: 0 })).rejects.toThrow("http://");
  }, 60_000);

  it("live op een speler met browser, momentopname of overslaan op andere spelers", async () => {
    config.chromiumPath = TEST_CHROMIUM!;
    process.env.FEED_ALLOW_PRIVATE = "true";
    try {
      const cookie = await signup(app, "Web", "web@test.nl");
      const { org_id, pres_id } = await orgOf("Web");
      // Alleen de webpagina laten draaien.
      await db.query("UPDATE slides SET enabled = false WHERE presentation_id = $1", [pres_id]);
      const id = await addSlide(cookie, pres_id, "webpagina", { url: `${base}/`, zoom: "150", wait: "2" });
      while (await renderNext(db, org_id));
      const s = (await db.query("SELECT * FROM slides WHERE id = $1", [id])).rows[0];
      expect(s).toMatchObject({ render_status: "done", render_error: null, clip_placeholder: false });
      const preview = fs.readFileSync(previewPath(id));
      expect([preview.readUInt32BE(16), preview.readUInt32BE(20)]).toEqual([1920, 1080]);

      const zero = await pairPlayer(cookie, pres_id, "Pi Zero");
      const pi5 = await pairPlayer(cookie, pres_id, "Pi 5", "video,web");
      const mZero = await zero();
      const m5 = await pi5();
      expect(mZero.clips).toHaveLength(1);
      expect(mZero.clips[0].web).toBeUndefined();
      expect(m5.clips[0]).toMatchObject({ sha256: s.clip_sha, web: { url: `${base}/`, zoom: 1.5 } });
      expect(m5.version).not.toBe(mZero.version);
      const caps = (await db.query("SELECT name, capabilities FROM players WHERE org_id = $1 ORDER BY name", [org_id])).rows;
      expect(caps).toEqual([
        { name: "Pi 5", capabilities: ["video", "web"] },
        { name: "Pi Zero", capabilities: ["video"] },
      ]);

      let page = (await app.inject({ method: "GET", url: `/presentations/${pres_id}`, headers: { cookie } })).body;
      expect(page).toContain("Live op: Pi 5");
      expect(page).toContain("Momentopname op: Pi Zero");

      // Overslaan op spelers zonder browser.
      await post(app, cookie, `/slides/${id}`, { label: "webpagina", enabled: "1", duration_s: "3", f_url: `${base}/`, f_without_browser: "overslaan" });
      while (await renderNext(db, org_id));
      expect((await zero()).clips).toEqual([]);
      expect((await pi5()).clips).toHaveLength(1);
      page = (await app.inject({ method: "GET", url: `/presentations/${pres_id}`, headers: { cookie } })).body;
      expect(page).toContain("Overgeslagen op Pi Zero (geen browser)");
      const players = (await app.inject({ method: "GET", url: "/players", headers: { cookie } })).body;
      expect(players).toContain("1 webpagina-dia overgeslagen");
      expect(players).toContain("Toont 1 webpagina-dia live.");

      // Staand scherm: ook de Pi 5 krijgt de (gedraaide) momentopname, niet live.
      await db.query("UPDATE presentations SET orientation = 'staand-rechtsom' WHERE id = $1", [pres_id]);
      await post(app, cookie, `/slides/${id}`, { label: "webpagina", enabled: "1", duration_s: "3", f_url: `${base}/`, f_without_browser: "momentopname" });
      while (await renderNext(db, org_id));
      const staand = await pi5();
      expect(staand.clips).toHaveLength(1);
      expect(staand.clips[0].web).toBeUndefined();
    } finally {
      delete process.env.FEED_ALLOW_PRIVATE;
    }
  }, 120_000);
});

describe("webpagina zonder browser op de server", () => {
  it("maakt een plaatshouder: live op spelers met browser, overgeslagen op andere", async () => {
    const before = config.chromiumPath;
    config.chromiumPath = "/bestaat/niet";
    const hasSystemChromium = chromiumPath() !== null;
    try {
      if (hasSystemChromium) return; // op een machine met /usr/bin/chromium is dit niet na te bootsen
      const cookie = await signup(app, "Zonder", "zonder@test.nl");
      const { org_id, pres_id } = await orgOf("Zonder");
      await db.query("UPDATE slides SET enabled = false WHERE presentation_id = $1", [pres_id]);
      const id = await addSlide(cookie, pres_id, "webpagina", { url: "https://voorbeeld.nl/dashboard" });
      while (await renderNext(db, org_id));
      const s = (await db.query("SELECT * FROM slides WHERE id = $1", [id])).rows[0];
      expect(s.render_status).toBe("done");
      expect(s.clip_placeholder).toBe(true);
      expect(s.render_error).toContain("geen browser");

      const zero = await pairPlayer(cookie, pres_id, "Pi Zero");
      const pi5 = await pairPlayer(cookie, pres_id, "Pi 5", "video,web");
      expect((await zero()).clips).toEqual([]);
      expect((await pi5()).clips[0].web.url).toBe("https://voorbeeld.nl/dashboard");
      const page = (await app.inject({ method: "GET", url: `/presentations/${pres_id}`, headers: { cookie } })).body;
      expect(page).toContain("geen momentopname");
    } finally {
      config.chromiumPath = before;
    }
  });
});
