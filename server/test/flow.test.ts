import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { renderNext } from "../src/worker.js";
import { post, setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

async function registerPlayer() {
  const res = await app.inject({ method: "POST", url: "/api/player/register", payload: { agentVersion: "test" } });
  expect(res.statusCode).toBe(200);
  return res.json() as { playerId: string; secret: string; pairingCode: string };
}

const manifest = (secret: string) => app.inject({ method: "GET", url: "/api/player/manifest", headers: { authorization: `Bearer ${secret}` } });

async function renderAll() {
  while (await renderNext(db)) {
    /* tot de wachtrij leeg is */
  }
}

describe("van aanmelden tot afspelen", () => {
  it("koppelt een speler met de code van het scherm en levert daarna de clips", async () => {
    const cookie = await signup(app, "Zwemschool De Golf", "eigenaar@example.com");

    // Zonder gekozen branche krijgt een nieuwe organisatie vier algemene voorbeelddia's die uit staan.
    const { rows: all } = await db.query("SELECT id, label, enabled, template FROM slides ORDER BY position");
    expect(all.map((s) => s.label)).toEqual(["Welkom", "Over ons", "Openingstijden", "Contact"]);
    expect(all.every((s) => !s.enabled)).toBe(true);
    const slides = all.filter((s) => s.template === "info");

    const player = await registerPlayer();
    let m = await manifest(player.secret);
    expect(m.json()).toMatchObject({ state: "pending", pairingCode: player.pairingCode });
    expect(m.json().agent).toMatchObject({ url: "/install/player.tar.gz" });
    expect(m.json().agent.version).toMatch(/^[0-9a-f]{16}$/);

    // Zonder koppeling geen clips.
    expect((await app.inject({ method: "GET", url: `/api/player/clips/${"a".repeat(64)}.mp4`, headers: { authorization: `Bearer ${player.secret}` } })).statusCode).toBe(401);

    // Beheerder typt de code met kleine letters en een streepje: moet toch werken.
    const typed = `${player.pairingCode.slice(0, 3)}-${player.pairingCode.slice(3)}`.toLowerCase();
    const { rows: pres } = await db.query("SELECT id FROM presentations");
    const claim = await post(app, cookie, "/players/claim", { code: typed, name: "Tv ingang", presentation_id: pres[0].id });
    expect(claim.headers.location).toContain("Gekoppeld");

    m = await manifest(player.secret);
    expect(m.json()).toMatchObject({ state: "active", name: "Tv ingang", clips: [] });

    // Dia aanpassen en aanzetten; korte duur zodat de test snel is.
    await post(app, cookie, `/slides/${slides[0].id}`, { label: "Betalen", f_title: "Betalen", f_body: "Via incasso", enabled: "1", duration_s: "3", show_from: "", show_until: "", show_clock: "1" });
    await renderAll();

    m = await manifest(player.secret);
    const body = m.json();
    expect(body.clips).toHaveLength(1);
    expect(body.clips[0]).toMatchObject({ id: slides[0].id, durationMs: 3000 });
    const version1 = body.version;

    const clip = await app.inject({ method: "GET", url: body.clips[0].url, headers: { authorization: `Bearer ${player.secret}` } });
    expect(clip.statusCode).toBe(200);
    expect(clip.headers["content-type"]).toBe("video/mp4");
    expect(clip.rawPayload.subarray(4, 8).toString()).toBe("ftyp");

    // De speler meldt wat er op de tv staat; dat is te zien bij Spelers.
    const report = (data: unknown) =>
      app.inject({ method: "POST", url: "/api/player/status", headers: { authorization: `Bearer ${player.secret}` }, payload: data as object });
    expect((await report({ clipSha: body.clips[0].sha256, tvOn: true, cached: 1, total: 1, addresses: ["192.168.1.40"], setupPort: 8080, error: null })).statusCode).toBe(204);
    expect((await report({ clipSha: "niet-geldig" })).statusCode).toBe(400);
    let page = await app.inject({ method: "GET", url: "/players", headers: { cookie } });
    expect(page.body).toContain("Nu op de tv: <strong>Betalen</strong>");
    expect(page.body).toContain("192.168.1.40 (instelpagina op poort 8080)");
    await report({ clipSha: null, tvOn: false, cached: 0, total: 2, error: "Downloaden mislukt: test" });
    page = await app.inject({ method: "GET", url: "/players", headers: { cookie } });
    expect(page.body).toContain("tv uit volgens schema");
    expect(page.body).toContain("clips binnenhalen: 0 van 2");
    expect(page.body).toContain("Melding van de speler: Downloaden mislukt: test");

    // Dia uitzetten: verdwijnt uit de afspeellijst zonder opnieuw te renderen.
    await post(app, cookie, `/slides/${slides[0].id}/toggle`, {});
    m = await manifest(player.secret);
    expect(m.json().clips).toHaveLength(0);
    expect(m.json().version).not.toBe(version1);

    // Klok en schema komen in het manifest. De klok stel je in bij de presentatie.
    await post(app, cookie, `/slides/${slides[0].id}/toggle`, {});
    await post(app, cookie, `/players/${player.playerId}`, {
      name: "Tv ingang",
      presentation_id: pres[0].id,
      clock_enabled: "1",
      schedule_enabled: "1",
      on: "07:30",
      off: "21:00",
      days: ["1", "2", "3", "4", "5", "6"],
    });
    expect((await manifest(player.secret)).json()).toMatchObject({
      clock: { enabled: false },
      schedule: { on: "07:30", off: "21:00", days: [1, 2, 3, 4, 5, 6] },
    });
    await post(app, cookie, `/presentations/${pres[0].id}/clock`, { clock_enabled: "1", clock_position: "bottom-left" });
    m = await manifest(player.secret);
    expect(m.json()).toMatchObject({ clock: { enabled: true, position: "bottom-left" } });
    expect(m.json().clips[0].clock).toBe(true);
    const version2 = m.json().version;
    page = await app.inject({ method: "GET", url: `/presentations/${pres[0].id}`, headers: { cookie } });
    expect(page.body).toMatch(/Klok tonen op alle dia(&#39;|&#x27;|')s/);

    // Klok uit op één dia: die clip krijgt clock: false, de klok zelf blijft aan.
    await post(app, cookie, `/slides/${slides[0].id}`, { label: "Betalen", f_title: "Betalen", f_body: "Via incasso", enabled: "1", duration_s: "3" });
    await renderAll();
    m = await manifest(player.secret);
    expect(m.json().clock.enabled).toBe(true);
    expect(m.json().clips[0].clock).toBe(false);
    expect(m.json().version).not.toBe(version2);
    page = await app.inject({ method: "GET", url: `/presentations/${pres[0].id}`, headers: { cookie } });
    expect(page.body).toContain("zonder klok");
    page = await app.inject({ method: "GET", url: `/slides/${slides[0].id}`, headers: { cookie } });
    expect(page.body).toContain("Klok tonen op deze dia");

    // Op dit scherm nooit een klok: vinkje bij de speler weg.
    await post(app, cookie, `/players/${player.playerId}`, { name: "Tv ingang", presentation_id: pres[0].id, on: "07:30", off: "21:00" });
    expect((await manifest(player.secret)).json().clock.enabled).toBe(false);
    page = await app.inject({ method: "GET", url: `/presentations/${pres[0].id}`, headers: { cookie } });
    expect(page.body).toContain("Klok uitgezet op Tv ingang");

    // Beeld draaien per speler: komt als rotation in het manifest en verandert de versie.
    m = await manifest(player.secret);
    expect(m.json().rotation).toBe("auto");
    const version3 = m.json().version;
    await post(app, cookie, `/players/${player.playerId}`, { name: "Tv ingang", presentation_id: pres[0].id, on: "07:30", off: "21:00", rotation: "omgekeerd" });
    m = await manifest(player.secret);
    expect(m.json().rotation).toBe("omgekeerd");
    expect(m.json().version).not.toBe(version3);
    page = await app.inject({ method: "GET", url: "/players", headers: { cookie } });
    expect(page.body).toContain("Beeld draaien");
    // Onbekende stand: niet opgeslagen.
    await post(app, cookie, `/players/${player.playerId}`, { name: "Tv ingang", presentation_id: pres[0].id, on: "07:30", off: "21:00", rotation: "schuin" });
    expect((await manifest(player.secret)).json().rotation).toBe("omgekeerd");

    // Ongeldige plek: de oude blijft staan.
    await post(app, cookie, `/presentations/${pres[0].id}/clock`, { clock_enabled: "1", clock_position: "midden" });
    expect((await db.query("SELECT clock_position FROM presentations WHERE id = $1", [pres[0].id])).rows[0].clock_position).toBe("bottom-left");

    // Ontkoppelen: speler moet zich opnieuw aanmelden.
    await post(app, cookie, `/players/${player.playerId}/delete`, {});
    expect((await manifest(player.secret)).statusCode).toBe(401);
  });

  it("geeft een nieuwe koppelcode als de oude verlopen is", async () => {
    const player = await registerPlayer();
    await db.query("UPDATE players SET pairing_expires_at = now() - interval '1 minute' WHERE id = $1", [player.playerId]);
    const m = (await manifest(player.secret)).json();
    expect(m.state).toBe("pending");
    expect(m.pairingCode).not.toBe(player.pairingCode);
  });

  it("weigert een onbekende of verlopen koppelcode", async () => {
    const cookie = await signup(app, "Andere school", "ander@example.com");
    const res = await post(app, cookie, "/players/claim", { code: "ZZZZZZ", name: "x", presentation_id: "" });
    expect(res.headers.location).toContain("onbekend");
  });
});

describe("scheiding tussen organisaties", () => {
  it("laat een organisatie niets van een andere zien of wijzigen", async () => {
    const a = await signup(app, "School A", "a@example.com");
    const b = await signup(app, "School B", "b@example.com");
    const { rows } = await db.query(
      "SELECT s.id, s.presentation_id FROM slides s JOIN organizations o ON o.id = s.org_id WHERE o.name = 'School A' LIMIT 1",
    );
    const slideA = rows[0];

    expect((await app.inject({ method: "GET", url: `/slides/${slideA.id}`, headers: { cookie: a } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: `/slides/${slideA.id}`, headers: { cookie: b } })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/presentations/${slideA.presentation_id}`, headers: { cookie: b } })).statusCode).toBe(404);
    expect((await post(app, b, `/slides/${slideA.id}/toggle`, {})).statusCode).toBe(404);

    // School B kan geen speler aan een presentatie van school A hangen.
    const player = await registerPlayer();
    const res = await post(app, b, "/players/claim", { code: player.pairingCode, name: "x", presentation_id: slideA.presentation_id });
    expect(res.headers.location).toContain("Onbekende%20presentatie");
  });

  it("stuurt niet-ingelogde bezoekers naar de inlogpagina", async () => {
    const res = await app.inject({ method: "GET", url: "/presentations" });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/login");
  });

  it("weigert formulieren die van een andere website komen", async () => {
    const res = await app.inject({ method: "POST", url: "/logout", headers: { origin: "https://evil.example", host: "localhost" } });
    expect(res.statusCode).toBe(403);
  });
});
