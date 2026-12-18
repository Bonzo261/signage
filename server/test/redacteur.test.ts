import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { login, post, setupTestApp, signup } from "./helpers.js";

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
  const { rows } = await db.query(
    "SELECT o.id AS org_id, p.id AS pres_id, (SELECT id FROM slides s WHERE s.presentation_id = p.id ORDER BY position LIMIT 1) AS slide_id FROM organizations o JOIN presentations p ON p.org_id = o.id WHERE o.name = $1",
    [name],
  );
  return rows[0] as { org_id: string; pres_id: string; slide_id: string };
}

describe("redacteur voor één organisatie", () => {
  it("platformbeheerder maakt een redacteur aan die alleen de eigen organisatie ziet", async () => {
    const beheer = await signup(app, "Platform", "platform@beheer.nl");
    await signup(app, "Zwembad Ander", "ander@test.nl");
    await post(app, beheer, "/platform/orgs", { orgName: "Zwemschool Eigen", userName: "Eigenaar", email: "eigenaar@eigen.nl" });
    const eigen = await orgOf("Zwemschool Eigen");
    const ander = await orgOf("Zwembad Ander");

    // Gewone gebruikers komen niet bij deze pagina's.
    const gewoon = await signup(app, "Gewoon", "gewoon@test.nl");
    expect((await app.inject({ method: "GET", url: `/platform/orgs/${eigen.org_id}`, headers: { cookie: gewoon } })).statusCode).toBe(404);
    expect((await post(app, gewoon, `/platform/orgs/${eigen.org_id}/users`, { name: "X", email: "x@x.nl", role: "admin" })).statusCode).toBe(404);

    const overzicht = await app.inject({ method: "GET", url: "/platform", headers: { cookie: beheer } });
    expect(overzicht.body).toContain(`/platform/orgs/${eigen.org_id}`);

    const res = await post(app, beheer, `/platform/orgs/${eigen.org_id}/users`, { name: "Redacteur", email: "Redacteur@Eigen.nl", role: "editor" });
    expect(res.statusCode).toBe(200);
    const password = /Tijdelijk wachtwoord: <span class="code">([^<]+)</.exec(res.body)?.[1];
    expect(password).toBeTruthy();
    const { rows } = await db.query("SELECT org_id, role FROM users WHERE email = 'redacteur@eigen.nl'");
    expect(rows[0]).toEqual({ org_id: eigen.org_id, role: "editor" });

    // Dubbel e-mailadres wordt geweigerd.
    const dubbel = await post(app, beheer, `/platform/orgs/${eigen.org_id}/users`, { name: "Nog een", email: "redacteur@eigen.nl", role: "editor" });
    expect(decodeURIComponent(String(dubbel.headers.location))).toContain("bestaat al");

    const red = (await login(app, "redacteur@eigen.nl", password!))!;
    expect(red).toBeTruthy();
    const get = (url: string) => app.inject({ method: "GET", url, headers: { cookie: red } });

    // Eigen dia's: wel. Dia's van een ander bedrijf: niet.
    expect((await get(`/presentations/${eigen.pres_id}`)).statusCode).toBe(200);
    expect((await get(`/slides/${eigen.slide_id}`)).statusCode).toBe(200);
    expect((await get(`/presentations/${ander.pres_id}`)).statusCode).toBe(404);
    expect((await get(`/slides/${ander.slide_id}`)).statusCode).toBe(404);
    const lijst = await get("/presentations");
    expect(lijst.body).not.toContain(ander.pres_id);
    const wijzig = await post(app, red, `/slides/${ander.slide_id}`, { label: "Gekaapt", f_title: "Gekaapt" });
    expect(wijzig.statusCode).toBe(404);
    expect((await db.query("SELECT label FROM slides WHERE id = $1", [ander.slide_id])).rows[0].label).not.toBe("Gekaapt");

    // Een redacteur beheert geen gebruikers, spelers of het platform.
    expect((await get("/users")).statusCode).not.toBe(200);
    expect((await get("/platform")).statusCode).toBe(404);
  });
});
