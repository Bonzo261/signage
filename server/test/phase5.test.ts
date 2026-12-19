import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { renderNext } from "../src/worker.js";
import { form, login, post, setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const msg = (res: { headers: Record<string, unknown> }) => decodeURIComponent(String(res.headers.location ?? ""));

async function orgOf(name: string) {
  const { rows } = await db.query("SELECT o.id AS org_id, p.id AS pres_id FROM organizations o JOIN presentations p ON p.org_id = o.id WHERE o.name = $1", [name]);
  return rows[0] as { org_id: string; pres_id: string };
}

describe("platformbeheer", () => {
  it("alleen platformbeheerders zien /platform; zij maken organisaties aan en sluiten aanmelden", async () => {
    const gewoon = await signup(app, "Gewoon", "gewoon@test.nl");
    expect((await app.inject({ method: "GET", url: "/platform", headers: { cookie: gewoon } })).statusCode).toBe(404);
    expect((await post(app, gewoon, "/platform/signup", { open: "0" })).statusCode).toBe(404);

    const beheer = await signup(app, "Platform", "platform@beheer.nl");
    const page = await app.inject({ method: "GET", url: "/platform", headers: { cookie: beheer } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Gewoon");
    expect(page.body).toContain('href="/platform"');

    const created = await post(app, beheer, "/platform/orgs", { orgName: "Zwembad Nieuw", userName: "Eigenaar", email: "Eigenaar@Nieuw.nl" });
    const password = /tijdelijk wachtwoord: <span class="code">([^<]+)</.exec(created.body)?.[1];
    expect(password).toBeTruthy();
    expect(await login(app, "eigenaar@nieuw.nl", password!)).toBeTruthy();
    expect((await db.query("SELECT count(*)::int AS n FROM slides s JOIN organizations o ON o.id = s.org_id WHERE o.name = 'Zwembad Nieuw'")).rows[0].n).toBe(4);

    await post(app, beheer, "/platform/signup", { open: "0" });
    expect((await app.inject({ method: "GET", url: "/signup" })).statusCode).toBe(404);
    const blocked = await app.inject({ method: "POST", url: "/signup", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: form({ orgName: "Te laat", userName: "x", email: "x@y.nl", password: "geheim-wachtwoord" }) });
    expect(blocked.statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/login" })).body).not.toContain("/signup");
    await post(app, beheer, "/platform/signup", { open: "1" });
    expect((await app.inject({ method: "GET", url: "/signup" })).statusCode).toBe(200);
  });
});

describe("spoedmelding en dupliceren", () => {
  it("toont alleen de spoeddia op de speler, ook als die uit staat, tot hij gestopt wordt", async () => {
    const cookie = await signup(app, "Spoed", "spoed@test.nl");
    const { org_id, pres_id } = await orgOf("Spoed");
    const { rows: slides } = await db.query("SELECT id FROM slides WHERE presentation_id = $1 AND template IN ('info', 'lijst') ORDER BY position", [pres_id]);
    await post(app, cookie, `/slides/${slides[0].id}`, { label: "Betalen", f_title: "Betalen", enabled: "1", duration_s: "3" });
    await post(app, cookie, `/slides/${slides[1].id}`, { label: "Bad dicht", f_title: "Bad vandaag gesloten", duration_s: "3" }); // blijft uit
    while (await renderNext(db, org_id));

    // Speler koppelen aan deze presentatie.
    const reg = (await app.inject({ method: "POST", url: "/api/player/register", payload: {} })).json();
    await post(app, cookie, "/players/claim", { code: reg.pairingCode, name: "Tv", presentation_id: pres_id });
    const manifest = async () =>
      (await app.inject({ method: "GET", url: "/api/player/manifest", headers: { authorization: `Bearer ${reg.secret}` } })).json();

    let m = await manifest();
    expect(m.clips.map((c: { id: string }) => c.id)).toEqual([slides[0].id]);
    expect(m.urgent).toBe(false);

    const res = await post(app, cookie, `/presentations/${pres_id}/urgent`, { slide_id: slides[1].id, for: "today" });
    expect(msg(res)).toContain('alleen "Bad dicht"');
    m = await manifest();
    expect(m.clips.map((c: { id: string }) => c.id)).toEqual([slides[1].id]);
    expect(m.urgent).toBe(true);
    const until = (await db.query("SELECT urgent_until FROM presentations WHERE id = $1", [pres_id])).rows[0].urgent_until;
    expect(new Date(until).getTime()).toBeGreaterThan(Date.now());
    expect(new Date(until).getTime() - Date.now()).toBeLessThanOrEqual(25 * 3600 * 1000);
    const page = await app.inject({ method: "GET", url: `/presentations/${pres_id}`, headers: { cookie } });
    expect(page.body).toContain("Spoedmelding actief");
    const preview = await app.inject({ method: "GET", url: `/presentations/${pres_id}/playlist.json`, headers: { cookie } });
    expect(preview.json().clips).toHaveLength(1);

    // Verlopen spoedmelding telt niet meer.
    await db.query("UPDATE presentations SET urgent_until = now() - interval '1 minute' WHERE id = $1", [pres_id]);
    expect((await manifest()).urgent).toBe(false);

    await post(app, cookie, `/presentations/${pres_id}/urgent`, { slide_id: slides[1].id, for: "manual" });
    expect((await manifest()).urgent).toBe(true);
    await post(app, cookie, `/presentations/${pres_id}/urgent/stop`, {});
    m = await manifest();
    expect(m.urgent).toBe(false);
    expect(m.clips.map((c: { id: string }) => c.id)).toEqual([slides[0].id]);

    // Een dia van een andere organisatie kan geen spoedmelding worden.
    const other = await signup(app, "Ander", "ander@spoed.nl");
    const bad = await post(app, other, `/presentations/${pres_id}/urgent`, { slide_id: slides[1].id, for: "1h" });
    expect(bad.statusCode).toBe(404);
  });

  it("dupliceren maakt een uitgezette kopie direct na het origineel", async () => {
    const cookie = await signup(app, "Kopie", "kopie@test.nl");
    const { pres_id } = await orgOf("Kopie");
    const { rows: before } = await db.query("SELECT id, label, fields FROM slides WHERE presentation_id = $1 AND template = 'info' ORDER BY position", [pres_id]);
    await post(app, cookie, `/slides/${before[0].id}`, { label: "Betalen", f_title: "Betalen", enabled: "1", show_days: ["1"] });
    const res = await post(app, cookie, `/slides/${before[0].id}/duplicate`, {});
    expect(msg(res)).toContain("Kopie gemaakt");
    const { rows: after } = await db.query("SELECT label, enabled, position, show_days FROM slides WHERE presentation_id = $1 ORDER BY position", [pres_id]);
    expect(after.map((s) => s.label)).toEqual(["Welkom", "Betalen", "Betalen (kopie)", "Openingstijden", "Contact"]);
    expect(after.map((s) => s.position)).toEqual([0, 1, 2, 3, 4]);
    expect(after[2]).toMatchObject({ enabled: false, show_days: [1] });
  });
});
