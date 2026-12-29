import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium } from "playwright-core";
import type { Db } from "../src/db.js";
import { API_SLIDE_LABEL } from "../src/routes/api.js";
import { chromiumPath } from "../src/webpage.js";
import { post, setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;
let cookie: string;
let hal: string;

const slidesOf = async (pres: string) => (await db.query("SELECT * FROM slides WHERE presentation_id = $1 ORDER BY position", [pres])).rows;
const presOf = async (id: string) => (await db.query("SELECT * FROM presentations WHERE id = $1", [id])).rows[0];

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  cookie = await signup(app, "Zwemschool Kopie", "kopie@test.nl");
  const orgId = (await db.query("SELECT id FROM organizations WHERE name = 'Zwemschool Kopie'")).rows[0].id;
  hal = (await db.query("INSERT INTO presentations (org_id, name, default_duration_s, clock_enabled, clock_position, transition) VALUES ($1, $2, 7, true, 'footer', 'direct') RETURNING id", [orgId, "H".repeat(100)])).rows[0].id;
  const video = (await db.query("INSERT INTO media (org_id, filename, stored_name, mime, sha256) VALUES ($1, 'film.mp4', 'film.mp4', 'video/mp4', 'x') RETURNING id", [orgId])).rows[0].id;
  const add = (position: number, label: string, template: string, fields: object, enabled = true) =>
    db.query(
      `INSERT INTO slides (org_id, presentation_id, position, label, template, fields, enabled, show_until, duration_s, show_days, show_time_from, show_clock, shared_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, '2099-12-26', 9, '{1,3}', '09:00', false, gen_random_uuid()) RETURNING id`,
      [orgId, hal, position, label, template, fields, enabled],
    );
  await add(0, "Film", "video", { video });
  await add(1, "Kerst", "info", { title: "Dicht" }, false);
  const { rows } = await add(2, API_SLIDE_LABEL, "info", { title: "Spoed" });
  await db.query("UPDATE presentations SET urgent_slide_id = $2 WHERE id = $1", [hal, rows[0].id]);
});
afterAll(async () => {
  await app.close();
  await db.end();
});

