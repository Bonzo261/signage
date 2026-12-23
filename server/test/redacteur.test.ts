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

    // Een tweede organisatie voor een bestaand e-mailadres koppelt dat account als beheerder, zonder nieuw wachtwoord.
    const tweede = await post(app, beheer, "/platform/orgs", { orgName: "Zwemschool Tweede", userName: "Eigenaar", email: "Eigenaar@eigen.nl" });
    expect(tweede.body).toContain("had al een account");
    expect(tweede.body).not.toContain("tijdelijk wachtwoord: <span");
    const { rows: koppels } = await db.query(
      `SELECT o.name, m.role FROM memberships m JOIN users u ON u.id = m.user_id JOIN organizations o ON o.id = m.org_id
        WHERE u.email = 'eigenaar@eigen.nl' ORDER BY o.name`,
    );
    expect(koppels).toEqual([{ name: "Zwemschool Eigen", role: "admin" }, { name: "Zwemschool Tweede", role: "admin" }]);

    // Gewone gebruikers komen niet bij deze pagina's.
    const gewoon = await signup(app, "Gewoon", "gewoon@test.nl");
    expect((await app.inject({ method: "GET", url: `/platform/orgs/${eigen.org_id}`, headers: { cookie: gewoon } })).statusCode).toBe(404);
    expect((await post(app, gewoon, `/platform/orgs/${eigen.org_id}/users`, { name: "X", email: "x@x.nl", role: "admin" })).statusCode).toBe(404);

    const overzicht = await app.inject({ method: "GET", url: "/platform", headers: { cookie: beheer } });
    expect(overzicht.body).toContain(`/platform/orgs/${eigen.org_id}`);

    const res = await post(app, beheer, `/platform/orgs/${eigen.org_id}/users`, { name: "Redacteur", email: "Redacteur@Eigen.nl", role: "editor" });
    expect(res.statusCode).toBe(200);
    const password = /Tijdelijk wachtwoord: <span class="code">([^<]+)</.exec(res.body)?.[1];
    // Het wachtwoord is hoofdlettergevoelig, dus de opmaak mag het niet in hoofdletters tonen.
    expect(res.body).not.toMatch(/(^|[},\s])\.code\{[^}]*text-transform/);
    expect(password).toBeTruthy();
    const { rows } = await db.query("SELECT m.org_id, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = 'redacteur@eigen.nl'");
    expect(rows).toEqual([{ org_id: eigen.org_id, role: "editor" }]);

    // Nog een keer toevoegen aan dezelfde organisatie doet niets.
    const dubbel = await post(app, beheer, `/platform/orgs/${eigen.org_id}/users`, { name: "Nog een", email: "redacteur@eigen.nl", role: "editor" });
    expect(decodeURIComponent(String(dubbel.headers.location))).toContain("hoort al bij");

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

    // Menu bovenin per rol: de redacteur ziet alleen Presentaties en Media, de rest zit onder zijn naam.
    const hoofdmenu = (body: string) => /<nav class="main">([\s\S]*?)<\/nav>/.exec(body)?.[1] ?? "";
    expect(hoofdmenu(lijst.body)).toContain("Presentaties");
    expect(hoofdmenu(lijst.body)).toContain("Media");
    expect(hoofdmenu(lijst.body)).not.toContain("Spelers");
    expect(hoofdmenu(lijst.body)).not.toContain("Instellingen");
    expect(lijst.body).toContain('<details class="me">');
    expect(lijst.body).toContain('action="/logout"');
    expect(lijst.body).not.toContain("Platformbeheer");
    // De platformbeheerder: Huisstijl, Gebruikers en Koppelingen als tabbladen onder Instellingen, Platformbeheer onder zijn naam.
    const huisstijl = (await app.inject({ method: "GET", url: "/settings", headers: { cookie: beheer } })).body;
    expect(hoofdmenu(huisstijl)).toContain('<a href="/settings" aria-current="page">Instellingen</a>');
    expect(hoofdmenu(huisstijl)).not.toContain("Huisstijl");
    expect(huisstijl).toContain('<a href="/settings" aria-current="page">Huisstijl</a><a href="/users">Gebruikers</a><a href="/integrations">Koppelingen</a>');
    expect(huisstijl).toContain('<a href="/platform">Platformbeheer</a>');
    const platformInst = (await app.inject({ method: "GET", url: "/platform/instellingen", headers: { cookie: beheer } })).body;
    expect(platformInst).toContain('<a href="/platform">Organisaties</a><a href="/platform/facturatie">Facturatie</a><a href="/platform/storingen">Storingen</a><a href="/platform/instellingen" aria-current="page">Instellingen</a>');
    expect(platformInst).toContain('<a href="/platform" aria-current="page">Platformbeheer</a>');
    expect((await app.inject({ method: "GET", url: `/platform/orgs/${eigen.org_id}`, headers: { cookie: beheer } })).body).toContain(
      '<a href="/platform" aria-current="page">Organisaties</a>',
    );

    // Een redacteur beheert geen gebruikers, spelers of het platform.
    expect((await get("/users")).statusCode).not.toBe(200);
    expect((await get("/platform")).statusCode).toBe(404);
    // Zonder tweede organisatie geen bedrijfskiezer, en wisselen naar een vreemde organisatie lukt niet.
    expect(lijst.body).not.toContain('action="/switch-org"');
    const vreemd = await post(app, red, "/switch-org", { org_id: ander.org_id });
    expect(decodeURIComponent(String(vreemd.headers.location))).toContain("geen toegang");
    expect((await get(`/presentations/${ander.pres_id}`)).statusCode).toBe(404);
  });

  it("een redacteur kan aan meerdere bedrijven gekoppeld zijn en wisselt bovenin", async () => {
    const beheer = (await login(app, "platform@beheer.nl", "geheim-wachtwoord"))!;
    const eigen = await orgOf("Zwemschool Eigen");
    const ander = await orgOf("Zwembad Ander");
    const derde = await orgOf("Gewoon");

    // Bestaand e-mailadres toevoegen aan een tweede bedrijf: geen nieuw wachtwoord, wel gekoppeld.
    const res = await post(app, beheer, `/platform/orgs/${ander.org_id}/users`, { name: "Redacteur", email: "redacteur@eigen.nl", role: "editor" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("had al een account");
    expect(res.body).not.toContain("Tijdelijk wachtwoord");
    expect((await app.inject({ method: "GET", url: `/platform/orgs/${ander.org_id}`, headers: { cookie: beheer } })).body).toContain("Ook bij: Zwemschool Eigen");

    const { rows } = await db.query("SELECT password_hash FROM users WHERE email = 'redacteur@eigen.nl'");
    expect(rows).toHaveLength(1);

    // Inloggen kan alleen nog met het bestaande wachtwoord; dat zetten we hier zelf.
    const { hashPassword } = await import("../src/auth.js");
    await db.query("UPDATE users SET password_hash = $1 WHERE email = 'redacteur@eigen.nl'", [await hashPassword("redacteur-wachtwoord")]);
    const red = (await login(app, "redacteur@eigen.nl", "redacteur-wachtwoord"))!;
    const get = (url: string) => app.inject({ method: "GET", url, headers: { cookie: red } });

    // Start in de eerste organisatie; bedrijfskiezer met beide, niet met de derde.
    let page = await get("/presentations");
    expect(page.body).toContain('action="/switch-org"');
    expect(page.body).toContain("Zwembad Ander");
    expect(page.body).not.toContain(">Gewoon<");
    expect((await get(`/presentations/${eigen.pres_id}`)).statusCode).toBe(200);
    expect((await get(`/presentations/${ander.pres_id}`)).statusCode).toBe(404);

    // Wisselen naar het tweede bedrijf: nu alleen dat bedrijf.
    const sw = await post(app, red, "/switch-org", { org_id: ander.org_id });
    expect(decodeURIComponent(String(sw.headers.location))).toContain("Zwembad Ander");
    expect((await get(`/presentations/${ander.pres_id}`)).statusCode).toBe(200);
    expect((await get(`/slides/${ander.slide_id}`)).statusCode).toBe(200);
    expect((await get(`/presentations/${eigen.pres_id}`)).statusCode).toBe(404);
    page = await get("/presentations");
    expect(page.body).toContain(ander.pres_id);
    expect(page.body).not.toContain(eigen.pres_id);

    // Een derde bedrijf blijft dicht.
    expect(decodeURIComponent(String((await post(app, red, "/switch-org", { org_id: derde.org_id })).headers.location))).toContain("geen toegang");
    expect((await get(`/presentations/${derde.pres_id}`)).statusCode).toBe(404);

    // De beheerder van Ander haalt de redacteur weg: account blijft, valt terug op Eigen.
    const anderBeheer = (await login(app, "ander@test.nl", "geheim-wachtwoord"))!;
    const { rows: u } = await db.query("SELECT id FROM users WHERE email = 'redacteur@eigen.nl'");
    await post(app, anderBeheer, `/users/${u[0].id}/delete`, {});
    expect((await get(`/presentations/${ander.pres_id}`)).statusCode).toBe(404);
    expect((await get(`/presentations/${eigen.pres_id}`)).statusCode).toBe(200);
    expect((await get("/presentations")).body).not.toContain('action="/switch-org"');

    // Uit de laatste organisatie gehaald: account weg, inloggen lukt niet meer.
    await db.query("DELETE FROM memberships WHERE user_id = $1", [u[0].id]);
    expect((await get("/presentations")).statusCode).toBe(303);
    expect(await login(app, "redacteur@eigen.nl", "redacteur-wachtwoord")).toBeNull();
  });
});

