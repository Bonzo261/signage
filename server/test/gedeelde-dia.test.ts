import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { API_SLIDE_LABEL } from "../src/routes/api.js";
import { currentPlaylist } from "../src/presentation-playlist.js";
import { renderNext } from "../src/worker.js";
import { multipart, post, setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;
let cookie: string;
let orgId: string;
let hal: string;
let kantine: string;
let kerst: string;

const get = (url: string, c = cookie) => app.inject({ method: "GET", url, headers: { cookie: c } });
const fill = (title: string, extra: Record<string, string> = {}) => ({ label: "Kerst", f_title: title, enabled: "1", duration_s: "3", show_from: "", show_until: "", show_clock: "1", ...extra });
const row = async (id: string) => (await db.query("SELECT * FROM slides WHERE id = $1", [id])).rows[0];
const presentation = async (org: string, name: string) => (await db.query("INSERT INTO presentations (org_id, name) VALUES ($1, $2) RETURNING id", [org, name])).rows[0].id as string;
const slide = async (org: string, pres: string, label: string) =>
  (await db.query("INSERT INTO slides (org_id, presentation_id, position, label, template, fields) VALUES ($1, $2, 0, $3, 'info', '{}') RETURNING id", [org, pres, label])).rows[0].id as string;
const inPres = async (pres: string, label = "Kerst") => (await db.query("SELECT * FROM slides WHERE presentation_id = $1 AND label = $2", [pres, label])).rows;
const message = (res: { headers: Record<string, unknown> }) => decodeURIComponent(String(res.headers.location));

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  cookie = await signup(app, "Zwemschool Delen", "delen@test.nl");
  orgId = (await db.query("SELECT id FROM organizations WHERE name = 'Zwemschool Delen'")).rows[0].id;
  hal = await presentation(orgId, "Hal");
  kantine = await presentation(orgId, "Kantine");
  kerst = await slide(orgId, hal, "Kerst");
  await slide(orgId, kantine, "Lunch");
});
afterAll(async () => {
  await app.close();
  await db.end();
});

