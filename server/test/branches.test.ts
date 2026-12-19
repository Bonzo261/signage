import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "../src/db.js";
import { BRANCHES } from "../src/branches.js";
import { getTemplate } from "../src/templates.js";
import { form, post, setupTestApp, signup } from "./helpers.js";

let app: FastifyInstance;
let db: Db;

beforeAll(async () => {
  ({ app, db } = await setupTestApp());
});
afterAll(async () => {
  await app.close();
  await db.end();
});

async function signupWith(orgName: string, email: string, branch: string) {
  return app.inject({
    method: "POST",
    url: "/signup",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: form({ orgName, userName: "Eigenaar", email, password: "geheim-wachtwoord", branch }),
  });
}

describe("branchesjablonen", () => {
  it("gebruikt alleen bestaande sjablonen, velden en menucategorieën", () => {
    expect(new Set(BRANCHES.map((b) => b.id)).size).toBe(BRANCHES.length);
    for (const b of BRANCHES) {
      expect(b.slides.length).toBeGreaterThan(0);
      for (const s of b.slides) {
        const def = getTemplate(s.template);
        const names = new Set(def.fields.map((f) => f.name));
        for (const k of Object.keys(s.fields)) expect(names, `${b.id}/${s.label}: ${k}`).toContain(k);
        for (const f of def.fields.filter((f) => f.required)) expect(s.fields[f.name], `${b.id}/${s.label}: ${f.name}`).toBeTruthy();
        for (const cat of s.menu ?? []) expect(b.menu?.map((c) => c.name), `${b.id}/${s.label}`).toContain(cat);
      }
    }
  });

  it("aanmelden met een branche geeft dia's, huisstijl en menukaart", async () => {
    const res = await signupWith("Cafetaria De Hoek", "hoek@branche.nl", "friettent");
    expect(res.statusCode).toBe(303);
    const org = (await db.query("SELECT * FROM organizations WHERE name = 'Cafetaria De Hoek'")).rows[0];
    expect(org).toMatchObject({ brand_primary: "#c62828", font_heading: "oswald" });
    expect(org.slide_style.bg).toBe("kleur");

    const pres = (await db.query("SELECT id, name FROM presentations WHERE org_id = $1", [org.id])).rows;
    expect(pres.map((p) => p.name)).toEqual(["Menubord"]);
    expect(res.headers.location).toContain(`/presentations/${pres[0].id}`);

    const slides = (await db.query("SELECT label, template, fields, enabled FROM slides WHERE org_id = $1 ORDER BY position", [org.id])).rows;
    expect(slides.every((s) => !s.enabled)).toBe(true);
    const cats = (await db.query("SELECT id, name FROM menu_categories WHERE org_id = $1 ORDER BY position", [org.id])).rows;
    expect(cats.map((c) => c.name)).toEqual(["Friet", "Snacks", "Burgers en broodjes", "Sauzen", "Drinken"]);
    const first = slides.find((s) => s.template === "menu");
    expect(first.fields.categories).toBe([cats[0].id, cats[1].id].join(","));
    const fries = (await db.query("SELECT prices FROM menu_items WHERE org_id = $1 AND name = 'Friet'", [org.id])).rows[0];
    expect(fries.prices).toEqual([275, 350, 425]);
  });

  it("vult de naam van de organisatie in en plant de lunchkaart", async () => {
    await signupWith("Restaurant De Linde", "linde@branche.nl", "restaurant");
    const org = (await db.query("SELECT id FROM organizations WHERE name = 'Restaurant De Linde'")).rows[0];
    const welkom = (await db.query("SELECT fields FROM slides WHERE org_id = $1 AND label = 'Welkom'", [org.id])).rows[0];
    expect(welkom.fields.headline).toBe("Welkom bij Restaurant De Linde");
    const lunch = (await db.query("SELECT show_time_from, show_time_until FROM slides WHERE org_id = $1 AND label = 'Lunchkaart'", [org.id])).rows[0];
    expect(lunch).toEqual({ show_time_from: "11:00", show_time_until: "16:00" });
  });

  it("valt terug op Algemeen bij een onbekende branche", async () => {
    await signupWith("Iets Anders", "anders@branche.nl", "bestaat-niet");
    const labels = (await db.query("SELECT s.label FROM slides s JOIN organizations o ON o.id = s.org_id WHERE o.name = 'Iets Anders' ORDER BY position")).rows;
    expect(labels.map((r) => r.label)).toEqual(["Welkom", "Over ons", "Openingstijden", "Contact"]);
  });

  it("platformbeheer kiest een branche voor een nieuwe organisatie", async () => {
    const beheer = await signup(app, "Platform branche", "platform@beheer.nl");
    expect((await app.inject({ method: "GET", url: "/platform", headers: { cookie: beheer } })).body).toContain('value="huisarts"');
    await post(app, beheer, "/platform/orgs", { orgName: "Praktijk Het Plein", userName: "Assistente", email: "plein@branche.nl", branch: "huisarts" });
    const pres = (await db.query("SELECT p.name FROM presentations p JOIN organizations o ON o.id = p.org_id WHERE o.name = 'Praktijk Het Plein'")).rows;
    expect(pres.map((p) => p.name)).toEqual(["Wachtkamer"]);
  });

  it("voegt een branche toe als extra presentatie zonder de huisstijl of bestaande menukaart te wijzigen", async () => {
    const cookie = await signup(app, "Sportcafé", "sportcafe@branche.nl");
    const org = (await db.query("SELECT id, brand_primary FROM organizations WHERE name = 'Sportcafé'")).rows[0];
    await db.query("INSERT INTO menu_categories (org_id, name, position) VALUES ($1, 'Drinken', 0)", [org.id]);

    const page = await app.inject({ method: "GET", url: "/presentations", headers: { cookie } });
    expect(page.body).toContain('action="/presentations/branch"');
    const res = await post(app, cookie, "/presentations/branch", { branch: "friettent" });
    expect(res.statusCode).toBe(303);

    const after = (await db.query("SELECT brand_primary FROM organizations WHERE id = $1", [org.id])).rows[0];
    expect(after.brand_primary).toBe(org.brand_primary);
    const cats = (await db.query("SELECT name, (SELECT count(*)::int FROM menu_items i WHERE i.category_id = c.id) AS n FROM menu_categories c WHERE org_id = $1", [org.id])).rows;
    expect(cats.filter((c) => c.name === "Drinken")).toEqual([{ name: "Drinken", n: 0 }]);
    expect(cats.length).toBe(5);
    expect((await db.query("SELECT count(*)::int AS n FROM presentations WHERE org_id = $1", [org.id])).rows[0].n).toBe(2);

    expect((await post(app, cookie, "/presentations/branch", {})).headers.location).toContain("Kies");
  });
});
