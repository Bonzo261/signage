import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../src/config.js";
import { sha256 } from "../src/auth.js";
import type { Db } from "../src/db.js";
import { sentMail } from "../src/mail.js";
import { saveSetting } from "../src/settings.js";
import { post, setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;
let cookie: string;
let other: string;
let platform: string;
let playerId: string;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  (config as { smtpUrl: string }).smtpUrl = "test";
  cookie = await signup(app, "Stickerschool", "beheer@sticker.nl");
  other = await signup(app, "Andere school", "beheer@ander.nl");
  platform = await signup(app, "Platform", "platform@beheer.nl");
  await saveSetting(db, "contact", { email: "help@dialoop.test", phone: "0612345678", address: "" });
  const { rows } = await db.query(
    "INSERT INTO players (org_id, secret_hash, name) SELECT id, 'x', 'Tv <hal>' FROM organizations WHERE name = 'Stickerschool' RETURNING id",
  );
  playerId = rows[0].id;
});
beforeEach(() => void (sentMail.length = 0));
afterAll(async () => {
  (config as { smtpUrl: string }).smtpUrl = "";
  await app.close();
  await db.end();
});

const get = (url: string, c = "") => app.inject({ method: "GET", url, headers: { cookie: c } });
const codeOf = async () => (await db.query("SELECT report_code FROM players WHERE id = $1", [playerId])).rows[0].report_code as string;

describe("sticker en storing melden", () => {
  it("geeft een sticker met een vaste QR-code, alleen voor de eigen organisatie", async () => {
    const page = await get(`/players/${playerId}/sticker`, cookie);
    expect(page.statusCode).toBe(200);
    const code = await codeOf();
    expect(code).toMatch(/^[A-Z0-9]{10}$/);
    expect(page.body).toContain(`/S/${code}`);
    // De naam staat in een script en mag daar niet uit kunnen breken.
    expect(page.body).toContain('"name":"Tv \\u003chal>"');
    expect((await get(`/S/${code}`)).headers.location).toBe(`/storing/${code}`);
    await get(`/players/${playerId}/sticker`, cookie);
    expect(await codeOf()).toBe(code);
    expect((await get(`/players/${playerId}/sticker`, other)).statusCode).toBe(404);
  });

  it("bewaart het wachtwoord dat de speler doorgeeft en toont het alleen de eigen beheerder", async () => {
    const report = (body: object) => app.inject({ method: "POST", url: "/api/player/status", headers: { authorization: "Bearer geheim" }, payload: body });
    await db.query("UPDATE players SET secret_hash = $2 WHERE id = $1", [playerId, sha256("geheim")]);
    expect((await report({ setupPassword: "ab3kx9mpq2" })).statusCode).toBe(204);
    // Een speler die het niet kan lezen (of niet stuurt) wist het bekende wachtwoord niet.
    await report({ setupPassword: null });
    await report({});
    expect((await get("/players", cookie)).body).toContain("ab3kx9mpq2");
    expect((await get(`/players/${playerId}/sticker`, cookie)).body).toContain('value="ab3kx9mpq2"');
    expect((await get("/players", other)).body).not.toContain("ab3kx9mpq2");
    expect((await get(`/storing/${await codeOf()}`)).body).not.toContain("ab3kx9mpq2");
    // Niet in de losse status.
    expect(JSON.stringify((await db.query("SELECT status FROM players WHERE id = $1", [playerId])).rows[0])).not.toContain("ab3kx9mpq2");
  });

  it("bewaart een melding zonder inloggen en mailt organisatie en platform", async () => {
    const url = `/storing/${await codeOf()}`;
    const form = await get(url);
    expect(form.body).toContain("Tv &lt;hal&gt;");
    expect(form.body).toContain("Stickerschool");
    expect(form.body).toContain("tel:0612345678");
    // Een vraag zonder tekst gaat niet door; wat al is ingevuld blijft staan.
    const empty = await post(app, "", url, { kind: "vraag", name: "Piet", body: "" });
    expect(empty.statusCode).toBe(400);
    expect(empty.body).toContain('value="Piet"');

    const res = await post(app, "", url, { kind: "zwart", name: "Piet", contact: "piet@bezoeker.nl", body: "Sinds <vanochtend>" });
    expect(res.headers.location).toBe("/storing/bedankt");
    await vi.waitFor(() => expect(sentMail).toHaveLength(2));
    expect(sentMail.map((m) => m.to)).toEqual([["beheer@sticker.nl"], ["help@dialoop.test"]]);
    expect(sentMail[0]!.text).toContain("Sinds <vanochtend>");

    expect((await get("/players", cookie)).body).toContain("Sinds &lt;vanochtend&gt;");
    expect((await get("/players", other)).body).not.toContain("vanochtend");
    expect((await get("/platform/storingen", platform)).body).toContain("vanochtend");
    expect((await get("/platform/storingen", cookie)).statusCode).toBe(404);
  });

  it("laat alleen de eigen organisatie een melding afhandelen", async () => {
    const { id } = (await db.query("SELECT id FROM problem_reports LIMIT 1")).rows[0];
    const resolved = async () => (await db.query("SELECT resolved_at FROM problem_reports WHERE id = $1", [id])).rows[0].resolved_at;
    expect((await post(app, other, `/players/reports/${id}/resolve`, {})).statusCode).toBe(404);
    expect((await post(app, cookie, `/platform/storingen/${id}/resolve`, {})).statusCode).toBe(404);
    expect(await resolved()).toBeNull();
    expect((await post(app, cookie, `/players/reports/${id}/resolve`, {})).statusCode).toBe(303);
    expect(await resolved()).not.toBeNull();
    await post(app, platform, `/platform/storingen/${id}/resolve`, { reopen: "1" });
    expect(await resolved()).toBeNull();
  });

  it("negeert robots en begrenst het aantal meldingen per scherm", async () => {
    const url = `/storing/${await codeOf()}`;
    const count = async () => (await db.query("SELECT count(*)::int AS n FROM problem_reports")).rows[0].n;
    await post(app, "", url, { kind: "zwart", name: "Bot", website: "http://spam" });
    expect(await count()).toBe(1);
    for (let i = 0; i < 9; i++) expect((await post(app, "", url, { kind: "vast", name: "Piet" })).statusCode).toBe(303);
    expect((await post(app, "", url, { kind: "vast", name: "Piet" })).statusCode).toBe(429);
    expect(await count()).toBe(10);
    // Elke melding mailt op de achtergrond naar de organisatie en het platform; wachten, anders komen ze in de volgende test.
    await vi.waitFor(() => expect(sentMail).toHaveLength(18), { timeout: 10_000 });
  });

  it("valt na ontkoppelen terug op de algemene pagina, die alleen naar het platform gaat", async () => {
    const url = `/storing/${await codeOf()}`;
    await post(app, cookie, `/players/${playerId}/delete`, {});
    const page = await get(url);
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("Om welk scherm gaat het?");
    expect((await post(app, "", url, { kind: "zwart", name: "Piet" })).statusCode).toBe(400);
    await vi.waitFor(async () => expect(sentMail).toHaveLength(0));
    await post(app, "", url, { kind: "zwart", name: "Piet", screen: "Hal", contact: "0611111111" });
    await vi.waitFor(() => expect(sentMail).toHaveLength(1));
    expect(sentMail[0]!.to).toEqual(["help@dialoop.test"]);
    // Oude meldingen blijven bij de organisatie staan.
    expect((await get("/players", cookie)).body).toContain("Storingsmeldingen");
  });
});
