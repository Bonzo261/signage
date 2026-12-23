import fs from "node:fs";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256 } from "../src/auth.js";
import type { Db } from "../src/db.js";
import { localNow } from "../src/playlist.js";
import { currentWindow, resolvePlan, weekOverview, windowsOverlap, type Plan, type PresentationWindow } from "../src/planning.js";
import { daysText } from "../src/routes/planning.js";
import { post, setupTestApp, signup } from "./helpers.js";

const cases = JSON.parse(fs.readFileSync(new URL("../../player/tests/planning-gevallen.json", import.meta.url), "utf8")) as {
  timezone: string;
  plan: Plan;
  gevallen: Array<{ naam: string; nu: string; binnen?: string[]; playlist: string; clips: string[]; urgent: boolean }>;
};

const win = (days: number[], time_from: string, time_until: string, presentation_id = "p"): PresentationWindow => ({ id: "w", player_id: "s", group_id: null, presentation_id, days, time_from, time_until });

describe("wat hoort er nu op het scherm", () => {
  // Wat al binnen is, weet alleen de speler.
  it.each(cases.gevallen.filter((c) => !c.binnen))("$naam", (c) => {
    const got = resolvePlan(cases.plan, new Date(c.nu), cases.timezone);
    expect([got.playlist, got.clips.map((x) => x.sha256), got.urgent]).toEqual([c.playlist, c.clips, c.urgent]);
  });

  it("herkent overlap, ook over middernacht en van zondag op maandag", () => {
    expect(windowsOverlap(win([1], "11:00", "16:00"), win([1], "16:00", "22:00"))).toBe(false);
    expect(windowsOverlap(win([1], "11:00", "16:00"), win([2], "11:00", "16:00"))).toBe(false);
    expect(windowsOverlap(win([1], "18:00", "02:00"), win([2], "01:00", "03:00"))).toBe(true);
    expect(windowsOverlap(win([7], "18:00", "02:00"), win([1], "01:00", "03:00"))).toBe(true);
    expect(windowsOverlap(win([3], "00:00", "00:00"), win([3], "12:00", "13:00"))).toBe(true);
    expect(windowsOverlap(win([3], "18:00", "00:00"), win([4], "00:00", "08:00"))).toBe(false);
  });

  it("zet de week uit per dag", () => {
    const week = weekOverview([win([1], "18:00", "02:00")]);
    expect(week[0]!.map((p) => [p.start, p.end, Boolean(p.window)])).toEqual([[0, 1080, false], [1080, 1440, true]]);
    expect(week[1]!.map((p) => [p.start, p.end, Boolean(p.window)])).toEqual([[0, 120, true], [120, 1440, false]]);
    expect(week[2]).toHaveLength(1);
  });

  it("schrijft dagen kort op", () => {
    expect([daysText([1, 2, 3, 4, 5, 6, 7]), daysText([1, 2, 3, 4, 5]), daysText([2, 4]), daysText([6, 7])]).toEqual(["elke dag", "ma t/m vr", "di, do", "za, zo"]);
  });
});

