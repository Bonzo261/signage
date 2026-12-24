import type { FastifyInstance } from "fastify";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config } from "../src/config.js";
import type { Db } from "../src/db.js";
import { sentMail } from "../src/mail.js";
import { checkPlayers, tvShouldBeOn } from "../src/monitor.js";
import { fitSmall, probeVideo } from "../src/render.js";
import { clipPath, previewPath } from "../src/storage.js";
import { SMALL_WIDTHS, templates, type LiveData } from "../src/templates.js";
import { beaufort, summarize, weatherKind } from "../src/weather.js";
import { queueFeedRefresh, renderNext } from "../src/worker.js";
import { multipart, post, setupTestApp, signup } from "./helpers.js";

const require = createRequire(import.meta.url);

let db: Db;
let app: FastifyInstance;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

async function orgOf(name: string) {
  const { rows } = await db.query("SELECT o.id AS org_id, p.id AS pres_id FROM organizations o JOIN presentations p ON p.org_id = o.id WHERE o.name = $1", [name]);
  return rows[0] as { org_id: string; pres_id: string };
}

/** Breedte en hoogte uit de kop van een PNG. */
const pngSize = (buf: Buffer) => [buf.readUInt32BE(16), buf.readUInt32BE(20)];

async function pairPlayer(cookie: string, presId: string) {
  const reg = (await app.inject({ method: "POST", url: "/api/player/register", payload: {} })).json();
  await post(app, cookie, "/players/claim", { code: reg.pairingCode, name: "Tv", presentation_id: presId });
  const auth = { authorization: `Bearer ${reg.secret}` };
  const manifest = async () => (await app.inject({ method: "GET", url: "/api/player/manifest", headers: auth })).json();
  return { id: reg.playerId as string, auth, manifest };
}

describe("lettertypen bij Huisstijl", () => {
  it("eigen lettertype uploaden, kiezen en gebruiken; WOFF2 wordt geweigerd", async () => {
    const cookie = await signup(app, "Letters", "letters@test.nl");
    const { org_id, pres_id } = await orgOf("Letters");
    const dir = path.join(path.dirname(require.resolve("@fontsource/lato/package.json")), "files");

    const woff2 = multipart({ field: "file", filename: "x.woff2", type: "font/woff2", data: fs.readFileSync(path.join(dir, "lato-latin-400-normal.woff2")) });
    const bad = await app.inject({ method: "POST", url: "/media", headers: { cookie, ...woff2.headers }, payload: woff2.payload });
    expect(decodeURIComponent(String(bad.headers.location))).toContain("WOFF2");

    const up = multipart({ field: "file", filename: "Huisletter.woff", type: "font/woff", data: fs.readFileSync(path.join(dir, "lato-latin-400-normal.woff")) });
    await app.inject({ method: "POST", url: "/media", headers: { cookie, ...up.headers }, payload: up.payload });
    const font = (await db.query("SELECT id, mime FROM media WHERE org_id = $1", [org_id])).rows[0];
    expect(font.mime).toBe("font/woff");

    const settings = await app.inject({ method: "GET", url: "/settings", headers: { cookie } });
    expect(settings.body).toContain("Lettertype voor koppen");
    expect(settings.body).toContain("Huisletter.woff");

    // Voorbeeld met de keuze, nog zonder op te slaan.
    const live = await post(app, cookie, "/settings/live-preview.png", { font_heading: "playfair-display", font_body: "eigen", font_regular_media_id: font.id });
    expect(live.headers["content-type"]).toBe("image/png");

    const { rows: slides } = await db.query("SELECT id FROM slides WHERE presentation_id = $1 ORDER BY position", [pres_id]);
    await post(app, cookie, `/slides/${slides[0].id}`, { label: "Betalen", f_title: "Betalen", f_body: "Tekst", enabled: "1", duration_s: "3" });
    while (await renderNext(db, org_id));
    const before = (await db.query("SELECT render_hash FROM slides WHERE id = $1", [slides[0].id])).rows[0].render_hash;

    await post(app, cookie, "/settings/style", { font_heading: "playfair-display", font_body: "eigen", font_regular_media_id: font.id, font_bold_media_id: "" });
    const org = (await db.query("SELECT font_heading, font_body, font_regular_media_id FROM organizations WHERE id = $1", [org_id])).rows[0];
    expect(org).toEqual({ font_heading: "playfair-display", font_body: "eigen", font_regular_media_id: font.id });
    while (await renderNext(db, org_id));
    const after = (await db.query("SELECT render_hash, render_status FROM slides WHERE id = $1", [slides[0].id])).rows[0];
    expect(after.render_status).toBe("done");
    expect(after.render_hash).not.toBe(before);

    // Een lettertype in gebruik kan niet weg; een ongeldige keuze wordt genegeerd.
    const del = await post(app, cookie, `/media/${font.id}/delete`, {});
    expect(decodeURIComponent(String(del.headers.location))).toContain("lettertype in de huisstijl");
    await post(app, cookie, "/settings/style", { font_heading: "comic-sans" });
    expect((await db.query("SELECT font_heading FROM organizations WHERE id = $1", [org_id])).rows[0].font_heading).toBe("playfair-display");
  });
});

