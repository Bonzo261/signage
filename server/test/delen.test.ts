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

const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: "GET", url, headers });
const comment = (token: string, data: Record<string, string>) =>
  app.inject({ method: "POST", url: `/bekijk/${token}/opmerkingen`, headers: { "content-type": "application/json" }, payload: data });

async function presentationOf(orgName: string) {
  const { rows } = await db.query("SELECT p.id, p.org_id FROM presentations p JOIN organizations o ON o.id = p.org_id WHERE o.name = $1", [orgName]);
  return rows[0] as { id: string; org_id: string };
}

async function makeShare(cookie: string, presId: string, data: Record<string, string> = {}) {
  const res = await post(app, cookie, `/presentations/${presId}/shares`, { label: "Directie", duration: "7d", scope: "tv", ...data });
  expect(res.statusCode).toBe(303);
  const { rows } = await db.query("SELECT id, token FROM presentation_shares WHERE presentation_id = $1 ORDER BY created_at DESC LIMIT 1", [presId]);
  return rows[0] as { id: string; token: string };
}

describe("delen voor review", () => {
  it("toont de presentatie zonder inloggen, met opmerkingen per dia bij de presentatie", async () => {
    const cookie = await signup(app, "Deelschool", "d@deel.nl");
    const pres = await presentationOf("Deelschool");
    const { rows: slides } = await db.query("SELECT id FROM slides WHERE presentation_id = $1 AND template = 'info' ORDER BY position", [pres.id]);
    // Eén dia aan; de andere staan uit (voorbeelddia's).
    await post(app, cookie, `/slides/${slides[0].id}`, { label: "Welkom", f_title: "Welkom", enabled: "1", duration_s: "3", show_from: "", show_until: "", show_clock: "1" });
    while (await renderNext(db, pres.org_id));

    const share = await makeShare(cookie, pres.id);
    expect(share.token).toMatch(/^[A-Za-z0-9_-]{24}$/);
    const page = await get(`/presentations/${pres.id}`, { cookie });
    expect(page.body).toContain(`/bekijk/${share.token}`);
    expect(page.body).toContain("Directie");

    // Zonder cookie: de kijkpagina speelt alleen de dia die op de tv staat.
    const view = await get(`/bekijk/${share.token}`);
    expect(view.statusCode).toBe(200);
    expect(view.headers["x-robots-tag"]).toContain("noindex");
    expect(view.headers["referrer-policy"]).toBe("no-referrer");
    expect(view.body).toContain("Deelschool vraagt je mee te kijken");
    const list = (await get(`/bekijk/${share.token}/playlist.json`)).json().clips;
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(slides[0].id);
    expect(list[0].url).toBe(`/bekijk/${share.token}/clips/${list[0].url.split("/").pop()}`);
    const clip = await get(list[0].url);
    expect(clip.statusCode).toBe(200);
    expect(clip.headers["content-type"]).toBe("video/mp4");
    // Safari vraagt stukjes op.
    const part = await get(list[0].url, { range: "bytes=0-99" });
    expect(part.statusCode).toBe(206);
    expect(part.rawPayload.length).toBe(100);

    // "Alle dia's" toont ook de dia's die uit staan.
    const all = await makeShare(cookie, pres.id, { scope: "alles", label: "" });
    expect((await get(`/bekijk/${all.token}/playlist.json`)).json().clips.length).toBeGreaterThan(1);

    // Opmerking achterlaten.
    const ok = await comment(share.token, { slideId: slides[0].id, name: "Petra", text: "Kan de tekst groter?" });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().comment).toMatchObject({ name: "Petra", text: "Kan de tekst groter?" });
    expect((await comment(share.token, { slideId: slides[0].id, name: "", text: "x" })).statusCode).toBe(400);
    expect((await get(`/bekijk/${share.token}`)).body).toContain("Kan de tekst groter?");

    // De redacteur ziet hem bij de presentatie, met een teller bij de dia.
    let admin = await get(`/presentations/${pres.id}`, { cookie });
    expect(admin.body).toContain("Kan de tekst groter?");
    expect(admin.body).toContain("1 opmerking");
    expect(admin.body).toContain("1 open");
    const { rows: c } = await db.query("SELECT id FROM share_comments WHERE presentation_id = $1", [pres.id]);
    await post(app, cookie, `/comments/${c[0].id}/resolve`, {});
    admin = await get(`/presentations/${pres.id}`, { cookie });
    expect(admin.body).toContain("Afgehandeld (1)");
    expect(admin.body).not.toContain("1 open");

    // Intrekken: de pagina, de lijst, de clips en opmerkingen werken niet meer.
    await post(app, cookie, `/shares/${share.id}/revoke`, {});
    expect((await get(`/bekijk/${share.token}`)).statusCode).toBe(410);
    expect((await get(`/bekijk/${share.token}`)).body).toContain("ingetrokken");
    expect((await get(`/bekijk/${share.token}/playlist.json`)).statusCode).toBe(410);
    expect((await get(list[0].url)).statusCode).toBe(410);
    expect((await comment(share.token, { slideId: slides[0].id, name: "Petra", text: "Nog één" })).statusCode).toBe(410);
    // Verwijderen haalt de link weg; de opmerking blijft staan.
    await post(app, cookie, `/shares/${share.id}/delete`, {});
    expect((await get(`/bekijk/${share.token}`)).statusCode).toBe(404);
    expect((await db.query("SELECT count(*)::int AS n FROM share_comments WHERE presentation_id = $1", [pres.id])).rows[0].n).toBe(1);
  });

  it("een verlopen link werkt niet meer", async () => {
    const cookie = await signup(app, "Verloopschool", "v@verloop.nl");
    const pres = await presentationOf("Verloopschool");
    const share = await makeShare(cookie, pres.id, { duration: "1d" });
    expect((await get(`/bekijk/${share.token}`)).statusCode).toBe(200);
    await db.query("UPDATE presentation_shares SET expires_at = now() - interval '1 minute' WHERE id = $1", [share.id]);
    const res = await get(`/bekijk/${share.token}`);
    expect(res.statusCode).toBe(410);
    expect(res.body).toContain("verlopen");
    const forever = await makeShare(cookie, pres.id, { duration: "nooit" });
    expect((await db.query("SELECT expires_at FROM presentation_shares WHERE id = $1", [forever.id])).rows[0].expires_at).toBeNull();
    expect((await get("/bekijk/bestaat-niet-bestaat-niet")).statusCode).toBe(404);
  });

  it("houdt organisaties gescheiden", async () => {
    const a = await signup(app, "Organisatie A", "a@org-a.nl");
    const b = await signup(app, "Organisatie B", "b@org-b.nl");
    const presA = await presentationOf("Organisatie A");
    const presB = await presentationOf("Organisatie B");
    const { rows: slidesB } = await db.query("SELECT id FROM slides WHERE presentation_id = $1 ORDER BY position", [presB.id]);
    while (await renderNext(db, presB.org_id));
    const { rows: clipB } = await db.query("SELECT clip_sha FROM slides WHERE presentation_id = $1 AND clip_sha IS NOT NULL LIMIT 1", [presB.id]);

    // B kan geen link maken bij een presentatie van A.
    expect((await post(app, b, `/presentations/${presA.id}/shares`, { duration: "7d" })).statusCode).toBe(404);
    const shareA = await makeShare(a, presA.id, { scope: "alles" });
    // B kan de link van A niet intrekken of verwijderen.
    expect((await post(app, b, `/shares/${shareA.id}/revoke`, {})).statusCode).toBe(404);
    expect((await post(app, b, `/shares/${shareA.id}/delete`, {})).statusCode).toBe(404);
    // Via de link van A geen clips of opmerkingen bij dia's van B.
    expect((await get(`/bekijk/${shareA.token}/clips/${clipB[0].clip_sha}.mp4`)).statusCode).toBe(404);
    expect((await comment(shareA.token, { slideId: slidesB[0].id, name: "X", text: "Hoi" })).statusCode).toBe(400);
    // Een opmerking bij A is niet af te handelen door B, en niet te zien bij B.
    const { rows: slidesA } = await db.query("SELECT id FROM slides WHERE presentation_id = $1 ORDER BY position LIMIT 1", [presA.id]);
    expect((await comment(shareA.token, { slideId: slidesA[0].id, name: "Kijker", text: "Geheime opmerking" })).statusCode).toBe(201);
    const { rows: c } = await db.query("SELECT id FROM share_comments WHERE presentation_id = $1", [presA.id]);
    expect((await post(app, b, `/comments/${c[0].id}/resolve`, {})).statusCode).toBe(404);
    expect((await get(`/presentations/${presB.id}`, { cookie: b })).body).not.toContain("Geheime opmerking");
  });

  it("een redacteur kan ook delen", async () => {
    const admin = await signup(app, "Redactieschool", "beheer@redactie.nl");
    const res = await post(app, admin, "/users", { name: "Redacteur", email: "red@redactie.nl", role: "editor" });
    const password = /Tijdelijk wachtwoord: <span class="code">([^<]+)</.exec(res.body)![1]!;
    const login = await app.inject({ method: "POST", url: "/login", headers: { "content-type": "application/x-www-form-urlencoded" }, payload: `email=red%40redactie.nl&password=${encodeURIComponent(password)}` });
    const editor = `signage_session=${login.cookies.find((c) => c.name === "signage_session")!.value}`;
    const pres = await presentationOf("Redactieschool");
    await makeShare(editor, pres.id);
  });
});