describe("één dia in meerdere presentaties", () => {
  it("een gewone dia opslaan raakt geen andere dia's", async () => {
    const before = (await db.query("SELECT * FROM slides WHERE id <> $1 ORDER BY id", [kerst])).rows;
    await post(app, cookie, `/slides/${kerst}`, fill("Fijne kerst"));
    expect((await db.query("SELECT * FROM slides WHERE id <> $1 ORDER BY id", [kerst])).rows).toEqual(before);
    expect((await row(kerst)).shared_id).toBeNull();
  });

  it("een wijziging werkt overal door; aan/uit en plek gelden per presentatie", async () => {
    expect(message(await post(app, cookie, `/slides/${kerst}/presentations`, { presentation_id: kantine }))).toContain('ook in "Kantine"');
    const [copy] = await inPres(kantine);
    expect(copy).toMatchObject({ position: 1, enabled: true, fields: { title: "Fijne kerst" } });

    // Een tweede keer toevoegen doet niets.
    await post(app, cookie, `/presentations/${kantine}/slides/existing`, { slide_id: kerst });
    expect(await inPres(kantine)).toHaveLength(1);

    // Uitzetten in de ene presentatie laat de andere aan, ook na opslaan.
    await post(app, cookie, `/slides/${copy.id}/toggle`, {});
    const saved = await post(app, cookie, `/slides/${kerst}`, fill("Gesloten met kerst", { show_until: "2099-12-26", show_days: "1" }));
    expect(message(saved)).toContain("ook voor Kantine");
    expect(await row(copy.id)).toMatchObject({ enabled: false, position: 1, fields: { title: "Gesloten met kerst" }, show_until: "2099-12-26", show_days: [1], render_status: "pending" });
    expect((await row(kerst)).enabled).toBe(true);

    // En andersom, vanuit de andere presentatie.
    await post(app, cookie, `/slides/${copy.id}`, fill("Dicht met kerst"));
    expect((await row(kerst)).fields.title).toBe("Dicht met kerst");

    expect((await get(`/presentations/${hal}`)).body).toContain("Staat ook in Kantine");
    expect((await get(`/slides/${kerst}`)).body).toContain("Deze dia staat aan in Hal");

    // Beide schermen krijgen de nieuwe versie.
    while (await renderNext(db, orgId));
    for (const p of [hal, kantine]) {
      const list = await currentPlaylist(db, p, orgId, "Europe/Amsterdam");
      expect(list.slides.map((s) => s.label)).toContain("Kerst");
    }
  });

  it("blijft per presentatie de eigen stand gebruiken", async () => {
    const staand = await presentation(orgId, "Staand");
    await db.query("UPDATE presentations SET orientation = 'staand-rechtsom' WHERE id = $1", [staand]);
    await post(app, cookie, `/presentations/${staand}/slides/existing`, { slide_id: kerst });
    while (await renderNext(db, orgId));
    const [s] = await inPres(staand);
    expect(s.render_status).toBe("done");
    expect(s.clip_sha).not.toBe((await row(kerst)).clip_sha);
    await db.query("DELETE FROM presentations WHERE id = $1", [staand]);
    expect(await inPres(kantine)).toHaveLength(1);
  });

  it("dupliceren en loskoppelen maken een eigen dia", async () => {
    const dup = await post(app, cookie, `/slides/${kerst}/duplicate`, {});
    const dupId = /\/slides\/([0-9a-f-]+)/.exec(String(dup.headers.location))![1]!;
    expect((await row(dupId)).shared_id).toBeNull();

    const extra = await presentation(orgId, "Balie");
    await post(app, cookie, `/slides/${kerst}/presentations`, { presentation_id: extra });
    const [los] = await inPres(extra);
    await post(app, cookie, `/slides/${los.id}/unlink`, {});
    await post(app, cookie, `/slides/${kerst}`, fill("Nieuw"));
    expect((await row(los.id)).fields.title).toBe("Dicht met kerst");
    expect((await inPres(kantine))[0].fields.title).toBe("Nieuw");
  });

  it("een tekst via de API komt niet in andere presentaties terecht", async () => {
    const created = await post(app, cookie, "/integrations", { name: "Alarm" });
    const key = /dlp_[\w-]+/.exec(created.body)![0];
    const urgent = (text: string) =>
      app.inject({ method: "POST", url: "/api/v1/urgent", headers: { authorization: `Bearer ${key}` }, payload: { text, presentation: hal } });
    expect((await urgent("Bad dicht")).statusCode).toBe(200);
    const [api] = await inPres(hal, API_SLIDE_LABEL);
    await post(app, cookie, `/slides/${api.id}/presentations`, { presentation_id: kantine });

    // De gedeelde dia blijft zoals hij is; de nieuwe tekst krijgt een eigen dia, alleen in de hal.
    expect((await urgent("Bad weer open")).statusCode).toBe(200);
    expect((await inPres(kantine, API_SLIDE_LABEL)).map((s) => s.fields.headline)).toEqual(["Bad dicht"]);
    expect((await inPres(hal, API_SLIDE_LABEL)).map((s) => s.fields.headline).sort()).toEqual(["Bad dicht", "Bad weer open"]);
    await db.query("UPDATE presentations SET urgent_slide_id = NULL WHERE id = $1", [hal]);
  });

  it("blijft binnen de organisatie", async () => {
    const ander = await signup(app, "Andere zaak", "ander@test.nl");
    const anderOrg = (await db.query("SELECT id FROM organizations WHERE name = 'Andere zaak'")).rows[0].id;
    const vreemd = await presentation(anderOrg, "Vreemd");
    const vreemdeDia = await slide(anderOrg, vreemd, "Geheim");
    const count = async () => (await db.query("SELECT org_id, count(*)::int AS n FROM slides GROUP BY org_id ORDER BY org_id")).rows;
    const before = await count();

    // Een dia van een ander halen, of een eigen dia bij een ander neerzetten: kan van geen van beide kanten.
    await post(app, ander, `/presentations/${vreemd}/slides/existing`, { slide_id: kerst });
    await post(app, ander, `/slides/${vreemdeDia}/presentations`, { presentation_id: hal });
    expect((await post(app, ander, `/presentations/${hal}/slides/existing`, { slide_id: vreemdeDia })).statusCode).toBe(404);
    expect((await post(app, ander, `/slides/${kerst}/presentations`, { presentation_id: vreemd })).statusCode).toBe(404);
    expect((await post(app, ander, `/slides/${kerst}/unlink`, {})).statusCode).toBe(404);
    expect(await count()).toEqual(before);
    expect((await row(kerst)).shared_id).not.toBeNull();
    expect((await row(vreemdeDia)).shared_id).toBeNull();

    // De keuzelijsten tonen alleen de eigen dia's en presentaties.
    expect((await get(`/presentations/${hal}`)).body).not.toContain("Geheim");
    expect((await get(`/slides/${kerst}`)).body).not.toContain("Vreemd");
  });

  it("een backup houdt de koppeling, los van de dia's die er al stonden", async () => {
    const dl = await app.inject({ method: "POST", url: "/settings/backup/download", headers: { cookie } });
    const up = multipart({ field: "file", filename: "b.tar.gz", type: "application/gzip", data: dl.rawPayload });
    const res = await app.inject({ method: "POST", url: "/settings/backup/restore", headers: { cookie, ...up.headers }, payload: up.payload });
    expect(message(res)).toContain("Teruggezet");
    const { rows } = await db.query("SELECT shared_id, count(*)::int AS n FROM slides WHERE org_id = $1 AND label = 'Kerst' AND shared_id IS NOT NULL GROUP BY shared_id", [orgId]);
    expect(rows.map((r) => r.n)).toEqual([2, 2]);
  });

  it("verwijderen haalt de dia alleen uit die presentatie", async () => {
    const [copy] = (await db.query("SELECT id FROM slides WHERE presentation_id = $1 AND label = 'Kerst'", [kantine])).rows;
    expect((await get(`/presentations/${kantine}`)).body).toContain("In Hal blijft hij staan.");
    await post(app, cookie, `/slides/${copy.id}/delete`, {});
    expect(await row(copy.id)).toBeUndefined();
    expect(await row(kerst)).toBeTruthy();
    expect((await get(`/slides/${kerst}`)).body).not.toContain("Staat ook in");
  });
});
