import type { FastifyInstance } from "fastify";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { config, paths } from "../src/config.js";
import type { Db } from "../src/db.js";
import { slug } from "../src/routes/site.js";
import { sentMail } from "../src/mail.js";
import { mailTransport } from "../src/settings.js";
import { post, setupTestApp, signup } from "./helpers.js";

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

describe("instellingen in platformbeheer", () => {
  let beheer: string;
  beforeAll(async () => {
    beheer = await signup(app, "Platform instellingen", "platform@beheer.nl");
  });
  afterAll(async () => {
    await db.query("DELETE FROM platform_settings WHERE key IN ('contact', 'price', 'mail')");
  });

  it("is alleen voor platformbeheer", async () => {
    const gewoon = await signup(app, "Gewone zwemschool", "gewoon@instellingen.nl");
    expect((await get("/platform/instellingen", gewoon)).statusCode).toBe(404);
    expect((await post(app, gewoon, "/platform/instellingen/contact", { email: "x@y.nl" })).statusCode).toBe(404);
    const res = await get("/platform/instellingen", beheer);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Contactgegevens");
    expect(res.body).toContain("Mailserver");
    expect(res.body).toContain("Prijs op aanvraag");
  });

  it("zet contactgegevens en prijs op de homepage", async () => {
    let res = await post(app, beheer, "/platform/instellingen/contact", { email: "Info@Golf.nl", phone: "06 1234 5678", address: "Badweg 1, Drunen" });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/platform/instellingen?msg=Contactgegevens%20opgeslagen.#contact");
    res = await post(app, beheer, "/platform/instellingen/prijs", { amount: "€ 15 per scherm per maand", note: "Maandelijks opzegbaar", points: "Onbeperkt dia's\n\nHulp bij installatie <b>" });
    expect(res.statusCode).toBe(303);
    const home = (await get("/")).body;
    expect(home).toContain('href="mailto:info@golf.nl?subject=');
    expect(home).toContain('href="tel:0612345678"');
    expect(home).toContain("Badweg 1, Drunen");
    expect(home).toContain("€ 15 per scherm per maand");
    expect(home).toContain("Maandelijks opzegbaar");
    expect(home).toContain("<li>Hulp bij installatie &lt;b&gt;</li>");
    expect(home).not.toContain("Prijs op aanvraag");
    // Platformbeheer kan de homepage bekijken terwijl het is ingelogd.
    expect((await get("/?voorbeeld", beheer)).body).toContain("€ 15 per scherm per maand");
    expect((await post(app, beheer, "/platform/instellingen/contact", { email: "geen-adres" })).headers.location).toContain("geldig");
  });

  it("bewaart de mailserver zonder het wachtwoord terug te sturen", async () => {
    let res = await post(app, beheer, "/platform/instellingen/mail", {
      host: "smtp.golf.nl", security: "ssl", port: "", user: "meldingen@golf.nl", pass: "heel-geheim", from: "",
    });
    expect(res.statusCode).toBe(303);
    let mail = await mailTransport(db);
    expect(mail).toMatchObject({ source: "platform", from: "meldingen@golf.nl", transport: { host: "smtp.golf.nl", port: 465, secure: true, auth: { pass: "heel-geheim" } } });
    const page = (await get("/platform/instellingen", beheer)).body;
    expect(page).toContain('value="smtp.golf.nl"');
    expect(page).not.toContain("heel-geheim");
    expect(page).toContain("Testmail naar mij sturen");

    // Leeg wachtwoord = het huidige houden.
    await post(app, beheer, "/platform/instellingen/mail", { host: "smtp.golf.nl", security: "starttls", port: "2525", user: "meldingen@golf.nl", pass: "", from: "Golf <m@golf.nl>" });
    mail = await mailTransport(db);
    expect(mail).toMatchObject({ from: "Golf <m@golf.nl>", transport: { port: 2525, secure: false, requireTLS: true, auth: { pass: "heel-geheim" } } });

    res = await post(app, beheer, "/platform/instellingen/mail", { host: "smtp://fout", security: "ssl" });
    expect(res.headers.location).toContain("Controleer");

    // Testmail gaat naar de platformbeheerder zelf.
    const smtp = config.smtpUrl;
    config.smtpUrl = "test";
    try {
      sentMail.length = 0;
      res = await post(app, beheer, "/platform/instellingen/mail/test", {});
      expect(res.headers.location).toContain("Testmail%20verstuurd");
      expect(sentMail.at(-1)!.to).toEqual(["platform@beheer.nl"]);
    } finally {
      config.smtpUrl = smtp;
    }

    // Server leeg = gewist, terug naar SMTP_URL (hier niet ingesteld).
    await post(app, beheer, "/platform/instellingen/mail", { host: "" });
    expect(await mailTransport(db)).toBeNull();
  });
});

describe("homepage", () => {
  it("toont bezoekers de homepage met aanmeldknop als aanmelden openstaat", async () => {
    const res = await get("/");
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("zonder USB-stick");
    expect(res.body).toContain('href="/signup"');
    expect(res.body).toContain('href="/handleiding"');
    expect(res.body).not.toContain("mailto:");
    // De dia's in de tv op de homepage bestaan echt.
    for (const [, src] of res.body.matchAll(/(?:src|poster)="(\/handleiding\/img\/[^"]+)"/g)) expect((await get(src!)).statusCode).toBe(200);
  });

  it("toont het promofilmpje in de tv en serveert het in stukken", async () => {
    const res = await get("/");
    expect(res.body).toContain('<video id="promo" src="/handleiding/img/dialoop-promo.mp4"');
    const whole = await get("/handleiding/img/dialoop-promo.mp4");
    expect(whole.headers["content-type"]).toBe("video/mp4");
    const size = Number(whole.headers["content-length"]);
    const part = await app.inject({ method: "GET", url: "/handleiding/img/dialoop-promo.mp4", headers: { range: "bytes=0-99" } });
    expect(part.statusCode).toBe(206);
    expect(part.headers["content-range"]).toBe(`bytes 0-99/${size}`);
    expect(part.rawPayload.length).toBe(100);
    const tail = await app.inject({ method: "GET", url: "/handleiding/img/dialoop-promo.mp4", headers: { range: `bytes=${size}-` } });
    expect(tail.statusCode).toBe(416);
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
