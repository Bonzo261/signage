import bcrypt from "bcryptjs";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DUMMY_HASH } from "../src/auth.js";
import { ProxyTrust, clientKey } from "../src/client-ip.js";
import { config } from "../src/config.js";
import type { Db } from "../src/db.js";
import { LOGIN_LIMITS, LoginGuard } from "../src/login-guard.js";
import { sentMail } from "../src/mail.js";
import { form, post, setupTestApp, signup } from "./helpers.js";

const settings = config as { smtpUrl: string; publicUrl: string };
const GOOD = "geheim-wachtwoord";
let db: Db;
let app: FastifyInstance;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
});
afterAll(async () => {
  settings.smtpUrl = settings.publicUrl = "";
  await app.close();
  await db.end();
});

const tryLogin = (email: string, password: string, forwarded = "203.0.113.5") =>
  app.inject({
    method: "POST",
    url: "/login",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": forwarded },
    payload: form({ email, password }),
  });
const loggedIn = (res: { cookies: { name: string }[] }) => res.cookies.some((c) => c.name === "signage_session");

describe("inloggen met te veel pogingen", () => {
  it("weigert na 10 missers ook het goede wachtwoord, ook bij pogingen tegelijk", async () => {
    await signup(app, "Rem", "rem@golf.nl");
    const results = await Promise.all(Array.from({ length: 14 }, (_, i) => tryLogin("rem@golf.nl", `fout-${i}`)));
    expect(results.filter((r) => r.statusCode === 429)).toHaveLength(4);

    const blocked = await tryLogin(" REM@golf.nl ", GOOD);
    expect(blocked.statusCode).toBe(429);
    expect(loggedIn(blocked)).toBe(false);
    expect(blocked.body).toContain("Wacht 15 minuten");
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(800);
    // Een verzonnen adres ervoor zetten helpt niet; iemand op een ander adres heeft er geen last van.
    expect((await tryLogin("rem@golf.nl", GOOD, "198.51.100.77, 203.0.113.5")).statusCode).toBe(429);
    expect(loggedIn(await tryLogin("rem@golf.nl", GOOD, "198.51.100.8"))).toBe(true);
  });

  it("behandelt een onbekend e-mailadres hetzelfde", async () => {
    for (let i = 0; i < 10; i++) expect((await tryLogin("niemand@golf.nl", "x", "203.0.113.20")).statusCode).toBe(303);
    expect((await tryLogin("niemand@golf.nl", "x", "203.0.113.20")).statusCode).toBe(429);
    // Een hash met een verkeerde lengte wordt overgeslagen, en dan is het verschil in tijd te meten.
    expect(DUMMY_HASH).toHaveLength(60);
    expect(bcrypt.getRounds(DUMMY_HASH)).toBe(12);
  });

  it("laat je weer inloggen na een nieuw wachtwoord via de mail", async () => {
    await signup(app, "Herstel", "herstel@golf.nl");
    for (let i = 0; i < 11; i++) await tryLogin("herstel@golf.nl", "fout", "203.0.113.30");
    expect((await tryLogin("herstel@golf.nl", GOOD, "203.0.113.30")).statusCode).toBe(429);

    settings.smtpUrl = "test";
    settings.publicUrl = "https://dialoop.test";
    sentMail.length = 0;
    await post(app, "", "/wachtwoord-vergeten", { email: "herstel@golf.nl" });
    await vi.waitFor(() => expect(sentMail).toHaveLength(1));
    const link = sentMail[0].text.match(/dialoop\.test(\/wachtwoord-herstellen\/\S+)/)![1];
    await post(app, "", link, { password: "nieuw-wachtwoord", repeat: "nieuw-wachtwoord" });
    expect(loggedIn(await tryLogin("herstel@golf.nl", "nieuw-wachtwoord", "203.0.113.30"))).toBe(true);
  });

  it("remt ook het raden van het huidige wachtwoord bij Account", async () => {
    const cookie = await signup(app, "Account", "account@golf.nl");
    const change = (current: string) => post(app, cookie, "/account/password", { current, password: "nieuw-wachtwoord", repeat: "nieuw-wachtwoord" });
    for (let i = 0; i < 10; i++) await change("fout");
    expect(decodeURIComponent((await change(GOOD)).headers.location as string)).toContain("Wacht 15 minuten");
  });
});

describe("LoginGuard", () => {
  it("laat na de wachttijd weer toe; weigeringen verlengen die niet", () => {
    let now = 1_000_000;
    const guard = new LoginGuard(() => now);
    for (let i = 0; i < LOGIN_LIMITS.visitor.max; i++) expect(guard.attempt("a", "203.0.113.1")).toBe(0);
    now += 14 * 60_000;
    expect(guard.attempt("a", "203.0.113.1")).toBe(60);
    now += 60_000;
    expect(guard.attempt("a", "203.0.113.1")).toBe(0);
  });

  it("remt één adres op veel accounts, ook als er een eigen account tussen zit", () => {
    const guard = new LoginGuard();
    for (let i = 0; i < LOGIN_LIMITS.address.max; i++) {
      expect(guard.attempt(`account-${i}`, "203.0.113.1")).toBe(0);
      if (i % 5 === 0 && guard.attempt("eigen", "203.0.113.1") === 0) guard.success("eigen", "203.0.113.1");
    }
    expect(guard.attempt("nog-een", "203.0.113.1")).toBeGreaterThan(0);
    expect(guard.attempt("nog-een", "203.0.113.2")).toBe(0);
  });

  it("remt één account vanaf veel adressen", () => {
    const guard = new LoginGuard();
    for (let i = 0; i < LOGIN_LIMITS.account.max; i++) expect(guard.attempt("a", `203.0.113.${i}`)).toBe(0);
    expect(guard.attempt("a", "198.51.100.1")).toBeGreaterThan(0);
    guard.clear("a");
    expect(guard.attempt("a", "198.51.100.1")).toBe(0);
  });
});

describe("adres van de bezoeker", () => {
  it("kent de eigen proxy's, ook Apache op het openbare adres van de server (Plesk)", async () => {
    let fail = false;
    const trust = new ProxyTrust(async () => {
      if (fail) throw new Error("geen DNS");
      return [{ address: "192.0.2.10" }];
    });
    expect(trust.trusts("192.0.2.10")).toBe(false);
    await trust.refresh("https://dialoop.test");
    fail = true;
    await trust.refresh("https://dialoop.test");
    for (const ip of ["127.0.0.1", "172.17.0.1", "::ffff:172.18.0.1", "::1", "192.0.2.10"]) expect(trust.trusts(ip)).toBe(true);
    for (const ip of ["203.0.113.5", "172.32.0.1", "2001:db8::1", "onzin"]) expect(trust.trusts(ip)).toBe(false);
  });

  it("telt een IPv6-aansluiting als één bezoeker", () => {
    expect(clientKey("2001:db8:1:2::1")).toBe(clientKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd"));
    expect(clientKey("2001:db8:1:3::1")).not.toBe(clientKey("2001:db8:1:2::1"));
    expect(clientKey("::ffff:203.0.113.5")).toBe("203.0.113.5");
  });
});