describe("staand scherm", () => {
  it("maakt staande dia's, gedraaid in een liggende clip, en meldt dat in het manifest", async () => {
    const cookie = await signup(app, "Staand", "staand@test.nl");
    const { org_id, pres_id } = await orgOf("Staand");
    const { rows: slides } = await db.query("SELECT id FROM slides WHERE presentation_id = $1 ORDER BY position", [pres_id]);
    await post(app, cookie, `/slides/${slides[0].id}`, { label: "Betalen", f_title: "Betalen", f_body: "Tekst", enabled: "1", duration_s: "3" });
    const res = await post(app, cookie, `/presentations/${pres_id}`, { name: "Presentatie", default_duration_s: "10", orientation: "staand-rechtsom" });
    expect(decodeURIComponent(String(res.headers.location))).toContain("andere scherm");
    while (await renderNext(db, org_id));

    const slide = (await db.query("SELECT clip_sha FROM slides WHERE id = $1", [slides[0].id])).rows[0];
    expect(pngSize(fs.readFileSync(previewPath(slides[0].id)))).toEqual([1080, 1920]);
    const info = await probeVideo(clipPath(slide.clip_sha));
    expect([info!.width, info!.height]).toEqual([1920, 1080]);

    const player = await pairPlayer(cookie, pres_id);
    const m = await player.manifest();
    expect(m.screen).toBe("staand-rechtsom");
    expect(m.clips).toHaveLength(1);

    // Export en import houden de stand vast.
    const exp = (await app.inject({ method: "GET", url: `/presentations/${pres_id}/export.json`, headers: { cookie } })).json();
    expect(exp.presentation.orientation).toBe("staand-rechtsom");
    expect(exp.brand.fonts).toEqual({ heading: "inter", body: "inter" });
  });
});

