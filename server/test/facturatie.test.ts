import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMonths, autoBilling, createInvoices, currentMonth, money, parseMoney, parseMonth } from "../src/billing.js";
import { config } from "../src/config.js";
import type { Db } from "../src/db.js";
import { sentMail } from "../src/mail.js";
import { chromiumPath } from "../src/webpage.js";
import { post, setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;
let beheer: string;
let school: string;
const smtp = config.smtpUrl;

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  beheer = await signup(app, "Platform facturatie", "platform@beheer.nl");
  school = await signup(app, "Zwemschool De Golf", "golf@factuur.nl");
  config.smtpUrl = "test";
});
afterAll(async () => {
  config.smtpUrl = smtp;
  await app.close();
  await db.end();
});

const get = (url: string, cookie: string) => app.inject({ method: "GET", url, headers: { cookie } });
const msg = (res: { headers: Record<string, unknown> }) => decodeURIComponent(String(res.headers.location ?? ""));
const orgId = async (name: string) => (await db.query("SELECT id FROM organizations WHERE name = $1", [name])).rows[0].id as string;

/** Speler die zich op deze dagen meldde. */
async function screen(org: string, name: string, days: string[]) {
  const { rows } = await db.query("INSERT INTO players (org_id, secret_hash, name) VALUES ($1, md5(random()::text), $2) RETURNING id", [org, name]);
  for (const day of days) await db.query("INSERT INTO player_usage_days (org_id, player_id, day, player_name) VALUES ($1, $2, $3, $4)", [org, rows[0].id, day, name]);
  return rows[0].id as string;
}

describe("bedragen en maanden", () => {
  it("leest bedragen zoals mensen ze typen", () => {
    expect(parseMoney("15")).toBe(1500);
    expect(parseMoney("12,50")).toBe(1250);
    expect(parseMoney("€ 1.234,5")).toBe(123450);
    expect(parseMoney("9.95")).toBe(995);
    expect(parseMoney("")).toBeNull();
    expect(parseMoney("tien")).toBeNull();
    expect(money(1250)).toBe("€ 12,50");
    expect(parseMonth("2026-12")).toMatchObject({ start: "2026-12-01", end: "2027-01-01", label: "december 2026" });
    expect(addMonths(parseMonth("2026-01")!, -1).key).toBe("2025-12");
  });
});

