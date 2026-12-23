import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256 } from "../src/auth.js";
import type { Db } from "../src/db.js";
import { config } from "../src/config.js";
import { sentMail } from "../src/mail.js";
import { checkPlayers } from "../src/monitor.js";
import { login, post, setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;
let cookie: string;
let other: string;
let orgId: string;
let presId: string;
const players: Record<string, string> = {};

const msg = (res: { headers: Record<string, unknown> }) => new URL(String(res.headers.location), "http://x").searchParams.get("msg") ?? "";
const page = async (c = cookie) => (await app.inject({ method: "GET", url: "/players", headers: { cookie: c } })).body;
const groupId = async (name: string) => (await db.query("SELECT id FROM player_groups WHERE name = $1", [name])).rows[0]?.id as string;
const player = async (name: string) => (await db.query("SELECT * FROM players WHERE id = $1", [players[name]])).rows[0];
const save = (name: string, group_id: string) => post(app, cookie, `/players/${players[name]}`, { name, presentation_id: "", on: "07:00", off: "21:00", group_id });

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  cookie = await signup(app, "Zwemschool", "beheer@zwem.nl");
  other = await signup(app, "Andere school", "beheer@ander.nl");
  orgId = (await db.query("SELECT id FROM organizations WHERE name = 'Zwemschool'")).rows[0].id;
  presId = (await db.query("INSERT INTO presentations (org_id, name) VALUES ($1, 'Kerst') RETURNING id", [orgId])).rows[0].id;
  for (const name of ["Ingang", "Kantine", "Kantoor"]) {
    players[name] = (await db.query("INSERT INTO players (org_id, secret_hash, name) VALUES ($1, $2, $2) RETURNING id", [orgId, name])).rows[0].id;
  }
});
afterAll(async () => {
  (config as { smtpUrl: string }).smtpUrl = "";
  await app.close();
  await db.end();
});