describe("klein scherm", () => {
  it("maakt kleine clips met grotere letters, en kleinere letters als er veel tekst is", async () => {
    const cookie = await signup(app, "Klein", "klein@test.nl");
    const { org_id, pres_id } = await orgOf("Klein");
    const { rows: slides } = await db.query("SELECT id FROM slides WHERE presentation_id = $1 ORDER BY position", [pres_id]);
    const save = (i: number, body: string) => post(app, cookie, `/slides/${slides[i].id}`, { label: "Dia", f_title: "Betalen", f_body: body, enabled: "1", duration_s: "3" });
    await save(0, "Tekst");
    await save(1, Array.from({ length: 8 }, () => "Dit is een regel met behoorlijk wat tekst voor een klein scherm.").join("\n"));
    await post(app, cookie, `/presentations/${pres_id}`, { name: "Presentatie", default_duration_s: "10", orientation: "klein" });
    while (await renderNext(db, org_id));

    expect(pngSize(fs.readFileSync(previewPath(slides[0].id)))).toEqual([1280, 720]);
    expect(pngSize(fs.readFileSync(previewPath(slides[1].id)))[0]).toBeGreaterThan(1280);
    for (const s of slides.slice(0, 2)) {
      const { clip_sha } = (await db.query("SELECT clip_sha FROM slides WHERE id = $1", [s.id])).rows[0];
      const info = await probeVideo(clipPath(clip_sha));
      expect([info!.width, info!.height]).toEqual([800, 450]);
    }

    const m = await (await pairPlayer(cookie, pres_id)).manifest();
    expect(m.screen).toBe("klein");
    expect((await app.inject({ method: "GET", url: `/presentations/${pres_id}/export.json`, headers: { cookie } })).json().presentation.orientation).toBe("klein");
  });

  const small = (template: string, fields: Record<string, string>, data?: LiveData) =>
    fitSmall(template, fields, {}, { orgName: "Test", primary: "#0b5fa5", accent: "#f5b301", logo: null, small: SMALL_WIDTHS[0] }, data);

  it("kiest het kleinste vlak waar de inhoud op past", async () => {
    expect((await small("mededeling", { headline: "Welkom" })).small).toBe(1280);
    expect((await small("info", { title: "Titel", body: "Veel tekst op deze dia. ".repeat(40) })).small).toBeGreaterThan(1280);
    // Een vrije dia heeft een vaste indeling.
    expect((await small("vrij", {})).small).toBe(1280);
  });

  it("een volle menukaart krijgt eerst kleinere letters voordat er producten afvallen", async () => {
    const items = Array.from({ length: 24 }, (_, i) => ({ name: `Broodje ${i}`, description: "Met sla", prices: [450], badge: "", soldOut: false }));
    expect((await small("menu", { title: "Lunch" }, { menu: { categories: [{ name: "Lunch", note: "", priceLabels: [], items }] } })).small).toBeGreaterThan(1280);
  });

  it("agenda: hoogstens vier afspraken, de rest wordt geteld", () => {
    const items = Array.from({ length: 6 }, (_, i) => ({ time: `1${i}:00`, title: `Les ${i}`, location: "" }));
    const el = JSON.stringify(templates.agenda!.build({}, {}, { orgName: "Test", primary: "#0b5fa5", accent: "#f5b301", logo: null, small: 1280 }, { agenda: { days: [{ label: "Vandaag", items }], more: 1 } }));
    expect(el).toContain("Les 3");
    expect(el).not.toContain("Les 4");
    expect(el).toContain("En nog 3 afspraken");
  });
});