describe("facturatie", () => {
  const vorige = addMonths(currentMonth(), -1);
  const dag = (d: number) => `${vorige.key}-${String(d).padStart(2, "0")}`;

  it("is alleen voor platformbeheer", async () => {
    expect((await get("/platform/facturatie", school)).statusCode).toBe(404);
    expect((await post(app, school, "/platform/facturatie/instellingen", { company: "x" })).statusCode).toBe(404);
  });

  it("houdt bij welke speler zich vandaag meldde", async () => {
    const reg = (await app.inject({ method: "POST", url: "/api/player/register", payload: {} })).json();
    const org = await orgId("Zwemschool De Golf");
    await db.query("UPDATE players SET org_id = $2, name = 'Tv hal' WHERE id = $1", [reg.playerId, org]);
    for (let i = 0; i < 2; i++) {
      const res = await app.inject({ method: "GET", url: "/api/player/manifest", headers: { authorization: `Bearer ${reg.secret}` } });
      expect(res.statusCode).toBe(200);
    }
    const { rows } = await db.query("SELECT org_id, player_name FROM player_usage_days WHERE player_id = $1", [reg.playerId]);
    expect(rows).toEqual([{ org_id: org, player_name: "Tv hal" }]);
  });

  it("telt schermen per maand, met standaardprijs en prijsafspraak, en maakt facturen", async () => {
    const golf = await orgId("Zwemschool De Golf");
    await signup(app, "Zwembad Afspraak", "afspraak@factuur.nl");
    const afspraak = await orgId("Zwembad Afspraak");
    const platform = await orgId("Platform facturatie");

    let res = await post(app, beheer, "/platform/facturatie/instellingen", {
      company: "Dialoop BV", email: "facturen@dialoop.nl", address: "Straat 1\n1234 AB Drunen", kvk: "12345678", vatNumber: "NL001234567B01",
      iban: "nl00 bank 0123 4567 89", price: "15", vatRate: "21", termDays: "14", minDays: "2", prefix: "DL-", footer: "Bedankt!",
    });
    expect(msg(res)).toContain("opgeslagen");

    await screen(golf, "Tv ingang", [dag(1), dag(2), dag(3)]);
    await screen(golf, "Tv kantine", [dag(5), dag(6)]);
    await screen(golf, "Tv kort", [dag(7)]); // 1 dag: telt niet mee (minimaal 2)
    await screen(afspraak, "Scherm 1", [dag(1), dag(9)]);
    await screen(platform, "Testscherm", [dag(1), dag(2)]);

    res = await post(app, beheer, `/platform/orgs/${afspraak}/facturatie`, {
      price: "10,00", fee: "25", note: "Korting tot 2028", enabled: "1", billing_name: "Stichting Afspraak", billing_email: "Admin@Afspraak.nl",
      billing_address: "Badweg 2", billing_vat_number: "", billing_reference: "PO-77",
    });
    expect(msg(res)).toContain("Opgeslagen");
    await post(app, beheer, `/platform/orgs/${platform}/facturatie`, { price: "", fee: "", note: "", billing_name: "", billing_email: "", billing_address: "" }); // niet factureren
    await db.query("UPDATE organizations SET billing_email = 'golf@factuur.nl' WHERE id = $1", [golf]);

    const page = await get(`/platform/facturatie?maand=${vorige.key}`, beheer);
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("€ 30,00"); // golf: 2 × 15
    expect(page.body).toContain("€ 35,00"); // afspraak: 10 + 25 vast
    expect(page.body).toContain("afspraak");
    expect(page.body).toContain("niet factureren");
    expect(page.body).toContain("2 facturen aanmaken");

    const csv = await get(`/platform/facturatie/export?maand=${vorige.key}`, beheer);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.body).toContain("Zwemschool De Golf;2;15,00;0,00;30,00;ja;;Tv ingang, Tv kantine");

    res = await post(app, beheer, "/platform/facturatie/aanmaken", { maand: vorige.key });
    expect(msg(res)).toContain("2 facturen aangemaakt");
    expect(msg(res)).toContain("Platform facturatie (staat op niet factureren)");
    const { rows: inv } = await db.query("SELECT * FROM invoices ORDER BY seq");
    const year = new Date().getFullYear();
    expect(inv.map((i) => i.number)).toEqual([`DL-${year}-0001`, `DL-${year}-0002`]); // op naam: Afspraak, dan De Golf
    const golfInv = inv.find((i) => i.org_id === golf)!;
    expect([golfInv.subtotal_cents, golfInv.vat_cents, golfInv.total_cents]).toEqual([3000, 630, 3630]);
    expect(golfInv.lines[0]).toMatchObject({ quantity: 2, unitCents: 1500, detail: "Tv ingang, Tv kantine" });
    const afspraakInv = inv.find((i) => i.org_id === afspraak)!;
    expect(afspraakInv.total_cents).toBe(4235);
    expect(afspraakInv.customer).toMatchObject({ name: "Stichting Afspraak", email: "admin@afspraak.nl", reference: "PO-77" });

    // Nog een keer: niets nieuws. De lopende maand kan nog niet.
    expect(msg(await post(app, beheer, "/platform/facturatie/aanmaken", { maand: vorige.key }))).toContain("0 facturen");
    await expect(createInvoices(db, currentMonth())).rejects.toThrow(/nog niet voorbij/);

    // Prijswijziging geldt niet voor een gemaakte factuur.
    await post(app, beheer, `/platform/orgs/${golf}/facturatie`, { price: "99", enabled: "1", billing_email: "golf@factuur.nl" });
    expect((await db.query("SELECT total_cents FROM invoices WHERE id = $1", [golfInv.id])).rows[0].total_cents).toBe(3630);

    const view = await get(`/platform/facturen/${golfInv.id}`, beheer);
    expect(view.body).toContain(`DL-${year}-0002`);
    expect(view.body).toContain("NL00 BANK 0123 4567 89"); // IBAN netjes in groepjes
    expect(view.body).toContain("Bedankt!");
    expect(view.body).toContain(`<a href="/platform/facturatie" aria-current="page">Facturatie</a>`); // tabblad onder Platformbeheer
    expect(view.body).toContain(">Verwijderen<"); // de laatste, nog niet verstuurd
  });

  it("mailt een factuur, markeert betaald, en verwijdert alleen de laatste onverstuurde", async () => {
    const { rows } = await db.query("SELECT id, number, org_id FROM invoices ORDER BY seq");
    const [laatste, eerste] = [rows[1], rows[0]]; // eerste = Afspraak, laatste = De Golf
    sentMail.length = 0;
    const res = await post(app, beheer, `/platform/facturen/${eerste.id}/versturen`, {});
    expect(msg(res)).toContain("gemaild naar admin@afspraak.nl");
    expect(sentMail[0]!.subject).toBe(`Factuur ${eerste.number} van Dialoop BV`);
    expect(sentMail[0]!.text).toContain("€ 42,35");
    expect(sentMail[0]!.text).toContain("NL00 BANK 0123 4567 89");
    expect((await db.query("SELECT sent_at FROM invoices WHERE id = $1", [eerste.id])).rows[0].sent_at).toBeTruthy();

    await post(app, beheer, `/platform/facturen/${eerste.id}/betaald`, { paid: "1" });
    expect((await get(`/platform/facturen/${eerste.id}`, beheer)).body).toContain("betaald");

    expect(msg(await post(app, beheer, `/platform/facturen/${eerste.id}/verwijderen`, {}))).toContain("Alleen de laatste");
    expect(msg(await post(app, beheer, `/platform/facturen/${laatste.id}/verwijderen`, {}))).toContain("verwijderd");
    // Opnieuw aanmaken krijgt hetzelfde nummer weer.
    await post(app, beheer, "/platform/facturatie/aanmaken", { maand: addMonths(currentMonth(), -1).key, org_id: laatste.org_id });
    expect((await db.query("SELECT number FROM invoices WHERE org_id = $1", [laatste.org_id])).rows[0].number).toBe(laatste.number);
  });

  it("de beheerder van de organisatie ziet alleen de eigen facturen", async () => {
    const { rows } = await db.query("SELECT i.id, i.number, o.name FROM invoices i JOIN organizations o ON o.id = i.org_id ORDER BY seq");
    const golf = rows.find((r) => r.name === "Zwemschool De Golf")!;
    const ander = rows.find((r) => r.name !== "Zwemschool De Golf")!;
    expect((await get("/account", school)).body).toContain('href="/facturen"');
    const list = await get("/facturen", school);
    expect(list.body).toContain(golf.number);
    expect(list.body).not.toContain(ander.number);
    expect((await get(`/facturen/${golf.id}`, school)).statusCode).toBe(200);
    expect((await get(`/facturen/${ander.id}`, school)).statusCode).toBe(404);
  });

  it("maakt op de 1e van de maand automatisch de facturen van de vorige maand", async () => {
    const golf = await orgId("Zwemschool De Golf");
    await db.query("DELETE FROM invoices");
    await post(app, beheer, "/platform/facturatie/instellingen", { company: "Dialoop BV", price: "15", minDays: "1", autoCreate: "1", autoSend: "1" });
    sentMail.length = 0;
    const result = await autoBilling(db);
    expect(result!.created.map((c) => c.orgName)).toContain("Zwemschool De Golf");
    expect(sentMail.some((m) => m.to.includes("golf@factuur.nl"))).toBe(true);
    expect(await autoBilling(db)).toBeNull(); // één keer per maand
    expect((await db.query("SELECT count(*)::int AS n FROM invoices WHERE org_id = $1", [golf])).rows[0].n).toBe(1);
  });

  it.skipIf(!chromiumPath() && !process.env.TEST_CHROMIUM)("maakt een PDF", async () => {
    const { rows } = await db.query("SELECT id FROM invoices LIMIT 1");
    const res = await get(`/platform/facturen/${rows[0].id}/pdf`, beheer);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
  });
});