describe("dagplanning in de beheeromgeving", () => {
  let db: Db;
  let app: FastifyInstance;
  let cookie: string;
  let other: string;
  let orgId: string;
  let player: string;
  let group: string;
  const pres: Record<string, string> = {};
  const sha = (name: string) => sha256(name);
  const msg = (res: { headers: Record<string, unknown> }) => new URL(String(res.headers.location), "http://x").searchParams.get("msg") ?? "";
  const all = ["1", "2", "3", "4", "5", "6", "7"];
  const manifest = async (caps = "video,planning") =>
    (await app.inject({ method: "GET", url: "/api/player/manifest", headers: { authorization: "Bearer geheim", "x-player-capabilities": caps } })).json();
  const page = async (url: string, c = cookie) => (await app.inject({ method: "GET", url, headers: { cookie: c } })).body;

  beforeAll(async () => {
    ({ db, app } = await setupTestApp());
    cookie = await signup(app, "Eetcafe", "beheer@eetcafe.nl");
    other = await signup(app, "Ander", "beheer@ander.nl");
    orgId = (await db.query("SELECT id FROM organizations WHERE name = 'Eetcafe'")).rows[0].id;
    for (const name of ["Dagkaart", "Lunch", "Diner"]) {
      pres[name] = (await db.query("INSERT INTO presentations (org_id, name) VALUES ($1, $2) RETURNING id", [orgId, name])).rows[0].id;
      await db.query(
        "INSERT INTO slides (org_id, presentation_id, position, label, template, fields, clip_sha, clip_duration_ms, render_status) VALUES ($1, $2, 0, $3, 'info', '{}', $4, 5000, 'done')",
        [orgId, pres[name], name, sha(name)],
      );
    }
    group = (await db.query("INSERT INTO player_groups (org_id, name) VALUES ($1, 'Zaal') RETURNING id", [orgId])).rows[0].id;
    player = (await db.query("INSERT INTO players (org_id, secret_hash, name, presentation_id, group_id) VALUES ($1, $2, 'Bar', $3, $4) RETURNING id", [orgId, sha256("geheim"), pres.Dagkaart, group])).rows[0].id;
  });
  afterAll(async () => {
    await app.close();
    await db.end();
  });

  it("plant een presentatie in en weigert overlap en onvolledige invoer", async () => {
    const url = `/players/${player}/planning`;
    expect(msg(await post(app, cookie, url, { presentation_id: pres.Lunch!, time_from: "11:00", time_until: "16:00", days: all }))).toBe("Ingepland.");
    expect(msg(await post(app, cookie, url, { presentation_id: pres.Diner!, time_from: "15:00", time_until: "22:00", days: ["5"] }))).toContain("overlapt met Lunch (elke dag, 11:00 tot 16:00)");
    expect(msg(await post(app, cookie, url, { presentation_id: pres.Diner!, time_from: "17:00", time_until: "22:00" }))).toContain("minstens één dag");
    expect(msg(await post(app, cookie, url, { presentation_id: "", time_from: "17:00", time_until: "22:00", days: "1" }))).toContain("Kies een presentatie");
    const body = await page(url);
    expect(body).toContain("<strong>Lunch</strong>");
    expect(body).toContain("elke dag, 11:00 tot 16:00");
  });

  it("wijzigt en verwijdert, ook als het vak met zichzelf overlapt", async () => {
    const id = (await db.query("SELECT id FROM presentation_windows")).rows[0].id;
    const url = `/players/${player}/planning/${id}`;
    expect(msg(await post(app, cookie, url, { presentation_id: pres.Lunch!, time_from: "12:00", time_until: "15:00", days: ["1", "2"] }))).toBe("Opgeslagen.");
    expect((await db.query("SELECT days, time_from FROM presentation_windows")).rows).toEqual([{ days: [1, 2], time_from: "12:00" }]);
    expect(msg(await post(app, cookie, `${url}/delete`, {}))).toBe("Uit de dagplanning gehaald.");
    expect((await db.query("SELECT 1 FROM presentation_windows")).rowCount).toBe(0);
  });

  it("geeft een speler het hele plan, en een oude speler alleen wat nu speelt", async () => {
    const today = String(localNow("Europe/Amsterdam").weekday);
    const before = await manifest();
    expect(before.clips.map((c: { sha256: string }) => c.sha256)).toEqual([sha("Dagkaart")]);
    // Van de groep: de hele dag diner; van het scherm zelf: vandaag de hele dag lunch.
    await post(app, cookie, `/players/groups/${group}/planning`, { presentation_id: pres.Diner!, time_from: "00:00", time_until: "00:00", days: all });
    const withGroup = await manifest();
    expect(withGroup.clips.map((c: { sha256: string }) => c.sha256)).toEqual([sha("Diner")]);
    expect(withGroup.version).not.toBe(before.version);
    await post(app, cookie, `/players/${player}/planning`, { presentation_id: pres.Lunch!, time_from: "00:00", time_until: "00:00", days: [today] });

    const m = await manifest();
    expect(m.clips.map((c: { sha256: string }) => c.sha256)).toEqual([sha("Lunch")]);
    expect(m.plan.default).toBe(pres.Dagkaart);
    expect(m.plan.windows).toEqual([
      { playlist: pres.Lunch, schedule: { on: "00:00", off: "00:00", days: [Number(today)] } },
      { playlist: pres.Diner, schedule: { on: "00:00", off: "00:00", days: [1, 2, 3, 4, 5, 6, 7] } },
    ]);
    expect(new Set(m.plan.playlists.flatMap((p: { clips: Array<{ sha256: string }> }) => p.clips.map((c) => c.sha256)))).toEqual(new Set([sha("Dagkaart"), sha("Lunch"), sha("Diner")]));

    const old = await manifest("video");
    expect(old.plan).toBeUndefined();
    expect(old.clips.map((c: { sha256: string }) => c.sha256)).toEqual([sha("Lunch")]);
  });

  it("stuurt de tijden van dia's mee, zonder dia's die uit staan of voorbij zijn", async () => {
    await db.query("UPDATE slides SET show_days = '{1,2}', show_time_from = '08:00', show_until = '2099-01-01' WHERE label = 'Dagkaart'");
    await db.query(
      `INSERT INTO slides (org_id, presentation_id, position, label, template, fields, clip_sha, clip_duration_ms, enabled, show_until)
       VALUES ($1, $2, 1, 'Uit', 'info', '{}', $3, 5000, false, NULL), ($1, $2, 2, 'Voorbij', 'info', '{}', $3, 5000, true, '2020-01-01')`,
      [orgId, pres.Dagkaart, sha("weg")],
    );
    const m = await manifest();
    const day = m.plan.playlists.find((p: { id: string }) => p.id === pres.Dagkaart);
    expect(day.clips.map((c: { sha256: string; when: unknown }) => [c.sha256, c.when])).toEqual([[sha("Dagkaart"), { until: "2099-01-01", days: [1, 2], timeFrom: "08:00" }]]);
  });

  it("stuurt een aftel-dia mee met een clip per dag, ook voor de komende dagen", async () => {
    const day = (n: number) => localNow("Europe/Amsterdam", new Date(Date.now() + n * 86_400_000)).date;
    const clips = { [day(0)]: sha("nog 2"), [day(1)]: sha("nog 1"), [day(2)]: sha("vandaag") };
    const { rows } = await db.query(
      `INSERT INTO slides (org_id, presentation_id, position, label, template, fields, clip_sha, clip_duration_ms, day_clips)
       VALUES ($1, $2, 3, 'Aftellen', 'aftellen', $3, $4, 5000, $5) RETURNING id`,
      [orgId, pres.Dagkaart, { event: "feest", date: day(2) }, sha("nog 2"), clips],
    );
    const id = rows[0].id;
    const list = async () => (await manifest()).plan.playlists.find((p: { id: string }) => p.id === pres.Dagkaart);
    const mine = (await list()).clips.filter((c: { id: string }) => c.id === id);
    expect(mine.map((c: { sha256: string; when: unknown }) => [c.sha256, c.when])).toEqual(Object.entries(clips).map(([d, s]) => [s, { from: d, until: d }]));
    // Als spoedmelding alleen het aantal dagen van vandaag.
    await db.query("UPDATE presentations SET urgent_slide_id = $2 WHERE id = $1", [pres.Dagkaart, id]);
    expect((await list()).urgent.clips.map((c: { sha256: string }) => c.sha256)).toEqual([sha("nog 2")]);
    await db.query("DELETE FROM slides WHERE id = $1", [id]);
  });

  it("toont een spoedmelding van elke presentatie van het scherm", async () => {
    await db.query("UPDATE presentations SET urgent_slide_id = (SELECT id FROM slides WHERE label = 'Dagkaart'), urgent_until = now() + interval '1 hour' WHERE id = $1", [pres.Dagkaart]);
    const m = await manifest();
    expect(m.urgent).toBe(true);
    expect(m.clips.map((c: { sha256: string }) => c.sha256)).toEqual([sha("Dagkaart")]);
    expect(m.plan.playlists.find((p: { id: string }) => p.id === pres.Dagkaart).urgent.untilMs).toBeGreaterThan(Date.now());
    await db.query("UPDATE presentations SET urgent_slide_id = NULL, urgent_until = NULL");
  });

  it("laat bij Spelers zien wat er nu geldt en waarschuwt bij oude software", async () => {
    await db.query("UPDATE players SET agent_version = '0.5.0', capabilities = '{video}'");
    const body = await page("/players");
    expect(body).toContain("<strong>Dagplanning:</strong> nu Lunch, de hele dag");
    expect(body).toContain("wisselt alleen als hij internet heeft");
    await manifest();
    expect(await page("/players")).not.toContain("wisselt alleen als hij internet heeft");
    expect(await page(`/players/${player}/planning`)).toContain("Ook de planning van de groep geldt hier: Diner elke dag de hele dag");
  });

  it("houdt organisaties gescheiden", async () => {
    const id = (await db.query("SELECT id FROM presentation_windows WHERE player_id = $1", [player])).rows[0].id;
    const data = { presentation_id: pres.Lunch!, time_from: "01:00", time_until: "02:00", days: all };
    expect((await app.inject({ method: "GET", url: `/players/${player}/planning`, headers: { cookie: other } })).statusCode).toBe(404);
    for (const url of [`/players/${player}/planning`, `/players/${player}/planning/${id}`, `/players/${player}/planning/${id}/delete`, `/players/groups/${group}/planning`]) {
      expect((await post(app, other, url, data)).statusCode).toBe(404);
    }
    const foreign = (await db.query("INSERT INTO presentations (org_id, name) SELECT id, 'Vreemd' FROM organizations WHERE name = 'Ander' RETURNING id")).rows[0].id;
    expect(msg(await post(app, cookie, `/players/${player}/planning/${id}`, { ...data, presentation_id: foreign }))).toBe("Onbekende presentatie.");
    // Een vak van de groep wijzig je niet via het scherm.
    const ofGroup = (await db.query("SELECT id FROM presentation_windows WHERE group_id = $1", [group])).rows[0].id;
    expect((await post(app, cookie, `/players/${player}/planning/${ofGroup}/delete`, {})).statusCode).toBe(404);
  });

  it("valt terug op de gewone presentatie als een ingeplande presentatie verdwijnt", async () => {
    await db.query("DELETE FROM presentations WHERE id = ANY($1)", [[pres.Lunch, pres.Diner]]);
    await db.query("UPDATE slides SET show_days = NULL, show_time_from = NULL");
    const m = await manifest();
    expect(m.plan.windows).toEqual([]);
    expect(m.clips.map((c: { sha256: string }) => c.sha256)).toEqual([sha("Dagkaart")]);
    expect(currentWindow([], new Date())).toBeNull();
  });
});
