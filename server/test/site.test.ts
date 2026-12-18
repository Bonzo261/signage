import type { FastifyInstance } from "fastify";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { config, paths } from "../src/config.js";
import type { Db } from "../src/db.js";
import { slug } from "../src/routes/site.js";
import { setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;
const original = { ...config };

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
});
afterEach(() => {
  config.homepage = original.homepage;
  config.contactEmail = original.contactEmail;
});
afterAll(async () => {
  await app.close();
  await db.end();
});

const get = (url: string, cookie?: string) => app.inject({ method: "GET", url, headers: cookie ? { cookie } : {} });

describe("homepage", () => {
  it("toont bezoekers de homepage met aanmeldknop als aanmelden openstaat", async () => {
    const res = await get("/");
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("zonder USB-stick");
    expect(res.body).toContain('href="/signup"');
    expect(res.body).toContain('href="/handleiding"');
    expect(res.body).not.toContain("mailto:");
    // De dia's in de tv op de homepage bestaan echt.
    for (const [, src] of res.body.matchAll(/src="(\/handleiding\/img\/[^"]+)"/g)) expect((await get(src!)).statusCode).toBe(200);
  });

  it("toont een contactknop als CONTACT_EMAIL is ingesteld", async () => {
    config.contactEmail = "info@voorbeeld.nl";
    const res = await get("/");
    expect(res.body).toContain('href="mailto:info@voorbeeld.nl?subject=');
    expect(res.body).toContain("Vraag een demo aan");
  });

  it("stuurt ingelogde gebruikers door naar hun presentaties", async () => {
    const cookie = await signup(app, "Zwemschool Homepage", "home@test.nl");
    const res = await get("/", cookie);
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/presentations");
  });

  it("gaat meteen naar het inlogscherm met HOMEPAGE=false", async () => {
    config.homepage = false;
    const res = await get("/");
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/login");
  });
});

describe("handleiding", () => {
  it("is zonder inloggen te lezen, met werkende inhoudsopgave en plaatjes", async () => {
    const res = await get("/handleiding", undefined);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("<h1");
    expect(res.body).toContain('id="dias-maken"');
    // Elke link binnen de pagina wijst naar een kop die bestaat.
    const ids = new Set([...res.body.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
    const anchors = [...res.body.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
    expect(anchors.length).toBeGreaterThan(10);
    for (const a of anchors) expect(ids, `anker #${a}`).toContain(a);
    // Elk plaatje wordt geserveerd.
    const imgs = [...res.body.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]!);
    expect(imgs.length).toBeGreaterThan(5);
    for (const src of imgs) expect((await get(src)).statusCode, src).toBe(200);
    // Het voorbeeldadres wordt het adres van deze server.
    expect(res.body).not.toContain("dialoop.voorbeeld.nl");
    expect(res.body).toContain("http://localhost:80/install");
  });

  it("toont het menu van de beheeromgeving als je bent ingelogd", async () => {
    const cookie = await signup(app, "Zwemschool Handleiding", "handleiding@test.nl");
    const res = await get("/handleiding", cookie);
    expect(res.body).toContain("Uitloggen");
    expect(res.body).toContain('href="/handleiding" aria-current="page"');
    const pres = await get("/presentations", cookie);
    expect(pres.body).toContain('href="/handleiding"');
  });

  it("serveert geen bestanden buiten de map met plaatjes", async () => {
    expect((await get("/handleiding/img/..%2FREADME.md")).statusCode).toBe(404);
    expect((await get("/handleiding/img/bestaat-niet.png")).statusCode).toBe(404);
  });

  it("gebruikt dezelfde ankers als GitHub, zodat de links ook daar werken", () => {
    expect(slug("Dia's maken")).toBe("dias-maken");
    expect(slug("Foto's en video's")).toBe("fotos-en-videos");
    const md = fs.readFileSync(path.join(paths.handleiding(), "README.md"), "utf8");
    const headings = new Set([...md.matchAll(/^#{2,3} (.+)$/gm)].map((m) => slug(m[1]!)));
    for (const [, a] of md.matchAll(/\]\(#([^)]+)\)/g)) expect(headings, `anker #${a}`).toContain(a);
  });
});
