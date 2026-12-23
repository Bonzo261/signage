import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256 } from "../src/auth.js";
import type { Db } from "../src/db.js";
import { deleteOrganization } from "../src/org-delete.js";
import { localNow } from "../src/playlist.js";
import { shiftDate } from "../src/plays.js";
import { chartBars, csvCell, durationText } from "../src/routes/report.js";
import { login, post, setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;
let cookie: string;
let other: string;
let orgId: string;
let otherOrg: string;
const slide: Record<string, string> = {};
const today = localNow("Europe/Amsterdam").date;
const yesterday = shiftDate(today, -1);

const get = (url: string, c = cookie) => app.inject({ method: "GET", url, headers: { cookie: c } });
const report = (plays: unknown[], secret = "ingang") =>
  app.inject({ method: "POST", url: "/api/player/plays", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, payload: { plays } });
const row = (name: string, plays: number, day = today) => ({ day, slideId: slide[name]!, plays, ms: plays * 10_000 });
/** De regels van de CSV, zonder kop. */
const csv = async (query = "", c = cookie) => (await get(`/players/rapport/csv${query}`, c)).body.trim().split("\r\n").slice(1);

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  cookie = await signup(app, "Sportclub", "beheer@club.nl");
  other = await signup(app, "Ander", "beheer@ander.nl");
  orgId = (await db.query("SELECT id FROM organizations WHERE name = 'Sportclub'")).rows[0].id;
  otherOrg = (await db.query("SELECT id FROM organizations WHERE name = 'Ander'")).rows[0].id;
  const add = async (org: string, pres: string, label: string, name = label, shared: string | null = null) => {
    const p = (await db.query("SELECT id FROM presentations WHERE org_id = $1 AND name = $2", [org, pres])).rows[0] ?? (await db.query("INSERT INTO presentations (org_id, name) VALUES ($1, $2) RETURNING id", [org, pres])).rows[0];
    slide[name] = (await db.query("INSERT INTO slides (org_id, presentation_id, position, label, template, fields, shared_id) VALUES ($1, $2, 0, $3, 'message', '{}', $4) RETURNING id", [org, p.id, label, shared])).rows[0].id;
  };
  const shared = "11111111-1111-4111-8111-111111111111";
  await add(orgId, "Kantine", "Bakker Jansen", "bakker1", shared);
  await add(orgId, "Hal", "Bakker Jansen", "bakker2", shared);
  await add(orgId, "Hal", "=Garage; \"Smit\"", "garage");
  await add(otherOrg, "Van ander", "Geheim");
  const group = (await db.query("INSERT INTO player_groups (org_id, name) VALUES ($1, 'Hoofdgebouw') RETURNING id", [orgId])).rows[0].id;
  for (const [name, org, g] of [["Ingang", orgId, group], ["Kantine", orgId, null], ["Elders", otherOrg, null]] as const) {
    slide[name] = (await db.query("INSERT INTO players (org_id, secret_hash, name, group_id, capabilities, last_seen_at) VALUES ($1, $2, $3, $4, '{plays,video}', now()) RETURNING id", [org, sha256(name.toLowerCase()), name, g])).rows[0].id;
  }
  slide.group = group;
});
afterAll(async () => {
  await app.close();
  await db.end();
});

describe("tellingen van de speler", () => {
  it("telt dubbel gemelde totalen één keer en neemt alleen eigen dia's en echte dagen aan", async () => {
    expect((await report([row("bakker1", 5), row("garage", 2)])).statusCode).toBe(204);
    expect((await report([row("bakker1", 5)])).statusCode).toBe(204);
    expect((await report([row("bakker1", 8), row("bakker1", 3, yesterday)])).statusCode).toBe(204);
    // Een lager totaal (de speler verloor zijn laatste halve minuut) haalt niets weg.
    await report([row("bakker1", 7)]);
    await report([row("bakker2", 4)], "kantine");
    expect((await report([row("Geheim", 9), row("garage", 9, shiftDate(today, 5)), { ...row("garage", 9), day: "2026-02-31" }, { ...row("garage", 9), slideId: "22222222-2222-4222-8222-222222222222" }])).statusCode).toBe(204);
    const { rows } = await db.query("SELECT sum(plays)::int AS n, count(*)::int AS rijen FROM slide_plays");
    expect(rows[0]).toEqual({ n: 8 + 3 + 2 + 4, rijen: 4 });
  });

  it("weigert onbekende spelers en onzin", async () => {
    expect((await report([], "fout")).statusCode).toBe(401);
    expect((await report([{ day: today, slideId: "x", plays: 1, ms: 1 }])).statusCode).toBe(400);
  });
});

