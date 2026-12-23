import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { renderNext } from "../src/worker.js";
import { login, multipart, post, setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

// Kleinste geldige PNG (1x1 pixel).
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");

async function firstPresentation(orgName: string) {
  const { rows } = await db.query("SELECT p.id FROM presentations p JOIN organizations o ON o.id = p.org_id WHERE o.name = $1", [orgName]);
  return rows[0].id as string;
}

describe("gebruikers en rollen", () => {
  it("een redacteur kan dia's aanpassen maar geen spelers, huisstijl of gebruikers", async () => {
    const admin = await signup(app, "Rollen", "beheer@rollen.nl");
    const res = await post(app, admin, "/users", { name: "Medewerker", email: "Redacteur@Rollen.nl", role: "editor" });
    expect(res.statusCode).toBe(200);
    const password = /Tijdelijk wachtwoord: <span class="code">([^<]+)</.exec(res.body)?.[1];
    expect(password).toBeTruthy();

    const editor = await login(app, "redacteur@rollen.nl", password!);
    expect(editor).toBeTruthy();
    expect((await app.inject({ method: "GET", url: "/presentations", headers: { cookie: editor! } })).statusCode).toBe(200);
    for (const url of ["/players", "/settings", "/users"]) {
      expect((await app.inject({ method: "GET", url, headers: { cookie: editor! } })).statusCode).toBe(403);
    }
    expect((await post(app, editor!, "/players/claim", { code: "AAAAAA", name: "x", presentation_id: "" })).statusCode).toBe(403);
    const page = await app.inject({ method: "GET", url: "/presentations", headers: { cookie: editor! } });
    expect(page.body).not.toContain('href="/players"');
  });

  it("de laatste beheerder kan zichzelf niet degraderen", async () => {
    const admin = await signup(app, "Eenling", "baas@eenling.nl");
    const { rows } = await db.query("SELECT id FROM users WHERE email = 'baas@eenling.nl'");
    const res = await post(app, admin, `/users/${rows[0].id}/role`, { role: "editor" });
    expect(decodeURIComponent(res.headers.location as string)).toContain("minstens één beheerder");
  });

  it("wachtwoord wijzigen vraagt het huidige wachtwoord", async () => {
    const cookie = await signup(app, "Wachtwoord", "ww@test.nl");
    const wrong = await post(app, cookie, "/account/password", { current: "fout", password: "nieuw-wachtwoord", repeat: "nieuw-wachtwoord" });
    expect(decodeURIComponent(wrong.headers.location as string)).toContain("klopt niet");
    await post(app, cookie, "/account/password", { current: "geheim-wachtwoord", password: "nieuw-wachtwoord", repeat: "nieuw-wachtwoord" });
    expect(await login(app, "ww@test.nl", "geheim-wachtwoord")).toBeNull();
    expect(await login(app, "ww@test.nl", "nieuw-wachtwoord")).toBeTruthy();
  });
});

describe("voorbeeld afspelen", () => {
  it("toont de actieve clips en geeft ze alleen aan de eigen organisatie", async () => {
    const cookie = await signup(app, "Voorbeeld", "v@voorbeeld.nl");
    const other = await signup(app, "Ander", "a@ander.nl");
    const presId = await firstPresentation("Voorbeeld");
    const { rows } = await db.query("SELECT id FROM slides WHERE presentation_id = $1 AND template = 'info' ORDER BY position LIMIT 1", [presId]);
    await post(app, cookie, `/slides/${rows[0].id}`, { label: "Betalen", f_title: "Betalen", enabled: "1", duration_s: "3", show_from: "", show_until: "", show_clock: "1" });
    const orgId = (await db.query("SELECT org_id FROM presentations WHERE id = $1", [presId])).rows[0].org_id;
    while (await renderNext(db, orgId));

    const list = await app.inject({ method: "GET", url: `/presentations/${presId}/playlist.json`, headers: { cookie } });
    const clips = list.json().clips;
    expect(clips).toHaveLength(1);
    // Standaardopmaak heeft de balk onderin; de klok komt daar in het voorbeeld ook in.
    expect(clips[0].footer).toBe(true);
    const page = await app.inject({ method: "GET", url: `/presentations/${presId}/play?klok=footer`, headers: { cookie } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain(clips[0].url);
    expect(page.body).toContain('"clock":"footer"');
    // Zonder ?klok= volgt het voorbeeld de presentatie: standaard geen klok.
    const plain = await app.inject({ method: "GET", url: `/presentations/${presId}/play`, headers: { cookie } });
    expect(plain.body).toContain('"clock":null');
    await post(app, cookie, `/presentations/${presId}/clock`, { clock_enabled: "1", clock_position: "top-left" });
    expect((await app.inject({ method: "GET", url: `/presentations/${presId}/play`, headers: { cookie } })).body).toContain('"clock":"top-left"');
    expect((await app.inject({ method: "GET", url: `/presentations/${presId}/play?klok=uit`, headers: { cookie } })).body).toContain('"clock":null');
    expect(list.json().clips[0].clock).toBe(true);

    expect((await app.inject({ method: "GET", url: clips[0].url, headers: { cookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: clips[0].url, headers: { cookie: other } })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/presentations/${presId}/play`, headers: { cookie: other } })).statusCode).toBe(404);
  });
});

describe("exporteren en importeren", () => {
  it("neemt dia's, afbeeldingen en huisstijl mee naar een andere organisatie", async () => {
    const source = await signup(app, "Bron", "bron@test.nl");
    const up = multipart({ field: "file", filename: "logo.png", type: "image/png", data: PNG });
    await app.inject({ method: "POST", url: "/media", headers: { cookie: source, ...up.headers }, payload: up.payload });
    const media = (await db.query("SELECT m.id FROM media m JOIN organizations o ON o.id = m.org_id WHERE o.name = 'Bron'")).rows[0].id;
    await post(app, source, "/settings", { name: "Bron", brand_primary: "#0057A3", brand_accent: "#96d6f2", logo_media_id: media });
    const presId = await firstPresentation("Bron");
    await post(app, source, `/presentations/${presId}/slides`, { template: "info", label: "Met foto" });
    const slide = (await db.query("SELECT id FROM slides WHERE label = 'Met foto'")).rows[0].id;
    await post(app, source, `/slides/${slide}`, { label: "Met foto", f_title: "Foto", f_image: media, enabled: "1", duration_s: "", show_from: "", show_until: "2027-01-31" });

    const exp = await app.inject({ method: "GET", url: `/presentations/${presId}/export.json`, headers: { cookie: source } });
    expect(exp.headers["content-disposition"]).toContain("Hoofdscherm.json");
    const data = exp.json();
    expect(data.slides).toHaveLength(5);
    expect(Object.keys(data.media)).toEqual([media]);

    const target = await signup(app, "Doel", "doel@test.nl");
    const imp = multipart({ field: "file", filename: "export.json", type: "application/json", data: Buffer.from(exp.body) }, { applyBrand: "1" });
    const res = await app.inject({ method: "POST", url: "/presentations/import", headers: { cookie: target, ...imp.headers }, payload: imp.payload });
    expect(decodeURIComponent(res.headers.location as string)).toContain("Geïmporteerd: 5 dia's");

    const org = (await db.query("SELECT id, brand_primary, logo_media_id FROM organizations WHERE name = 'Doel'")).rows[0];
    expect(org.brand_primary).toBe("#0057a3");
    const copied = (await db.query("SELECT fields, show_until, enabled FROM slides WHERE org_id = $1 AND label = 'Met foto'", [org.id])).rows[0];
    expect(copied).toMatchObject({ show_until: "2027-01-31", enabled: true });
    expect(copied.fields.image).toBe(org.logo_media_id);
    expect(copied.fields.image).not.toBe(media);
  });

  it("weigert een ongeldig bestand zonder iets aan te maken", async () => {
    const cookie = await signup(app, "Ongeldig", "o@test.nl");
    const before = (await db.query("SELECT count(*)::int AS n FROM presentations")).rows[0].n;
    const bad = { format: "signage-presentation", version: 1, presentation: { name: "X", default_duration_s: 10 }, brand: null, slides: [], media: { a: { filename: "x.png", data: "bm90IGFuIGltYWdl" } } };
    const imp = multipart({ field: "file", filename: "x.json", type: "application/json", data: Buffer.from(JSON.stringify(bad)) });
    const res = await app.inject({ method: "POST", url: "/presentations/import", headers: { cookie, ...imp.headers }, payload: imp.payload });
    expect(decodeURIComponent(res.headers.location as string)).toContain("geen PNG, JPEG of pdf");
    expect((await db.query("SELECT count(*)::int AS n FROM presentations")).rows[0].n).toBe(before);
  });
});