describe("weerdia", () => {
  let server: http.Server;
  let failing = false;
  const now = new Date("2026-12-18T09:30:00Z");

  const forecast = () => ({
    properties: {
      timeseries: Array.from({ length: 80 }, (_, i) => ({
        time: new Date(Date.UTC(2026, 11, 18, 9) + i * 3600_000).toISOString(),
        data: {
          instant: { details: { air_temperature: 4 + (i % 10), wind_speed: 6 } },
          ...(i < 60 ? { next_1_hours: { summary: { symbol_code: i % 2 ? "rain" : "partlycloudy_day" }, details: { precipitation_amount: 0.2 } } } : {}),
          next_6_hours: { summary: { symbol_code: "cloudy" }, details: { precipitation_amount: 1 } },
        },
      })),
    },
  });

  beforeAll(async () => {
    process.env.FEED_ALLOW_PRIVATE = "true";
    server = http.createServer((req, res) => {
      if (failing) return res.writeHead(500).end();
      if (req.url!.startsWith("/geo")) {
        const q = new URL(req.url!, "http://x").searchParams.get("q");
        const docs = q === "Drunen" ? [{ woonplaatsnaam: "Drunen", weergavenaam: "Drunen, Heusden, Noord-Brabant", centroide_ll: "POINT(5.1338 51.6853)" }] : [];
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ response: { docs } }));
      }
      expect(req.headers["user-agent"]).toContain("Dialoop");
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(forecast()));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.GEOCODER_URL = `${base}/geo`;
    process.env.WEATHER_API_URL = `${base}/weer`;
  });
  afterAll(() => {
    delete process.env.FEED_ALLOW_PRIVATE;
    delete process.env.GEOCODER_URL;
    delete process.env.WEATHER_API_URL;
    server.close();
  });

  it("zet de verwachting om naar nu, uren en dagen", () => {
    const w = summarize(forecast().properties.timeseries, "Drunen", { days: 3, hours: 4 }, now, "Europe/Amsterdam");
    expect(w.now).toMatchObject({ temp: 4, kind: "half-bewolkt", label: "Half bewolkt", wind: 4 });
    expect(w.hours.map((h) => h.label)).toEqual(["12:00", "15:00", "18:00", "21:00"]);
    expect(w.days.map((d) => d.label)).toEqual(["Vandaag", "Morgen", "zo 20"]);
    expect(w.days[1]).toMatchObject({ max: 13, min: 4 });
    expect(weatherKind("heavyrainshowers_night")).toMatchObject({ kind: "regen", night: true, label: "Zware regen" });
    expect(weatherKind("clearsky_night").label).toBe("Helder");
    expect(beaufort(0.1)).toBe(0);
    expect(beaufort(6)).toBe(4);
    expect(tvShouldBeOn(null, now)).toBe(true);
  });

  it("maakt de dia, ververst elk uur en houdt de vorige versie als de weerdienst faalt", async () => {
    const cookie = await signup(app, "Weer", "weer@test.nl");
    const { org_id, pres_id } = await orgOf("Weer");
    const created = await post(app, cookie, `/presentations/${pres_id}/slides`, { template: "weer", label: "Weer" });
    const slideId = /\/slides\/([0-9a-f-]+)/.exec(String(created.headers.location))![1]!;

    // Onbekende plaats: het voorbeeld laat zien wat er mis is.
    const live = await post(app, cookie, `/slides/${slideId}/live-preview.png`, { f_place: "Nergenshuizen" });
    expect(live.headers["content-type"]).toBe("image/png");

    await post(app, cookie, `/slides/${slideId}`, { label: "Weer", f_place: "Drunen", enabled: "1", duration_s: "3" });
    while (await renderNext(db, org_id));
    const first = (await db.query("SELECT * FROM slides WHERE id = $1", [slideId])).rows[0];
    expect(first.render_status).toBe("done");
    expect(first.render_error).toBeNull();

    // Standaard elk uur: na 30 minuten nog niet, na 61 minuten wel opnieuw.
    await db.query("UPDATE slides SET data_refreshed_at = now() - interval '30 minutes' WHERE id = $1", [slideId]);
    expect(await queueFeedRefresh(db, org_id)).toBe(0);
    await db.query("UPDATE slides SET data_refreshed_at = now() - interval '61 minutes' WHERE id = $1", [slideId]);
    expect(await queueFeedRefresh(db, org_id)).toBe(1);

    failing = true;
    const { clearNewsCache } = await import("../src/news.js");
    clearNewsCache();
    while (await renderNext(db, org_id));
    const after = (await db.query("SELECT * FROM slides WHERE id = $1", [slideId])).rows[0];
    expect(after.clip_sha).toBe(first.clip_sha);
    expect(after.render_error).toContain("Weer ophalen mislukt");
    failing = false;
  });
});