describe("rapport", () => {
  it("telt dezelfde dia in meerdere presentaties samen", async () => {
    const body = (await get("/players/rapport")).body;
    expect(body.match(/<strong>Bakker Jansen<\/strong>/g)).toHaveLength(1);
    expect(body).toContain("Hal, Kantine");
    expect(body).toContain('<td class="num">15</td><td class="num">3 min</td><td class="num">2</td>');
    expect(body).toContain('aria-current="page">Afspeelrapport');
    expect(body).not.toContain("Telt nog niet mee");
  });

  it("filtert op periode, scherm en groep", async () => {
    expect(await csv()).toHaveLength(4);
    expect(await csv(`?van=${yesterday}&tot=${yesterday}`)).toEqual([`${yesterday};Bakker Jansen;Ingang;3;30`]);
    expect(await csv(`?scherm=s:${slide.Kantine}`)).toEqual([`${today};Bakker Jansen;Kantine;4;40`]);
    expect(await csv(`?scherm=g:${slide.group}`)).toHaveLength(3);
    // Onzin in de URL geeft gewoon de standaardperiode.
    expect(await csv("?van=gisteren&tot=2026-99-99&scherm=s:x")).toHaveLength(4);
    expect((await csv(`?van=${today}&tot=${today}`)).some((l) => l.includes(`"'=Garage; ""Smit""";Ingang;2;20`))).toBe(true);
  });

  it("toont één dia per dag en per scherm, met pdf", async () => {
    const key = "11111111-1111-4111-8111-111111111111";
    const body = (await get(`/players/rapport/dia/${key}`)).body;
    expect(body).toContain("<strong>15</strong><span>vertoningen</span>");
    expect(body).toContain('<td>Ingang</td><td class="num">11</td><td class="num">2 min</td><td class="num">2</td>');
    expect(body).toContain('<td>Kantine</td><td class="num">4</td>');
    const pdf = await get(`/players/rapport/dia/${key}/pdf`);
    expect([200, 503]).toContain(pdf.statusCode);
    if (pdf.statusCode === 200) expect(pdf.rawPayload.subarray(0, 4).toString()).toBe("%PDF");
  });

  it("houdt organisaties gescheiden en is alleen voor beheerders", async () => {
    expect(await csv("", other)).toEqual([]);
    expect((await get(`/players/rapport/dia/${slide.garage}`, other)).statusCode).toBe(404);
    expect((await get(`/players/rapport/dia/${slide.garage}/pdf`, other)).statusCode).toBe(404);
    expect(await csv(`?scherm=s:${slide.Ingang}`, other)).toEqual([]);
    expect((await get("/players/rapport/dia/x")).statusCode).toBe(404);
    await db.query("UPDATE memberships SET role = 'editor' WHERE org_id = $1", [otherOrg]);
    const editor = (await login(app, "beheer@ander.nl", "geheim-wachtwoord"))!;
    expect((await get("/players/rapport", editor)).statusCode).toBe(403);
  });

  it("bewaart de aantallen van een verwijderde dia en een verwijderd scherm", async () => {
    await db.query("UPDATE slides SET label = 'Garage Smit' WHERE id = $1", [slide.garage]);
    await post(app, cookie, `/slides/${slide.garage}/delete`, {});
    expect((await db.query("SELECT 1 FROM slides WHERE id = $1", [slide.garage])).rowCount).toBe(0);
    // Het scherm was offline en meldt deze dia pas na het verwijderen.
    await report([row("garage", 6)]);
    await db.query("INSERT INTO player_usage_days (org_id, player_id, day, player_name) VALUES ($1, $2, $3, 'Oude tv') ON CONFLICT DO NOTHING", [orgId, slide.Ingang, today]);
    await db.query("DELETE FROM players WHERE id = $1", [slide.Ingang]);
    expect(await csv()).toContain(`${today};Garage Smit;Oude tv;6;60`);
    expect((await get("/players/rapport")).body).toContain("Verwijderde dia");
  });

  it("noemt schermen die nog niet tellen of offline zijn", async () => {
    await db.query("UPDATE players SET capabilities = '{video}' WHERE id = $1", [slide.Kantine]);
    expect((await get("/players/rapport")).body).toContain("Telt nog niet mee:</span> Kantine");
    await db.query("UPDATE players SET capabilities = '{plays,video}', last_seen_at = now() - interval '2 days' WHERE id = $1", [slide.Kantine]);
    expect((await get("/players/rapport")).body).toContain("Nu offline:</span> Kantine");
  });

  it("gaat mee weg met de organisatie", async () => {
    await deleteOrganization(db, orgId);
    expect((await db.query("SELECT 1 FROM slide_plays UNION ALL SELECT 1 FROM slide_names WHERE org_id = $1", [orgId])).rowCount).toBe(0);
  });
});

describe("opmaak", () => {
  it("schrijft tijd en CSV-cellen goed op", () => {
    expect([durationText(45_000), durationText(12 * 60_000), durationText(185 * 60_000), durationText(59 * 60_000 + 40_000)]).toEqual(["45 s", "12 min", "3 u 05 min", "1 u 00 min"]);
    expect([csvCell("gewoon"), csvCell("a;b"), csvCell("+31")]).toEqual(["gewoon", '"a;b"', "'+31"]);
  });

  it("maakt staafjes per dag, week of maand zonder iets te missen", () => {
    const days = [{ day: "2026-01-01", plays: 2, ms: 0 }, { day: "2026-03-31", plays: 3, ms: 0 }];
    const total = (b: { bars: Array<{ plays: number }> }) => b.bars.reduce((n, x) => n + x.plays, 0);
    for (const [until, unit, n] of [["2026-01-31", "dag", 31], ["2026-03-31", "week", 14], ["2026-12-31", "maand", 12]] as const) {
      const c = chartBars(days, "2026-01-01", until);
      expect([c.unit, c.bars.length]).toEqual([unit, n]);
      expect(total(c)).toBe(until === "2026-01-31" ? 2 : 5);
    }
  });
});