describe("platformbeheerder", () => {
  it("werkt in elke organisatie als beheerder zonder lid te zijn, en kan zonder eigen organisatie inloggen", async () => {
    const beheer = (await login(app, "platform@beheer.nl", "geheim-wachtwoord"))!;
    const eigen = await orgOf("Zwemschool Eigen");
    const get = (cookie: string, url: string) => app.inject({ method: "GET", url, headers: { cookie } });

    // Kiezer toont alle organisaties; Platform heeft een knop Openen.
    const page = await get(beheer, "/platform");
    expect(page.body).toContain(`name="org_id" value="${eigen.org_id}"`);
    expect((await get(beheer, "/presentations")).body).toContain("Zwemschool Eigen");

    await post(app, beheer, "/switch-org", { org_id: eigen.org_id });
    expect((await get(beheer, `/presentations/${eigen.pres_id}`)).statusCode).toBe(200);
    expect((await get(beheer, "/users")).statusCode).toBe(200);
    expect((await get(beheer, "/settings")).statusCode).toBe(200);
    // Hij staat niet in de gebruikerslijst van die organisatie.
    // (Het eigen e-mailadres staat wel in het persoonsmenu bovenin, daarom alleen de pagina zelf.)
    expect((await get(beheer, "/users")).body.split("<main>")[1]).not.toContain("platform@beheer.nl");

    // Ook zonder eigen organisatie kan de platformbeheerder inloggen.
    await db.query("DELETE FROM memberships WHERE user_id = (SELECT id FROM users WHERE email = 'platform@beheer.nl')");
    const opnieuw = (await login(app, "platform@beheer.nl", "geheim-wachtwoord"))!;
    expect(opnieuw).toBeTruthy();
    expect((await get(opnieuw, "/platform")).statusCode).toBe(200);
    await post(app, opnieuw, "/switch-org", { org_id: eigen.org_id });
    expect((await get(opnieuw, `/presentations/${eigen.pres_id}`)).statusCode).toBe(200);
  });
});