describe("opdrachten op afstand en meldingen", () => {
  it("geeft een opdracht via het manifest, neemt het resultaat en de schermafbeelding aan", async () => {
    const cookie = await signup(app, "Afstand", "afstand@test.nl");
    const { pres_id } = await orgOf("Afstand");
    const player = await pairPlayer(cookie, pres_id);
    expect((await player.manifest()).command).toBeNull();

    expect((await post(app, cookie, `/players/${player.id}/command`, { type: "format-c" })).headers.location).toContain("Onbekende");
    await post(app, cookie, `/players/${player.id}/command`, { type: "screenshot" });
    const cmd = (await player.manifest()).command;
    expect(cmd.type).toBe("screenshot");
    expect((await app.inject({ method: "GET", url: "/players", headers: { cookie } })).body).toContain("wacht op de speler");

    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]);
    expect((await app.inject({ method: "POST", url: "/api/player/screenshot", headers: { "content-type": "image/jpeg" }, payload: jpeg })).statusCode).toBe(401);
    const up = await app.inject({ method: "POST", url: "/api/player/screenshot", headers: { ...player.auth, "content-type": "image/jpeg" }, payload: jpeg });
    expect(up.statusCode).toBe(204);
    await app.inject({ method: "POST", url: "/api/player/status", headers: player.auth, payload: { tvOn: true, commandDone: { id: cmd.id, ok: true, message: null } } });

    expect((await player.manifest()).command).toBeNull();
    const row = (await db.query("SELECT command_result, screenshot_at FROM players WHERE id = $1", [player.id])).rows[0];
    expect(row.command_result).toMatchObject({ type: "screenshot", ok: true });
    expect(row.screenshot_at).toBeTruthy();
    const page = await app.inject({ method: "GET", url: "/players", headers: { cookie } });
    expect(page.body).toContain("Schermafbeelding gemaakt");
    const shot = await app.inject({ method: "GET", url: `/players/${player.id}/screenshot.jpg`, headers: { cookie } });
    expect(shot.headers["content-type"]).toBe("image/jpeg");
    // Een andere organisatie ziet de schermafbeelding niet.
    const other = await signup(app, "Ander", "ander-afstand@test.nl");
    expect((await app.inject({ method: "GET", url: `/players/${player.id}/screenshot.jpg`, headers: { cookie: other } })).statusCode).toBe(404);
  });

  it("mailt als een scherm offline gaat (binnen het schema) en weer online komt", async () => {
    const smtp = config.smtpUrl;
    config.smtpUrl = "test";
    try {
      const cookie = await signup(app, "Melding", "melding@test.nl");
      const { pres_id } = await orgOf("Melding");
      const player = await pairPlayer(cookie, pres_id);
      await player.manifest();
      const saved = await post(app, cookie, "/players/alerts", { alert_emails: "beheer@melding.nl, geen-adres", alert_after_min: "15" });
      expect(decodeURIComponent(String(saved.headers.location))).toContain("Opgeslagen");

      const now = new Date();
      sentMail.length = 0;
      await db.query("UPDATE players SET last_seen_at = $2::timestamptz - interval '10 minutes' WHERE id = $1", [player.id, now]);
      expect(await checkPlayers(db, now)).toBe(0);

      // Buiten het schema (tv hoort uit) geen melding.
      const local = new Intl.DateTimeFormat("en-GB", { timeZone: config.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
      const [hh] = local.split(":").map(Number);
      const pad = (n: number) => String((n + 24) % 24).padStart(2, "0") + ":00";
      await db.query("UPDATE players SET last_seen_at = $2::timestamptz - interval '20 minutes', schedule = $3 WHERE id = $1", [
        player.id,
        now,
        { on: pad(hh! + 2), off: pad(hh! + 3), days: [1, 2, 3, 4, 5, 6, 7] },
      ]);
      expect(await checkPlayers(db, now)).toBe(0);

      await db.query("UPDATE players SET schedule = NULL WHERE id = $1", [player.id]);
      expect(await checkPlayers(db, now)).toBe(1);
      expect(sentMail.at(-1)).toMatchObject({ to: ["beheer@melding.nl"], subject: "Scherm offline: Tv" });
      expect(await checkPlayers(db, now)).toBe(0); // maar één mail

      await player.manifest(); // weer online
      expect(await checkPlayers(db, new Date())).toBe(1);
      expect(sentMail.at(-1)!.subject).toBe("Scherm weer online: Tv");

      await post(app, cookie, "/players/alerts/test", {});
      expect(sentMail.at(-1)!.subject).toContain("Testmail");
    } finally {
      config.smtpUrl = smtp;
    }
  });
});

