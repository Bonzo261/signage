import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.js";
import { API_SLIDE_LABEL } from "../src/routes/api.js";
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
    const id = String(res.headers.location).match(/\/presentations\/([0-9a-f-]{36})/)![1]!;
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

  it("kan niet met een presentatie van een andere organisatie", async () => {
    const other = await signup(app, "Andere Kopie", "anderekopie@test.nl");
    expect((await post(app, other, `/presentations/${hal}/duplicate`, {})).statusCode).toBe(404);
  });
});