describe("schermen groeperen", () => {
  it("toont zonder groepen de gewone lijst", async () => {
    const body = await page();
    expect(body).toContain("Groep maken");
    expect(body).not.toContain("Zonder groep");
    expect(body).not.toContain('name="group_id"');
    // Opslaan zonder het veld werkt ook.
    expect(msg(await post(app, cookie, `/players/${players.Ingang}`, { name: "Ingang", presentation_id: "", on: "07:00", off: "21:00" }))).toBe("Opgeslagen.");
  });

  it("maakt en hernoemt groepen, zonder dubbele namen", async () => {
    await post(app, cookie, "/players/groups", { name: "Drunen" });
    await post(app, cookie, "/players/groups", { name: "Waalwijk" });
    expect(msg(await post(app, cookie, "/players/groups", { name: "drunen" }))).toContain("al een groep");
    expect(msg(await post(app, cookie, "/players/groups", { name: " " }))).toContain("Vul een naam in");
    expect(msg(await post(app, cookie, `/players/groups/${await groupId("Waalwijk")}`, { name: "DRUNEN" }))).toContain("al een groep");
    await post(app, cookie, `/players/groups/${await groupId("Waalwijk")}`, { name: "Den Bosch" });
    expect(await groupId("Den Bosch")).toBeTruthy();
    // Een andere organisatie mag dezelfde naam gebruiken.
    await post(app, other, "/players/groups", { name: "Drunen" });
    expect((await db.query("SELECT 1 FROM player_groups WHERE name = 'Drunen'")).rowCount).toBe(2);
    await db.query("DELETE FROM player_groups WHERE org_id <> $1", [orgId]);
  });

  it("zet spelers in een groep en toont ze onder dat kopje", async () => {
    const drunen = await groupId("Drunen");
    await save("Ingang", drunen);
    await save("Kantine", drunen);
    const body = await page();
    expect(body).toContain("0 van 2 online");
    expect(body).toContain("Nog geen schermen in deze groep");
    const at = (s: string) => body.indexOf(s);
    expect(at("<h2>Drunen</h2>")).toBeLessThan(at('<strong class="grow">Kantine</strong>'));
    expect(at('<strong class="grow">Kantine</strong>')).toBeLessThan(at("<h2>Zonder groep</h2>"));
    expect(at("<h2>Zonder groep</h2>")).toBeLessThan(at('<strong class="grow">Kantoor</strong>'));
  });

  it("koppelt een nieuwe speler meteen aan een groep", async () => {
    await db.query("INSERT INTO players (secret_hash, pairing_code, pairing_expires_at) VALUES ('nieuw', 'ABC234', now() + interval '5 minutes')");
    await post(app, cookie, "/players/claim", { code: "ABC234", name: "Nieuw", presentation_id: "", group_id: await groupId("Den Bosch") });
    const { rows } = await db.query("SELECT org_id, group_id FROM players WHERE name = 'Nieuw'");
    expect(rows[0]).toEqual({ org_id: orgId, group_id: await groupId("Den Bosch") });
  });

  it("zet een presentatie en opdrachten op alle schermen van de groep, en alleen daar", async () => {
    const drunen = await groupId("Drunen");
    expect(msg(await post(app, cookie, `/players/groups/${drunen}/presentation`, { presentation_id: presId }))).toContain("2 schermen");
    expect((await player("Ingang")).presentation_id).toBe(presId);
    expect((await player("Kantine")).presentation_id).toBe(presId);
    expect((await player("Kantoor")).presentation_id).toBeNull();
    expect(msg(await post(app, cookie, `/players/groups/${drunen}/presentation`, { presentation_id: "" }))).toBe("Kies een presentatie.");
    expect((await player("Ingang")).presentation_id).toBe(presId);

    await post(app, cookie, `/players/groups/${drunen}/command`, { type: "tv-off" });
    expect((await player("Ingang")).command.type).toBe("tv-off");
    expect((await player("Kantoor")).command).toBeNull();
    expect(msg(await post(app, cookie, `/players/groups/${drunen}/command`, { type: "toString" }))).toBe("Onbekende opdracht.");
  });

  it("noemt de groep in de API en in de mail bij storing", async () => {
    await db.query("INSERT INTO api_keys (org_id, name, key_hash, prefix) VALUES ($1, 'Test', $2, 'test')", [orgId, sha256("test-sleutel")]);
    const res = await app.inject({ method: "GET", url: "/api/v1/players", headers: { authorization: "Bearer test-sleutel" } });
    expect(res.json().players.map((p: { name: string; group: string | null }) => [p.name, p.group])).toEqual([
      ["Ingang", "Drunen"],
      ["Kantine", "Drunen"],
      ["Kantoor", null],
      ["Nieuw", "Den Bosch"],
    ]);

    (config as { smtpUrl: string }).smtpUrl = "test";
    await db.query("UPDATE organizations SET alert_emails = 'beheer@zwem.nl' WHERE id = $1", [orgId]);
    await db.query("UPDATE players SET last_seen_at = now() - interval '1 hour' WHERE id = $1", [players.Ingang]);
    await checkPlayers(db);
    expect(sentMail.at(-1)!.subject).toBe("Scherm offline: Ingang (Drunen)");
  });

  it("houdt groepen van organisaties gescheiden en is alleen voor beheerders", async () => {
    const drunen = await groupId("Drunen");
    expect(await page(other)).not.toContain(drunen);
    for (const [url, data] of [
      ["", { name: "Gekaapt" }],
      ["/delete", {}],
      ["/presentation", { presentation_id: presId }],
      ["/command", { type: "reboot" }],
    ] as const) {
      expect((await post(app, other, `/players/groups/${drunen}${url}`, { ...data })).statusCode).toBe(404);
    }
    const foreign = (await db.query("INSERT INTO player_groups (org_id, name) SELECT id, 'Vreemd' FROM organizations WHERE name = 'Andere school' RETURNING id")).rows[0].id;
    expect(msg(await save("Kantoor", foreign))).toBe("Onbekende groep.");
    expect((await player("Kantoor")).group_id).toBeNull();
    const foreignPres = (await db.query("INSERT INTO presentations (org_id, name) SELECT id, 'Vreemd' FROM organizations WHERE name = 'Andere school' RETURNING id")).rows[0].id;
    expect(msg(await post(app, cookie, `/players/groups/${drunen}/presentation`, { presentation_id: foreignPres }))).toBe("Onbekende presentatie.");

    await db.query("UPDATE memberships SET role = 'editor' WHERE org_id = (SELECT id FROM organizations WHERE name = 'Andere school')");
    const editor = (await login(app, "beheer@ander.nl", "geheim-wachtwoord"))!;
    await post(app, editor, "/players/groups", { name: "Van redacteur" });
    expect(await groupId("Van redacteur")).toBeUndefined();
  });

  it("laat spelers staan als de groep verdwijnt", async () => {
    await post(app, cookie, `/players/groups/${await groupId("Drunen")}/delete`, {});
    expect(await groupId("Drunen")).toBeUndefined();
    expect(await player("Ingang")).toMatchObject({ org_id: orgId, group_id: null, presentation_id: presId });
  });
});