describe("API voor spoedmeldingen", () => {
  it("met een sleutel een tekst tonen, een dia tonen en stoppen; alleen binnen de eigen organisatie", async () => {
    const cookie = await signup(app, "Koppel", "koppel@test.nl");
    const { org_id, pres_id } = await orgOf("Koppel");
    const editor = await app.inject({ method: "GET", url: "/integrations", headers: { cookie } });
    expect(editor.body).toContain("API-sleutels");

    const created = await post(app, cookie, "/integrations", { name: "Alarm" });
    const key = /<pre class="snippet">(dlp_[\w-]+)<\/pre>/.exec(created.body)?.[1];
    expect(key).toBeTruthy();
    const auth = { authorization: `Bearer ${key}` };
    const api = (method: "GET" | "POST" | "DELETE", url: string, payload?: object, headers: Record<string, string> = auth) =>
      app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

    expect((await api("GET", "/api/v1/presentations", undefined, { authorization: "Bearer fout" })).statusCode).toBe(401);
    const list = (await api("GET", "/api/v1/presentations")).json();
    expect(list.presentations[0].id).toBe(pres_id);
    expect((await api("POST", "/api/v1/urgent", {})).statusCode).toBe(400);

    // Tekst: de server maakt een mededeling en zet de spoedmelding aan.
    const started = await api("POST", "/api/v1/urgent", { text: "Ontruimen via de nooduitgang", minutes: 30 });
    expect(started.statusCode).toBe(200);
    const slide = (await db.query("SELECT id, template, fields, enabled FROM slides WHERE presentation_id = $1 AND label = 'Spoedmelding (via API)'", [pres_id])).rows[0];
    expect(slide).toMatchObject({ template: "mededeling", enabled: false });
    expect(slide.fields.headline).toBe("Ontruimen via de nooduitgang");
    const pres = (await db.query("SELECT urgent_slide_id, urgent_until FROM presentations WHERE id = $1", [pres_id])).rows[0];
    expect(pres.urgent_slide_id).toBe(slide.id);
    expect(pres.urgent_until).toBeTruthy();

    while (await renderNext(db, org_id));
    const player = await pairPlayer(cookie, pres_id);
    const m = await player.manifest();
    expect(m.urgent).toBe(true);
    expect(m.clips).toHaveLength(1);

    // Zelfde tekst nog eens: dezelfde dia, niet opnieuw maken.
    await api("POST", "/api/v1/urgent", { text: "Ontruimen via de nooduitgang" });
    expect((await db.query("SELECT render_status FROM slides WHERE id = $1", [slide.id])).rows[0].render_status).toBe("done");

    // Bestaande dia van een andere organisatie: onbekend.
    await signup(app, "Vreemd", "vreemd@test.nl");
    const vreemd = await orgOf("Vreemd");
    const vreemdeDia = (await db.query("SELECT id FROM slides WHERE presentation_id = $1 LIMIT 1", [vreemd.pres_id])).rows[0].id;
    expect((await api("POST", "/api/v1/urgent", { slide: vreemdeDia })).statusCode).toBe(404);
    expect((await api("POST", "/api/v1/urgent", { text: "x", presentation: vreemd.pres_id })).statusCode).toBe(404);

    const stopped = await api("POST", "/api/v1/urgent/stop", {});
    expect(stopped.json().stopped).toEqual([pres_id]);
    expect((await player.manifest()).urgent).toBe(false);

    const players = (await api("GET", "/api/v1/players")).json().players;
    expect(players[0]).toMatchObject({ name: "Tv", online: true });

    // Ingetrokken sleutel werkt niet meer.
    const keyId = (await db.query("SELECT id FROM api_keys WHERE org_id = $1", [org_id])).rows[0].id;
    await post(app, cookie, `/integrations/${keyId}/delete`, {});
    expect((await api("GET", "/api/v1/presentations")).statusCode).toBe(401);
  });
});
