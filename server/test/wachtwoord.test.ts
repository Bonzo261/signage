import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../src/config.js";
import type { Db } from "../src/db.js";
import { sentMail } from "../src/mail.js";
import { login, post, setupTestApp, signup } from "./helpers.js";

const settings = config as { smtpUrl: string; publicUrl: string };
const EMAIL = "vergeten@golf.nl";
let db: Db;
let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  cookie = await signup(app, "De Golf", EMAIL);
});
beforeEach(async () => {
  settings.smtpUrl = "test";
  settings.publicUrl = "https://dialoop.test";
  sentMail.length = 0;
  await db.query("DELETE FROM password_resets");
});
afterAll(async () => {
  settings.smtpUrl = settings.publicUrl = "";
  await app.close();
  await db.end();
});

const get = (url: string, c = "") => app.inject({ method: "GET", url, headers: { cookie: c } });
const request = (email: string) => post(app, "", "/wachtwoord-vergeten", { email });

/** Vraagt een mail aan en geeft het pad van de link daarin terug. */
async function requestLink(email = EMAIL): Promise<string> {
  const before = sentMail.length;
  await request(email);
  await vi.waitFor(() => expect(sentMail.length).toBe(before + 1));
  const link = sentMail[before].text.match(/https:\/\/dialoop\.test(\/wachtwoord-herstellen\/\S+)/);
  expect(link).not.toBeNull();
  return link![1];
}

describe("wachtwoord vergeten", () => {
  it("mailt een link waarmee je één keer een nieuw wachtwoord kiest", async () => {
    expect((await get("/login")).body).toContain('href="/wachtwoord-vergeten"');
    const older = await requestLink();
    const link = await requestLink(" Vergeten@Golf.nl ");
    expect(sentMail[1].to).toEqual([EMAIL]);
    // Openen verbruikt de link niet, en de code staat niet leesbaar in de database.
    expect((await get(link)).body).toContain(EMAIL);
    expect((await get(link)).statusCode).toBe(200);
    const { rows } = await db.query("SELECT token_hash FROM password_resets");
    expect(rows.map((r) => r.token_hash)).not.toContain(link.split("/").pop());

    expect((await post(app, "", link, { password: "kort", repeat: "kort" })).statusCode).toBe(400);
    expect((await post(app, "", link, { password: "nieuw-wachtwoord", repeat: "ander-wachtwoord" })).statusCode).toBe(400);
    expect(await login(app, EMAIL, "geheim-wachtwoord")).not.toBeNull();

    const saved = await post(app, "", link, { password: "nieuw-wachtwoord", repeat: "nieuw-wachtwoord" });
    expect(saved.headers.location).toMatch(/^\/login\?msg=/);
    expect(await login(app, EMAIL, "geheim-wachtwoord")).toBeNull();
    // Bestaande sessies en alle links zijn vervallen.
    expect((await get("/presentations", cookie)).headers.location).toBe("/login");
    expect((await get(link)).statusCode).toBe(410);
    expect((await post(app, "", link, { password: "nog-een-wachtwoord", repeat: "nog-een-wachtwoord" })).statusCode).toBe(410);
    expect((await get(older)).statusCode).toBe(410);
    cookie = (await login(app, EMAIL, "nieuw-wachtwoord"))!;
    expect(cookie).not.toBeNull();
  });

  it("weigert een verlopen link", async () => {
    const link = await requestLink();
    await db.query("UPDATE password_resets SET expires_at = now() - interval '1 second'");
    expect((await get(link)).statusCode).toBe(410);
    expect((await post(app, "", link, { password: "verlopen-wachtwoord", repeat: "verlopen-wachtwoord" })).statusCode).toBe(410);
    expect(await login(app, EMAIL, "verlopen-wachtwoord")).toBeNull();
  });

  it("verraadt niet of een account bestaat en stuurt hooguit drie mails per uur", async () => {
    const known = await request(EMAIL);
    const unknown = await request("niemand@golf.nl");
    expect(unknown.statusCode).toBe(known.statusCode);
    expect(unknown.headers.location).toBe(known.headers.location);
    await vi.waitFor(() => expect(sentMail.length).toBe(1));
    await requestLink();
    await requestLink();
    await request(EMAIL);
    await new Promise((r) => setTimeout(r, 200));
    expect(sentMail.map((m) => m.to)).toEqual([[EMAIL], [EMAIL], [EMAIL]]);
    expect((await request("geen-adres")).statusCode).toBe(400);
  });

  it("laat een link vervallen als je het wachtwoord bij Account wijzigt", async () => {
    const link = await requestLink();
    await post(app, cookie, "/account/password", { current: "nieuw-wachtwoord", password: "gewijzigd-wachtwoord", repeat: "gewijzigd-wachtwoord" });
    expect((await get(link)).statusCode).toBe(410);
  });

  it("verstuurt niets zonder mailserver of zonder PUBLIC_URL", async () => {
    // Zonder PUBLIC_URL zou het adres in de link uit de Host-header moeten komen, en die is te vervalsen.
    for (const missing of [{ publicUrl: "" }, { smtpUrl: "" }]) {
      Object.assign(settings, { smtpUrl: "test", publicUrl: "https://dialoop.test" }, missing);
      expect((await get("/wachtwoord-vergeten")).body).toContain("nog niet per mail");
      await request(EMAIL);
    }
    expect((await db.query("SELECT 1 FROM password_resets")).rowCount).toBe(0);
    expect(sentMail).toHaveLength(0);
  });
});
