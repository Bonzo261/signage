import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { post, setupTestApp, signup } from "./helpers.js";

let db: Db;
let app: FastifyInstance;
let cookie: string;
let other: string;
let secret: string;
let playerId: string;

const page = async (c: string) => (await app.inject({ method: "GET", url: "/players", headers: { cookie: c } })).body;
const manifest = async (caps: string) =>
  (await app.inject({ method: "GET", url: "/api/player/manifest", headers: { authorization: `Bearer ${secret}`, "x-player-capabilities": caps } })).json();
const pinBlock = "Pincode van de instellingen";

beforeAll(async () => {
  ({ db, app } = await setupTestApp());
  cookie = await signup(app, "Pinschool", "beheer@pin.nl");
  other = await signup(app, "Andere school", "beheer@ander.nl");
});
afterAll(async () => {
  await app.close();
  await db.end();
});

describe("pincode op de instellingen van de speler", () => {
  it("geeft pas na het koppelen een pincode, en alleen aan een speler die ermee overweg kan", async () => {
    const reg = (await app.inject({ method: "POST", url: "/api/player/register", payload: { agentVersion: "android-1" } })).json();
    ({ secret, playerId } = reg);
    // Nog niet gekoppeld: niemand kan de pincode opzoeken, dus is er geen.
    expect(await manifest("video,web,pin")).not.toHaveProperty("settingsPin");
    await post(app, cookie, "/players/claim", { code: reg.pairingCode, name: "Tablet", presentation_id: "" });

    expect(await manifest("video,web")).not.toHaveProperty("settingsPin");
    expect(await page(cookie)).not.toContain(pinBlock);

    const m = await manifest("video,web,pin");
    expect(m.settingsPin).toMatch(/^\d{4}$/);
    expect((await manifest("video,web,pin")).settingsPin).toBe(m.settingsPin);
    expect(await page(cookie)).toContain(`>${m.settingsPin}</code>`);
    expect(await page(other)).not.toContain(pinBlock);
  });

  it("maakt een nieuwe pincode, alleen voor de eigen speler en alleen als hij online is", async () => {
    const before = await manifest("video,web,pin");
    expect((await post(app, other, `/players/${playerId}/pin`, {})).statusCode).toBe(404);
    expect((await manifest("video,web,pin")).settingsPin).toBe(before.settingsPin);

    await post(app, cookie, `/players/${playerId}/pin`, {});
    const after = await manifest("video,web,pin");
    expect(after.settingsPin).toMatch(/^\d{4}$/);
    expect(after.settingsPin).not.toBe(before.settingsPin);
    // De afspeellijst begint er niet opnieuw door.
    expect(after.version).toBe(before.version);

    // Offline kent het apparaat alleen de oude pincode: die blijft dan staan.
    await db.query("UPDATE players SET last_seen_at = now() - interval '1 hour' WHERE id = $1", [playerId]);
    await post(app, cookie, `/players/${playerId}/pin`, {});
    expect((await db.query("SELECT settings_pin FROM players WHERE id = $1", [playerId])).rows[0].settings_pin).toBe(after.settingsPin);
    expect(await page(cookie)).toContain(`>${after.settingsPin}</code>`);
  });
});