describe("presentatie dupliceren", () => {
  it("maakt een losse kopie met video's en instellingen, zonder spoedmelding", async () => {
    const before = await slidesOf(hal);
    expect((await app.inject({ url: `/presentations/${hal}`, headers: { cookie } })).body).toContain(`/presentations/${hal}/duplicate`);
    const res = await post(app, cookie, `/presentations/${hal}/duplicate`, {});
    expect(String(res.headers.location)).toMatch(/^\/presentations\?msg=/);
    const id = (await db.query("SELECT id FROM presentations WHERE name LIKE '% (kopie)'")).rows[0].id;
    expect(id).not.toBe(hal);
    expect(await presOf(id)).toMatchObject({ name: `${"H".repeat(92)} (kopie)`, default_duration_s: 7, clock_enabled: true, clock_position: "footer", transition: "direct", urgent_slide_id: null });

    const copies = await slidesOf(id);
    expect(copies.map((s) => s.label)).toEqual(["Film", "Kerst"]);
    for (const [i, s] of copies.entries()) {
      const { position, template, fields, enabled, show_until, duration_s, show_days, show_time_from, show_clock } = before[i]!;
      expect(s).toMatchObject({ position, template, fields, enabled, show_until, duration_s, show_days, show_time_from, show_clock, shared_id: null, render_status: "pending" });
    }

    // Een ander scherm kiezen voor de kopie laat het origineel zoals het was.
    await post(app, cookie, `/presentations/${id}`, { name: "Klok", default_duration_s: "7", orientation: "klein", transition: "direct" });
    expect((await presOf(id)).orientation).toBe("klein");
    expect((await presOf(hal)).orientation).toBe("liggend");
    expect(await slidesOf(hal)).toEqual(before);
  });

  it("ververst niet terwijl je de naam wijzigt", async () => {
    const exe = chromiumPath();
    if (!exe) return; // zonder browser op deze computer
    const base = await app.listen({ port: 0, host: "127.0.0.1" });
    const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage();
      const [name, ...value] = cookie.split(";")[0]!.split("=");
      await page.context().addCookies([{ name: name!, value: value.join("="), url: base }]);
      await page.clock.install();
      let loads = 0;
      page.on("load", () => loads++);
      await page.goto(`${base}/presentations/${hal}`);
      expect(await page.content()).toContain("ververst vanzelf");
      await Promise.all([page.waitForEvent("load"), page.clock.runFor(5000)]);
      expect(loads).toBe(2);

      await page.fill("#name", "Nieuwe naam");
      await page.locator("#name").blur();
      await page.clock.runFor(20000);
      expect(loads).toBe(2);
      expect(await page.inputValue("#name")).toBe("Nieuwe naam");
      await page.locator("form:has(#name) button").click();
      await page.waitForURL(/msg|flash|presentations/);
      await expect.poll(async () => (await presOf(hal)).name).toBe("Nieuwe naam");
    } finally {
      await browser.close();
    }
  }, 60_000);

  it("vraagt eerst of je het zeker weet en gaat daarna naar Presentaties", async () => {
    const exe = chromiumPath();
    if (!exe) return; // zonder browser op deze computer
    const base = app.server.listening ? `http://127.0.0.1:${(app.server.address() as { port: number }).port}` : await app.listen({ port: 0, host: "127.0.0.1" });
    const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage();
      const [name, ...value] = cookie.split(";")[0]!.split("=");
      await page.context().addCookies([{ name: name!, value: value.join("="), url: base }]);
      const names = async () => (await db.query("SELECT name FROM presentations ORDER BY created_at")).rows.map((r) => r.name);
      const click = async (button: string, answer: "accept" | "dismiss", wait = 0) => {
        const asked = page.waitForEvent("dialog").then(async (d) => {
          await new Promise((done) => setTimeout(done, wait));
          const question = d.message();
          await d[answer]();
          return question;
        });
        await page.getByRole("button", { name: button, exact: true }).first().click();
        return asked;
      };
      await db.query("UPDATE presentations SET name = 'Hal \"1\" & bad' WHERE id = $1", [hal]);
      const before = await names();

      await page.goto(`${base}/presentations/${hal}`);
      expect(await page.content()).toContain("ververst vanzelf");
      expect(await click("Dupliceren", "dismiss")).toContain('“Hal "1" & bad” dupliceren?');
      expect(await names()).toEqual(before);
      await click("Dupliceren", "accept");
      await page.waitForURL(/\/presentations\?msg=/);
      expect(await page.locator(".flash").textContent()).toContain('Hal "1" & bad (kopie)');
      expect(await names()).toEqual([...before, 'Hal "1" & bad (kopie)']);

      // De dia's van de kopie worden nog gemaakt, dus de pagina ververst vanzelf. Dat mag het verwijderen niet inhalen,
      // ook niet als de vraag langer openstaat dan de tijd tot het verversen.
      await page.locator(".card", { hasText: "(kopie)" }).getByRole("link", { name: "Openen" }).click();
      await page.waitForURL(/\/presentations\/[0-9a-f-]{36}/);
      const copy = page.url();
      expect(await page.content()).toContain("ververst vanzelf");
      expect(await click("Presentatie verwijderen", "accept", 6000)).toContain("(kopie)” en alle dia's verwijderen?");
      await page.waitForURL(/\/presentations\?msg=/, { timeout: 5000 });
      expect(await page.locator(".flash").textContent()).toContain("verwijderd");
      expect(await names()).toEqual(before);

      // Terug naar een verwijderde presentatie: uitleg met een link, geen kale tekst.
      expect((await page.goto(copy))!.status()).toBe(404);
      await page.getByRole("link", { name: "Naar Presentaties" }).click();
      await page.waitForURL(/\/presentations$/);
    } finally {
      await browser.close();
    }
  }, 60_000);

  it("nog een keer verwijderen gaat ook terug naar Presentaties", async () => {
    const id = (await db.query("INSERT INTO presentations (org_id, name) SELECT org_id, 'Weg' FROM presentations WHERE id = $1 RETURNING id", [hal])).rows[0].id;
    for (const text of ["verwijderd", "bestaat niet meer"]) {
      const res = await post(app, cookie, `/presentations/${id}/delete`, {});
      expect(res.statusCode).toBe(303);
      expect(decodeURIComponent(String(res.headers.location))).toMatch(new RegExp(`^/presentations\\?msg=.*${text}`));
    }
  });

  it("kan niet met een presentatie van een andere organisatie", async () => {
    const other = await signup(app, "Andere Kopie", "anderekopie@test.nl");
    expect((await post(app, other, `/presentations/${hal}/duplicate`, {})).statusCode).toBe(404);
  });
});
